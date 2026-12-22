import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { appendFileSync, closeSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { auditorHome, ensureMachineSecret } from './auditor-store.js'
import { errorCode, takeLock } from './notion-store.js'
import { anchorFor, canonicalPath } from './repo-anchor.js'

export const AUDITOR_RECORD_TYPES = [
  'plan_frozen',
  'verdict',
  'opinion',
  'fallback',
  'self_review',
  'released',
  'acceptance_skipped',
  'acceptance_overridden',
  'commit_bound',
  'tampered',
  'secret_rotated',
  'shown',
  'review_started',
  'run_started',
] as const
export type AuditorRecordType = (typeof AUDITOR_RECORD_TYPES)[number]

const ENVELOPE = ['v', 'type', 'at', 'project', 'secret_id', 'spec_slug', 'sig'] as const
const MAX_RECORDS_BYTES = 64 * 1024 * 1024

export interface AuditorRecord {
  v: 1
  type: AuditorRecordType
  at: string
  project: string
  secret_id: string
  spec_slug: string | null
  sig: string
  [field: string]: unknown
}

export interface AuditorDeps {
  home?: string
  now?: Date
}

export function auditorStateDir(projectRoot: string): string {
  return join(anchorFor(projectRoot).root, '.rsct', 'auditor')
}

export function projectIdentity(projectRoot: string): string {
  const anchor = anchorFor(projectRoot)
  const raw = canonicalPath(anchor.identity ?? projectRoot).replace(/\\/g, '/').replace(/\/+$/, '')
  const comparable = process.platform === 'win32' ? raw.toLowerCase() : raw
  return createHash('sha256').update(comparable, 'utf8').digest('hex')
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined)
  entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`
}

function signature(secret: Buffer, record: Record<string, unknown>): string {
  const { sig: _sig, ...unsigned } = record
  return createHmac('sha256', secret).update(`rsct-auditor/${String(record.type)}/v1\n${canonicalJson(unsigned)}`, 'utf8').digest('hex')
}

export function makeFolder(dir: string): void {
  try {
    mkdirSync(dir)
  } catch (err) {
    if (errorCode(err) !== 'EEXIST') throw err
  }
}

export function ensureAuditorStateDir(projectRoot: string): string {
  const dir = auditorStateDir(projectRoot)
  mkdirSync(join(dir, '..'), { recursive: true })
  makeFolder(dir)
  const info = lstatSync(dir)
  if (info.isSymbolicLink()) throw new Error(`${dir} is a link, so RSCT does not write the auditor records through it`)
  if (!info.isDirectory()) throw new Error(`${dir} is not a folder`)
  try {
    writeFileSync(join(dir, '.gitignore'), '*\n', { encoding: 'utf8', flag: 'wx' })
  } catch (err) {
    if (errorCode(err) !== 'EEXIST') throw err
  }
  return dir
}

function endsCut(file: string): boolean {
  let fd: number
  try {
    fd = openSync(file, 'r')
  } catch (err) {
    if (errorCode(err) === 'ENOENT') return false
    throw err
  }
  try {
    const size = fstatSync(fd).size
    if (size === 0) return false
    const last = Buffer.alloc(1)
    readSync(fd, last, 0, 1, size - 1)
    return last[0] !== 0x0a
  } finally {
    closeSync(fd)
  }
}

export function appendAuditorRecord(
  projectRoot: string,
  type: AuditorRecordType,
  specSlug: string | null,
  body: Record<string, unknown>,
  deps: AuditorDeps = {},
): { ok: true; record: AuditorRecord } | { ok: false; reason: string } {
  const clash = Object.keys(body).find((k) => (ENVELOPE as readonly string[]).includes(k))
  if (clash !== undefined) return { ok: false, reason: `"${clash}" belongs to the record envelope` }
  const secret = ensureMachineSecret(deps.home ?? auditorHome(), deps.now ?? new Date())
  if (!secret.ok) return { ok: false, reason: `the machine secret is not available (${secret.reason})` }
  let dir: string
  try {
    dir = ensureAuditorStateDir(projectRoot)
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) }
  }
  const unsigned: Record<string, unknown> = {
    v: 1,
    type,
    at: (deps.now ?? new Date()).toISOString(),
    project: projectIdentity(projectRoot),
    secret_id: secret.id,
    spec_slug: specSlug,
    ...body,
  }
  const record = { ...unsigned, sig: signature(secret.secret, unsigned) } as AuditorRecord
  const lock = join(dir, 'records.lock')
  if (!takeLock(lock)) return { ok: false, reason: 'another RSCT process is writing the auditor records' }
  try {
    const file = join(dir, 'records.jsonl')
    appendFileSync(file, `${endsCut(file) ? '\n' : ''}${canonicalJson(record)}\n`, 'utf8')
    return { ok: true, record }
  } catch (err) {
    return { ok: false, reason: errorCode(err) }
  } finally {
    rmSync(lock, { force: true })
  }
}

export interface AuditorRecordsRead {
  records: AuditorRecord[]
  invalid: Array<{ line: number; why: 'shape' | 'signature' }>
  foreign: number
  partial: boolean
  unreadable: string | null
}

function shaped(value: unknown): value is AuditorRecord {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const r = value as Record<string, unknown>
  return (
    r.v === 1 &&
    typeof r.type === 'string' &&
    (AUDITOR_RECORD_TYPES as readonly string[]).includes(r.type) &&
    typeof r.at === 'string' &&
    typeof r.project === 'string' &&
    typeof r.secret_id === 'string' &&
    (r.spec_slug === null || typeof r.spec_slug === 'string') &&
    typeof r.sig === 'string' &&
    /^[0-9a-f]{64}$/.test(r.sig)
  )
}

export function readAuditorRecords(projectRoot: string, deps: AuditorDeps = {}): AuditorRecordsRead {
  const out: AuditorRecordsRead = { records: [], invalid: [], foreign: 0, partial: false, unreadable: null }
  const path = join(auditorStateDir(projectRoot), 'records.jsonl')
  let text: string
  try {
    const info = lstatSync(path)
    if (!info.isFile()) return { ...out, unreadable: 'not a regular file' }
    if (info.size > MAX_RECORDS_BYTES) return { ...out, unreadable: 'larger than 64 MB' }
    text = readFileSync(path, 'utf8')
  } catch (err) {
    return errorCode(err) === 'ENOENT' ? out : { ...out, unreadable: errorCode(err) }
  }
  const lines = text.split('\n')
  const last = lines.pop() ?? ''
  if (last.length > 0) out.partial = true
  const secret = ensureMachineSecret(deps.home ?? auditorHome(), deps.now ?? new Date())
  if (!secret.ok) return { ...out, unreadable: `the machine secret is not available (${secret.reason})` }
  const project = projectIdentity(projectRoot)
  lines.forEach((line, i) => {
    if (line.trim().length === 0) return
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      out.invalid.push({ line: i + 1, why: 'shape' })
      return
    }
    if (!shaped(parsed)) {
      out.invalid.push({ line: i + 1, why: 'shape' })
      return
    }
    if (parsed.project !== project || parsed.secret_id !== secret.id) {
      out.foreign += 1
      return
    }
    const expected = Buffer.from(signature(secret.secret, parsed as Record<string, unknown>), 'hex')
    if (!timingSafeEqual(expected, Buffer.from(parsed.sig, 'hex'))) {
      out.invalid.push({ line: i + 1, why: 'signature' })
      return
    }
    out.records.push(parsed)
  })
  return out
}

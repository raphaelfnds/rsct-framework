import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { appendFileSync, closeSync, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { appendAuditEntry } from './audit-log.js'
import { auditorHome, ensureMachineSecret } from './auditor-store.js'
import { errorCode, readRegular, renameWithRetry, takeLock } from './notion-store.js'
import { readProjectAuditConfig } from './project-root.js'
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
  'subagent_pending',
  'subagent_started',
  'subagent_bound',
  'subagent_page',
  'subagent_invalid',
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

export interface MachineSecret {
  id: string
  secret: Buffer
}

export const AUDITOR_LOG_EVENTS: readonly string[] = AUDITOR_RECORD_TYPES.map((type) => `auditor.${type}`)

const MIRRORED_FIELDS = ['role', 'artifact_hash', 'decision', 'level', 'mode', 'cause', 'from_level', 'to_level', 'what', 'code_sha256', 'agent_id', 'declared_by'] as const

export type AuditorPlace = { ok: true; root: string; dir: string; project: string } | { ok: false; reason: string }

export function auditorPlace(projectRoot: string): AuditorPlace {
  const anchor = anchorFor(projectRoot)
  if (anchor.status === 'unavailable') return { ok: false, reason: `the auditor state cannot be located, because ${anchor.detail}` }
  const raw = canonicalPath(anchor.identity ?? projectRoot).replace(/\\/g, '/').replace(/\/+$/, '')
  const comparable = process.platform === 'win32' ? raw.toLowerCase() : raw
  return { ok: true, root: anchor.root, dir: join(anchor.root, '.rsct', 'auditor'), project: createHash('sha256').update(comparable, 'utf8').digest('hex') }
}

export function placeReason(projectRoot: string): string {
  const place = auditorPlace(projectRoot)
  return place.ok ? 'the auditor state was located' : place.reason
}

export function auditorStateDir(projectRoot: string): string | null {
  const place = auditorPlace(projectRoot)
  return place.ok ? place.dir : null
}

export function projectIdentity(projectRoot: string): string | null {
  const place = auditorPlace(projectRoot)
  return place.ok ? place.project : null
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
  const place = auditorPlace(projectRoot)
  if (!place.ok) throw new Error(place.reason)
  return ensureAuditorFolder(place.dir)
}

export function ensureAuditorFolder(dir: string): string {
  mkdirSync(join(dir, '..'), { recursive: true })
  makeFolder(dir)
  const info = lstatSync(dir)
  if (info.isSymbolicLink()) throw new Error(`${dir} is a link, so RSCT does not write the auditor files through it`)
  if (!info.isDirectory()) throw new Error(`${dir} is not a folder`)
  try {
    writeFileSync(join(dir, '.gitignore'), '*\n', { encoding: 'utf8', flag: 'wx' })
  } catch (err) {
    if (errorCode(err) !== 'EEXIST') throw err
  }
  return dir
}

function completeLength(file: string): number | null {
  let fd: number
  try {
    const info = lstatSync(file)
    if (!info.isFile()) throw new Error('records.jsonl is not a regular file, so RSCT does not write to it')
    fd = openSync(file, 'r')
  } catch (err) {
    if (errorCode(err) === 'ENOENT') return null
    throw err
  }
  try {
    const size = fstatSync(fd).size
    if (size === 0) return null
    const chunk = Buffer.alloc(64 * 1024)
    readSync(fd, chunk, 0, 1, size - 1)
    if (chunk[0] === 0x0a) return null
    for (let end = size; end > 0; ) {
      const start = Math.max(0, end - chunk.length)
      const read = readSync(fd, chunk, 0, end - start, start)
      const at = chunk.subarray(0, read).lastIndexOf(0x0a)
      if (at >= 0) return start + at + 1
      end = start
    }
    return 0
  } finally {
    closeSync(fd)
  }
}

function signed(secret: MachineSecret, project: string, type: AuditorRecordType, specSlug: string | null, body: Record<string, unknown>, now: Date): AuditorRecord {
  const unsigned: Record<string, unknown> = {
    v: 1,
    type,
    at: now.toISOString(),
    project,
    secret_id: secret.id,
    spec_slug: specSlug,
    ...body,
  }
  return { ...unsigned, sig: signature(secret.secret, unsigned) } as AuditorRecord
}

function writeLocked(dir: string, write: () => void): { ok: true } | { ok: false; reason: string } {
  const lock = join(dir, 'records.lock')
  if (!takeLock(lock)) return { ok: false, reason: `another RSCT process is writing the auditor records (lock file: ${lock})` }
  try {
    write()
    return { ok: true }
  } catch (err) {
    return { ok: false, reason: errorCode(err) }
  } finally {
    rmSync(lock, { force: true })
  }
}

function appendLine(dir: string, record: AuditorRecord): { ok: true } | { ok: false; reason: string } {
  return writeLocked(dir, () => {
    const file = join(dir, 'records.jsonl')
    const complete = completeLength(file)
    if (complete !== null) truncateSync(file, complete)
    appendFileSync(file, `${canonicalJson(record)}\n`, 'utf8')
  })
}

function mirrorToAuditLog(projectRoot: string, record: AuditorRecord): void {
  const fields: Record<string, unknown> = {}
  for (const key of MIRRORED_FIELDS) {
    const value = record[key]
    if (value !== undefined && (value === null || typeof value !== 'object')) fields[key] = value
  }
  appendAuditEntry(projectRoot, { event: `auditor.${record.type}`, spec_slug: record.spec_slug, record_sig: record.sig, ...fields }, readProjectAuditConfig(projectRoot))
}

export function appendAuditorRecordWith(
  secret: MachineSecret,
  projectRoot: string,
  type: AuditorRecordType,
  specSlug: string | null,
  body: Record<string, unknown>,
  now: Date = new Date(),
): { ok: true; record: AuditorRecord } | { ok: false; reason: string } {
  const clash = Object.keys(body).find((k) => (ENVELOPE as readonly string[]).includes(k))
  if (clash !== undefined) return { ok: false, reason: `"${clash}" belongs to the record envelope` }
  const place = auditorPlace(projectRoot)
  if (!place.ok) return { ok: false, reason: place.reason }
  let dir: string
  try {
    dir = ensureAuditorFolder(place.dir)
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) }
  }
  const record = signed(secret, place.project, type, specSlug, body, now)
  const written = appendLine(dir, record)
  if (!written.ok) return written
  mirrorToAuditLog(projectRoot, record)
  return { ok: true, record }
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
  return appendAuditorRecordWith(secret, projectRoot, type, specSlug, body, deps.now ?? new Date())
}

export function restoreAuditorRecord(projectRoot: string, record: AuditorRecord, deps: AuditorDeps = {}): { ok: true } | { ok: false; reason: string } {
  const place = auditorPlace(projectRoot)
  if (!place.ok) return { ok: false, reason: place.reason }
  if (!verifyAuditorRecord(projectRoot, record, deps)) return { ok: false, reason: 'the record does not carry a valid signature of this machine for this repository' }
  let dir: string
  try {
    dir = ensureAuditorStateDir(projectRoot)
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) }
  }
  const written = appendLine(dir, record)
  if (written.ok) mirrorToAuditLog(projectRoot, record)
  return written
}

export interface AuditorRecordsRead {
  records: AuditorRecord[]
  invalid: Array<{ line: number; why: 'shape' | 'signature' }>
  foreign: number
  partial: boolean
  unreadable: string | null
  misplaced: boolean
}

function shaped(value: unknown): value is AuditorRecord {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const r = value as Record<string, unknown>
  return (
    r.v === 1 &&
    typeof r.type === 'string' &&
    typeof r.at === 'string' &&
    typeof r.project === 'string' &&
    typeof r.secret_id === 'string' &&
    (r.spec_slug === null || typeof r.spec_slug === 'string') &&
    typeof r.sig === 'string' &&
    /^[0-9a-f]{64}$/.test(r.sig)
  )
}

type LineRead = { kind: 'own'; record: AuditorRecord } | { kind: 'foreign' } | { kind: 'invalid'; why: 'shape' | 'signature' } | { kind: 'blank' }

function readLine(line: string, secret: MachineSecret, project: string): LineRead {
  if (line.trim().length === 0) return { kind: 'blank' }
  let parsed: unknown
  try {
    parsed = JSON.parse(line)
  } catch {
    return { kind: 'invalid', why: 'shape' }
  }
  if (!shaped(parsed)) return { kind: 'invalid', why: 'shape' }
  if (parsed.project !== project || parsed.secret_id !== secret.id) return { kind: 'foreign' }
  const expected = Buffer.from(signature(secret.secret, parsed as Record<string, unknown>), 'hex')
  if (!timingSafeEqual(expected, Buffer.from(parsed.sig, 'hex'))) return { kind: 'invalid', why: 'signature' }
  if (!(AUDITOR_RECORD_TYPES as readonly string[]).includes(parsed.type)) return { kind: 'foreign' }
  return { kind: 'own', record: parsed }
}

export function verifyAuditorRecord(projectRoot: string, record: unknown, deps: AuditorDeps = {}): record is AuditorRecord {
  const project = projectIdentity(projectRoot)
  if (project === null) return false
  const secret = ensureMachineSecret(deps.home ?? auditorHome(), deps.now ?? new Date())
  if (!secret.ok) return false
  return readLine(canonicalJson(record), secret, project).kind === 'own'
}

type FileRead = { kind: 'text'; text: string } | { kind: 'absent' } | { kind: 'misplaced'; why: string } | { kind: 'failed'; why: string }

function readRecordsFile(path: string): FileRead {
  const read = readRegular(path, MAX_RECORDS_BYTES)
  if (read.kind === 'absent') return { kind: 'absent' }
  if (read.kind === 'too_large') return { kind: 'misplaced', why: 'larger than 64 MB' }
  if (read.kind === 'unreadable') return read.reason === 'not a regular file' ? { kind: 'misplaced', why: read.reason } : { kind: 'failed', why: read.reason }
  return { kind: 'text', text: read.text }
}

export function readAuditorRecords(projectRoot: string, deps: AuditorDeps = {}): AuditorRecordsRead {
  const out: AuditorRecordsRead = { records: [], invalid: [], foreign: 0, partial: false, unreadable: null, misplaced: false }
  const place = auditorPlace(projectRoot)
  if (!place.ok) return { ...out, unreadable: place.reason }
  const file = readRecordsFile(join(place.dir, 'records.jsonl'))
  if (file.kind === 'absent') return out
  if (file.kind === 'misplaced') return { ...out, unreadable: file.why, misplaced: true }
  if (file.kind === 'failed') return { ...out, unreadable: file.why }
  const secret = ensureMachineSecret(deps.home ?? auditorHome(), deps.now ?? new Date())
  if (!secret.ok) return { ...out, unreadable: `the machine secret is not available (${secret.reason})` }
  return parseRecordsText(file.text, secret, place.project, out)
}

export function readAuditorRecordsWith(secret: MachineSecret, projectRoot: string): AuditorRecordsRead {
  const out: AuditorRecordsRead = { records: [], invalid: [], foreign: 0, partial: false, unreadable: null, misplaced: false }
  const place = auditorPlace(projectRoot)
  if (!place.ok) return { ...out, unreadable: place.reason }
  const file = readRecordsFile(join(place.dir, 'records.jsonl'))
  if (file.kind === 'absent') return out
  if (file.kind === 'misplaced') return { ...out, unreadable: file.why, misplaced: true }
  if (file.kind === 'failed') return { ...out, unreadable: file.why }
  return parseRecordsText(file.text, secret, place.project, out)
}

function parseRecordsText(text: string, secret: MachineSecret, project: string, out: AuditorRecordsRead): AuditorRecordsRead {
  const lines = text.split('\n')
  const last = lines.pop() ?? ''
  if (last.length > 0) out.partial = true
  lines.forEach((line, i) => {
    const read = readLine(line, secret, project)
    if (read.kind === 'own') out.records.push(read.record)
    else if (read.kind === 'foreign') out.foreign += 1
    else if (read.kind === 'invalid') out.invalid.push({ line: i + 1, why: read.why })
  })
  return out
}

export function lastIndexOf(records: readonly AuditorRecord[], match: (r: AuditorRecord) => boolean): number {
  for (let i = records.length - 1; i >= 0; i -= 1) if (match(records[i]!)) return i
  return -1
}

const PASSAGE_TYPES: ReadonlySet<string> = new Set(['verdict', 'opinion', 'fallback', 'self_review', 'released', 'subagent_pending', 'subagent_started', 'subagent_bound'])

export function fellFrom(record: AuditorRecord, level: 1 | 2): boolean {
  if (record.type !== 'fallback' || record.from_level !== level) return false
  return level === 1 || typeof record.code_sha256 !== 'string' || record.declared_by === 'agent'
}

export function grantsPassage(record: AuditorRecord): boolean {
  return PASSAGE_TYPES.has(record.type) && !(record.type === 'verdict' && record.decision === 'reject')
}

export function asideName(path: string, now: Date): string {
  const base = `${path}.tampered-${now.toISOString().replace(/[-:.]/g, '')}`
  let name = base
  for (let n = 2; existsSync(name); n += 1) name = `${base}-${n}`
  return name
}

export function isolateAuditorRecords(projectRoot: string, deps: AuditorDeps = {}): { ok: true; isolated_to: string | null } | { ok: false; reason: string } {
  const now = deps.now ?? new Date()
  const secret = ensureMachineSecret(deps.home ?? auditorHome(), now)
  if (!secret.ok) return { ok: false, reason: `the machine secret is not available (${secret.reason})` }
  const place = auditorPlace(projectRoot)
  if (!place.ok) return { ok: false, reason: place.reason }
  let dir: string
  try {
    dir = ensureAuditorFolder(place.dir)
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) }
  }
  const path = join(dir, 'records.jsonl')
  const project = place.project
  let isolated: string | null = null
  let marker: AuditorRecord | null = null
  const written = writeLocked(dir, () => {
    const file = readRecordsFile(path)
    if (file.kind === 'absent' || file.kind === 'failed') return
    const kept: string[] = []
    let tampered = file.kind === 'misplaced'
    if (file.kind === 'text') {
      const lines = file.text.split('\n')
      lines.pop()
      for (const line of lines) {
        const read = readLine(line, secret, project)
        if (read.kind === 'invalid') tampered = true
        else if (read.kind === 'foreign' || (read.kind === 'own' && !grantsPassage(read.record))) kept.push(line)
      }
    }
    if (!tampered) return
    const aside = asideName(path, now)
    renameWithRetry(path, aside)
    isolated = aside
    const record = signed(secret, project, 'tampered', null, { what: 'signature', path: 'records.jsonl', isolated_to: aside.slice(dir.length + 1) }, now)
    writeFileSync(path, [...kept, canonicalJson(record)].map((l) => `${l}\n`).join(''), { encoding: 'utf8', flag: 'wx' })
    marker = record
  })
  if (!written.ok) return written
  if (marker !== null) mirrorToAuditLog(projectRoot, marker)
  return { ok: true, isolated_to: isolated }
}

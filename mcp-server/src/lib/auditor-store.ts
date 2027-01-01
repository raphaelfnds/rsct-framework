import { createHash, randomBytes } from 'node:crypto'
import { lstatSync, readdirSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod/v3'
import { ensureKeyFolder, errorCode, moveAside, readRegular, takeLock, writePrivateFile } from './notion-store.js'
import { parseMachineSecret } from './auditor-secret.js'

export const AUDITOR_PROVIDERS = ['openai-compatible', 'anthropic'] as const
export type AuditorProviderName = (typeof AUDITOR_PROVIDERS)[number]

export const AUDITOR_OUTPUT_MODES = ['json_schema_strict', 'json_schema', 'json_object'] as const
export type AuditorOutputMode = (typeof AUDITOR_OUTPUT_MODES)[number]

export const AUDITOR_KEY_SHAPE = /^[A-Za-z0-9._-]{16,512}$/
export const AUDITOR_KEY_CHAR = /^[A-Za-z0-9._-]$/
export const DEFAULT_DAILY_LIMIT = 50
export const DEFAULT_TIMEOUT_REMOTE_S = 120
export const DEFAULT_TIMEOUT_LOCAL_S = 600
export const ANTHROPIC_DEFAULT_URL = 'https://api.anthropic.com'
export const SUBAGENT_DEFAULT_CONTEXT = 200_000
export const SUBAGENT_MIN_CONTEXT = 32_000
export const SUBAGENT_MAX_CONTEXT = 2_000_000

const MAX_CONFIG_BYTES = 64 * 1024
const MAX_KEY_BYTES = 1024
const MAX_SMALL_BYTES = 256 * 1024
const MAX_SUBAGENT_BYTES = 4 * 1024
const MAX_APPROVALS = 50
const SUBAGENT_FILE = 'subagent.json'
const SUBAGENT_APPROVAL_FILE = 'subagent-approved.json'
const SUBAGENT_LOCK = 'subagent.lock'
const SUBAGENT_BUSY = 'another RSCT process is updating the subagent approval'

export const HOST_SHAPE = /^[a-z0-9.:-]{1,253}$/
export const MODEL_SHAPE = /^[\x21-\x7e]{1,200}$/

const HOST = z.string().regex(HOST_SHAPE)

const ConfigSchema = z.strictObject({
  format: z.literal(1),
  provider: z.enum(AUDITOR_PROVIDERS),
  base_url: z.string().min(1).max(2048),
  model: z.string().regex(MODEL_SHAPE),
  context_tokens: z.number().int().min(1_000).max(10_000_000),
  timeout_s: z.number().int().min(5).max(3_600),
  daily_limit: z.number().int().min(1).max(10_000),
  local_hosts: z.array(HOST).max(16),
  output: z.enum(AUDITOR_OUTPUT_MODES).nullable(),
  temperature: z.literal(0).nullable(),
})

export type AuditorConfig = z.infer<typeof ConfigSchema>

const SubagentSchema = z.strictObject({
  format: z.literal(1),
  context_tokens: z.number().int().min(SUBAGENT_MIN_CONTEXT).max(SUBAGENT_MAX_CONTEXT),
})

export type SubagentContextRead =
  | { kind: 'absent'; path: string }
  | { kind: 'bad'; path: string; reason: string }
  | { kind: 'present'; path: string; tokens: number; canonical: string }

export type FileRemoval = { removed: string[]; kept: Array<{ path: string; reason: string }> }

export interface BaseUrl {
  url: string
  protocol: 'https:' | 'http:'
  host: string
  port: number
  path: string
  local: boolean
}

export type ConfigRead =
  | { kind: 'absent'; path: string }
  | { kind: 'config'; path: string; config: AuditorConfig; target: BaseUrl }
  | { kind: 'invalid'; path: string; reason: string }

export type AuditorKeyRead =
  | { kind: 'key'; key: string; path: string }
  | { kind: 'absent'; path: string }
  | { kind: 'invalid'; path: string }
  | { kind: 'unreadable'; path: string; reason: string }

export type SecretResult =
  | { ok: true; id: string; secret: Buffer; created: boolean; replaced: string | null }
  | { ok: false; reason: string }

export type QuotaResult =
  | { ok: true; used: number; limit: number }
  | { ok: false; failure: 'quota'; used: number; limit: number }
  | { ok: false; failure: 'quota_store'; reason: string }

export function auditorHome(): string {
  return homedir()
}

export function auditorDir(home: string = auditorHome()): string {
  return join(home, '.rsct', 'keys', 'auditor')
}

export function isLoopback(host: string): boolean {
  return host === 'localhost' || host === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)
}

export function isLocalHost(host: string, localHosts: readonly string[]): boolean {
  const h = host.toLowerCase()
  return isLoopback(h) || localHosts.includes(h)
}

export function parseBaseUrl(text: string, localHosts: readonly string[]): { ok: true; value: BaseUrl } | { ok: false; reason: string } {
  let url: URL
  try {
    url = new URL(text.trim())
  } catch {
    return { ok: false, reason: 'that is not a web address' }
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return { ok: false, reason: 'the address must start with https:// (or http:// for a server on this machine)' }
  if (url.username !== '' || url.password !== '') return { ok: false, reason: 'the address must not carry a user name or password' }
  if (url.search !== '' || url.hash !== '') return { ok: false, reason: 'the address must not carry a ?query or a #fragment' }
  const host = url.hostname.replace(/^\[(.*)\]$/, '$1').toLowerCase()
  if (host === '') return { ok: false, reason: 'the address has no host' }
  const local = isLocalHost(host, localHosts)
  if (url.protocol === 'http:' && !local) return { ok: false, reason: 'plain http:// is accepted only for this machine (localhost) or a host marked as local' }
  const port = url.port !== '' ? Number(url.port) : url.protocol === 'https:' ? 443 : 80
  const path = url.pathname.replace(/\/+$/, '')
  return { ok: true, value: { url: `${url.protocol}//${url.host}${path}`, protocol: url.protocol, host, port, path, local } }
}

function canonical(config: AuditorConfig): string {
  return JSON.stringify({
    format: config.format,
    provider: config.provider,
    base_url: config.base_url,
    model: config.model,
    context_tokens: config.context_tokens,
    timeout_s: config.timeout_s,
    daily_limit: config.daily_limit,
    local_hosts: [...config.local_hosts],
    output: config.output,
    temperature: config.temperature,
  })
}

export function keyFingerprint(key: string | null): string | null {
  return key === null ? null : createHash('sha256').update(key).digest('hex')
}

export function auditorApprovalHash(config: AuditorConfig, key: string | null): string {
  return createHash('sha256').update(`${canonical(config)}\n${keyFingerprint(key) ?? 'no key'}`).digest('hex')
}

export function checkAuditorConfig(raw: unknown): { ok: true; config: AuditorConfig; target: BaseUrl } | { ok: false; reason: string } {
  const parsed = ConfigSchema.safeParse(raw)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    return { ok: false, reason: `field ${issue?.path.join('.') || '(root)'}: ${issue?.message ?? 'invalid'}` }
  }
  const config = parsed.data
  const target = parseBaseUrl(config.base_url, config.local_hosts)
  if (!target.ok) return { ok: false, reason: `field base_url: ${target.reason}` }
  if (target.value.url !== config.base_url) return { ok: false, reason: 'field base_url: not in its normal form' }
  if (config.provider === 'anthropic' && (config.output !== null || config.temperature !== null)) {
    return { ok: false, reason: 'the anthropic provider takes no output mode and no temperature' }
  }
  if (config.provider === 'openai-compatible' && config.output === null) return { ok: false, reason: 'field output: the openai-compatible provider needs an output mode' }
  return { ok: true, config, target: target.value }
}

export function readAuditorConfig(home: string = auditorHome()): ConfigRead {
  const path = join(auditorDir(home), 'config.json')
  const read = readRegular(path, MAX_CONFIG_BYTES)
  if (read.kind === 'absent') return { kind: 'absent', path }
  if (read.kind === 'unreadable') return { kind: 'invalid', path, reason: `unreadable (${read.reason})` }
  if (read.kind === 'too_large') return { kind: 'invalid', path, reason: 'larger than 64 KB' }
  let raw: unknown
  try {
    raw = JSON.parse(read.text.replace(/^\uFEFF/, ''))
  } catch {
    return { kind: 'invalid', path, reason: 'not JSON' }
  }
  const checked = checkAuditorConfig(raw)
  if (!checked.ok) return { kind: 'invalid', path, reason: checked.reason }
  return { kind: 'config', path, config: checked.config, target: checked.target }
}

export function readAuditorKey(home: string = auditorHome()): AuditorKeyRead {
  const path = join(auditorDir(home), 'key')
  const read = readRegular(path, MAX_KEY_BYTES)
  if (read.kind === 'absent') return { kind: 'absent', path }
  if (read.kind === 'unreadable') return { kind: 'unreadable', path, reason: read.reason }
  if (read.kind === 'too_large') return { kind: 'invalid', path }
  const key = read.text.replace(/^\uFEFF/, '').trim()
  return AUDITOR_KEY_SHAPE.test(key) ? { kind: 'key', key, path } : { kind: 'invalid', path }
}

export function writeAuditorConfig(config: AuditorConfig, key: string | null, home: string = auditorHome()): string {
  const checked = checkAuditorConfig(config)
  if (!checked.ok) throw new Error(checked.reason)
  if (key !== null && !AUDITOR_KEY_SHAPE.test(key)) throw new Error('the key does not have the shape of an API key')
  const dir = ensureKeyFolder('auditor', home)
  const cleared = underApprovalsLock(dir, () => {
    for (const name of ['key', 'approved.json', 'removed.json']) rmSync(join(dir, name), { force: true })
  })
  if (!cleared) throw new Error('another RSCT process is updating the approvals, so nothing was saved')
  const path = writePrivateFile(dir, 'config.json', `${canonical(checked.config)}\n`)
  if (key !== null) {
    try {
      writePrivateFile(dir, 'key', `${key}\n`)
    } catch (err) {
      throw new Error(`the configuration was saved without its key, which could not be written (${errorCode(err)})`)
    }
  }
  return path
}

function underApprovalsLock(dir: string, work: () => void): boolean {
  return underLock(join(dir, 'approved.json.lock'), work)
}

function underLock(lock: string, work: () => void): boolean {
  if (!takeLock(lock)) return false
  try {
    work()
  } finally {
    rmSync(lock, { force: true })
  }
  return true
}

function removeFiles(dir: string, names: readonly string[], locked: { name: string; lock: string; busy: string }): FileRemoval {
  const removed: string[] = []
  const kept: Array<{ path: string; reason: string }> = []
  for (const name of names) {
    const path = join(dir, name)
    try {
      if (lstatSync(path).isDirectory()) {
        kept.push({ path, reason: 'it is a folder, not a file' })
        continue
      }
      const remove = (): void => rmSync(path, { force: true })
      if (name !== locked.name) remove()
      else if (!underLock(join(dir, locked.lock), remove)) {
        kept.push({ path, reason: locked.busy })
        continue
      }
      removed.push(path)
    } catch (err) {
      if (errorCode(err) !== 'ENOENT') kept.push({ path, reason: errorCode(err) })
    }
  }
  return { removed, kept }
}

export type RemovalMark = 'written' | 'none' | { failed: string }

export function removeAuditorConfig(home: string = auditorHome(), now: Date = new Date()): FileRemoval & { mark: RemovalMark } {
  const dir = auditorDir(home)
  const { removed, kept } = removeFiles(dir, ['config.json', 'key', 'approved.json'], { name: 'approved.json', lock: 'approved.json.lock', busy: 'another RSCT process is updating the approvals' })
  if (removed.length === 0) return { removed, kept, mark: 'none' }
  try {
    writePrivateFile(dir, 'removed.json', `${JSON.stringify({ format: 1, at: now.toISOString() })}\n`)
    return { removed, kept, mark: 'written' }
  } catch (err) {
    return { removed, kept, mark: { failed: errorCode(err) } }
  }
}

function subagentCanonical(tokens: number): string {
  return JSON.stringify({ format: 1, context_tokens: tokens })
}

export function subagentApprovalHash(canonicalText: string): string {
  return createHash('sha256').update(`rsct-auditor-subagent/v1\n${canonicalText}`).digest('hex')
}

function notPlainFile(path: string): string | null {
  try {
    const info = lstatSync(path)
    if (info.isFile()) return null
    return info.isSymbolicLink() ? 'it is a link' : 'it is not a regular file'
  } catch (err) {
    return errorCode(err) === 'ENOENT' ? null : errorCode(err)
  }
}

export function readSubagentContext(home: string = auditorHome()): SubagentContextRead {
  const path = join(auditorDir(home), SUBAGENT_FILE)
  const read = readRegular(path, MAX_SUBAGENT_BYTES)
  if (read.kind === 'absent') return { kind: 'absent', path }
  if (read.kind === 'unreadable') return { kind: 'bad', path, reason: `unreadable (${read.reason})` }
  if (read.kind === 'too_large') return { kind: 'bad', path, reason: 'larger than 4 KB' }
  let raw: unknown
  try {
    raw = JSON.parse(read.text.replace(/^\uFEFF/, ''))
  } catch {
    return { kind: 'bad', path, reason: 'not JSON' }
  }
  const parsed = SubagentSchema.safeParse(raw)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    return { kind: 'bad', path, reason: `field ${issue?.path.join('.') || '(root)'}: ${issue?.message ?? 'invalid'}` }
  }
  const tokens = parsed.data.context_tokens
  return { kind: 'present', path, tokens, canonical: subagentCanonical(tokens) }
}

export function writeSubagentContext(tokens: number, home: string = auditorHome()): string {
  if (!Number.isInteger(tokens) || tokens < SUBAGENT_MIN_CONTEXT || tokens > SUBAGENT_MAX_CONTEXT) {
    throw new Error(`the context window must be a whole number of tokens from ${SUBAGENT_MIN_CONTEXT} to ${SUBAGENT_MAX_CONTEXT}`)
  }
  const dir = ensureKeyFolder('auditor', home)
  const path = join(dir, SUBAGENT_FILE)
  const done = underLock(join(dir, SUBAGENT_LOCK), () => {
    const odd = notPlainFile(path)
    if (odd !== null) throw new Error(`${path} was left as it is (${odd}), so nothing was saved`)
    rmSync(join(dir, SUBAGENT_APPROVAL_FILE), { force: true })
    writePrivateFile(dir, SUBAGENT_FILE, `${subagentCanonical(tokens)}\n`)
  })
  if (!done) throw new Error(`${SUBAGENT_BUSY}, so nothing was saved`)
  return path
}

export function isSubagentContextApproved(canonicalText: string, home: string = auditorHome()): boolean {
  const read = readJsonObject(join(auditorDir(home), SUBAGENT_APPROVAL_FILE))
  return read.kind === 'object' && read.value.format === 1 && read.value.hash === subagentApprovalHash(canonicalText)
}

export function recordSubagentApproval(canonicalText: string, home: string = auditorHome(), now: Date = new Date()): { ok: true } | { ok: false; reason: string } {
  let dir: string
  try {
    dir = ensureKeyFolder('auditor', home)
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) }
  }
  const lock = join(dir, SUBAGENT_LOCK)
  if (!takeLock(lock)) return { ok: false, reason: SUBAGENT_BUSY }
  try {
    const current = readSubagentContext(home)
    if (current.kind !== 'present' || current.canonical !== canonicalText) return { ok: false, reason: 'the subagent context window on disk is no longer the one shown' }
    const path = join(dir, SUBAGENT_APPROVAL_FILE)
    const odd = notPlainFile(path)
    if (odd !== null) return { ok: false, reason: `${path} was left as it is (${odd})` }
    writePrivateFile(dir, SUBAGENT_APPROVAL_FILE, `${JSON.stringify({ format: 1, hash: subagentApprovalHash(canonicalText), at: now.toISOString() })}\n`)
    return { ok: true }
  } catch (err) {
    return { ok: false, reason: errorCode(err) }
  } finally {
    rmSync(lock, { force: true })
  }
}

export function removeSubagentContext(home: string = auditorHome()): FileRemoval {
  return removeFiles(auditorDir(home), [SUBAGENT_FILE, SUBAGENT_APPROVAL_FILE], { name: SUBAGENT_APPROVAL_FILE, lock: SUBAGENT_LOCK, busy: SUBAGENT_BUSY })
}

export function readAuditorRemoval(home: string = auditorHome()): { at: string } | null {
  const read = readJsonObject(join(auditorDir(home), 'removed.json'))
  if (read.kind === 'absent') return null
  if (read.kind === 'object' && read.value.format === 1 && typeof read.value.at === 'string') return { at: read.value.at }
  return { at: 'unknown' }
}

export type JsonRead = { kind: 'absent' } | { kind: 'object'; value: Record<string, unknown> } | { kind: 'corrupt' } | { kind: 'unreadable'; reason: string }

export function readJsonObject(path: string, max: number = MAX_SMALL_BYTES): JsonRead {
  const read = readRegular(path, max)
  if (read.kind === 'absent') return { kind: 'absent' }
  if (read.kind === 'unreadable') return { kind: 'unreadable', reason: read.reason }
  if (read.kind === 'too_large') return { kind: 'corrupt' }
  try {
    const v = JSON.parse(read.text) as unknown
    return v !== null && typeof v === 'object' && !Array.isArray(v) ? { kind: 'object', value: v as Record<string, unknown> } : { kind: 'corrupt' }
  } catch {
    return { kind: 'corrupt' }
  }
}

function approvedHashes(value: Record<string, unknown>): Array<{ hash: string; at: string }> | null {
  if (value.format !== 1 || !Array.isArray(value.approved)) return null
  const out: Array<{ hash: string; at: string }> = []
  for (const entry of value.approved as unknown[]) {
    if (entry === null || typeof entry !== 'object') return null
    const e = entry as Record<string, unknown>
    if (typeof e.hash !== 'string' || !/^[0-9a-f]{64}$/.test(e.hash) || typeof e.at !== 'string') return null
    out.push({ hash: e.hash, at: e.at })
  }
  return out
}

export function isAuditorConfigApproved(hash: string, home: string = auditorHome()): boolean {
  const read = readJsonObject(join(auditorDir(home), 'approved.json'))
  if (read.kind !== 'object') return false
  return approvedHashes(read.value)?.some((e) => e.hash === hash) ?? false
}

export function recordAuditorApproval(hash: string, home: string = auditorHome(), now: Date = new Date()): { ok: true } | { ok: false; reason: string } {
  if (!/^[0-9a-f]{64}$/.test(hash)) return { ok: false, reason: 'not a configuration hash' }
  let dir: string
  try {
    dir = ensureKeyFolder('auditor', home)
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) }
  }
  const path = join(dir, 'approved.json')
  const lock = `${path}.lock`
  if (!takeLock(lock)) return { ok: false, reason: 'another RSCT process is updating the approvals' }
  try {
    const read = readJsonObject(path)
    if (read.kind === 'unreadable') return { ok: false, reason: `the approvals at ${path} could not be read (${read.reason})` }
    const current = read.kind === 'object' ? approvedHashes(read.value) : read.kind === 'absent' ? [] : null
    if (current === null) moveAside(path)
    const list = [...(current ?? []).filter((e) => e.hash !== hash), { hash, at: now.toISOString() }].slice(-MAX_APPROVALS)
    writePrivateFile(dir, 'approved.json', `${JSON.stringify({ format: 1, approved: list })}\n`)
    return { ok: true }
  } catch (err) {
    return { ok: false, reason: errorCode(err) }
  } finally {
    rmSync(lock, { force: true })
  }
}

export function ensureMachineSecret(home: string = auditorHome(), now: Date = new Date()): SecretResult {
  let dir: string
  try {
    dir = ensureKeyFolder('auditor', home)
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) }
  }
  const path = join(dir, 'secret')
  const lock = `${path}.lock`
  if (!takeLock(lock)) return { ok: false, reason: 'another RSCT process is creating the machine secret' }
  try {
    const read = readJsonObject(path)
    if (read.kind === 'unreadable') return { ok: false, reason: `the machine secret at ${path} could not be read (${read.reason})` }
    if (read.kind === 'object') {
      const found = parseMachineSecret(read.value)
      if (found !== null) return { ok: true, ...found, created: false, replaced: null }
    }
    const replaced = read.kind === 'absent' ? null : (moveAside(path) ?? path)
    const id = randomBytes(8).toString('hex')
    const secret = randomBytes(32)
    writePrivateFile(dir, 'secret', `${JSON.stringify({ format: 1, id, secret: secret.toString('hex'), created_at: now.toISOString() })}\n`)
    return { ok: true, id, secret, created: true, replaced }
  } catch (err) {
    return { ok: false, reason: errorCode(err) }
  } finally {
    rmSync(lock, { force: true })
  }
}

function dayStamp(now: Date): { file: string; day: string } {
  const y = String(now.getFullYear())
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return { file: `usage-${y}${m}${d}.json`, day: `${y}-${m}-${d}` }
}

function usageCalls(value: Record<string, unknown>, day: string): number | null {
  if (value.format !== 1 || value.day !== day || !Number.isInteger(value.calls) || (value.calls as number) < 0) return null
  return value.calls as number
}

export function readDailyUsage(home: string = auditorHome(), now: Date = new Date()): number | null {
  const { file, day } = dayStamp(now)
  const read = readJsonObject(join(auditorDir(home), file))
  if (read.kind === 'absent') return 0
  return read.kind === 'object' ? usageCalls(read.value, day) : null
}

export function takeDailyCall(limit: number, home: string = auditorHome(), now: Date = new Date()): QuotaResult {
  let dir: string
  try {
    dir = ensureKeyFolder('auditor', home)
  } catch (err) {
    return { ok: false, failure: 'quota_store', reason: err instanceof Error ? err.message : String(err) }
  }
  const { file, day } = dayStamp(now)
  const lock = join(dir, 'usage.lock')
  if (!takeLock(lock)) return { ok: false, failure: 'quota_store', reason: 'another RSCT process is counting calls' }
  try {
    const path = join(dir, file)
    const read = readJsonObject(path)
    if (read.kind === 'unreadable') return { ok: false, failure: 'quota_store', reason: `the call count for today at ${path} could not be read (${read.reason})` }
    const used = read.kind === 'object' ? usageCalls(read.value, day) : read.kind === 'absent' ? 0 : null
    if (used === null) {
      moveAside(path)
      return { ok: false, failure: 'quota_store', reason: 'the call count for today could not be read and was moved aside' }
    }
    if (used >= limit) return { ok: false, failure: 'quota', used, limit }
    writePrivateFile(dir, file, `${JSON.stringify({ format: 1, day, calls: used + 1 })}\n`)
    const yesterday = dayStamp(new Date(now.getTime() - 24 * 60 * 60 * 1000)).file
    for (const name of readdirSync(dir)) {
      if (/^usage-\d{8}\.json$/.test(name) && name !== file && name !== yesterday) rmSync(join(dir, name), { force: true })
    }
    return { ok: true, used: used + 1, limit }
  } catch (err) {
    return { ok: false, failure: 'quota_store', reason: errorCode(err) }
  } finally {
    rmSync(lock, { force: true })
  }
}

export interface AuditorNotice {
  at: string
  spec_slug: string
  role: string
  artifact_hash: string
  cause: string
  model: string | null
  level: number
  kind?: 'fallback' | 'tampered'
  declared_by?: 'agent'
}

const MAX_NOTICES_PER_REPO = 30
const MAX_NOTICE_REPOS = 20

function isNotice(value: unknown): value is AuditorNotice {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const n = value as Record<string, unknown>
  return (
    typeof n.at === 'string' &&
    typeof n.spec_slug === 'string' &&
    typeof n.role === 'string' &&
    typeof n.artifact_hash === 'string' &&
    typeof n.cause === 'string' &&
    (n.model === null || typeof n.model === 'string') &&
    typeof n.level === 'number' &&
    (n.kind === undefined || n.kind === 'fallback' || n.kind === 'tampered') &&
    (n.declared_by === undefined || n.declared_by === 'agent')
  )
}

function noticeRepos(value: Record<string, unknown>): Record<string, AuditorNotice[]> {
  const repos = value.repos
  if (repos === null || typeof repos !== 'object' || Array.isArray(repos)) return {}
  const out: Record<string, AuditorNotice[]> = {}
  for (const [repo, list] of Object.entries(repos as Record<string, unknown>)) {
    if (/^[0-9a-f]{64}$/.test(repo) && Array.isArray(list)) out[repo] = list.filter(isNotice)
  }
  return out
}

export function readAuditorNotices(repo: string, home: string = auditorHome()): AuditorNotice[] {
  const read = readJsonObject(join(auditorDir(home), 'notices.json'))
  return read.kind === 'object' ? (noticeRepos(read.value)[repo] ?? []) : []
}

const REPOSITORY_UNKNOWN = 'the repository is not known while git cannot confirm it'

export function addAuditorNotice(repo: string | null, notice: AuditorNotice, home: string = auditorHome()): { ok: true } | { ok: false; reason: string } {
  if (repo === null) return { ok: false, reason: REPOSITORY_UNKNOWN }
  let dir: string
  try {
    dir = ensureKeyFolder('auditor', home)
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) }
  }
  const lock = join(dir, 'notices.lock')
  if (!takeLock(lock)) return { ok: false, reason: 'another RSCT process is writing the auditor notices' }
  try {
    const path = join(dir, 'notices.json')
    const read = readJsonObject(path)
    if (read.kind === 'unreadable') return { ok: false, reason: `the auditor notices at ${path} could not be read (${read.reason})` }
    if (read.kind === 'corrupt') moveAside(path)
    const repos = read.kind === 'object' ? noticeRepos(read.value) : {}
    repos[repo] = [...(repos[repo] ?? []), notice].slice(-MAX_NOTICES_PER_REPO)
    const kept = Object.entries(repos)
      .sort(([, a], [, b]) => (b.at(-1)?.at ?? '').localeCompare(a.at(-1)?.at ?? ''))
      .slice(0, MAX_NOTICE_REPOS)
    writePrivateFile(dir, 'notices.json', `${JSON.stringify({ format: 1, repos: Object.fromEntries(kept) })}\n`)
    return { ok: true }
  } catch (err) {
    return { ok: false, reason: errorCode(err) }
  } finally {
    rmSync(lock, { force: true })
  }
}

export function noticeKey(n: AuditorNotice): string {
  return [n.at, n.kind ?? 'fallback', n.spec_slug, n.role, n.artifact_hash, n.cause].join('\0')
}

export function clearAuditorNotices(repo: string | null, shown: readonly AuditorNotice[], home: string = auditorHome()): { ok: true } | { ok: false; reason: string } {
  if (repo === null) return { ok: false, reason: REPOSITORY_UNKNOWN }
  if (shown.length === 0) return { ok: true }
  const dir = auditorDir(home)
  const lock = join(dir, 'notices.lock')
  if (!takeLock(lock)) return { ok: false, reason: 'another RSCT process is writing the auditor notices' }
  try {
    const read = readJsonObject(join(dir, 'notices.json'))
    if (read.kind !== 'object') return { ok: true }
    const repos = noticeRepos(read.value)
    const gone = new Set(shown.map(noticeKey))
    const left = (repos[repo] ?? []).filter((n) => !gone.has(noticeKey(n)))
    if (left.length > 0) repos[repo] = left
    else delete repos[repo]
    writePrivateFile(dir, 'notices.json', `${JSON.stringify({ format: 1, repos })}\n`)
    return { ok: true }
  } catch (err) {
    return { ok: false, reason: errorCode(err) }
  } finally {
    rmSync(lock, { force: true })
  }
}

export interface AnchoredRejection {
  role: string
  artifact_hash: string
  sig: string
  [field: string]: unknown
}

const MAX_REJECTIONS_PER_REPO = 50
const MAX_REJECTION_REPOS = 20
const MAX_REJECTIONS_BYTES = 4 * 1024 * 1024

function isRejection(value: unknown): value is AnchoredRejection {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const r = value as Record<string, unknown>
  return r.type === 'verdict' && r.decision === 'reject' && typeof r.role === 'string' && typeof r.artifact_hash === 'string' && typeof r.sig === 'string' && /^[0-9a-f]{64}$/.test(r.sig)
}

function rejectionRepos(value: Record<string, unknown>): Record<string, AnchoredRejection[]> {
  const repos = value.repos
  if (value.format !== 1 || repos === null || typeof repos !== 'object' || Array.isArray(repos)) return {}
  const out: Record<string, AnchoredRejection[]> = {}
  for (const [repo, list] of Object.entries(repos as Record<string, unknown>)) {
    if (/^[0-9a-f]{64}$/.test(repo) && Array.isArray(list)) out[repo] = list.filter(isRejection)
  }
  return out
}

export function readAnchoredRejections(repo: string, home: string = auditorHome()): AnchoredRejection[] {
  const read = readJsonObject(join(auditorDir(home), 'rejections.json'), MAX_REJECTIONS_BYTES)
  return read.kind === 'object' ? (rejectionRepos(read.value)[repo] ?? []) : []
}

export function anchorRejection(repo: string | null, record: Record<string, unknown>, home: string = auditorHome()): { ok: true } | { ok: false; reason: string } {
  if (repo === null) return { ok: false, reason: REPOSITORY_UNKNOWN }
  if (!isRejection(record)) return { ok: false, reason: 'not a rejection' }
  let dir: string
  try {
    dir = ensureKeyFolder('auditor', home)
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) }
  }
  const lock = join(dir, 'rejections.lock')
  if (!takeLock(lock)) return { ok: false, reason: 'another RSCT process is writing the auditor rejections' }
  try {
    const path = join(dir, 'rejections.json')
    const read = readJsonObject(path, MAX_REJECTIONS_BYTES)
    if (read.kind === 'unreadable') return { ok: false, reason: `the auditor rejections at ${path} could not be read (${read.reason})` }
    if (read.kind === 'corrupt') moveAside(path)
    const repos = read.kind === 'object' ? rejectionRepos(read.value) : {}
    repos[repo] = [...(repos[repo] ?? []).filter((r) => r.sig !== record.sig), record].slice(-MAX_REJECTIONS_PER_REPO)
    let kept = Object.entries(repos)
      .sort(([, a], [, b]) => String(b.at(-1)?.at ?? '').localeCompare(String(a.at(-1)?.at ?? '')))
      .slice(0, MAX_REJECTION_REPOS)
    let text = `${JSON.stringify({ format: 1, repos: Object.fromEntries(kept) })}\n`
    while (Buffer.byteLength(text, 'utf8') > MAX_REJECTIONS_BYTES && kept.some(([, list]) => list.length > 1)) {
      kept = kept.map(([r, list]) => [r, list.length > 1 ? list.slice(1) : list] as [string, AnchoredRejection[]])
      text = `${JSON.stringify({ format: 1, repos: Object.fromEntries(kept) })}\n`
    }
    writePrivateFile(dir, 'rejections.json', text)
    return { ok: true }
  } catch (err) {
    return { ok: false, reason: errorCode(err) }
  } finally {
    rmSync(lock, { force: true })
  }
}

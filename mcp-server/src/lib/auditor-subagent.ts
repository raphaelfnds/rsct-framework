import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readFileSync, readSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { declaresAuditor, frontmatterText, SUBAGENT_NAME } from './auditor-frontmatter.js'
import { AUDITOR_DEFINITION_BODY, auditorDefinitionText, definitionBodySha256, EMBEDDED_DEFINITION_SHA256 } from './auditor-definition.js'
import { auditorStateDir, canonicalJson, ensureAuditorFolder, ensureAuditorStateDir, makeFolder, placeReason, type AuditorRecord, type MachineSecret } from './auditor-records.js'
import { errorCode, readRegular } from './notion-store.js'
import { canonicalPath, unconfirmedDetail, worktreeTopOf } from './repo-anchor.js'

export { AUDITOR_DEFINITION_BODY, auditorDefinitionText, declaresAuditor, definitionBodySha256, EMBEDDED_DEFINITION_SHA256, frontmatterText, SUBAGENT_NAME }
export const SUBAGENT_TTL_MS = 30 * 60 * 1000
export const SUBAGENT_START_MARGIN_MS = 10 * 60 * 1000
export const SUBAGENT_HANDOUT_MARGIN_MS = 15 * 60 * 1000

export function tooLateToStart(record: AuditorRecord, now: Date, margin: number = SUBAGENT_START_MARGIN_MS): boolean {
  const until = typeof record.until === 'string' ? Date.parse(record.until) : Number.NaN
  return !Number.isFinite(until) || until - now.getTime() < margin
}
export const CALLER_WINDOW_MS = 10 * 60 * 1000
export const CALLER_SKEW_MS = 60 * 1000
export const PAGE_CHARS = 40_000
export const PAGE_OVERHEAD_CHARS = 1_000
export const SUBAGENT_HEADROOM_TOKENS = 24_000
export const MIN_CLIENT_VERSION = '2.1.271'
export const AGENT_INPUT_KEYS: readonly string[] = ['prompt', 'description', 'subagent_type', 'run_in_background']
export const AGENT_DESCRIPTION = 'RSCT auditor'
export const PACKAGE_TOOL = 'mcp__rsct__rsct_auditor_package'
export const VERDICT_TOOL = 'mcp__rsct__rsct_auditor_verdict'
const CALLER_DOMAIN = 'rsct-auditor-caller/v1'
const CODE_SHAPE = /^[0-9a-f]{32}$/
const SHA_SHAPE = /^[0-9a-f]{64}$/
const DEFINITION_SCAN_LIMIT = 2_000
const DEFINITION_BYTES_LIMIT = 256 * 1024

export function normalizeAgentType(value: unknown): string | null {
  return typeof value === 'string' ? value.toLowerCase() : null
}

export function isAuditorType(value: unknown): boolean {
  return normalizeAgentType(value) === SUBAGENT_NAME
}

export function newCode(random: (bytes: number) => Buffer = randomBytes): string {
  return random(16).toString('hex')
}

export function isCodeShape(value: unknown): value is string {
  return typeof value === 'string' && CODE_SHAPE.test(value)
}

export function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

export interface PendingPackage {
  format: 1
  code: string
  role: string
  artifact_hash: string
  spec_slug: string | null
  pages: string[]
  rules: Array<{ name: string; text: string }>
  roadmap_item: string | null
  previous: Array<{ id: string; title: string }>
  verdict_body: Record<string, unknown>
  report: { task: string; plan_hash: string | null; range: string | null; masked: Array<{ source: string; lines: number[] }> }
  until: string
}

const PENDING_BYTES_LIMIT = 64 * 1024 * 1024
const WAITING_BYTES_LIMIT = 1024

export function pendingDir(projectRoot: string): string | null {
  const dir = auditorStateDir(projectRoot)
  return dir === null ? null : join(dir, 'pending')
}

export function pendingSha(pending: PendingPackage): string {
  return sha256(canonicalJson(pending))
}

export function packageSha(pages: readonly string[]): string {
  return sha256(pages.join('\u0000'))
}

export function markerHome(projectRoot: string): string {
  return join(projectRoot, '.rsct', 'auditor')
}

export function waitingDir(projectRoot: string): string {
  return join(markerHome(projectRoot), 'waiting')
}

function plainFolder(dir: string): void {
  makeFolder(dir)
  const info = lstatSync(dir)
  if (info.isSymbolicLink() || !info.isDirectory()) throw new Error(`${dir} is not a folder`)
}

export function writePending(projectRoot: string, pending: PendingPackage): { ok: true; sha: string } | { ok: false; reason: string } {
  const codeSha256 = sha256(pending.code)
  try {
    ensureAuditorFolder(markerHome(projectRoot))
    const waiting = waitingDir(projectRoot)
    plainFolder(waiting)
    writeFileSync(join(waiting, codeSha256), `${JSON.stringify({ until: pending.until })}\n`, { encoding: 'utf8', mode: 0o600 })
    const dir = join(ensureAuditorStateDir(projectRoot), 'pending')
    plainFolder(dir)
    writeFileSync(join(dir, `${codeSha256}.json`), `${canonicalJson(pending)}\n`, { encoding: 'utf8', mode: 0o600 })
    return { ok: true, sha: pendingSha(pending) }
  } catch (err) {
    removePending(projectRoot, codeSha256)
    return { ok: false, reason: err instanceof Error ? err.message : String(err) }
  }
}

export type WaitingState = boolean | 'unknown'

function untilOf(text: string): number | null {
  try {
    const value: unknown = JSON.parse(text)
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
    const until = (value as Record<string, unknown>).until
    const at = typeof until === 'string' ? Date.parse(until) : Number.NaN
    return Number.isFinite(at) ? at : null
  } catch {
    return null
  }
}

function waitingInTime(path: string, now: Date): WaitingState {
  const read = readRegular(path, WAITING_BYTES_LIMIT)
  if (read.kind === 'absent') return false
  const until = read.kind === 'text' ? untilOf(read.text) : null
  if (until !== null) return now.getTime() < until && until <= now.getTime() + SUBAGENT_TTL_MS + CALLER_SKEW_MS
  try {
    const written = lstatSync(path).mtimeMs
    return written >= now.getTime() - SUBAGENT_TTL_MS - CALLER_SKEW_MS && written <= now.getTime() + CALLER_SKEW_MS
  } catch (err) {
    return errorCode(err) === 'ENOENT' ? false : 'unknown'
  }
}

export function waitingNames(projectRoot: string, now: Date): string[] | null {
  const dir = waitingDir(projectRoot)
  try {
    const info = lstatSync(dir)
    if (!info.isDirectory()) return null
  } catch (err) {
    const code = errorCode(err)
    return code === 'ENOENT' || code === 'ENOTDIR' ? [] : null
  }
  let names: string[]
  try {
    names = readdirSync(dir).filter((name) => SHA_SHAPE.test(name))
  } catch {
    return null
  }
  const found: string[] = []
  for (const name of names) {
    const state = waitingInTime(join(dir, name), now)
    if (state === 'unknown') return null
    if (state) found.push(name)
  }
  return found
}

export type PendingRead = { state: 'absent' } | { state: 'unreadable'; reason: string } | { state: 'present'; pending: PendingPackage; sha: string }

function pendingShape(value: unknown): value is PendingPackage {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const p = value as Record<string, unknown>
  return (
    p.format === 1 &&
    isCodeShape(p.code) &&
    typeof p.role === 'string' &&
    typeof p.artifact_hash === 'string' &&
    (p.spec_slug === null || typeof p.spec_slug === 'string') &&
    Array.isArray(p.pages) &&
    p.pages.every((x) => typeof x === 'string') &&
    Array.isArray(p.rules) &&
    Array.isArray(p.previous) &&
    typeof p.verdict_body === 'object' &&
    p.verdict_body !== null &&
    typeof p.report === 'object' &&
    p.report !== null &&
    typeof p.until === 'string'
  )
}

export function readPending(projectRoot: string, codeSha256: string): PendingRead {
  if (!SHA_SHAPE.test(codeSha256)) return { state: 'absent' }
  const dir = pendingDir(projectRoot)
  if (dir === null) return { state: 'unreadable', reason: placeReason(projectRoot) }
  const path = join(dir, `${codeSha256}.json`)
  const read = readRegular(path, PENDING_BYTES_LIMIT)
  if (read.kind === 'absent') return { state: 'absent' }
  if (read.kind === 'too_large') return { state: 'unreadable', reason: 'larger than 64 MB' }
  if (read.kind === 'unreadable') return { state: 'unreadable', reason: read.reason }
  let parsed: unknown
  try {
    parsed = JSON.parse(read.text)
  } catch {
    return { state: 'unreadable', reason: 'not JSON' }
  }
  if (!pendingShape(parsed)) return { state: 'unreadable', reason: 'not a pending package' }
  return { state: 'present', pending: parsed, sha: pendingSha(parsed) }
}

function isPlainFolder(dir: string): boolean {
  try {
    return lstatSync(dir).isDirectory()
  } catch {
    return false
  }
}

function ownFolder(home: string, dir: string): boolean {
  return isPlainFolder(home) && isPlainFolder(dir)
}

function listed(home: string, dir: string): string[] {
  if (!ownFolder(home, dir)) return []
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}

export function sweepPending(projectRoot: string, records: readonly AuditorRecord[], now: Date): void {
  const home = auditorStateDir(projectRoot)
  const pending = pendingDir(projectRoot)
  if (home === null || pending === null) return
  for (const name of listed(home, pending)) {
    const m = /^([0-9a-f]{64})\.json$/.exec(name)
    if (m === null) continue
    const state = codeState(records, m[1]!, now).state
    if (state === 'closed' || state === 'expired') {
      removePending(projectRoot, m[1]!)
      continue
    }
    if (state !== 'none') continue
    const read = readPending(projectRoot, m[1]!)
    if (read.state === 'present' && !(Date.parse(read.pending.until) > now.getTime())) removePending(projectRoot, m[1]!)
    else if (read.state === 'unreadable' && !pendingWrittenWithin(projectRoot, m[1]!, now)) removePending(projectRoot, m[1]!)
  }
  for (const name of listed(markerHome(projectRoot), waitingDir(projectRoot))) {
    if (!SHA_SHAPE.test(name)) continue
    const state = codeState(records, name, now).state
    if (state === 'closed' || state === 'expired' || (state === 'none' && waitingInTime(join(waitingDir(projectRoot), name), now) === false)) removeWaiting(projectRoot, name)
  }
}

export function pendingWrittenWithin(projectRoot: string, codeSha256: string, now: Date): boolean {
  const dir = pendingDir(projectRoot)
  if (dir === null) return true
  try {
    return now.getTime() - lstatSync(join(dir, `${codeSha256}.json`)).mtimeMs <= SUBAGENT_TTL_MS
  } catch {
    return true
  }
}

export function closedText(ok: boolean): string {
  return ok ? 'so RSCT closed the code and recorded why' : 'and RSCT could not record the end of the code'
}

export function runCallWith(args: readonly string[]): string {
  if (args.length === 0) return 'rsct_auditor_run'
  return `rsct_auditor_run with ${args.length === 1 ? args[0]! : `${args.slice(0, -1).join(', ')} and ${args.at(-1)!}`}`
}

export function runCallFor(role: unknown, failed = false): string {
  return runCallWith([...(role === 'acceptance' ? ['role "acceptance"', 'the same source'] : []), ...(failed ? ['subagent_failed'] : [])])
}

function removeIn(home: string, dir: string, name: string): void {
  if (!ownFolder(home, dir)) return
  try {
    rmSync(join(dir, name), { force: true })
  } catch {
    return
  }
}

function removeWaiting(projectRoot: string, codeSha256: string): void {
  removeIn(markerHome(projectRoot), waitingDir(projectRoot), codeSha256)
}

export function removePending(projectRoot: string, codeSha256: string): void {
  if (!SHA_SHAPE.test(codeSha256)) return
  const home = auditorStateDir(projectRoot)
  const pending = pendingDir(projectRoot)
  if (home === null || pending === null) return
  removeIn(home, pending, `${codeSha256}.json`)
  removeWaiting(projectRoot, codeSha256)
}

export function pendingNames(projectRoot: string): string[] | null {
  const dir = pendingDir(projectRoot)
  if (dir === null) return null
  try {
    const info = lstatSync(dir)
    if (!info.isDirectory()) return null
    return readdirSync(dir).filter((name) => /^[0-9a-f]{64}\.json$/.test(name))
  } catch (err) {
    return errorCode(err) === 'ENOENT' ? [] : null
  }
}

function serializedLength(text: string): number {
  return JSON.stringify(text).length
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff
}

export function splitPages(text: string, limit: number = PAGE_CHARS - PAGE_OVERHEAD_CHARS): string[] {
  const pages: string[] = []
  let current = ''
  const push = (): void => {
    if (current.length > 0) pages.push(current)
    current = ''
  }
  for (const line of text.split(/(?<=\n)/)) {
    if (serializedLength(current + line) <= limit) {
      current += line
      continue
    }
    push()
    let rest = line
    while (serializedLength(rest) > limit) {
      let cut = Math.min(rest.length, limit)
      while (cut > 1 && serializedLength(rest.slice(0, cut)) > limit) cut = Math.floor(cut * 0.9)
      if (cut > 1 && cut < rest.length && isHighSurrogate(rest.charCodeAt(cut - 1))) cut -= 1
      pages.push(rest.slice(0, cut))
      rest = rest.slice(cut)
    }
    current = rest
  }
  push()
  return pages.length === 0 ? [''] : pages
}

export type CodeState =
  | { state: 'none' }
  | { state: 'open'; index: number; record: AuditorRecord }
  | { state: 'expired'; index: number; record: AuditorRecord }
  | { state: 'closed'; index: number; record: AuditorRecord; by: 'verdict' | 'fallback' | 'tampered' }

export function codeState(records: readonly AuditorRecord[], codeSha256: string, now: Date): CodeState {
  let index = -1
  for (let i = records.length - 1; i >= 0; i -= 1) {
    const r = records[i]!
    if (r.type === 'subagent_pending' && r.code_sha256 === codeSha256) {
      index = i
      break
    }
  }
  if (index < 0) return { state: 'none' }
  const record = records[index]!
  for (let i = index + 1; i < records.length; i += 1) {
    const r = records[i]!
    const same = r.role === record.role && r.artifact_hash === record.artifact_hash && r.spec_slug === record.spec_slug
    if (r.type === 'verdict' && (r.code_sha256 === codeSha256 || same)) return { state: 'closed', index, record, by: 'verdict' }
    if (r.type === 'fallback' && (r.code_sha256 === codeSha256 || (same && r.from_level !== 1 && r.code_sha256 === undefined))) return { state: 'closed', index, record, by: 'fallback' }
    if (r.type === 'tampered' && r.what === 'pending' && r.code_sha256 === codeSha256) return { state: 'closed', index, record, by: 'tampered' }
  }
  const until = typeof record.until === 'string' ? Date.parse(record.until) : Number.NaN
  if (!Number.isFinite(until) || until <= now.getTime()) return { state: 'expired', index, record }
  return { state: 'open', index, record }
}

export function openCodes(records: readonly AuditorRecord[], now: Date): Array<{ codeSha256: string; index: number; record: AuditorRecord }> {
  const seen = new Set<string>()
  const out: Array<{ codeSha256: string; index: number; record: AuditorRecord }> = []
  for (let i = records.length - 1; i >= 0; i -= 1) {
    const r = records[i]!
    if (r.type !== 'subagent_pending' || typeof r.code_sha256 !== 'string' || seen.has(r.code_sha256)) continue
    seen.add(r.code_sha256)
    const state = codeState(records, r.code_sha256, now)
    if (state.state === 'open') out.push({ codeSha256: r.code_sha256, index: state.index, record: state.record })
  }
  return out
}

function after(records: readonly AuditorRecord[], index: number, match: (r: AuditorRecord) => boolean): AuditorRecord | undefined {
  for (let i = records.length - 1; i > index; i -= 1) if (match(records[i]!)) return records[i]!
  return undefined
}

export function startedRecord(records: readonly AuditorRecord[], index: number, codeSha256: string): AuditorRecord | undefined {
  return after(records, index, (r) => r.type === 'subagent_started' && r.code_sha256 === codeSha256)
}

export function boundRecord(records: readonly AuditorRecord[], index: number, codeSha256: string): AuditorRecord | undefined {
  return after(records, index, (r) => r.type === 'subagent_bound' && r.code_sha256 === codeSha256)
}

export function startedTwice(records: readonly AuditorRecord[], index: number, codeSha256: string): boolean {
  let started = 0
  let bound = 0
  for (let i = index + 1; i < records.length; i += 1) {
    const r = records[i]!
    if (r.code_sha256 !== codeSha256) continue
    if (r.type === 'subagent_started') started += 1
    else if (r.type === 'subagent_bound') bound += 1
  }
  return started > 1 || bound > 1
}

export function pagesServed(records: readonly AuditorRecord[], index: number, codeSha256: string, agentId: string): Set<number> {
  const served = new Set<number>()
  for (let i = index + 1; i < records.length; i += 1) {
    const r = records[i]!
    if (r.type === 'subagent_page' && r.code_sha256 === codeSha256 && r.agent_id === agentId && typeof r.page === 'number') served.add(r.page)
  }
  return served
}

export function callerUsed(records: readonly AuditorRecord[], sig: string): boolean {
  return records.some((r) => (r.type === 'subagent_page' || r.type === 'subagent_invalid' || r.type === 'verdict') && r.caller_sig === sig)
}

export interface CallerFields {
  agent_id: string
  agent_type: string
  code_sha256: string
  tool_name: string
  subject: string
  project: string
  ts: string
}

export interface Caller extends CallerFields {
  sig: string
}

export function callerSubject(toolName: string, input: Record<string, unknown>): string {
  return toolName === VERDICT_TOOL ? sha256(canonicalJson(input.verdict ?? null)) : String(input.page ?? '')
}

export function signCaller(secret: MachineSecret, fields: CallerFields): Caller {
  return { ...fields, sig: createHmac('sha256', secret.secret).update(`${CALLER_DOMAIN}\n${canonicalJson(fields)}`, 'utf8').digest('hex') }
}

function callerShape(value: unknown): value is Caller {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const c = value as Record<string, unknown>
  const keys = Object.keys(c).sort().join(',')
  return (
    keys === 'agent_id,agent_type,code_sha256,project,sig,subject,tool_name,ts' &&
    ['agent_id', 'agent_type', 'code_sha256', 'project', 'subject', 'tool_name', 'ts'].every((k) => typeof c[k] === 'string') &&
    typeof c.sig === 'string' &&
    SHA_SHAPE.test(c.sig)
  )
}

export function verifyCaller(
  secret: MachineSecret,
  value: unknown,
  expected: { tool_name: string; code_sha256: string; subject: string; project: string },
  now: Date,
): { ok: true; caller: Caller } | { ok: false; reason: string } {
  if (!callerShape(value)) return { ok: false, reason: 'no valid caller: only the RSCT hook fills it, inside the rsct-auditor subagent' }
  const { sig, ...fields } = value
  const want = signCaller(secret, fields).sig
  if (!timingSafeEqual(Buffer.from(want, 'hex'), Buffer.from(sig, 'hex'))) return { ok: false, reason: 'the caller signature is not valid' }
  if (!isAuditorType(fields.agent_type)) return { ok: false, reason: 'the caller is not the rsct-auditor subagent' }
  if (fields.tool_name !== expected.tool_name || fields.code_sha256 !== expected.code_sha256 || fields.subject !== expected.subject || fields.project !== expected.project) {
    return { ok: false, reason: 'the caller was signed for another call' }
  }
  const at = Date.parse(fields.ts)
  if (!Number.isFinite(at) || at > now.getTime() + CALLER_SKEW_MS || now.getTime() - at > CALLER_WINDOW_MS) return { ok: false, reason: 'the caller is out of its time window' }
  return { ok: true, caller: value }
}

type FoundFile = { path: string; target: string }

function markdownFiles(root: string, out: FoundFile[], budget: { left: number }): void {
  let entries: Array<{ name: string; dir: boolean; file: boolean; link: boolean }>
  try {
    entries = readdirSync(root, { withFileTypes: true }).map((e) => ({ name: e.name, dir: e.isDirectory(), file: e.isFile(), link: e.isSymbolicLink() }))
  } catch {
    return
  }
  for (const e of entries) {
    if (budget.left <= 0) return
    budget.left -= 1
    const path = join(root, e.name)
    let dir = e.dir
    let file = e.file
    let target = path
    if (e.link) {
      try {
        const info = statSync(path)
        dir = info.isDirectory()
        file = info.isFile()
        target = realpathSync(path)
      } catch {
        continue
      }
    }
    if (dir) markdownFiles(path, out, budget)
    else if (file && e.name.toLowerCase().endsWith('.md')) out.push({ path, target })
  }
}

function readHead(path: string, max: number): { kind: 'text'; text: string } | { kind: 'absent' } | { kind: 'unreadable'; reason: string } {
  let fd: number
  try {
    fd = openSync(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0))
  } catch (err) {
    return errorCode(err) === 'ENOENT' ? { kind: 'absent' } : { kind: 'unreadable', reason: errorCode(err) }
  }
  try {
    const opened = fstatSync(fd)
    if (!opened.isFile()) return { kind: 'unreadable', reason: 'not a regular file' }
    const buf = Buffer.alloc(Math.min(opened.size, max))
    let read = 0
    while (read < buf.length) {
      const n = readSync(fd, buf, read, buf.length - read, read)
      if (n === 0) break
      read += n
    }
    return { kind: 'text', text: buf.subarray(0, read).toString('utf8') }
  } catch (err) {
    return { kind: 'unreadable', reason: errorCode(err) }
  } finally {
    closeSync(fd)
  }
}

function agentFolders(projectRoot: string, top: string, home: string): string[] {
  const folders: string[] = []
  let dir = resolve(canonicalPath(projectRoot))
  for (;;) {
    folders.push(join(dir, '.claude', 'agents'))
    if (dir === top) break
    const rel = relative(top, dir)
    if (rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) break
    const parent = resolve(dir, '..')
    if (parent === dir) break
    dir = parent
  }
  folders.push(join(home, '.claude', 'agents'))
  return folders
}

export type DefinitionCheck = { ok: true; sha256: string } | { ok: false; detail: string }

export function checkAuditorDefinition(projectRoot: string, home: string): DefinitionCheck {
  const place = worktreeTopOf(projectRoot)
  if (place.state === 'unknown') return { ok: false, detail: `RSCT cannot tell which folders may hold another ${SUBAGENT_NAME} definition, because ${unconfirmedDetail(place)}` }
  const top = resolve(place.top)
  const official = join(projectRoot, '.claude', 'agents', `${SUBAGENT_NAME}.md`)
  const read = readRegular(official, DEFINITION_BYTES_LIMIT)
  if (read.kind === 'absent') return { ok: false, detail: `.claude/agents/${SUBAGENT_NAME}.md is missing: run /rsct-setup` }
  if (read.kind === 'too_large') return { ok: false, detail: `.claude/agents/${SUBAGENT_NAME}.md is too large` }
  if (read.kind === 'unreadable') return { ok: false, detail: read.reason === 'not a regular file' ? `.claude/agents/${SUBAGENT_NAME}.md is not a regular file` : `.claude/agents/${SUBAGENT_NAME}.md could not be read (${read.reason})` }
  const found = definitionBodySha256(read.text)
  if (found !== EMBEDDED_DEFINITION_SHA256) return { ok: false, detail: `.claude/agents/${SUBAGENT_NAME}.md is not the text this RSCT version ships: run /rsct-setup` }
  const budget = { left: DEFINITION_SCAN_LIMIT }
  const officialPath = resolve(join(canonicalPath(projectRoot), '.claude', 'agents', `${SUBAGENT_NAME}.md`))
  for (const folder of agentFolders(projectRoot, top, home)) {
    const files: FoundFile[] = []
    markdownFiles(folder, files, budget)
    for (const { path: file, target } of files) {
      if (resolve(file) === officialPath) continue
      const other = readHead(target, DEFINITION_BYTES_LIMIT)
      if (other.kind === 'absent') continue
      if (other.kind !== 'text') return { ok: false, detail: `${file} could not be checked for another ${SUBAGENT_NAME} definition (${other.reason})` }
      if (declaresAuditor(other.text)) return { ok: false, detail: `another definition that names ${SUBAGENT_NAME} in its front matter exists (${file}); Claude Code would load only one of them` }
    }
    if (budget.left <= 0) return { ok: false, detail: 'too many files under .claude/agents to check that no other rsct-auditor definition exists' }
  }
  return { ok: true, sha256: found }
}

export function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.-]/).slice(0, 3).map((x) => Number.parseInt(x, 10))
  const pb = b.split(/[.-]/).slice(0, 3).map((x) => Number.parseInt(x, 10))
  for (let i = 0; i < 3; i += 1) {
    const x = Number.isFinite(pa[i]) ? pa[i]! : 0
    const y = Number.isFinite(pb[i]) ? pb[i]! : 0
    if (x !== y) return x < y ? -1 : 1
  }
  return 0
}

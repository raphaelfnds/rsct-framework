import { existsSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { appendAuditEntry, auditFields } from './audit-log.js'
import { UNIVERSE_DEFAULT_REF, blobAt, contractUniverses, newestUniverseEntry, rootKey, shortPath } from './contract-facts.js'
import { specLabel } from './dialog-text.js'
import { defaultGitExecutor, type GitExecutor } from './git.js'
import { spawnGitSync } from './git-launch.js'
import { addressEntry, configuredPrograms, localPathRemote, maskCredentials, type ProgramEntry } from './git-programs.js'
import type { RsctAuditConfig, RsctConfig } from './project-root.js'
import { probeEnv } from './push-probe.js'
import { maskUrl, readFetchUrl, repoIdentity } from './push-target.js'
import { canonicalPath } from './repo-anchor.js'
import { isUniverseDir } from './universe.js'

export const UNIVERSE_SYNC_EVENT = 'universe.sync'
export const UNIVERSE_SYNC_TIMEOUT_MS = 20_000

const SAID = 200
const REMOTE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
const FETCH_CORE_KEYS = new Set(['sshcommand', 'gitproxy', 'alternaterefscommand'])
const QUIET_GIT_OPTIONS: readonly string[] = [
  '-c', `core.hooksPath=${process.execPath}`,
  '-c', 'gc.auto=0',
  '-c', 'maintenance.auto=false',
  '-c', 'submodule.recurse=false',
]
const REF_LOCKED = /cannot lock ref|unable to update local ref|some local refs could not be updated|\.lock'/i
const NO_REMOTE_HEAD = /couldn't find remote ref HEAD/i
const DENIED = /authentication failed|permission denied|access denied|could not read (username|password)|repository not found|not authorized|requested url returned error: 40[13]/i
const OFFLINE = /could not resolve|couldn't connect|failed to connect|connection (timed out|refused|reset)|network is unreachable|no route to host|operation timed out|temporary failure in name resolution/i

export type SyncFailure = 'programs_new' | 'remote_missing' | 'remote_unclear' | 'unreadable' | 'offline' | 'denied' | 'timeout' | 'failed'

export interface SyncRecord {
  path: string
  address: string | null
  approved: string[]
  projects: string[]
  last_good: string | null
  last_result: string
}

export type SyncChange = (now: SyncRecord | undefined) => SyncRecord | null

export interface UniverseView {
  path: string
  key: string
  top: string
  namedBy: string[]
  required: boolean
  nested: boolean
  absent: boolean
  branch: string | null
  remote: { name: string; url: string } | null
  blocked: { failure: SyncFailure; reason: string } | null
}

export interface UniverseSyncReport {
  path: string
  required: boolean
  status: 'synced' | 'not_synced' | 'not_needed'
  failure: SyncFailure | null
  reason: string | null
  address: string | null
  last_good: string | null
}

export interface FetchOutcome {
  ok: boolean
  timedOut: boolean
  stderr: string
}

export type UniverseFetcher = (top: string, args: readonly string[], hookNames: readonly string[]) => FetchOutcome

export interface SyncContext {
  projectRoot: string
  config: RsctConfig | null
  executor?: GitExecutor
  fetcher?: UniverseFetcher | undefined
  auditWriter?: typeof appendAuditEntry
  home?: string | undefined
  now?: Date
}

export function quietGitEnv(hookNames: readonly string[], base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...probeEnv(base), LC_ALL: 'C' }
  const given = Number.parseInt(base.GIT_CONFIG_COUNT ?? '0', 10)
  const start = Number.isInteger(given) && given > 0 ? given : 0
  hookNames.forEach((name, i) => {
    env[`GIT_CONFIG_KEY_${start + i}`] = `hook.${name}.enabled`
    env[`GIT_CONFIG_VALUE_${start + i}`] = 'false'
  })
  if (hookNames.length > 0) env.GIT_CONFIG_COUNT = String(start + hookNames.length)
  return env
}

export function runQuietGit(cwd: string, args: readonly string[], hookNames: readonly string[], timeoutMs: number): FetchOutcome & { stdout: string } {
  const options = {
    cwd,
    env: quietGitEnv(hookNames),
    encoding: 'utf8' as const,
    timeout: timeoutMs,
    windowsHide: true,
    detached: process.platform !== 'win32',
    stdio: ['ignore' as const, 'pipe' as const, 'pipe' as const],
    maxBuffer: 4 * 1024 * 1024,
  }
  const r = spawnGitSync([...QUIET_GIT_OPTIONS, ...args], options)
  const timedOut = (r.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT'
  return {
    ok: r.error === undefined && r.status === 0,
    timedOut,
    stdout: typeof r.stdout === 'string' ? r.stdout : '',
    stderr: typeof r.stderr === 'string' && r.stderr.length > 0 ? r.stderr : (r.error?.message ?? ''),
  }
}

const defaultUniverseFetcher: UniverseFetcher = (top, args, hookNames) => runQuietGit(top, args, hookNames, UNIVERSE_SYNC_TIMEOUT_MS)

function said(stderr: string, about: RegExp = /^(fatal|error):/i): string {
  const all = lines(stderr)
  return specLabel(maskCredentials(all.find((l) => about.test(l)) ?? all[0] ?? 'no answer'), SAID)
}

function asStrings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((x): x is string => typeof x === 'string') : []
}

export function readSyncRecords(projectRoot: string, auditConfig?: RsctAuditConfig): Map<string, SyncRecord> {
  const roots = newestUniverseEntry(projectRoot, (event) => event === UNIVERSE_SYNC_EVENT, auditConfig)?.roots
  const records = new Map<string, SyncRecord>()
  if (!roots || typeof roots !== 'object' || Array.isArray(roots)) return records
  for (const [key, value] of Object.entries(roots as Record<string, Record<string, unknown> | null>)) {
    if (typeof value?.path !== 'string') continue
    const text = (v: unknown): string | null => (typeof v === 'string' ? v : null)
    records.set(key, {
      path: value.path,
      address: text(value.address),
      approved: asStrings(value.approved),
      projects: asStrings(value.projects),
      last_good: text(value.last_good),
      last_result: text(value.last_result) ?? 'unknown',
    })
  }
  return records
}

export function saveSync(context: SyncContext, changes: ReadonlyMap<string, SyncChange>): { records: Map<string, SyncRecord>; error: string | null } {
  const records = readSyncRecords(context.projectRoot, context.config?.audit)
  let changed = false
  for (const [key, change] of changes) {
    const next = change(records.get(key))
    if (next === null) continue
    records.set(key, next)
    changed = true
  }
  if (!changed) return { records, error: null }
  const written = (context.auditWriter ?? appendAuditEntry)(context.projectRoot, { event: UNIVERSE_SYNC_EVENT, roots: Object.fromEntries(records) }, context.config?.audit)
  return { records, error: written.ok ? null : (auditFields(written).audit_error ?? written.reason) }
}

function projectFolders(projectRoot: string): string[] {
  const start = canonicalPath(projectRoot)
  const folders: string[] = []
  for (let dir = start; ; dir = dirname(dir)) {
    folders.push(dir)
    if (existsSync(join(dir, '.git'))) return folders
    if (dirname(dir) === dir) return [start]
  }
}

export function withProjects(record: SyncRecord | undefined, namedBy: readonly string[]): string[] {
  const named = namedBy.map(rootKey)
  return [...(record?.projects ?? []).filter((p) => existsSync(p) && !named.includes(rootKey(p))), ...namedBy]
}

export function withoutProject(record: SyncRecord, projectRoot: string): string[] {
  const mine = projectFolders(projectRoot).map(rootKey)
  return record.projects.filter((p) => !mine.includes(rootKey(p)))
}

function hasGitFolder(path: string): boolean {
  for (let dir = resolve(path); ; dir = dirname(dir)) {
    if (existsSync(join(dir, '.git'))) return true
    if (dirname(dir) === dir) return false
  }
}

function lines(text: string): string[] {
  return text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length > 0)
}

export function isInside(parent: string, child: string): boolean {
  const rel = relative(rootKey(parent), rootKey(child)).replace(/\\/g, '/')
  return rel === '' || (rel !== '..' && !rel.startsWith('../') && !/^([A-Za-z]:|\/)/.test(rel))
}

function repositoryKey(executor: GitExecutor, top: string): string | null {
  const r = executor(top, ['rev-parse', '--git-common-dir'])
  return r.ok ? rootKey(resolve(top, r.stdout.trim())) : null
}

export function viewUniverse(projectRoot: string, path: string, executor: GitExecutor): UniverseView {
  const view: UniverseView = { path, key: rootKey(path), top: path, namedBy: [], required: true, nested: false, absent: false, branch: null, remote: null, blocked: null }
  const top = executor(path, ['rev-parse', '--show-toplevel'])
  if (!top.ok) {
    if (hasGitFolder(path)) view.blocked = { failure: 'unreadable', reason: `git could not read it (${said(top.stderr || top.error || '')})` }
    return view
  }
  view.top = top.stdout.trim()
  const projectTop = executor(projectRoot, ['rev-parse', '--show-toplevel'])
  const own = projectTop.ok ? repositoryKey(executor, projectTop.stdout.trim()) : null
  if (own !== null && own === repositoryKey(executor, view.top)) return view
  view.nested = isInside(projectTop.ok ? projectTop.stdout.trim() : projectRoot, view.top) || (own !== null && own === repositoryKey(executor, dirname(view.top)))
  const listed = executor(path, ['remote'])
  if (!listed.ok) {
    view.blocked = { failure: 'unreadable', reason: `git could not list its remotes (${said(listed.stderr || listed.error || '')})` }
    return view
  }
  const names = lines(listed.stdout)
  if (names.length === 0) return view
  const head = executor(path, ['symbolic-ref', '-q', 'HEAD']).stdout.trim()
  view.branch = head.startsWith('refs/heads/') ? head.slice('refs/heads/'.length) : null
  const tracked = view.branch === null ? '' : executor(path, ['config', '--get', `branch.${view.branch}.remote`]).stdout.trim()
  const name = [tracked, 'origin', ...(names.length === 1 ? names : [])].find((n) => names.includes(n))
  if (name !== undefined && !REMOTE_NAME.test(name)) {
    view.blocked = { failure: 'remote_unclear', reason: `the name of its remote, ${specLabel(`"${name}"`)}, has characters RSCT does not hand to git; the developer renames it (git remote rename)` }
    return view
  }
  if (name === undefined) {
    view.blocked = { failure: 'remote_unclear', reason: 'it has several remotes, none named origin, and its current branch tracks none of them; the developer sets the upstream of that branch' }
    return view
  }
  const url = readFetchUrl(path, name, executor)
  if (url === null) view.blocked = { failure: 'unreadable', reason: `git could not say where its remote "${name}" points` }
  else view.remote = { name, url }
  return view
}

function movedOn(record: SyncRecord | undefined, views: readonly UniverseView[], projectRoot: string): boolean {
  const mine = projectFolders(projectRoot).map(rootKey)
  const from = (record?.projects ?? []).map(rootKey).filter((p) => mine.includes(p))
  return views.some((v) => v.remote !== null && v.namedBy.length > 0 && (from.length === 0 || v.namedBy.some((dir) => from.includes(rootKey(dir)))))
}

export function viewUniverses(context: SyncContext, records: ReadonlyMap<string, SyncRecord>): { multiRepo: boolean; views: UniverseView[]; declared: string[] } {
  const executor = context.executor ?? defaultGitExecutor
  const found = contractUniverses({
    projectRoot: context.projectRoot,
    config: context.config,
    executor,
    ...(context.home !== undefined && { home: context.home }),
  })
  const views = found.roots.map((path) => {
    const view = viewUniverse(context.projectRoot, path, executor)
    return { ...view, namedBy: found.namedBy.get(view.key) ?? [] }
  })
  const gone = (record: SyncRecord, now: string): UniverseView['blocked'] => ({ failure: 'remote_missing', reason: `it was approved for sync from ${record.address}, and ${now}` })
  for (const view of views) {
    const record = records.get(view.key)
    if (view.remote === null && view.blocked === null && record !== undefined && record.address !== null) view.blocked = gone(record, 'it has no remote now')
  }
  for (const view of views) view.required = view.namedBy.length > 0 || !movedOn(records.get(view.key), views, context.projectRoot)
  const absent: UniverseView[] = []
  for (const [key, record] of records) {
    if (record.address === null || withoutProject(record, context.projectRoot).length === record.projects.length) continue
    if (views.some((v) => v.key === key)) continue
    const there = isUniverseDir(record.path)
    const now = there ? 'no .rsct.json leads to it now' : 'its folder is gone or has no .universe.json now'
    absent.push({ path: record.path, key, top: record.path, namedBy: [], required: !there || !movedOn(record, views, context.projectRoot), nested: false, absent: true, branch: null, remote: null, blocked: gone(record, now) })
  }
  return { multiRepo: found.multiRepo, views: [...views, ...absent], declared: found.remotes }
}

export type ListedPrograms = { ok: true; entries: ProgramEntry[]; hookNames: string[] } | { ok: false; reason: string }

export function listPrograms(view: UniverseView, executor: GitExecutor, use: 'fetch' | 'update'): ListedPrograms {
  if (view.remote === null) return { ok: true, entries: [], hookNames: [] }
  const local = localPathRemote(view.remote.url, view.top) !== null
  const read = configuredPrograms(view.top, executor, view.key, (section, name) => {
    if (section === 'core') return FETCH_CORE_KEYS.has(name)
    if (section === 'credential') return true
    if (section === 'uploadpack') return local
    if (section === 'remote') return name !== 'receivepack'
    return use === 'update' && (section === 'filter' || section === 'gpg')
  })
  if (!read.ok) return read
  return { ok: true, entries: [addressEntry(view.remote.name, view.remote.url, view.key), ...read.entries], hookNames: read.hookNames }
}

function failureOf(outcome: FetchOutcome): { failure: SyncFailure; reason: string } {
  if (outcome.timedOut) return { failure: 'timeout', reason: `the fetch did not finish in ${UNIVERSE_SYNC_TIMEOUT_MS / 1000} s` }
  if (DENIED.test(outcome.stderr)) return { failure: 'denied', reason: `its remote refused access (${said(outcome.stderr, DENIED)})` }
  if (OFFLINE.test(outcome.stderr)) return { failure: 'offline', reason: `its remote could not be reached (${said(outcome.stderr, OFFLINE)})` }
  return { failure: 'failed', reason: `the fetch failed (${said(outcome.stderr)})` }
}

type FetchEnd = { failure: SyncFailure; reason: string } | { failure: null; reason: string | null }

export function fetchUniverse(view: UniverseView, hookNames: readonly string[], executor: GitExecutor, fetcher: UniverseFetcher = defaultUniverseFetcher): FetchEnd {
  const remote = view.remote!
  const heads = `+refs/heads/*:refs/remotes/${remote.name}/*`
  let prune = false
  let withHead = true
  for (;;) {
    const args = [
      '-c', 'core.askPass=', '-c', 'credential.interactive=never',
      'fetch', '--quiet', '--refmap=', '--no-tags', '--no-recurse-submodules', prune ? '--prune' : '--no-prune',
      '--', remote.name, heads, ...(withHead ? [`+HEAD:${UNIVERSE_DEFAULT_REF}`] : []),
    ]
    const outcome = fetcher(view.top, args, hookNames)
    if (outcome.ok) {
      if (!withHead) return { failure: null, reason: 'its remote has no default branch (its HEAD names a branch that is not there), so only the other branches were fetched' }
      if (executor(view.top, ['rev-parse', '--verify', '-q', `${UNIVERSE_DEFAULT_REF}^{commit}`]).ok) return { failure: null, reason: null }
      return { failure: 'failed', reason: 'the fetch left no copy of the default branch' }
    }
    if (!outcome.timedOut && withHead && NO_REMOTE_HEAD.test(outcome.stderr)) withHead = false
    else if (!outcome.timedOut && !prune && REF_LOCKED.test(outcome.stderr)) prune = true
    else return failureOf(outcome)
  }
}

export function syncUniverse(view: UniverseView, record: SyncRecord | undefined, context: SyncContext): { report: UniverseSyncReport; change: SyncChange | null } {
  const executor = context.executor ?? defaultGitExecutor
  const address = view.remote === null ? (record?.address ?? null) : maskUrl(view.remote.url)
  const base = { path: view.path, required: view.required, address, last_good: record?.last_good ?? null }
  const out = view.required ? ' — if the project left it for good, the developer deletes its folder or removes its remote, and confirms that in rsct_universe_sync' : ''
  const left = view.namedBy.length === 0 && !view.absent ? `; no .rsct.json leads to it now, and it is read for as long as its folder is there${out}` : ''
  const missed = (failure: SyncFailure, reason: string): { report: UniverseSyncReport; change: SyncChange | null } => ({
    report: { ...base, status: 'not_synced', failure, reason: reason + left },
    change: (now) => (now === undefined ? null : { ...now, ...(view.remote !== null && { projects: withProjects(now, view.namedBy) }), last_result: failure }),
  })
  if (view.blocked !== null) return missed(view.blocked.failure, view.blocked.reason)
  if (view.remote === null) return { report: { ...base, status: 'not_needed', failure: null, reason: null }, change: null }
  const programs = listPrograms(view, executor, 'fetch')
  if (!programs.ok) return missed('unreadable', programs.reason)
  const approved = new Set(record?.approved ?? [])
  if (record === undefined || programs.entries.some((e) => !approved.has(e.identity))) {
    return missed('programs_new', 'its address, or a program git would run to fetch it, is new or changed since the developer last approved them in rsct_universe_sync')
  }
  const end = fetchUniverse(view, programs.hookNames, executor, context.fetcher)
  if (end.failure !== null) return missed(end.failure, end.reason)
  const at = (context.now ?? new Date()).toISOString()
  return {
    report: { ...base, last_good: at, status: 'synced', failure: null, reason: end.reason },
    change: (now) => (now === undefined ? null : { ...now, projects: withProjects(now, view.namedBy), last_good: at, last_result: 'synced' }),
  }
}

export function pushedUniverse(projectRoot: string, config: RsctConfig | null, pushUrls: readonly string[], sent: string | null, executor: GitExecutor): string | null {
  const located = executor(projectRoot, ['rev-parse', '--show-toplevel'])
  if (located.ok) {
    const top = located.stdout.trim()
    if (isUniverseDir(top) || ['HEAD', ...(sent !== null ? [sent] : [])].some((rev) => blobAt(executor, top, rev, '.universe.json').state === 'present')) return top
  }
  for (const path of contractUniverses({ projectRoot, config, executor }).roots) {
    const { remote } = viewUniverse(projectRoot, path, executor)
    if (remote !== null && pushUrls.some((u) => repoIdentity(u) === repoIdentity(remote.url.trim()))) return path
  }
  return null
}

export function syncReminder(projectRoot: string, config: RsctConfig | null, path: string, executor: GitExecutor = defaultGitExecutor): string | null {
  const key = rootKey(path)
  const record = readSyncRecords(projectRoot, config?.audit).get(key)
  const view = viewUniverse(projectRoot, path, executor)
  if (view.remote === null && view.blocked === null && (record?.address ?? null) === null) return null
  return `Call rsct_universe_sync now: the universe at ${shortPath(path)} has a remote, and what is on this machine is from ${record?.last_good ? `the last good sync, ${record.last_good}` : 'before any sync by this project'}.`
}

export function syncLine(report: UniverseSyncReport): string {
  const where = report.last_good === null ? 'it was never synced from this project' : `last good sync ${report.last_good}`
  return `⚠ Universe ${shortPath(report.path)} was NOT synced: ${report.reason}; ${where}. The contract gate reads only what is already on this machine.${report.required ? '' : ' Push and merge do not wait for it.'}`
}

export function syncNote(report: UniverseSyncReport): string | null {
  return report.status === 'synced' && report.reason !== null ? `⚠ Universe ${shortPath(report.path)}: ${report.reason}.` : null
}

const WAY_OUT: Record<SyncFailure, string> = {
  programs_new: 'Call rsct_universe_sync with dev_approval: it shows the developer what is new or changed and asks for approval.',
  remote_missing: 'Call rsct_universe_sync with dev_approval: it asks the developer to confirm that.',
  remote_unclear: 'The developer fixes that in the universe folder.',
  unreadable: 'The developer runs git fetch in the universe folder to see what is wrong.',
  offline: 'Try again when its remote answers.',
  timeout: 'Try again when its remote answers.',
  denied: 'RSCT answers no password prompt: git needs a credential helper (for GitHub, gh auth setup-git) or a key in the ssh agent.',
  failed: 'The developer runs git fetch in the universe folder to see what is wrong.',
}

export function syncWayOut(reports: readonly UniverseSyncReport[]): string {
  return [...new Set(reports.flatMap((r) => (r.failure === null ? [] : [WAY_OUT[r.failure]])))].join(' ')
}

export interface GateSync {
  reports: UniverseSyncReport[]
  lines: string[]
  refusal: string | null
}

export function syncForGate(context: SyncContext, doing: string): GateSync {
  const records = readSyncRecords(context.projectRoot, context.config?.audit)
  const { multiRepo, views } = viewUniverses(context, records)
  if (!multiRepo) return { reports: [], lines: [], refusal: null }
  const reports: UniverseSyncReport[] = []
  const changes = new Map<string, SyncChange>()
  for (const view of views) {
    const { report, change } = syncUniverse(view, records.get(view.key), context)
    reports.push(report)
    if (change !== null) changes.set(view.key, change)
  }
  saveSync(context, changes)
  const missed = reports.filter((r) => r.status === 'not_synced' && r.required)
  return {
    reports,
    lines: reports.flatMap((r) => (r.status === 'not_synced' ? [syncLine(r)] : (syncNote(r) ?? []))),
    refusal:
      missed.length === 0
        ? null
        : `the universe has to be synced before ${doing}, so a contract the team already sent is not missed. ${missed.map(syncLine).join(' ')} ${syncWayOut(missed)} Without that, the developer does this by hand in their own terminal.`,
  }
}

import { AsyncLocalStorage } from 'node:async_hooks'
import { execFileSync, type ChildProcess } from 'node:child_process'
import { statSync } from 'node:fs'
import { basename, dirname, resolve } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { runGitBuffer, runGitText, spawnGit } from './git-launch.js'
import { canonicalPath, sameDirectory } from './canonical-path.js'
import { checkNotARepoAnswer, checkRepoAnswer, type DiscoveryCheck, type Probe } from './git-discovery.js'

export interface GitState {
  available: boolean
  branch: string | null
  head_sha: string | null
  is_clean: boolean | null
  failure: GitFailure | null
}

export const NO_GIT_STATE: GitState = { available: false, branch: null, head_sha: null, is_clean: null, failure: null }

export function readGitState(projectRoot: string): GitState {
  const layout = readRepositoryLayout(projectRoot)
  if (layout.state === 'unknown') return { ...NO_GIT_STATE, failure: { cause: layout.cause, said: layout.said, ...(layout.at !== undefined && { at: layout.at }) } }
  if (layout.state !== 'repo') return { ...NO_GIT_STATE }

  const symbolic = readHeadRef(projectRoot) ?? ''
  const branch = symbolic.startsWith(BRANCH_REF_PREFIX) ? symbolic.slice(BRANCH_REF_PREFIX.length) : null
  const head_sha = safeGit(projectRoot, ['rev-parse', '--short', 'HEAD'])
  const status = safeGit(projectRoot, ['status', '--porcelain'])

  return {
    available: true,
    branch,
    head_sha,
    is_clean: status !== null ? status.length === 0 : null,
    failure: null,
  }
}

const BRANCH_REF_PREFIX = 'refs/heads/'

export function branchRef(branch: string | null): string | null {
  return branch === null ? null : `${BRANCH_REF_PREFIX}${branch}`
}

export function readHeadRef(projectRoot: string): string | null {
  const ref = gitReadC(projectRoot, ['symbolic-ref', '-q', 'HEAD']).stdout.trim()
  return ref.length > 0 ? ref : null
}

const GATE_READ_CONFIG: readonly string[] = [
  '-c', 'diff.relative=false',
  '-c', 'diff.interHunkContext=0',
  '-c', 'diff.suppressBlankEmpty=false',
]

const CONTENT_DIFF_FLAGS: readonly string[] = [
  '--no-color',
  '-U0',
  '--text',
  '--no-ext-diff',
  '--no-textconv',
  '--src-prefix=a/',
  '--dst-prefix=b/',
  '--ignore-submodules=none',
]

const NAME_DIFF_FLAGS: readonly string[] = ['--name-only', '-z', '--no-renames', '--ignore-submodules=none']

export const STAGED_DIFF_ARGS: readonly string[] = [...GATE_READ_CONFIG, 'diff', '--cached', ...CONTENT_DIFF_FLAGS]
export const UNSTAGED_DIFF_ARGS: readonly string[] = [...GATE_READ_CONFIG, 'diff', ...CONTENT_DIFF_FLAGS]
export const COMMIT_PATCH_ARGS: readonly string[] = [...GATE_READ_CONFIG, 'diff-tree', '--stdin', '-p', '--cc', '--root', '-r', ...CONTENT_DIFF_FLAGS]

export interface CommitRange {
  tips: readonly string[]
  exclude: readonly string[]
  excludeRemote?: string
}

type CommitListResult = { ok: true; commits: string[] } | { ok: false; reason: string }

const REMOTE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

export function listCommits(projectRoot: string, range: CommitRange, executor: GitExecutor = defaultGitExecutor): CommitListResult {
  const revs = [...range.tips, ...range.exclude]
  const unsafe = revs.find((rev) => !isSafeRevisionToken(rev))
  if (unsafe !== undefined) return { ok: false, reason: `not a revision RSCT can pass to git: ${JSON.stringify(unsafe)}` }
  if (range.excludeRemote !== undefined && !REMOTE_NAME.test(range.excludeRemote)) {
    return { ok: false, reason: `not a remote name RSCT can pass to git: ${JSON.stringify(range.excludeRemote)}` }
  }
  if (range.tips.length === 0) return { ok: true, commits: [] }
  const not = [...range.exclude, ...(range.excludeRemote !== undefined ? [`--remotes=${range.excludeRemote}`] : [])]
  const out = executor(projectRoot, ['rev-list', ...range.tips, ...(not.length > 0 ? ['--not', ...not] : [])])
  if (!out.ok) {
    const said = firstLine(out.stderr)
    return { ok: false, reason: `git rev-list could not list the commits${said.length > 0 ? `: "${said}"` : ''}` }
  }
  const commits = out.stdout.split('\n').map((s) => s.trim()).filter((s) => s.length > 0)
  if (!commits.every((c) => OBJECT_ID.test(c))) return { ok: false, reason: 'git rev-list printed something that is not a commit id' }
  return { ok: true, commits }
}

export function listCommitPaths(projectRoot: string, range: CommitRange, executor: GitExecutor = defaultGitExecutor): string[] | null {
  const commits = listCommits(projectRoot, range, executor)
  if (!commits.ok) return null
  if (commits.commits.length === 0) return []
  const not = [...range.exclude, ...(range.excludeRemote !== undefined ? [`--remotes=${range.excludeRemote}`] : [])]
  const out = executor(projectRoot, [
    '-c', 'diff.relative=false', '-c', 'log.showRoot=true',
    'log', '--no-show-signature', '--format=', '--cc', '--name-only', '-z', '--no-renames', '--ignore-submodules=none',
    ...range.tips, ...(not.length > 0 ? ['--not', ...not] : []), '--',
  ])
  return out.ok ? [...new Set(out.stdout.split('\0').map((p) => p.replace(/^\n+/, '')).filter((p) => p.length > 0))] : null
}

export type GitStreamResult = { ok: true } | { ok: false; reason: string }

const GIT_SCAN_TIMEOUT_MS = 120_000

export function streamGitLines(
  cwd: string,
  args: readonly string[],
  onLine: (line: string) => void,
  timeoutMs: number = GIT_SCAN_TIMEOUT_MS,
  input?: string,
): Promise<GitStreamResult> {
  return new Promise((resolvePromise) => {
    const limit = timeoutMs < 1000 ? `${timeoutMs} ms` : `${Math.round(timeoutMs / 1000)} s`
    if (timeoutMs <= 0) {
      resolvePromise({ ok: false, reason: `git did not finish reading within ${limit}` })
      return
    }
    let settled = false
    const parts: string[] = []
    let stderr = ''
    let timer: ReturnType<typeof setTimeout> | undefined
    const decoder = new StringDecoder('utf8')
    const finish = (result: GitStreamResult): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolvePromise(result)
    }
    const feed = (text: string): void => {
      let start = 0
      let at = text.indexOf('\n')
      while (at !== -1) {
        parts.push(text.slice(start, at))
        const line = parts.join('')
        parts.length = 0
        onLine(line)
        start = at + 1
        at = text.indexOf('\n', start)
      }
      if (start < text.length) parts.push(text.slice(start))
    }
    let child: ChildProcess
    try {
      child = spawnGit(args, { cwd, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'], windowsHide: true })
    } catch (error) {
      finish({ ok: false, reason: `git could not start: ${error instanceof Error ? error.message : String(error)}` })
      return
    }
    if (input !== undefined) {
      child.stdin?.on('error', () => {})
      child.stdin?.end(input)
    }
    let stopReason: string | null = null
    const stopWith = (reason: string): void => {
      if (stopReason !== null || settled) return
      stopReason = reason
      clearTimeout(timer)
      killTree(child)
      timer = setTimeout(() => finish({ ok: false, reason }), 5_000)
    }
    timer = setTimeout(() => stopWith(`git did not finish reading within ${limit}`), timeoutMs)
    child.stdout?.on('data', (chunk: Buffer) => {
      if (settled || stopReason !== null) return
      try {
        feed(decoder.write(chunk))
      } catch (error) {
        stopWith(`the read stopped: ${error instanceof Error ? error.message : String(error)}`)
      }
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length < 4096) stderr += chunk.toString('utf8')
    })
    child.on('error', (error) => finish({ ok: false, reason: stopReason ?? `git could not run: ${error.message}` }))
    child.on('close', (code, signal) => {
      if (settled) return
      if (stopReason !== null) {
        finish({ ok: false, reason: stopReason })
        return
      }
      if (code !== 0) {
        const said = firstLine(stderr)
        finish({ ok: false, reason: said.length > 0 ? `git said: "${said}"` : `git exited with ${code ?? signal ?? 'no code'}` })
        return
      }
      try {
        feed(decoder.end())
        if (parts.length > 0) onLine(parts.join(''))
        finish({ ok: true })
      } catch (error) {
        finish({ ok: false, reason: `the read stopped: ${error instanceof Error ? error.message : String(error)}` })
      }
    })
  })
}

function killTree(child: ChildProcess): void {
  if (child.exitCode !== null || child.signalCode !== null) return
  if (process.platform === 'win32' && child.pid !== undefined) {
    try {
      execFileSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], { stdio: 'ignore', windowsHide: true, timeout: 5_000 })
      return
    } catch {
      child.kill('SIGKILL')
      return
    }
  }
  child.kill('SIGKILL')
}

const STAGED_PATHS_ARGS: readonly string[] = [...GATE_READ_CONFIG, 'diff', '--cached', ...NAME_DIFF_FLAGS]

interface GitRead {
  ok: boolean
  stdout: string
  stderr: string
  status: number | null
  code: string | null
}

function gitReadC(cwd: string, args: readonly string[], input?: string, env?: NodeJS.ProcessEnv): GitRead {
  try {
    const stdout = runGitText(args, {
      cwd,
      input: input ?? '',
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: GIT_READ_TIMEOUT_MS,
      env: env ?? { ...process.env, LC_ALL: 'C' },
      windowsHide: true,
      maxBuffer: GIT_READ_MAX_BUFFER,
    })
    return { ok: true, stdout, stderr: '', status: 0, code: null }
  } catch (error) {
    const thrown = error as { status?: number | null; stderr?: Buffer | string; code?: unknown }
    return { ok: false, stdout: '', stderr: String(thrown.stderr ?? ''), status: thrown.status ?? null, code: typeof thrown.code === 'string' ? thrown.code : null }
  }
}

const GIT_READ_MAX_BUFFER = 16 * 1024 * 1024

const NOT_A_REPOSITORY = /^fatal: not a git repository \(or any (?:of the parent directories|parent up to mount point)/m

function notARepository(res: GitRead): boolean {
  return res.status === 128 && NOT_A_REPOSITORY.test(res.stderr)
}

export type GitRepoStatus = 'repo' | 'not_a_repo' | 'unknown'

export function gitRepoStatus(projectRoot: string): GitRepoStatus {
  return readRepositoryLayout(projectRoot).state
}

export type GitFailureCause = 'git_failed' | 'git_missing' | 'folder_missing' | 'not_trusted' | 'no_work_tree' | 'unexpected_answer' | 'unused_git' | 'repository_changed'

export type RepositoryLayout =
  | { state: 'repo'; toplevel: string; gitDir: string; commonDir: string; isWorktree: boolean; name: string | null }
  | { state: 'not_a_repo' }
  | ({ state: 'unknown' } & GitFailure)

const LAYOUT_ARGS: readonly string[] = ['rev-parse', '--is-inside-work-tree', '--git-dir', '--git-common-dir', '--show-toplevel']

function isDirectory(p: string): boolean {
  try {
    return statSync(p, { throwIfNoEntry: false })?.isDirectory() === true
  } catch {
    return false
  }
}

function gitSaid(res: GitRead): string | null {
  const lines = res.stderr.split('\n')
  const fatal = lines.find((line) => /^fatal: /.test(line.trim()))
  const said = firstLine(fatal ?? res.stderr)
  if (said.length > 0) return said
  if (res.code !== null) return `git was stopped (${res.code})`
  return res.status !== null ? `git exited ${res.status}` : null
}

export interface GitFailure {
  cause: GitFailureCause
  said: string | null
  at?: string
}

function failureOf(res: GitRead): GitFailure {
  if (res.code === 'ENOENT') return { cause: 'git_missing', said: null }
  const cause: GitFailureCause = /detected dubious ownership/.test(res.stderr) ? 'not_trusted' : /must be run in a work tree/.test(res.stderr) ? 'no_work_tree' : 'git_failed'
  return { cause, said: gitSaid(res) }
}

function failedLayout(res: GitRead): RepositoryLayout {
  return { state: 'unknown', ...failureOf(res) }
}

const STOPS_AT_THE_FOLDER: readonly RegExp[] = [
  /^fatal: detected dubious ownership in repository at /m,
  /^fatal: invalid gitfile format: /m,
  /^fatal: error opening '/m,
  /^fatal: not a git repository: /m,
  /^fatal: gitfile does not point to a valid repository: /m,
  /^fatal: Expected git repo version /m,
  /^fatal: unknown repository extension/m,
]

function envWithCeiling(ceiling: string | null): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [name, value] of Object.entries(process.env)) {
    if (name.toUpperCase() !== 'GIT_CEILING_DIRECTORIES' && name.toUpperCase() !== 'LC_ALL') env[name] = value
  }
  return { ...env, LC_ALL: 'C', ...(ceiling === null ? {} : { GIT_CEILING_DIRECTORIES: ceiling }) }
}

function probeFolder(from: string, dir: string): Probe {
  const up = dirname(dir)
  const res = gitReadC(from, ['-C', dir, 'rev-parse', '--git-dir'], undefined, envWithCeiling(up === dir ? null : up))
  if (res.ok) {
    const lines = res.stdout.replace(/\r/g, '').replace(/\n$/, '').split('\n')
    if (lines.length !== 1 || lines[0]!.length === 0) return { kind: 'failed', failure: { cause: 'unexpected_answer', said: null } }
    return { kind: 'answered', gitDir: resolve(dir, lines[0]!) }
  }
  if (notARepository(res)) return { kind: 'skipped' }
  if (res.status === 128 && STOPS_AT_THE_FOLDER.some((words) => words.test(res.stderr))) return { kind: 'stopped' }
  return { kind: 'failed', failure: failureOf(res) }
}

function checkedLayout(check: DiscoveryCheck, layout: RepositoryLayout): RepositoryLayout {
  return check.ok ? layout : { state: 'unknown', ...check.failure }
}

export function readRepositoryLayout(projectRoot: string): RepositoryLayout {
  if (!isDirectory(projectRoot)) return { state: 'unknown', cause: 'folder_missing', said: null }
  const res = gitReadC(projectRoot, LAYOUT_ARGS)
  const real = canonicalPath(projectRoot)
  if (!res.ok) {
    if (!notARepository(res)) return failedLayout(res)
    return checkedLayout(checkNotARepoAnswer(real, res.stderr, (dir) => probeFolder(projectRoot, dir), process.env.GIT_CEILING_DIRECTORIES), { state: 'not_a_repo' })
  }
  const unexpected: RepositoryLayout = { state: 'unknown', cause: 'unexpected_answer', said: null }
  const lines = res.stdout.replace(/\r/g, '').replace(/\n$/, '').split('\n')
  if (lines.length !== 4 || lines.some((line) => line.length === 0)) return unexpected
  if (lines[0] === 'false') return { state: 'unknown', cause: 'no_work_tree', said: null }
  if (lines[0] !== 'true') return unexpected
  const gitDir = resolve(real, lines[1]!)
  const commonDir = resolve(real, lines[2]!)
  const toplevel = lines[3]!.replace(/\\/g, '/')
  if (!isDirectory(gitDir) || !isDirectory(commonDir) || !isDirectory(toplevel)) return unexpected
  const isWorktree = !sameDirectory(gitDir, commonDir)
  return checkedLayout(checkRepoAnswer(real, toplevel, gitDir), { state: 'repo', toplevel, gitDir, commonDir, isWorktree, name: isWorktree ? basename(gitDir) : null })
}

export type MainWorktree = { ok: true; root: string } | ({ ok: false } & GitFailure)

export function readMainWorktree(cwd: string): MainWorktree {
  const res = gitReadC(cwd, ['worktree', 'list', '--porcelain'])
  if (!res.ok) return { ok: false, ...failureOf(res) }
  const line = res.stdout.replace(/\r/g, '').split('\n')[0] ?? ''
  const root = line.startsWith('worktree ') ? line.slice('worktree '.length) : ''
  if (root.length === 0 || !isDirectory(root)) return { ok: false, cause: 'unexpected_answer', said: null }
  return { ok: true, root: root.replace(/\\/g, '/') }
}

export type HeadFile = { state: 'present'; text: string } | { state: 'absent' } | { state: 'failed'; said: string | null }

export function headUnreadable(said: string | null): string {
  return `git could not read the last commit${said === null ? '' : ` — git said: "${said}"`}`
}

const LS_TREE_ENTRY = /^\d+ (\w+) ([0-9a-f]{40,64})\t/

export interface HeadPlace {
  state: 'repo' | 'not_a_repo'
  top: string
}

export function headFileReader(place: HeadPlace): (relFromTop: string) => HeadFile {
  const top = place.top
  let stop: HeadFile | null = null
  let born: boolean | null = null
  const fail = (said: string | null): HeadFile => {
    stop = { state: 'failed', said }
    return stop
  }
  return (relFromTop) => {
    if (stop !== null) return stop
    if (born === null) {
      const inside = gitReadC(top, ['rev-parse', '--is-inside-work-tree'])
      if (!inside.ok) {
        if (notARepository(inside) && place.state === 'not_a_repo') return (stop = { state: 'absent' })
        return fail(gitSaid(inside))
      }
      if (inside.stdout.trim() !== 'true') return fail('git found no work tree here')
      const birth = readHeadBirth(top)
      if (birth.status === 'unknown') return fail(birth.detail)
      born = birth.status === 'born'
    }
    if (!born) return { state: 'absent' }
    const listed = gitReadC(top, ['--literal-pathspecs', 'ls-tree', '-z', 'HEAD', '--', relFromTop])
    if (!listed.ok) return fail(gitSaid(listed))
    const entry = listed.stdout.split('\0').find((part) => part.length > 0)
    if (entry === undefined) return { state: 'absent' }
    const m = LS_TREE_ENTRY.exec(entry)
    if (m === null) return fail('git ls-tree printed a line RSCT cannot read')
    if (m[1] !== 'blob') return { state: 'absent' }
    const blob = gitReadC(top, ['cat-file', 'blob', m[2]!])
    return blob.ok ? { state: 'present', text: blob.stdout } : fail(gitSaid(blob))
  }
}

const OBJECT_ID = /^[0-9a-f]{40,64}$/

export interface StagedTreeState {
  tree: string | null
  head: string | null
  ref: string | null
}

const INDEX_LOCK_RETRIES = 5
const INDEX_LOCK_WAIT_MS = 200

export async function readStagedTreeState(projectRoot: string): Promise<StagedTreeState | null> {
  const status = gitRepoStatus(projectRoot)
  if (status === 'not_a_repo') return { tree: null, head: null, ref: null }
  if (status === 'unknown') return null
  let written: GitRead = gitReadC(projectRoot, [...GATE_READ_CONFIG, 'write-tree'])
  for (let attempt = 1; !written.ok && /index\.lock/.test(written.stderr) && attempt < INDEX_LOCK_RETRIES; attempt++) {
    await new Promise((done) => setTimeout(done, INDEX_LOCK_WAIT_MS))
    written = gitReadC(projectRoot, [...GATE_READ_CONFIG, 'write-tree'])
  }
  const tree = written.stdout.trim()
  if (!written.ok || !OBJECT_ID.test(tree)) return null
  const head = gitReadC(projectRoot, ['rev-parse', '--verify', '-q', 'HEAD^{commit}']).stdout.trim()
  return { tree, head: OBJECT_ID.test(head) ? head : null, ref: readHeadRef(projectRoot) }
}

export function sameStagedTreeState(a: StagedTreeState, b: StagedTreeState): boolean {
  return a.tree === b.tree && a.head === b.head && a.ref === b.ref
}

export function baseTreeOf(projectRoot: string, head: string | null): string | null {
  const res =
    head === null
      ? gitReadC(projectRoot, ['hash-object', '-t', 'tree', '--stdin'], '')
      : gitReadC(projectRoot, ['rev-parse', '--verify', '-q', `${head}^{tree}`])
  const id = res.stdout.trim()
  return res.ok && OBJECT_ID.test(id) ? id : null
}

export interface CommittedTree {
  tree: string
  parent: string | null
}

export function readCommittedTree(projectRoot: string, commit: string): CommittedTree | null {
  if (!isSafeRevisionToken(commit)) return null
  const tree = safeGitRaw(projectRoot, ['rev-parse', '--verify', '-q', `${commit}^{tree}`])?.trim() ?? ''
  if (!OBJECT_ID.test(tree)) return null
  const parents = (safeGitRaw(projectRoot, ['rev-list', '--parents', '-n', '1', commit])?.trim() ?? '').split(' ').slice(1)
  return { tree, parent: parents.length === 1 && OBJECT_ID.test(parents[0]!) ? parents[0]! : null }
}

export function treeDiffArgs(from: string, to: string): string[] | null {
  if (!OBJECT_ID.test(from) || !OBJECT_ID.test(to)) return null
  return [...GATE_READ_CONFIG, 'diff', ...CONTENT_DIFF_FLAGS, from, to]
}

export function getTreeDiffPaths(projectRoot: string, from: string, to: string): string[] | null {
  if (!OBJECT_ID.test(from) || !OBJECT_ID.test(to)) return null
  const raw = safeGitRaw(projectRoot, [...GATE_READ_CONFIG, 'diff', ...NAME_DIFF_FLAGS, from, to])
  return raw === null ? null : splitNulPaths(raw)
}

export function getStagedPaths(projectRoot: string): string[] | null {
  const status = gitRepoStatus(projectRoot)
  if (status === 'not_a_repo') return []
  if (status === 'unknown') return null
  const raw = safeGitRaw(projectRoot, [...STAGED_PATHS_ARGS])
  if (raw === null) return null
  return splitNulPaths(raw)
}

function splitNulPaths(raw: string): string[] {
  return raw
    .split('\0')
    .map((p) => p.replace(/\\/g, '/'))
    .filter((p) => p.length > 0)
}

export function isSafeRevisionToken(rev: string): boolean {
  if (typeof rev !== 'string' || rev.length === 0) return false
  if (rev.startsWith('-')) return false
  if (/[\u0000-\u001f\u007f]/.test(rev)) return false
  return true
}

export type RangePathsResult =
  | { status: 'ok'; paths: string[] }
  | { status: 'unsafe_revision'; revision: string }
  | { status: 'unavailable' }

export function getRangePaths(
  projectRoot: string,
  base: string,
  head: string,
): RangePathsResult {
  for (const rev of [base, head]) {
    if (!isSafeRevisionToken(rev)) return { status: 'unsafe_revision', revision: rev }
  }
  if (!isGitRepo(projectRoot)) return { status: 'unavailable' }
  const raw = safeGitRaw(projectRoot, [...GATE_READ_CONFIG, 'diff', ...NAME_DIFF_FLAGS, '--diff-filter=d', `${base}...${head}`])
  if (raw === null) return { status: 'unavailable' }
  return { status: 'ok', paths: splitNulPaths(raw) }
}

export function getTreePaths(projectRoot: string, rev: string): RangePathsResult {
  if (!isSafeRevisionToken(rev)) return { status: 'unsafe_revision', revision: rev }
  if (!isGitRepo(projectRoot)) return { status: 'unavailable' }
  const raw = safeGitRaw(projectRoot, ['ls-tree', '-r', '--full-tree', '--name-only', '-z', rev])
  if (raw === null) return { status: 'unavailable' }
  return { status: 'ok', paths: splitNulPaths(raw) }
}

export function resolveCommit(projectRoot: string, rev: string): string | null {
  if (!isSafeRevisionToken(rev)) return null
  const raw = safeGitRaw(projectRoot, ['rev-parse', '--verify', '-q', `${rev}^{commit}`])
  const sha = raw?.trim() ?? ''
  return /^[0-9a-f]{40,64}$/.test(sha) ? sha : null
}

export interface StagedStats {
  files: number
  insertions: number
  deletions: number
  paths: string[]
}

export function parseNumstatZ(raw: string): StagedStats {
  const tokens = raw.split('\0')
  const paths: string[] = []
  let insertions = 0
  let deletions = 0
  let i = 0
  while (i < tokens.length) {
    const tok = tokens[i]!
    if (tok === '') {
      i += 1
      continue
    }
    const firstTab = tok.indexOf('\t')
    const secondTab = firstTab >= 0 ? tok.indexOf('\t', firstTab + 1) : -1
    if (firstTab < 0 || secondTab < 0) {
      i += 1
      continue
    }
    const addedRaw = tok.slice(0, firstTab)
    const deletedRaw = tok.slice(firstTab + 1, secondTab)
    const rest = tok.slice(secondTab + 1)
    const added = addedRaw === '-' ? 0 : Number.parseInt(addedRaw, 10)
    const deleted = deletedRaw === '-' ? 0 : Number.parseInt(deletedRaw, 10)
    insertions += Number.isFinite(added) ? added : 0
    deletions += Number.isFinite(deleted) ? deleted : 0
    if (rest !== '') {
      paths.push(rest.replace(/\\/g, '/'))
      i += 1
    } else {
      const newPath = tokens[i + 2]
      if (newPath !== undefined && newPath !== '') {
        paths.push(newPath.replace(/\\/g, '/'))
      }
      i += 3
    }
  }
  return { files: paths.length, insertions, deletions, paths }
}

function isGitRepo(projectRoot: string): boolean {
  return gitRepoStatus(projectRoot) === 'repo'
}

export function gitIsTracked(
  projectRoot: string,
  relPath: string,
  executor: GitExecutor = defaultGitExecutor,
): boolean {
  const r = executor(projectRoot, ['ls-files', '--error-unmatch', '--', relPath])
  if (r.ok) return true
  if (r.exitCode === 1) return false
  return true
}

export function gitBranchMerged(
  projectRoot: string,
  branch: string,
  target: string,
  executor: GitExecutor = defaultGitExecutor,
): boolean {
  const r = executor(projectRoot, ['branch', '--merged', target])
  if (!r.ok) return false
  return r.stdout
    .split('\n')
    .map((l) => l.replace(/^[*+]?\s*/, '').trim())
    .includes(branch)
}

export interface WorktreeInfo {
  in_git_repo: boolean
  is_worktree: boolean
  toplevel: string | null
  name: string | null
  state: GitRepoStatus
  said: string | null
}

export function worktreeInfoOf(layout: RepositoryLayout): WorktreeInfo {
  if (layout.state === 'repo') return { in_git_repo: true, is_worktree: layout.isWorktree, toplevel: layout.toplevel, name: layout.name, state: 'repo', said: null }
  return { in_git_repo: false, is_worktree: false, toplevel: null, name: null, state: layout.state, said: layout.state === 'unknown' ? layout.said : null }
}

function safeGit(cwd: string, args: string[]): string | null {
  const raw = safeGitRaw(cwd, args)
  return raw !== null ? raw.trim() : null
}

export const safeGitRead = safeGit

const GIT_READ_TIMEOUT_MS = 30_000
const CAPTURED_FAILURES_MAX = 5
const CAPTURED_MESSAGE_MAX = 200
const CAPTURED_ARGS_SHOWN = 4

export interface GitReadFailure {
  args: string[]
  cwd: string
  said: string
}

const failuresOfThisCall = new AsyncLocalStorage<GitReadFailure[]>()

export function withGitFailures<T>(run: () => T): T {
  return failuresOfThisCall.run([], run)
}

export function capturedGitFailures(): GitReadFailure[] {
  return [...(failuresOfThisCall.getStore() ?? [])]
}

export function gitFailureDetail(base: string): string {
  const said = capturedGitFailures()
    .map((failure) => {
      const command = failure.args.length > CAPTURED_ARGS_SHOWN ? `${failure.args.slice(0, CAPTURED_ARGS_SHOWN).join(' ')} …` : failure.args.join(' ')
      return `git ${command} (in ${failure.cwd}) said: "${failure.said}"`
    })
    .join('; ')
  return said.length > 0 ? `${base}: ${said}` : base
}

function firstLine(text: string): string {
  const line = (text.split('\n').find((part) => part.trim().length > 0)?.trim() ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/"/g, "'")
  return line.length > CAPTURED_MESSAGE_MAX ? `${line.slice(0, CAPTURED_MESSAGE_MAX)}…` : line
}

function recordGitFailure(cwd: string, args: readonly string[], error: unknown): void {
  const failures = failuresOfThisCall.getStore()
  if (!failures) return
  const thrown = error as { status?: number | null; code?: string; signal?: string; stderr?: Buffer | string; message?: string }
  const said = firstLine(String(thrown.stderr ?? '')) || (thrown.code ? `git was stopped (${thrown.code})` : '')
  if (said.length === 0) return
  failures.push({ args: [...args], cwd, said })
  if (failures.length > CAPTURED_FAILURES_MAX) failures.shift()
}

function safeGitRaw(cwd: string, args: string[]): string | null {
  try {
    return runGitText(args, {
      cwd,
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 16 * 1024 * 1024,
      timeout: GIT_READ_TIMEOUT_MS,
    })
  } catch {
    return null
  }
}

export function safeGitBuffer(
  cwd: string,
  args: string[],
  input?: string,
  env?: Record<string, string>,
  maxBuffer: number = 64 * 1024 * 1024,
): Buffer | null {
  try {
    return runGitBuffer(args, {
      cwd,
      input: input ?? '',
      ...(env !== undefined && { env: { ...process.env, ...env } }),
      stdio: ['pipe', 'pipe', 'pipe'],
      maxBuffer,
      timeout: GIT_READ_TIMEOUT_MS,
    })
  } catch (error) {
    recordGitFailure(cwd, args, error)
    return null
  }
}

export interface GitExecResult {
  ok: boolean
  stdout: string
  stderr: string
  exitCode: number
  error?: string
}

export type GitExecutor = (projectRoot: string, args: string[]) => GitExecResult

export const defaultGitExecutor: GitExecutor = (cwd, args) => {
  try {
    const stdout = runGitText(args, {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 16 * 1024 * 1024,
    })
    return { ok: true, stdout, stderr: '', exitCode: 0 }
  } catch (err) {
    return normalizeGitExecError(err)
  }
}

function normalizeGitExecError(err: unknown): GitExecResult {
  if (err && typeof err === 'object') {
    const e = err as {
      status?: number | null
      stderr?: string | Buffer
      stdout?: string | Buffer
      message?: string
      code?: string
    }
    const result: GitExecResult = {
      ok: false,
      stdout: bufferOrStringToString(e.stdout),
      stderr: bufferOrStringToString(e.stderr),
      exitCode: typeof e.status === 'number' ? e.status : -1,
    }
    const message = e.message ?? (e.code ? `git exec failed: ${e.code}` : undefined)
    if (message) result.error = message
    return result
  }
  return { ok: false, stdout: '', stderr: '', exitCode: -1, error: String(err) }
}

function bufferOrStringToString(v: string | Buffer | undefined): string {
  if (v === undefined) return ''
  if (typeof v === 'string') return v
  return v.toString('utf8')
}

export function getHeadSha(
  projectRoot: string,
  executor: GitExecutor = defaultGitExecutor,
): string | null {
  const r = executor(projectRoot, ['rev-parse', '--short', 'HEAD'])
  if (!r.ok) return null
  return r.stdout.trim() || null
}

export function getHeadShaFull(
  projectRoot: string,
  executor: GitExecutor = defaultGitExecutor,
): string | null {
  const r = executor(projectRoot, ['rev-parse', 'HEAD'])
  if (!r.ok) return null
  return r.stdout.trim() || null
}

export type HeadBirth = { status: 'unborn'; branch: string } | { status: 'born' } | { status: 'unknown'; detail: string }

export function readHeadBirth(projectRoot: string, executor: GitExecutor = defaultGitExecutor): HeadBirth {
  const symbolic = executor(projectRoot, ['symbolic-ref', '-q', 'HEAD'])
  if (!symbolic.ok) {
    return symbolic.exitCode === 1 ? { status: 'born' } : { status: 'unknown', detail: `git symbolic-ref exited ${symbolic.exitCode}` }
  }
  const ref = symbolic.stdout.trim()
  if (!ref.startsWith('refs/heads/')) return { status: 'unknown', detail: `HEAD names ${JSON.stringify(ref)}, not a branch` }
  const shown = executor(projectRoot, ['show-ref', '--verify', '--quiet', ref])
  if (shown.ok) return { status: 'born' }
  if (shown.exitCode === 1) return { status: 'unborn', branch: ref.slice('refs/heads/'.length) }
  return { status: 'unknown', detail: `git show-ref exited ${shown.exitCode}` }
}

export function countRepositoryCommits(projectRoot: string, executor: GitExecutor = defaultGitExecutor): number | null {
  const r = executor(projectRoot, ['rev-list', '--all', '--reflog', '--count'])
  const n = r.ok ? Number.parseInt(r.stdout.trim(), 10) : Number.NaN
  return Number.isInteger(n) && n >= 0 ? n : null
}

function unsafeOperand(operands: Record<string, string>): string | null {
  for (const [name, value] of Object.entries(operands)) {
    if (!isSafeRevisionToken(value)) {
      return `refusing to run git: ${name} is not a safe operand (${JSON.stringify(value)}) — a value starting with '-' is read by git as an OPTION, not a name`
    }
  }
  return null
}

export interface GitCommitResult {
  ok: boolean
  sha_before: string | null
  sha_after: string | null
  error?: string
  stderr?: string
}

export function gitCommit(
  projectRoot: string,
  message: string,
  executor: GitExecutor = defaultGitExecutor,
): GitCommitResult {
  const sha_before = getHeadSha(projectRoot, executor)
  const exec = executor(projectRoot, ['commit', '-m', message])
  if (!exec.ok) {
    const result: GitCommitResult = { ok: false, sha_before, sha_after: null }
    if (exec.stderr) result.stderr = exec.stderr.trim()
    if (exec.error) result.error = exec.error
    return result
  }
  const sha_after = getHeadSha(projectRoot, executor)
  return { ok: true, sha_before, sha_after }
}

export interface GitPushResult {
  ok: boolean
  error?: string
  stderr?: string
  stdout?: string
}

interface GitPushOptions {
  submodules: 'check' | 'no'
  pushOptions: readonly string[]
}

export function gitPush(
  projectRoot: string,
  remote: string,
  refspec: string,
  executor: GitExecutor,
  options: GitPushOptions,
): GitPushResult {
  const bad = unsafeOperand({ remote, refspec })
  if (bad) return { ok: false, error: bad }
  const exec = executor(projectRoot, [
    '-c', 'push.pushOption=',
    'push',
    '--no-follow-tags',
    `--recurse-submodules=${options.submodules}`,
    ...options.pushOptions.map((o) => `--push-option=${o}`),
    '--',
    remote,
    refspec,
  ])
  if (!exec.ok) {
    const result: GitPushResult = { ok: false }
    if (exec.stderr) result.stderr = exec.stderr.trim()
    if (exec.error) result.error = exec.error
    if (exec.stdout) result.stdout = exec.stdout.trim()
    return result
  }
  return { ok: true, stdout: exec.stdout.trim() }
}

export interface GitMergeOptions {
  no_ff: boolean
  allow_unrelated_histories: boolean
  message?: string
}

export interface GitMergeResult {
  ok: boolean
  sha_before: string | null
  sha_after: string | null
  error?: string
  stderr?: string
  stdout?: string
}

export function gitMerge(
  projectRoot: string,
  sourceBranch: string,
  options: GitMergeOptions,
  executor: GitExecutor = defaultGitExecutor,
): GitMergeResult {
  const bad = unsafeOperand({ sourceBranch })
  if (bad) return { ok: false, sha_before: null, sha_after: null, error: bad }
  const args = ['merge']
  if (options.no_ff) args.push('--no-ff')
  if (options.allow_unrelated_histories) args.push('--allow-unrelated-histories')
  if (options.message !== undefined) args.push('-m', options.message)
  args.push('--', sourceBranch)

  const sha_before = getHeadSha(projectRoot, executor)
  const exec = executor(projectRoot, args)
  if (!exec.ok) {
    const result: GitMergeResult = { ok: false, sha_before, sha_after: null }
    if (exec.stderr) result.stderr = exec.stderr.trim()
    if (exec.stdout) result.stdout = exec.stdout.trim()
    if (exec.error) result.error = exec.error
    return result
  }
  const sha_after = getHeadSha(projectRoot, executor)
  return { ok: true, sha_before, sha_after, stdout: exec.stdout.trim() }
}

export function gitRebase(
  projectRoot: string,
  upstream: string,
  executor: GitExecutor = defaultGitExecutor,
): GitMergeResult {
  const bad = unsafeOperand({ upstream })
  if (bad) return { ok: false, sha_before: null, sha_after: null, error: bad }
  const sha_before = getHeadSha(projectRoot, executor)
  const exec = executor(projectRoot, ['rebase', '--', upstream])
  if (!exec.ok) {
    const result: GitMergeResult = { ok: false, sha_before, sha_after: null }
    if (exec.stderr) result.stderr = exec.stderr.trim()
    if (exec.stdout) result.stdout = exec.stdout.trim()
    if (exec.error) result.error = exec.error
    return result
  }
  const sha_after = getHeadSha(projectRoot, executor)
  return { ok: true, sha_before, sha_after, stdout: exec.stdout.trim() }
}

export function gitSquash(
  projectRoot: string,
  sourceBranch: string,
  executor: GitExecutor = defaultGitExecutor,
): GitMergeResult {
  const bad = unsafeOperand({ sourceBranch })
  if (bad) return { ok: false, sha_before: null, sha_after: null, error: bad }
  const sha_before = getHeadSha(projectRoot, executor)
  const exec = executor(projectRoot, ['merge', '--squash', '--', sourceBranch])
  if (!exec.ok) {
    const result: GitMergeResult = { ok: false, sha_before, sha_after: null }
    if (exec.stderr) result.stderr = exec.stderr.trim()
    if (exec.stdout) result.stdout = exec.stdout.trim()
    if (exec.error) result.error = exec.error
    return result
  }
  const sha_after = getHeadSha(projectRoot, executor)
  return { ok: true, sha_before, sha_after, stdout: exec.stdout.trim() }
}

import { UNIVERSE_DEFAULT_REF, blobAt, contractsNotKept } from './contract-facts.js'
import { parseContracts, readContracts } from './contracts.js'
import { UNSTAGED_DIFF_ARGS, type GitExecutor } from './git.js'
import { runQuietGit, type UniverseView } from './universe-sync.js'

const READ_TIMEOUT_MS = 60_000
const UPDATE_TIMEOUT_MS = 600_000
const FILES_SHOWN = 50
const COMMITS_SHOWN = 20
const DIFF_LINES_SHOWN = 300
const DIFF_CHARS_SHOWN = 20_000

export interface AdvanceResult {
  advanced: boolean
  commits_behind: number | null
  from: string | null
  to: string | null
  reason: string | null
  contracts: string[]
}

export interface LocalChanges {
  files: string[]
  commits: string[]
  diff: string
  cut: boolean
}

function one(executor: GitExecutor, cwd: string, args: string[]): string | null {
  const r = executor(cwd, args)
  const text = r.ok ? r.stdout.trim() : ''
  return text.length > 0 ? text : null
}

function changedFiles(view: UniverseView, hookNames: readonly string[]): string[] | null {
  const r = runQuietGit(view.top, ['--no-optional-locks', '-c', 'status.relativePaths=false', 'status', '--porcelain', '--untracked-files=all', '--ignore-submodules=dirty'], hookNames, READ_TIMEOUT_MS)
  return r.ok ? r.stdout.split(/\r?\n/).filter((l) => l.length > 0) : null
}

function hiddenFiles(view: UniverseView, executor: GitExecutor): boolean {
  const r = executor(view.top, ['ls-files', '-v'])
  return !r.ok || r.stdout.split('\n').some((l) => /^[a-zS] /.test(l))
}

function upstreamOf(view: UniverseView, executor: GitExecutor): string | null {
  if (view.branch === null || view.remote === null) return null
  const ref = one(executor, view.top, ['for-each-ref', '--format=%(upstream)', `refs/heads/${view.branch}`])
  return ref !== null && ref.startsWith(`refs/remotes/${view.remote.name}/`) ? ref : null
}

export function advanceUniverse(view: UniverseView, hookNames: readonly string[], executor: GitExecutor): AdvanceResult {
  const stay = (reason: string | null, more: Partial<AdvanceResult> = {}): AdvanceResult => ({ advanced: false, commits_behind: null, from: null, to: null, reason, contracts: [], ...more })
  const upstream = upstreamOf(view, executor)
  if (upstream === null) return stay('its current branch tracks no branch of that remote')
  const from = one(executor, view.top, ['rev-parse', '--verify', '-q', 'HEAD^{commit}'])
  const to = one(executor, view.top, ['rev-parse', '--verify', '-q', `${upstream}^{commit}`])
  const counts = from !== null && to !== null ? one(executor, view.top, ['rev-list', '--left-right', '--count', `${from}...${to}`]) : null
  const [ahead, behind] = (counts ?? '').split(/\s+/).map(Number)
  if (from === null || to === null || ahead === undefined || behind === undefined || !Number.isInteger(ahead) || !Number.isInteger(behind)) {
    return stay('git could not compare it with its upstream')
  }
  if (behind === 0) return stay(null, { commits_behind: 0 })
  const known = { commits_behind: behind, from, to }
  if (view.nested) return stay("it sits inside this project's folder, so moving it would change the project", known)
  if (ahead > 0) return stay(`it has ${ahead} commit(s) its upstream does not have`, known)
  const files = changedFiles(view, hookNames)
  if (files === null) return stay('git could not read its state', known)
  if (files.length > 0) return stay('it has local changes', known)
  if (hiddenFiles(view, executor)) return stay('it has files marked assume-unchanged or skip-worktree, whose local changes git does not report', known)
  const prefix = executor(view.path, ['rev-parse', '--show-prefix']).stdout.trim()
  if (blobAt(executor, view.top, to, `${prefix}.universe.json`).state !== 'present') {
    return stay('the new version has no .universe.json, so the contract gate would lose this universe', known)
  }
  const here = blobAt(executor, view.top, from, `${prefix}contracts.json`)
  const there = blobAt(executor, view.top, to, `${prefix}contracts.json`)
  if (here.state === 'failed' || there.state === 'failed') return stay('git could not read its contracts', known)
  const next = parseContracts(there.state === 'present' ? there.text : '')
  const lost = [
    ...contractsNotKept(readContracts(view.path), next),
    ...(here.state === 'present' ? contractsNotKept(parseContracts(here.text), next) : []),
  ]
  if (lost.length > 0) {
    return stay('the new version drops or changes contracts, and the contract gate would stop reading the current ones; the developer reviews them and updates the copy by hand', { ...known, contracts: [...new Set(lost)].sort() })
  }
  const moved = executor(view.top, ['diff-tree', '-r', '--no-renames', '--ignore-submodules=none', from, to])
  if (!moved.ok) return stay('git could not compare it with its upstream', known)
  if (/^:(160000 |\d+ 160000 )/m.test(moved.stdout)) return stay('the new version moves a submodule, which RSCT does not update; the developer updates the copy by hand', known)
  const merged = runQuietGit(view.top, ['-c', 'merge.autoStash=false', 'merge', '--ff-only', '--no-squash', '--quiet', '--no-stat', '--no-overwrite-ignore', to], hookNames, UPDATE_TIMEOUT_MS)
  if (one(executor, view.top, ['rev-parse', '--verify', '-q', 'HEAD^{commit}']) !== to) {
    return stay(`git did not move it (${merged.stderr.trim().split(/\r?\n/)[0] || 'no answer'})`, known)
  }
  return { advanced: true, ...known, reason: merged.ok ? null : 'git moved it but reported an error; the developer checks its state', contracts: [] }
}

export function localChanges(view: UniverseView, hookNames: readonly string[], executor: GitExecutor): LocalChanges | null {
  const files = changedFiles(view, hookNames) ?? []
  const log = executor(view.top, ['log', '--no-show-signature', '--format=%h %s', '--branches', 'HEAD', '--not', '--remotes'])
  const commits = log.ok ? log.stdout.split('\n').filter((l) => l.length > 0) : []
  if (files.length === 0 && commits.length === 0) return null
  const published = upstreamOf(view, executor) ?? UNIVERSE_DEFAULT_REF
  const base = one(executor, view.top, ['merge-base', 'HEAD', published]) ?? 'HEAD'
  const diff = runQuietGit(view.top, [...UNSTAGED_DIFF_ARGS, '--ignore-submodules=dirty', '--submodule=short', base, '--'], hookNames, READ_TIMEOUT_MS)
  const whole = diff.ok ? diff.stdout : ''
  const shown = whole.split('\n').slice(0, DIFF_LINES_SHOWN).join('\n').slice(0, DIFF_CHARS_SHOWN)
  return {
    files: files.slice(0, FILES_SHOWN),
    commits: commits.slice(0, COMMITS_SHOWN),
    diff: shown,
    cut: !diff.ok || shown.length < whole.length || files.length > FILES_SHOWN || commits.length > COMMITS_SHOWN,
  }
}

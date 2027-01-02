import { resolve, join } from 'node:path'
import { mkdirSync, writeFileSync } from 'node:fs'
import { readMainWorktree, readRepositoryLayout, worktreeInfoOf, type GitFailure, type GitFailureCause, type MainWorktree, type RepositoryLayout, type WorktreeInfo } from './git.js'
import { DIALOG_PATH_LIMIT, specLabel } from './dialog-text.js'
import { canonicalPath, sameDirectory } from './canonical-path.js'
import { callMemo } from './call-scope.js'

export { canonicalPath, sameDirectory }

export const LOCAL_ANCHORS = ['phase-state.json', 'phase-state.lock', 'scripts'] as const

export const SHARED_ANCHORS = ['audit.log', 'approvals-seen.json', 'approvals-seen.json.tmp', 'reports/'] as const

export const SHARED_STATE_IGNORE = `${[...SHARED_ANCHORS, '.gitignore'].join('\n')}\n`

export function protectRelocatedState(projectRoot: string): void {
  try {
    const anchor = anchorFor(projectRoot)
    if (anchor.status !== 'relocated') return
    const dir = join(anchor.root, '.rsct')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, '.gitignore'), SHARED_STATE_IGNORE, { encoding: 'utf8', flag: 'wx' })
  } catch {
  }
}

export type AnchorStatus =
  | 'same'
  | 'relocated'
  | 'not-applicable'
  | 'unavailable'

export interface RepositoryAnchor {
  status: AnchorStatus
  root: string
  identity: string | null
  detail: string | null
  cause: GitFailureCause | null
}

export interface AnchorDeps {
  readLayout?: (projectRoot: string) => RepositoryLayout
  readMainWorktree?: (cwd: string) => MainWorktree
}

type RepoLayout = Extract<RepositoryLayout, { state: 'repo' }>

type Resolution =
  | { state: 'repo'; layout: RepoLayout; identity: string; main: MainWorktree }
  | { state: 'not_a_repo' }
  | ({ state: 'unknown' } & GitFailure)

function withMain(projectRoot: string, layout: RepositoryLayout, deps: AnchorDeps): Resolution {
  if (layout.state !== 'repo') return layout
  const identity = layout.commonDir.replace(/\\/g, '/')
  const main: MainWorktree = layout.isWorktree ? (deps.readMainWorktree ?? readMainWorktree)(projectRoot) : { ok: true, root: layout.toplevel }
  return { state: 'repo', layout, identity, main }
}

function resolveRaw(projectRoot: string, deps: AnchorDeps): Resolution {
  return withMain(projectRoot, (deps.readLayout ?? readRepositoryLayout)(projectRoot), deps)
}

const reference = new Map<string, Resolution>()
const thisCall = callMemo<Resolution>()

const CHANGED: Resolution = { state: 'unknown', cause: 'repository_changed', said: null }

function sameLayout(a: RepoLayout, b: RepoLayout): boolean {
  return a.isWorktree === b.isWorktree && sameDirectory(a.toplevel, b.toplevel) && sameDirectory(a.gitDir, b.gitDir) && sameDirectory(a.commonDir, b.commonDir)
}

function initializedHere(projectRoot: string, fresh: Resolution): boolean {
  return fresh.state === 'repo' && fresh.main.ok && sameDirectory(fresh.main.root, projectRoot)
}

function compared(projectRoot: string, kept: Resolution | undefined): { answer: Resolution; keep: boolean } {
  const layout = readRepositoryLayout(projectRoot)
  if (layout.state === 'unknown') return { answer: layout, keep: false }
  if (kept?.state === 'not_a_repo' && layout.state === 'not_a_repo') return { answer: kept, keep: false }
  if (kept?.state === 'repo' && layout.state === 'repo' && sameLayout(kept.layout, layout)) return { answer: kept, keep: false }
  const fresh = withMain(projectRoot, layout, {})
  if (fresh.state === 'repo' && !fresh.main.ok) return { answer: fresh, keep: false }
  if (kept === undefined) return { answer: fresh, keep: true }
  if (kept.state === 'not_a_repo' && initializedHere(projectRoot, fresh)) return { answer: fresh, keep: true }
  return { answer: CHANGED, keep: false }
}

function resolution(projectRoot: string): Resolution {
  const key = canonicalPath(projectRoot)
  const mine = thisCall.get(key)
  if (mine !== undefined) return mine
  const { answer, keep } = compared(projectRoot, reference.get(key))
  if (keep) reference.set(key, answer)
  thisCall.set(key, answer)
  return answer
}

const NOT_A_REPOSITORY_DETAIL = 'not a git repository — no repository identity exists, so the shared anchors stay at the project root'

const FAILURE_WORDS: Record<Exclude<GitFailureCause, 'unused_git'>, string> = {
  repository_changed: 'the repository this folder belongs to changed since the server started; restart Claude Code to use the new one',
  git_failed: 'git failed',
  git_missing: 'git could not be started (is it installed and on the PATH?)',
  folder_missing: 'the folder does not exist',
  not_trusted: 'git refuses the folder because another user owns it',
  no_work_tree: 'git found no work tree here (a bare repository, or a folder inside .git)',
  unexpected_answer: 'git answered in a form RSCT cannot read',
}

function failureWords(failure: GitFailure): string {
  if (failure.cause !== 'unused_git') return FAILURE_WORDS[failure.cause]
  const at = failure.at === undefined ? '' : ` at ${failure.at}`
  return `a .git${at} that git did not use (git cannot read it, or it is not a repository)`
}

export function unconfirmedDetail(failure: GitFailure): string {
  const said = failure.said === null ? '' : ` — git said: "${failure.said}"`
  return `git could not confirm which repository this folder belongs to: ${failureWords(failure)}${said}`
}

const FAILURE_HINTS: Partial<Record<GitFailureCause, string>> = {
  not_trusted: "git refuses a folder that another user owns: add the folder git names to git's safe.directory only if you trust its owner.",
  unused_git: 'git passed over the .git named above: check whether that folder should be a repository and whether git can read it.',
  repository_changed: 'RSCT keeps the repository it found first for the whole session: it refuses until git answers as it did then, or until Claude Code restarts.',
}

export function failureHints(cause: GitFailureCause | null): string[] {
  const hint = cause === null ? undefined : FAILURE_HINTS[cause]
  return hint === undefined ? [] : [hint]
}

function unconfirmed(here: string, failure: GitFailure): RepositoryAnchor {
  return { status: 'unavailable', root: here, identity: null, detail: unconfirmedDetail(failure), cause: failure.cause }
}

function anchorOf(projectRoot: string, r: Resolution): RepositoryAnchor {
  const here = resolve(projectRoot)
  if (r.state === 'not_a_repo') return { status: 'not-applicable', root: here, identity: null, detail: NOT_A_REPOSITORY_DETAIL, cause: null }
  if (r.state === 'unknown') return unconfirmed(here, r)
  if (!r.main.ok) return unconfirmed(here, r.main)
  const root = canonicalPath(r.main.root)
  if (sameDirectory(root, projectRoot)) return { status: 'same', root: here, identity: r.identity, detail: null, cause: null }
  return {
    status: 'relocated',
    root,
    identity: r.identity,
    detail: `shared RSCT state resolves at ${root.replace(/\\/g, '/')}, the repository this action lands in — not at the declared project root`,
    cause: null,
  }
}

export function anchorFor(projectRoot: string): RepositoryAnchor {
  return anchorOf(projectRoot, resolution(projectRoot))
}

export function resolveRepositoryAnchor(projectRoot: string, deps: AnchorDeps = {}): RepositoryAnchor {
  return anchorOf(projectRoot, resolveRaw(projectRoot, deps))
}

export type WorktreeTop =
  | { state: 'repo'; top: string }
  | { state: 'not_a_repo'; top: string }
  | ({ state: 'unknown' } & GitFailure)

export function worktreeTopOf(projectRoot: string): WorktreeTop {
  const r = resolution(projectRoot)
  if (r.state === 'unknown') return r
  const top = canonicalPath(r.state === 'repo' ? r.layout.toplevel : projectRoot).replace(/\\/g, '/')
  return { state: r.state, top }
}

export function worktreeInfoFor(projectRoot: string): WorktreeInfo {
  const r = resolution(projectRoot)
  return worktreeInfoOf(r.state === 'repo' ? r.layout : r)
}

export function unconfirmedHints(projectRoot: string): string[] {
  const anchor = anchorFor(projectRoot)
  if (anchor.status !== 'unavailable') return []
  return [`⚠ ${anchor.detail}. Until git answers, commits, pushes, merges and rebases are refused, and no approval can be checked against the ones already used.`, ...failureHints(anchor.cause)]
}

export function clearAnchorCache(): void {
  reference.clear()
}

export function repositoryDialogLine(projectRoot: string): string {
  const a = anchorFor(projectRoot)
  const shown = specLabel(a.root.replace(/\\/g, '/'), DIALOG_PATH_LIMIT)
  if (a.status === 'relocated') {
    return `Repository: ${shown}\n⚠ RSCT state resolves there, NOT at the folder you passed (${specLabel(resolve(projectRoot).replace(/\\/g, '/'), DIALOG_PATH_LIMIT)}).`
  }
  if (a.status === 'not-applicable') return `Folder: ${shown} (not a git repository)`
  if (a.status === 'unavailable') return `Folder: ${shown} (git could not confirm the repository)`
  return `Repository: ${shown}`
}

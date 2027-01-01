import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import type { PlanPart } from './auditor-hash.js'
import { effectiveTier, isolateFrozenPlan, planFolder, readFrozenPlan } from './auditor-plan.js'
import { effectiveAuditor, type AuditorTier } from './auditor-project.js'
import { appendAuditorRecord, auditorPlace, lastIndexOf, placeReason, type AuditorDeps, type AuditorRecord } from './auditor-records.js'
import { loadAuditorState, noteTampered } from './auditor-state.js'
import { defaultGitExecutor, listCommits, type GitExecutor } from './git.js'
import { readPhaseState } from './phase-scope.js'
import { progressOpenCount } from './plan.js'

const PLAN_HASH = /^[0-9a-f]{64}$/
const COMMIT_ID = /^[0-9a-f]{40}$|^[0-9a-f]{64}$/
const TRAILER_LINE = /^RSCT-Plan: sha256:([0-9a-f]{64})$/
const TRAILER_KEY = /^[^\S\n]*rsct(?:[^\S\n]|[_-])*plan[^\S\n]*[^\sA-Za-z0-9_./-]/im
const TRAILER_SHAPE = /^[A-Za-z0-9][A-Za-z0-9-]*[ \t]*:[ \t]*\S/
const REMOTE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
const BRANCH_NAME = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/
const LOG_BATCH = 200

export function planTrailerText(planHash: string): string {
  return `RSCT-Plan: sha256:${planHash}`
}

export function mentionsPlanTrailer(message: string): boolean {
  return TRAILER_KEY.test(message.replace(/\r\n?/g, '\n'))
}

export function blankMessage(message: string): boolean {
  return /^[ \t\r\n]*$/.test(message)
}

function paragraphs(message: string): string[] {
  return message
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\n]+$/, '')
    .split(/\n[ \t]*\n/)
    .filter((p) => !blankMessage(p))
}

export function withPlanTrailer(message: string, trailer: string): string {
  const body = message.replace(/\r\n?/g, '\n').replace(/[ \t\n]+$/, '')
  const parts = paragraphs(body)
  const last = parts.length > 1 ? parts[parts.length - 1]! : null
  const trailerBlock = last !== null && last.split('\n').every((l) => TRAILER_SHAPE.test(l))
  return trailerBlock ? `${body}\n${trailer}` : `${body}\n\n${trailer}`
}

export function trailerHashes(message: string): string[] {
  const parts = paragraphs(message)
  if (parts.length < 2) return []
  const found: string[] = []
  for (const line of parts[parts.length - 1]!.split('\n')) {
    const m = TRAILER_LINE.exec(line.replace(/[ \t]+$/, ''))
    if (m !== null && !found.includes(m[1]!)) found.push(m[1]!)
  }
  return found
}

export interface PlanTrailer {
  trailer: string
  planHash: string
  specSlug: string
}

export type PlanTrailerResult = { state: 'none' } | { state: 'unreadable'; reason: string } | ({ state: 'linked' } & PlanTrailer)

export function planTrailer(projectRoot: string, deps: AuditorDeps = {}): PlanTrailerResult {
  const auditor = effectiveAuditor(projectRoot)
  if (!auditor.enabled) return { state: 'none' }
  const specSlug = readPhaseState(projectRoot).state?.spec_slug
  if (specSlug === undefined) return { state: 'none' }
  const read = loadAuditorState(projectRoot, deps)
  if (read.unreadable !== null) return { state: 'unreadable', reason: read.unreadable }
  const folder = planFolder(projectRoot)
  if (folder === null) return { state: 'unreadable', reason: placeReason(projectRoot) }
  const at = lastIndexOf(read.records, (r) => r.type === 'plan_frozen' && r.spec_slug === specSlug && r.folder === folder)
  if (at < 0) return { state: 'none' }
  const frozen = read.records[at]!
  const planHash = typeof frozen.plan_hash === 'string' && PLAN_HASH.test(frozen.plan_hash) ? frozen.plan_hash : null
  if (planHash === null) return { state: 'none' }
  if (!auditor.tiers.includes(effectiveTier(typeof frozen.tier === 'string' ? frozen.tier : null))) return { state: 'none' }
  return { state: 'linked', trailer: planTrailerText(planHash), planHash, specSlug }
}

export function readCommitMessage(projectRoot: string, commit: string, executor: GitExecutor = defaultGitExecutor): string | null {
  if (!COMMIT_ID.test(commit)) return null
  const raw = executor(projectRoot, ['--no-replace-objects', 'cat-file', 'commit', commit])
  if (!raw.ok) return null
  const text = raw.stdout.replace(/\r\n?/g, '\n')
  const cut = text.indexOf('\n\n')
  return cut < 0 ? '' : text.slice(cut + 2)
}

export function readCommitTree(projectRoot: string, commit: string, executor: GitExecutor = defaultGitExecutor): string | null {
  if (!COMMIT_ID.test(commit)) return null
  const out = executor(projectRoot, ['rev-parse', '--verify', '-q', `${commit}^{tree}`])
  const tree = out.ok ? out.stdout.trim() : ''
  return COMMIT_ID.test(tree) ? tree : null
}

export type BindResult = { landed: true } | { landed: false; reason: string }

export function bindCommit(projectRoot: string, landed: string, link: PlanTrailer, deps: AuditorDeps = {}, executor: GitExecutor = defaultGitExecutor, written = true): BindResult {
  const commit = refCommit(projectRoot, landed, executor)
  if (commit === null) return { landed: false, reason: 'git could not read the commit back' }
  const message = readCommitMessage(projectRoot, commit, executor)
  const tree = readCommitTree(projectRoot, commit, executor)
  appendAuditorRecord(projectRoot, 'commit_bound', link.specSlug, { commit, tree, plan_hash: link.planHash }, deps)
  if (message !== null && (written ? trailerHashes(message).includes(link.planHash) : blankMessage(message))) return { landed: true }
  appendAuditorRecord(projectRoot, 'tampered', link.specSlug, { what: 'trailer', path: commit, isolated_to: null }, deps)
  noteTampered(projectRoot, 'trailer', link.specSlug, deps)
  return { landed: false, reason: message === null ? 'git could not read the commit message back' : written ? 'the commit message git recorded has no RSCT-Plan line' : 'the message was blank, so RSCT added no RSCT-Plan line, and git recorded another message' }
}

function remoteNames(projectRoot: string, executor: GitExecutor): string[] | null {
  const out = executor(projectRoot, ['remote'])
  if (!out.ok) return null
  return out.stdout
    .split('\n')
    .map((s) => s.trim())
    .filter((s) => REMOTE_NAME.test(s))
}

function refCommit(projectRoot: string, ref: string, executor: GitExecutor): string | null {
  const out = executor(projectRoot, ['rev-parse', '--verify', '-q', `${ref}^{commit}`])
  const sha = out.ok ? out.stdout.trim() : ''
  return COMMIT_ID.test(sha) ? sha : null
}

export interface IntegratedBase {
  refs: string[]
  label: string
}

export function referenceRemote(projectRoot: string, executor: GitExecutor = defaultGitExecutor): string | null | undefined {
  const names = remoteNames(projectRoot, executor)
  if (names === null) return undefined
  if (names.includes('origin')) return 'origin'
  return names.length === 1 ? names[0]! : null
}

export function integratedBase(projectRoot: string, protectedList: readonly string[], executor: GitExecutor = defaultGitExecutor): IntegratedBase | null {
  const remote = referenceRemote(projectRoot, executor)
  if (remote === undefined) return null
  if (remote === null) return { refs: [], label: 'nothing: the repository has no origin and not exactly one remote' }
  const head = executor(projectRoot, ['symbolic-ref', '-q', `refs/remotes/${remote}/HEAD`])
  const target = head.ok ? head.stdout.trim() : ''
  if (target.startsWith(`refs/remotes/${remote}/`) && protectedList.includes(target.slice(`refs/remotes/${remote}/`.length)) && refCommit(projectRoot, target, executor) !== null) {
    return { refs: [target], label: target.slice('refs/remotes/'.length) }
  }
  for (const branch of protectedList) {
    if (!BRANCH_NAME.test(branch)) continue
    const ref = `refs/remotes/${remote}/${branch}`
    if (refCommit(projectRoot, ref, executor) !== null) return { refs: [ref], label: `${remote}/${branch}` }
  }
  return { refs: [], label: `nothing: ${remote} has no default branch RSCT can find` }
}

export function diffBase(projectRoot: string, tip: string, base: IntegratedBase, protectedList: readonly string[], executor: GitExecutor = defaultGitExecutor): { sha: string; label: string } | null {
  const merged = (ref: string): string | null => {
    const out = executor(projectRoot, ['merge-base', tip, ref])
    const sha = out.ok ? out.stdout.trim() : ''
    return COMMIT_ID.test(sha) ? sha : null
  }
  for (const ref of base.refs) {
    const at = merged(ref)
    if (at !== null) return { sha: at, label: base.label }
  }
  for (const branch of protectedList) {
    if (!BRANCH_NAME.test(branch)) continue
    const local = refCommit(projectRoot, `refs/heads/${branch}`, executor)
    if (local === null || local === tip) continue
    const at = merged(`refs/heads/${branch}`)
    if (at !== null) return { sha: at, label: `the local branch ${branch}` }
  }
  return null
}

export interface LinkedCommits {
  commits: string[]
  byPlan: Map<string, string[]>
  unlinked: string[]
  subjects: Map<string, string>
}

export function linkedCommits(
  projectRoot: string,
  tips: readonly string[],
  exclude: readonly string[],
  records: readonly AuditorRecord[],
  executor: GitExecutor = defaultGitExecutor,
): { ok: true; linked: LinkedCommits } | { ok: false; reason: string } {
  const listed = listCommits(projectRoot, { tips, exclude }, executor)
  if (!listed.ok) return listed
  const empty: LinkedCommits = { commits: [], byPlan: new Map(), unlinked: [], subjects: new Map() }
  if (listed.commits.length === 0) return { ok: true, linked: empty }
  const messages = new Map<string, string>()
  for (let i = 0; i < listed.commits.length; i += LOG_BATCH) {
    const out = executor(projectRoot, [
      '--no-replace-objects', 'log', '--no-walk=unsorted', '-z', '--no-show-signature', '--no-notes', '--no-color', '--encoding=UTF-8', '--format=%H%n%B',
      ...listed.commits.slice(i, i + LOG_BATCH),
    ])
    if (!out.ok) return { ok: false, reason: 'git log could not read the commit messages' }
    for (const entry of out.stdout.split('\0')) {
      if (entry.length === 0) continue
      const nl = entry.indexOf('\n')
      const id = (nl < 0 ? entry : entry.slice(0, nl)).trim()
      if (!COMMIT_ID.test(id)) return { ok: false, reason: 'git log printed something that is not a commit' }
      messages.set(id, nl < 0 ? '' : entry.slice(nl + 1))
    }
  }
  if (!listed.commits.every((c) => messages.has(c))) return { ok: false, reason: 'git log and git rev-list did not list the same commits' }
  const bound = new Map<string, string>()
  for (const r of records) {
    if (r.type === 'commit_bound' && typeof r.commit === 'string' && typeof r.plan_hash === 'string' && PLAN_HASH.test(r.plan_hash)) bound.set(r.commit, r.plan_hash)
  }
  const byPlan = new Map<string, string[]>()
  const unlinked: string[] = []
  const subjects = new Map<string, string>()
  for (const commit of listed.commits) {
    const message = messages.get(commit)!
    subjects.set(commit, message.replace(/\r\n?/g, '\n').split('\n')[0] ?? '')
    const plans = trailerHashes(message)
    const local = bound.get(commit)
    if (local !== undefined && !plans.includes(local)) plans.push(local)
    if (plans.length === 0) unlinked.push(commit)
    for (const plan of plans) byPlan.set(plan, [...(byPlan.get(plan) ?? []), commit])
  }
  return { ok: true, linked: { commits: listed.commits, byPlan, unlinked, subjects } }
}

export function acceptanceHash(tree: string, planHash: string): string {
  return createHash('sha256').update(`${tree}\n${planHash}`, 'utf8').digest('hex')
}

export interface PlanIdentity {
  planHash: string
  specSlug: string | null
  planSlug: string | null
  tier: AuditorTier | null
  folder: string | null
  plan: { plan: PlanPart | null; spec: PlanPart | null } | null
  unreadable: string | null
}

function slugOf(part: PlanPart | null, prefix: string): string | null {
  if (part === null) return null
  const m = new RegExp(`^${prefix}_(.+)\\.md$`).exec(part.name)
  return m === null ? null : m[1]!
}

export function planIdentity(projectRoot: string, planHash: string, records: readonly AuditorRecord[], deps: AuditorDeps = {}): PlanIdentity {
  const at = lastIndexOf(records, (r) => r.type === 'plan_frozen' && r.plan_hash === planHash)
  const frozen = at < 0 ? null : records[at]!
  const copy = readFrozenPlan(projectRoot, planHash)
  let plan: PlanIdentity['plan'] = null
  let unreadable: string | null = null
  if (copy.state === 'present') plan = { plan: copy.plan, spec: copy.spec }
  else if (copy.state === 'unreadable') unreadable = copy.reason
  else if (copy.state === 'mismatch') {
    const aside = isolateFrozenPlan(projectRoot, planHash, deps)
    if (aside === null) unreadable = 'the frozen copy of the plan is not the text it was frozen with, and it could not be set aside'
    else {
      const slug = frozen !== null && typeof frozen.spec_slug === 'string' ? frozen.spec_slug : null
      appendAuditorRecord(projectRoot, 'tampered', slug, { what: 'frozen_plan', path: `plans/${planHash}.json`, isolated_to: aside }, deps)
      noteTampered(projectRoot, 'frozen_plan', slug, deps)
    }
  }
  const specSlug = frozen !== null && typeof frozen.spec_slug === 'string' ? frozen.spec_slug : slugOf(plan?.spec ?? null, 'spec') ?? slugOf(plan?.plan ?? null, 'plan')
  const planSlug = slugOf(plan?.plan ?? null, 'plan') ?? (frozen !== null && typeof frozen.plan_slug === 'string' ? frozen.plan_slug : null) ?? specSlug
  const tier = frozen !== null && typeof frozen.tier === 'string' ? effectiveTier(frozen.tier) : null
  const folder = frozen !== null && typeof frozen.folder === 'string' ? frozen.folder : null
  return { planHash, specSlug, planSlug, tier, folder, plan, unreadable }
}

export function openItems(projectRoot: string, identity: PlanIdentity): number | null {
  if (identity.planSlug === null || identity.folder === null) return null
  const place = auditorPlace(projectRoot)
  return place.ok ? progressOpenCount(resolve(place.root, identity.folder), identity.planSlug) : null
}

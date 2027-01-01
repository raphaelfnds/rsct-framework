import { dirname, join, relative } from 'node:path'
import { NESTED_REPOSITORY, type ChangeEntry } from './auditor-hash.js'
import { acceptanceHash, diffBase, integratedBase, linkedCommits, openItems, planIdentity, readCommitTree, type PlanIdentity } from './auditor-link.js'
import { markNoticesShown, pendingNotices, roleStanding, windowShown, type PendingNotices } from './auditor-locks.js'
import { effectiveAuditor } from './auditor-project.js'
import { appendAuditorRecord } from './auditor-records.js'
import { recordDeps, type AuditorRunDeps, type ResolvedTarget } from './auditor-run.js'
import { loadAuditorState } from './auditor-state.js'
import { effectiveProtectedList } from './branch-protection.js'
import { openSweepRepo, readRangeEntries } from './comment-sweep/git-reads.js'
import { specLabel } from './dialog-text.js'
import { agentReasonLine } from './gate-exceptions.js'
import { defaultGitExecutor, headFileReader, headUnreadable, type GitExecutor } from './git.js'
import { resolvePinned } from './integration-gate.js'
import { parsePackage } from './package-scripts.js'
import { readPhaseState } from './phase-scope.js'
import type { RsctConfig } from './project-root.js'
import { canonicalPath, unconfirmedDetail, worktreeTopOf } from './repo-anchor.js'
import { readRunAlone } from './run-alone.js'

const BLOCKS_LISTED = 5

function planLabel(identity: PlanIdentity): string {
  return `plan '${specLabel(identity.planSlug ?? 'not known on this machine', 80)}' (sha256 ${identity.planHash.slice(0, 12)})`
}

function stringList(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.every((v) => typeof v === 'string') ? (value as string[]) : undefined
}

type ProtectedAtHead = { ok: true; list: string[] } | { ok: false; reason: string }

function headLists(projectRoot: string): { ok: true; lists: string[][] } | { ok: false; reason: string } {
  const where = worktreeTopOf(projectRoot)
  if (where.state === 'unknown') return { ok: false, reason: unconfirmedDetail(where) }
  const top = where.top
  const readHead = headFileReader(where)
  const lists: string[][] = []
  for (let dir = canonicalPath(projectRoot); ; dir = dirname(dir)) {
    const head = readHead(relative(top, join(dir, '.rsct.json')).replace(/\\/g, '/'))
    if (head.state === 'failed') return { ok: false, reason: headUnreadable(head.said) }
    const parsed = head.state === 'present' ? parsePackage('.rsct.json', { kind: 'text', text: head.text }) : null
    if (parsed !== null) {
      const json = parsed.ok ? parsed.json : {}
      const branches = stringList(json.protected_branches)
      const extras = stringList(json.protected_patterns_extra)
      lists.push(effectiveProtectedList({ ...(branches !== undefined && { protected_branches: branches }), ...(extras !== undefined && { protected_patterns_extra: extras }) }).list)
    }
    if (relative(top, dir) === '' || dirname(dir) === dir) return { ok: true, lists }
  }
}

function integrationProtected(projectRoot: string, config: RsctConfig | null): ProtectedAtHead {
  const read = headLists(projectRoot)
  if (!read.ok) return { ok: false, reason: `the protected branches of the last commit could not be read, because ${read.reason}` }
  const atHead = read.lists.length > 0 ? read.lists : [effectiveProtectedList(undefined).list]
  return { ok: true, list: effectiveProtectedList(config ?? undefined).list.filter((name) => atHead.every((list) => list.includes(name))) }
}

function blockTitles(rejection: Record<string, unknown>): string[] {
  const findings = Array.isArray(rejection.findings) ? (rejection.findings as Array<Record<string, unknown>>) : []
  return findings.filter((f) => f.severity === 'block').map((f) => specLabel(String(f.title), 160))
}

export function resolveAcceptanceTarget(projectRoot: string, config: RsctConfig | null, source: string, deps: AuditorRunDeps = {}, executor: GitExecutor = defaultGitExecutor): ResolvedTarget {
  const auditor = effectiveAuditor(projectRoot)
  if (!auditor.enabled) return { ok: false, status: 'off', message: 'The auditor is off in this project ("auditor": {"enabled": true} in .rsct.json turns it on). Nothing was read or sent.' }
  const repo = openSweepRepo(projectRoot)
  if (repo === null) return { ok: false, status: 'unreadable', message: 'git could not open the repository, so RSCT cannot tell what to audit.' }
  const read = loadAuditorState(projectRoot, recordDeps(deps))
  if (read.unreadable !== null) return { ok: false, status: 'unreadable', message: `The auditor records could not be read (${read.unreadable}).` }
  const tip = resolvePinned(projectRoot, source, executor)
  const tree = tip === null ? null : readCommitTree(projectRoot, tip, executor)
  if (tip === null || tree === null) return { ok: false, status: 'unreadable', message: `'${specLabel(source, 120)}' is not a commit RSCT can read: pass the branch or commit the merge, rebase or push integrates.` }
  const protectedList = integrationProtected(projectRoot, config)
  if (!protectedList.ok) return { ok: false, status: 'unreadable', message: `RSCT cannot tell what is already integrated: ${protectedList.reason}.` }
  const base = integratedBase(projectRoot, protectedList.list, executor)
  if (base === null) return { ok: false, status: 'unreadable', message: 'git could not list the remotes, so RSCT cannot tell what is already integrated.' }
  const linked = linkedCommits(projectRoot, [tip], base.refs, read.records, executor)
  if (!linked.ok) return { ok: false, status: 'unreadable', message: `RSCT could not read the commits '${specLabel(source, 120)}' brings (${linked.reason}).` }
  if (linked.linked.byPlan.size === 0) {
    return { ok: false, status: 'not_required', message: `No commit '${specLabel(source, 120)}' brings beyond ${base.label} is linked to a plan (an RSCT-Plan line), so no acceptance is needed.` }
  }
  const candidates: Array<{ identity: PlanIdentity; hash: string; rejected: boolean }> = []
  for (const planHash of linked.linked.byPlan.keys()) {
    const identity = planIdentity(projectRoot, planHash, read.records, recordDeps(deps))
    if (identity.unreadable !== null) return { ok: false, status: 'unreadable', message: `The frozen copy of ${planLabel(identity)} could not be read (${identity.unreadable}); nothing was set aside. Try again when it can be read.` }
    if (identity.tier !== null && !auditor.tiers.includes(identity.tier)) continue
    const hash = acceptanceHash(tree, planHash)
    const standing = roleStanding(read, null, 'acceptance', hash)
    if (!standing.ok) candidates.push({ identity, hash, rejected: standing.rejection !== null })
  }
  if (candidates.length === 0) {
    return { ok: false, status: 'not_required', message: `Every plan the commits of '${specLabel(source, 120)}' are linked to already has its acceptance for this tree.` }
  }
  const pick = candidates.find((c) => !c.rejected) ?? candidates[0]!
  const from = diffBase(projectRoot, tip, base, protectedList.list, executor)
  const entries = readRangeEntries(repo, from?.sha ?? null, tip)
  if (entries === null) return { ok: false, status: 'unreadable', message: `git could not list what '${specLabel(source, 120)}' changes.` }
  const change: ChangeEntry[] = entries.map((e) => ({ status: e.status, path: e.path, blob: e.gitlink ? NESTED_REPOSITORY : e.blob }))
  const own = new Set(linked.linked.byPlan.get(pick.identity.planHash) ?? [])
  const other = [...new Set([...linked.linked.byPlan.entries()].filter(([plan]) => plan !== pick.identity.planHash).flatMap(([, commits]) => commits))].filter((c) => !own.has(c))
  return {
    ok: true,
    t: {
      role: 'acceptance',
      specSlug: pick.identity.specSlug,
      tier: pick.identity.tier ?? 'standard',
      artifactHash: pick.hash,
      plan: pick.identity.plan ?? { plan: null, spec: null },
      planMissing: pick.identity.plan === null,
      change,
      repo,
      records: read.records,
      rejections: read.rejections,
      frozenAt: -1,
      auditor,
      runAlone: readRunAlone(readPhaseState(projectRoot).state)?.active === true,
      range: {
        source,
        base: from?.sha ?? null,
        baseLabel: from?.label ?? 'the whole tree (no default branch found)',
        tip,
        tree,
        planHash: pick.identity.planHash,
        commits: { plan: [...own], other, unlinked: linked.linked.unlinked },
        subjects: linked.linked.subjects,
      },
    },
  }
}

export type AcceptanceRejectKind = 'auditor_acceptance_missing' | 'auditor_acceptance_rejected' | 'auditor_verdict_missing'

export interface AcceptanceAsk {
  action: 'push' | 'merge' | 'rebase' | 'squash'
  source: string
  tip: string
  exclude: readonly string[]
  excludeLabel: string
  mode: 'required' | 'when_closed'
  branch: string | null
  override: { reason: string } | undefined
}

export interface AcceptanceGate {
  refusal: { reject_kind: AcceptanceRejectKind; reason: string } | null
  facts: string[]
  reasons: string[]
  notices: PendingNotices
  afterDialog: (approved: boolean, channel: string | null, rejectKind: string | null) => void
}

export function acceptanceGate(projectRoot: string, config: RsctConfig | null, ask: AcceptanceAsk, deps: AuditorRunDeps = {}, executor: GitExecutor = defaultGitExecutor): AcceptanceGate | null {
  if (!effectiveAuditor(projectRoot).enabled) return null
  const notices = pendingNotices(projectRoot, deps)
  const facts: string[] = []
  const reasons: string[] = []
  const records: Array<() => void> = []
  const gate = (refusal: AcceptanceGate['refusal']): AcceptanceGate => ({
    refusal,
    facts,
    reasons,
    notices,
    afterDialog: (approved, channel, rejectKind) => {
      if (windowShown(approved, channel, rejectKind)) markNoticesShown(projectRoot, notices.shown, deps)
      if (approved) for (const write of records) write()
    },
  })
  const cannot = (why: string): AcceptanceGate =>
    gate({ reject_kind: 'auditor_verdict_missing', reason: `${why}, so RSCT cannot tell which plans this ${ask.action} brings need their acceptance. With the auditor on, the ${ask.action} needs it. No dialog was shown.` })
  const read = loadAuditorState(projectRoot, recordDeps(deps))
  const protectedList = integrationProtected(projectRoot, config)
  if (!protectedList.ok) return cannot(protectedList.reason)
  const base = integratedBase(projectRoot, protectedList.list, executor)
  if (base === null) return cannot('git could not list the remotes')
  const present = ask.exclude.filter((ref) => resolvePinned(projectRoot, ref, executor) !== null)
  const linked = linkedCommits(projectRoot, [ask.tip], [...present, ...base.refs], read.unreadable === null ? read.records : [], executor)
  if (!linked.ok) return cannot(`RSCT could not read the commits (${linked.reason})`)
  if (linked.linked.commits.length > 0 && read.unreadable !== null) return cannot(`the auditor records could not be read (${read.unreadable})`)
  const baseAt = base.refs.length > 0 ? resolvePinned(projectRoot, base.refs[0]!, executor) : null
  const counted = [baseAt !== null ? `${base.label} at ${baseAt.slice(0, 12)}` : 'no remote default branch', ...(present.length > 0 ? [ask.excludeLabel] : [])]
  facts.push(`Auditor: counted as already integrated, so not audited: ${counted.map((c) => specLabel(c, 120)).join('; ')}.`)
  if (linked.linked.unlinked.length > 0) {
    facts.push(`Auditor: ${linked.linked.unlinked.length} commit(s) this ${ask.action} brings are linked to no plan; no acceptance covers them.`)
  }
  if (linked.linked.byPlan.size === 0) return gate(null)
  const tree = readCommitTree(projectRoot, ask.tip, executor)
  if (tree === null) return cannot('git could not read the tree of the commit this action integrates')
  const auditor = effectiveAuditor(projectRoot)
  const missing: PlanIdentity[] = []
  const rejected: Array<{ identity: PlanIdentity; hash: string; rejection: Record<string, unknown> }> = []
  const skipped: Array<{ identity: PlanIdentity; open: number }> = []
  for (const planHash of linked.linked.byPlan.keys()) {
    const identity = planIdentity(projectRoot, planHash, read.records, recordDeps(deps))
    if (identity.unreadable !== null) return cannot(`the frozen copy of ${planLabel(identity)} could not be read (${identity.unreadable})`)
    if (identity.tier !== null && !auditor.tiers.includes(identity.tier)) continue
    if (ask.mode === 'when_closed') {
      const open = openItems(projectRoot, identity)
      if (open !== null && open > 0) {
        skipped.push({ identity, open })
        continue
      }
    }
    const hash = acceptanceHash(tree, planHash)
    const standing = roleStanding(read, null, 'acceptance', hash)
    if (standing.ok) {
      facts.push(
        `Acceptance of ${planLabel(identity)}: ${standing.via === 'self_review' ? "done by the agent itself, without guarantee (the auditor could not run)" : standing.via === 'released' ? 'rejected by the auditor, overridden by the developer' : 'approved by the auditor'}`,
      )
    } else if (standing.rejection !== null) rejected.push({ identity, hash, rejection: standing.rejection })
    else missing.push(identity)
  }
  if (missing.length > 0) {
    return gate({
      reject_kind: 'auditor_acceptance_missing',
      reason: `The acceptance has not run for ${missing.map(planLabel).join(', ')}, which this ${ask.action} brings. Call rsct_auditor_run with role "acceptance" and source "${specLabel(ask.source, 120)}" until each plan has its verdict, then ask again; when the auditor cannot run, its answer says how to do the role yourself. The developer can override only a rejection the auditor recorded. No dialog was shown.`,
    })
  }
  if (rejected.length > 0 && ask.override === undefined) {
    return gate({
      reject_kind: 'auditor_acceptance_rejected',
      reason: `The auditor rejected the acceptance of ${rejected.map((r) => `${planLabel(r.identity)}${blockTitles(r.rejection).length > 0 ? ` [${blockTitles(r.rejection).slice(0, BLOCKS_LISTED).join('; ')}]` : ''}`).join(', ')}. Fix each block in new commits and run the acceptance again, or ask the developer: pass dev_approval.override_auditor_acceptance: { reason } and they decide in the dialog. No dialog was shown.`,
    })
  }
  for (const r of rejected) {
    const titles = blockTitles(r.rejection)
    facts.push(`⚠ Acceptance of ${planLabel(r.identity)} REJECTED by the auditor; approving this dialog overrides it:`)
    facts.push(...titles.slice(0, BLOCKS_LISTED).map((t) => `  • ${t}`), ...(titles.length > BLOCKS_LISTED ? [`  … and ${titles.length - BLOCKS_LISTED} more block(s), in the auditor report`] : []))
  }
  for (const s of skipped) facts.push(`⚠ Acceptance did NOT run: ${planLabel(s.identity)} is open (${s.open} open item(s) in its progress file).`)
  if (rejected.length > 0 && ask.override !== undefined) {
    const override = ask.override
    reasons.push(...agentReasonLine("overriding the auditor's acceptance", override))
    records.push(() => {
      for (const r of rejected) {
        appendAuditorRecord(
          projectRoot,
          'released',
          r.identity.specSlug,
          { role: 'acceptance', artifact_hash: r.hash, verdict_sig: r.rejection.sig, findings: blockTitles(r.rejection), reason: override.reason, reason_by: 'agent', manifest: null, plan_hash: r.identity.planHash },
          recordDeps(deps),
        )
      }
      appendAuditorRecord(
        projectRoot,
        'acceptance_overridden',
        null,
        { tree, plan_hashes: rejected.map((r) => r.identity.planHash), reason: override.reason, verdict_sigs: rejected.map((r) => r.rejection.sig), action: ask.action },
        recordDeps(deps),
      )
    })
  }
  if (skipped.length > 0) {
    records.push(() => {
      appendAuditorRecord(projectRoot, 'acceptance_skipped', null, { plan_hashes: skipped.map((s) => s.identity.planHash), branch: ask.branch, open_items: skipped.reduce((n, s) => n + s.open, 0) }, recordDeps(deps))
    })
  }
  return gate(null)
}

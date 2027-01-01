import { join, relative } from 'node:path'
import { z } from 'zod/v3'
import type { Tool } from '@modelcontextprotocol/sdk/types.js'
import { resolveProjectRoot, type RsctConfig } from '../lib/project-root.js'
import { findActivePlan, findPlanFileBySlug } from '../lib/plan.js'
import {
  defaultGitExecutor,
  headFileReader,
  getStagedPaths,
  getTreeDiffPaths,
  gitCommit,
  readCommittedTree,
  readGitState,
  NO_GIT_STATE,
  readHeadBirth,
  readHeadRef,
  resolveCommit,
  readStagedTreeState,
  baseTreeOf,
  branchRef,
  sameStagedTreeState,
  type GitExecutor,
  type GitState,
  type HeadFile,
} from '../lib/git.js'
import { worktreeTopOf } from '../lib/repo-anchor.js'
import { deriveAuditCeiling } from '../lib/free-commit.js'
import {
  checkStagedSweep,
  driftCovered,
  ledgerEntries,
  stampLedger,
  sweepEntry,
  verifyCommittedSweep,
  type StagedSweepCheck,
} from '../lib/comment-sweep/review.js'
import {
  checkStagedDeadCode,
  readDeadCodeKeeps,
  type StagedDeadCodeCheck,
} from '../lib/dead-code/review-gate.js'
import {
  effectiveProtectedList,
  isProtectedBranch,
} from '../lib/branch-protection.js'
import {
  compileExtraPatterns,
  scanDiffForSecrets,
  type SecretFinding,
} from '../lib/secrets.js'
import { scanCommits, scanTreeDiff } from '../lib/staged-scan.js'
import { armDriftForFindings, unapprovedFindings } from '../lib/integration-gate.js'
import {
  DevApprovalSchema,
  recordConsumedApproval,
  type DevApproval,
  type FabricationSignal,
} from '../lib/dev-approval.js'
import {
  appendAuditEntry,
  auditFields,
  readableAuditPath,
} from '../lib/audit-log.js'
import { evaluateInstallAdvisory } from '../lib/install-advisory.js'
import {
  describeRetention,
  previewRetention,
  pruneAuditLog,
  retentionDialogLine,
} from '../lib/audit-retention.js'
import {
  evaluateSettingsDrift,
  hashSettingsFile,
  readBaselineFromLog,
  readTextOrNull,
  SETTINGS_REL_PATH,
} from '../lib/settings-drift.js'
import { checkCommitMessage } from '../lib/commit-message.js'
import {
  promptYesNo,
  type DialogOptions,
  type DialogResult,
} from '../lib/os-dialog.js'
import {
  gateRequest,
  type GateChannel,
  type GateRejectKind,
} from '../lib/request-gate.js'
import {
  evaluateBootstrapMarker,
  readPhaseState,
  refuseUnreadableState,
  writePhaseState,
  type BootstrapMarker,
  type PhaseState,
  type PlanAuthorizationBlock,
} from '../lib/phase-scope.js'
import { describePending, readHomeRunAlone, readRunAlone } from '../lib/run-alone.js'
import { tokenProof } from '../lib/auditor-locks.js'
import { recordDeps, type AuditorRunDeps } from '../lib/auditor-run.js'
import { bindCommit, blankMessage, mentionsPlanTrailer, planTrailer, withPlanTrailer } from '../lib/auditor-link.js'
import { isTokenMintRecorded } from '../lib/plan-token-record.js'
import {
  readToken,
  validateToken,
  consumeTokenAction,
  tokenExpiryMs,
  type TokenInvalidReason,
} from '../lib/plan-authorization.js'
import { confirmedTopologyMode } from '../lib/topology.js'
import { CONTRACT_GATE_INACTIVE_LINE, gatherContractFacts, universeFactsChanged } from '../lib/contract-facts.js'
import { gateDialogFooter, anchorHints, unconfirmedAnchorReason } from '../lib/gate-dialog.js'
import { committedMemory, committedMemoryLines } from '../lib/memory-ask.js'
import { auditorCommitFacts, auditorCommitLines, effectiveAuditor } from '../lib/auditor-project.js'
import { DIALOG_PATH_LIMIT, commitMessageView, specLabel } from '../lib/dialog-text.js'
import {
  agentReasonLine,
  contractSurfaceLines,
  protectedBranchLine,
  secretFindingLines,
} from '../lib/gate-exceptions.js'
import { syncForGate, type UniverseFetcher } from '../lib/universe-sync.js'
import { baselineEntry, checkGitPrograms, programsDialogLines, programsStillSame } from '../lib/git-programs.js'

const STAGED_PATHS_UNREADABLE =
  'git could not list the files this commit carries, so the commit is refused rather than let through unchecked — retry, or the developer commits this by hand in their own terminal'

const STAGED_STATE_UNREADABLE =
  'git could not record what is staged for this commit, so it is refused rather than committed unchecked — retry, or the developer commits this by hand in their own terminal'

const BRANCH_MOVED =
  'the branch changed while this commit was being prepared, so the branch checked and shown is not the one git would commit on — look at git status and ask again'

interface CommitOverrides {
  branch?: { reason: string } | undefined
  secrets?: { reason: string } | undefined
  contract?: { reason: string } | undefined
}

interface CommitContractFacts {
  mode: ContractCheckResult['mode']
  ids: string[]
  consumers: string[]
  inactive: boolean
}

function commitExceptionLines(
  projectRoot: string,
  facts: {
    branchLabel: string
    branchProtected: boolean
    findings: readonly SecretFinding[]
    contract: CommitContractFacts
    overrides: CommitOverrides
  },
): { facts: string[]; reasons: string[] } {
  const lines: string[] = []
  if (facts.branchProtected) lines.push(protectedBranchLine(facts.branchLabel, 'committing here'))
  lines.push(...secretFindingLines(projectRoot, 'commit', facts.findings))
  lines.push(...contractSurfaceLines(projectRoot, 'commit', 'This commit changes', facts.contract.ids, facts.contract.consumers))
  if (facts.contract.inactive) {
    lines.push(CONTRACT_GATE_INACTIVE_LINE)
  }
  const reasons = [
    ...agentReasonLine('the protected branch', facts.branchProtected ? facts.overrides.branch : undefined),
    ...agentReasonLine('the secret findings', facts.findings.length > 0 ? facts.overrides.secrets : undefined),
    ...agentReasonLine('the contract surface', facts.contract.ids.length > 0 ? facts.overrides.contract : undefined),
  ]
  return { facts: lines, reasons }
}

export const requestCommitInputSchema = z
  .object({
    project_root: z
      .string()
      .optional()
      .describe('Optional absolute path to override project root detection. The SHARED anchors (audit log, approval anti-reuse store) resolve at the GIT REPOSITORY this path sits in, not at the path itself — a subdirectory cannot present its own budget, lock or history for commits that land in the parent.'),
    message: z
      .string()
      .min(1, 'commit message required')
      .describe('Commit message to pass to `git commit -m`.'),
    dev_approval: z
      .unknown()
      .optional()
      .describe(
        'The dev_approval payload (timestamp, action_scope, reason). OPTIONAL: when present, the per-action §C gate runs (schema/skew/anti-reuse/fabrication). When ABSENT, the commit is authorized by an active plan-scoped batch token (mint one with rsct_plan_authorize) — but the token NEVER bypasses branch protection or the secrets scan (the token path carries no overrides). To avoid the soft `scope_mismatch` fabrication signal, make `action_scope`/`reason` mirror the ACTUAL staged diff.',
      ),
  })
  .strict()

export type RequestCommitInput = z.infer<typeof requestCommitInputSchema>

export type RequestCommitStatus = 'committed' | 'committed_with_drift' | 'rejected' | 'mutation_failed'

export type RequestCommitRejectKind =
  | GateRejectKind
  | 'protected_branch'
  | 'secrets'
  | 'secrets_unreadable'
  | 'staged_paths_unreadable'
  | 'staged_state_unreadable'
  | 'staged_changed'
  | 'contract_surface'
  | 'plan_token_invalid'
  | 'message_too_long'
  | 'plan_trailer_in_message'
  | 'review_missing'
  | 'comments_present'
  | 'migration_reverted'
  | 'review_drift'
  | 'review_unreadable'
  | 'dead_code_staged'
  | 'run_alone_pending'
  | 'programs_unreadable'
  | 'programs_changed'
  | 'programs_moved'
  | 'universe_changed'
  | 'memory_changed'
  | 'auditor_changed'
  | 'auditor_unreviewed'

export type CommitAuthVia = 'dev_approval' | 'plan_token'

export type CommitChannel = GateChannel | 'plan_token'

export interface ContractCheckResult {
  mode: 'mono' | 'monorepo' | 'multi-repo' | null
  touched: string[]
  consumers: string[]
  override_used: boolean
}

export interface RequestCommitOutput {
  status: RequestCommitStatus
  branch: string | null
  channel: CommitChannel | null
  authorized_via: CommitAuthVia | null
  reject_kind: RequestCommitRejectKind | null
  reason: string | null
  fabrication_signals: FabricationSignal[]
  sha_before: string | null
  sha_after: string | null
  branch_check: {
    protected: boolean
    override_used: boolean
  }
  secrets_check: {
    findings_count: number
    findings: SecretFinding[]
    override_used: boolean
  }
  contract_check?: ContractCheckResult | null
  plan_token?: {
    plan_slug: string
    actions_used: number
    max_actions: number
    expires_at: string
  } | null
  bootstrap_marker?: BootstrapMarker | null
  audit_path: string | null
  audit_error: string | null
  anti_replay_persisted: boolean | null
  anti_replay_error: string | null
  hints: string[]
}

export interface RequestCommitInternal {
  auditorDeps?: AuditorRunDeps
  gitExecutor?: GitExecutor
  universeFetcher?: UniverseFetcher
  promptFn?: (options: DialogOptions) => Promise<DialogResult>
  now?: Date
  gitStateOverride?: GitState
  stagedDiffOverride?: string
  stagedPathsOverride?: string[]
  secretsScanTimeoutMs?: number
  auditWriter?: typeof appendAuditEntry
  approvalRecorder?: typeof recordConsumedApproval
  shippedScriptsDir?: string | null
  retention?: typeof pruneAuditLog
  afterStagedStateRecorded?: () => void
}

function runRetention(
  prune: typeof pruneAuditLog,
  projectRoot: string,
  config: RsctConfig | undefined,
  now: Date,
): string | null {
  try {
    return describeRetention(prune(projectRoot, config?.audit, now))
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    return `Audit log retention (ADR-025): the cut did not run (${detail}); a later commit retries it.`
  }
}

export const requestCommitTool: Tool = {
  name: 'rsct_request_commit',
  description:
    "§C-gated commit. While git cannot confirm which repository the folder belongs to, every commit is refused first, before any other check and any dialog (anchor_unconfirmed). REVIEW gate (every tier, every authorization path, checked before any dialog and again right before git commit): each staged code file must match a version stamped by a completed rsct_phase_review_complete and carry no comment (reject_kind review_missing / comments_present / migration_reverted); a pre-commit hook that slips in unreviewed code returns committed_with_drift and blocks further commits (review_drift) until a REVIEW covers it. Dead-code gate at the same two points (JavaScript/TypeScript): the STAGED bytes of each staged code file are scanned against the whole index — never the working tree — for a declared symbol nothing references, its own file included; one rejects (dead_code_staged) unless a completed REVIEW recorded the developer keeping it, which counts only when its audit line exists and the declaration bytes are unchanged. A hook that adds a dead symbol lands as committed_with_drift. Symbols the scan cannot settle are reported in hints, never passed silently. RUN ALONE: while a run_alone record exists in .rsct/phase-state.json (the developer chose run alone at rsct_phase_code_start), every commit is refused (run_alone_pending) before any dialog and before a batch token is read, until rsct_phase_review_complete approves each phase that closed on its own and the REVIEW itself. Commits with no code file pass both gates untouched, with two exceptions: an armed review_drift lock blocks them too, and an unreadable .rsct/phase-state.json rejects every commit (review_unreadable) until the file is repaired or deleted, because the REVIEW ledger and the drift record live in it. Authorization is EITHER a per-action dev_approval (validated for schema/skew/anti-reuse/fabrication) answered by the developer in a FORCED OS dialog — trust_allowed_for does not apply to commits, and with no dialog channel the commit is refused — OR — when dev_approval is omitted — an active plan-scoped batch token minted by rsct_plan_authorize (covers commit only; auto-revokes on branch switch / plan completion / expiry / exhaustion). Both paths run INV-5 branch and INV-6 secrets checks; the token path carries NO overrides, so a protected branch or any secret finding still rejects (fall back to a per-action dev_approval with the override). These checks and the contract gate run BEFORE the dialog: a check that needs an exception the request does not carry is refused before any dialog opens, and the dialog lists each exception it approves (the protected branch, each secret finding as file:line and rule, never the value, the contract surfaces and their declared consumers) before the agent's reasons and the commit message. The secrets scan reads the staged diff as git will commit it (attributes, diff drivers, repository config and git replace refs cannot hide content); the REVIEW sweep reads the staged tree recorded for the approval, not the live index; a commit that lands while git commit reports a failure (a commit made during the attempt) is checked as one that succeeded: what it carries is scanned for secrets, and unreviewed code or findings no dialog showed arm review_drift; a read that fails refuses (secrets_unreadable / staged_paths_unreadable / staged_state_unreadable). Before the dialog it also lists every file in the hooks folder git runs and every configured key that runs a program (ssh command, credential helper, filters, merge drivers, signing, remote programs, transport helpers, the gc hook), with its origin and URL credentials masked, marking what is new or changed since the last approved call; the list is read again right before git commit runs (programs_moved), and a list that cannot be read refuses (programs_unreadable). A plan token never covers a new or changed entry (programs_changed). The contract gate reads every .rsct.json from the project folder to the repository top (working tree and HEAD, at their strictest), the universe they name plus the one read at the last approved commit, and in each its working tree, HEAD, fetched upstream and the fetched default branch; in a multi-repo project the universe is fetched first, with no dialog, and when that fails the commit goes on and the dialog and hints say so (rsct_universe_sync); the dialog shows disagreements and what changed since the last approved commit, and a plan token never covers such a change (universe_changed). With the project memory on (\"memory\" in any .rsct.json from the project folder or the file up to the repository top, in the working copy or in HEAD), the dialog lists the memory files the commit carries (documentation/knowledge/, documentation/decisions.md, docs/decisions.md), and a plan token never covers them (memory_changed). A commit that changes the \"auditor\" block of a .rsct.json gets a line in the dialog, and a plan token never covers one that switches the auditor off or loosens it (auditor_changed). With the auditor on, a task whose frozen plan has a hash (a plan or spec file) and a tier the auditor covers gets the line RSCT-Plan: sha256:<plan hash> at the end of the message, written by RSCT and shown in the dialog; a message that brings a line with that key itself is refused (plan_trailer_in_message), and a line a commit-msg hook removed is recorded and reported in the hints. With the auditor on, a plan token covers a commit only when every file it carries, at those exact bytes, is in a change of the current task, since its code start, that the auditor's reviewer approved or the developer released, and neither its qa nor its reviewer was the agent's own review (auditor_unreviewed): a file changed after the verdict, a submodule pointer, a file mode or a new executable file needs the dialog. The staged tree, HEAD and branch are checked again right before git commit (staged_changed), and a commit that a git hook changed after the approval returns committed_with_drift with the changed paths, how many secret findings they carry and how to undo the commit; the code files among them are locked by review_drift as above. The branch is read from HEAD, so the first commit on a protected branch needs override_protected_branch too; a branch switched while the commit is prepared refuses (staged_changed). On rejection nothing is consumed — dev can add an override and retry with the same payload. Audit log entry written on every outcome. RETENTION: about once a day, a commit that LANDED also removes audit-log lines older than 10 days, from the top of the file down — a refused or unapproved call removes nothing. Kept whatever their age: the entries a gate can still use, the entries named as an override, skip, degraded check or bypass, and the newest of each repeating state record. The hints report every cut and an audit.pruned entry records it. The approval dialog forecasts the cut only when it reaches entries older than 20 days; a commit under a plan token shows no dialog and so no forecast.",
  inputSchema: {
    type: 'object',
    properties: {
      project_root: {
        type: 'string',
        description: 'Optional absolute path to override project root detection. The SHARED anchors (audit log, approval anti-reuse store) resolve at the GIT REPOSITORY this path sits in, not at the path itself — a subdirectory cannot present its own budget, lock or history for commits that land in the parent.',
      },
      message: {
        type: 'string',
        description:
          'Commit message. Keep it to 15 non-empty lines at most (blank lines are not counted): what changed and why, not a file-by-file narration of the diff. Over that, the call is rejected with `message_too_long` before any approval is requested. A project can raise the cap with `commit_message_max_lines` in .rsct.json.',
      },
      dev_approval: {
        type: 'object',
        description:
          'OPTIONAL dev_approval payload (timestamp, action_scope, reason, optional overrides). Omit to authorize via an active plan token (rsct_plan_authorize).',
      },
    },
    required: ['message'],
    additionalProperties: false,
  },
}

function planTokenRejectReason(reason: TokenInvalidReason): string {
  switch (reason) {
    case 'absent':
      return 'no dev_approval and no active plan token — pass a dev_approval, or mint a batch token with rsct_plan_authorize'
    case 'not_covered':
      return 'the active plan token does not cover commit'
    case 'expired':
      return 'the plan token has expired — re-authorize with rsct_plan_authorize'
    case 'branch_mismatch':
      return 'the plan token was minted for a different branch (tokens auto-revoke on branch switch) — re-authorize on this branch or pass a per-action dev_approval'
    case 'plan_gone':
      return "the plan token's plan_<slug>.md file no longer exists — re-authorize with rsct_plan_authorize"
    case 'plan_complete':
      return "the plan token's plan is marked complete — re-authorize if work continues"
    case 'exhausted':
      return 'the plan token reached its max_actions budget — mint a fresh token with rsct_plan_authorize'
    case 'unrecorded':
      return 'the audit log holds no plan_authorize.authorized line for this plan token, so it was not minted by an approved rsct_plan_authorize — commit with a per-action dev_approval, or ask the developer to authorize again'
  }
}

function sameToken(a: PlanAuthorizationBlock | null, b: PlanAuthorizationBlock): boolean {
  return (
    a !== null &&
    a.plan_slug === b.plan_slug &&
    a.branch === b.branch &&
    a.authorized_at === b.authorized_at &&
    a.actions_used === b.actions_used
  )
}

function settingsBaseline(projectRoot: string, config: RsctConfig | undefined): ReturnType<typeof readBaselineFromLog> {
  const path = readableAuditPath(projectRoot, config?.audit)
  return path === null ? null : readBaselineFromLog(readTextOrNull(path) ?? '')
}

function settingsAtHead(projectRoot: string): HeadFile {
  const where = worktreeTopOf(projectRoot)
  if (where.state === 'unknown') return { state: 'failed', said: where.said }
  return headFileReader(where.top)(relative(where.top, join(projectRoot, SETTINGS_REL_PATH)).replace(/\\/g, '/'))
}

export async function requestCommitHandler(
  rawInput: unknown,
  internal: RequestCommitInternal = {},
): Promise<RequestCommitOutput> {
  const input = requestCommitInputSchema.parse(rawInput ?? {})
  const resolution = resolveProjectRoot(input.project_root)
  const projectRoot = resolution.root
  const config: RsctConfig | undefined = resolution.config ?? undefined
  const gitExecutor = internal.gitExecutor ?? defaultGitExecutor
  const promptFn = internal.promptFn ?? promptYesNo
  const now = internal.now ?? new Date()
  const refused = unconfirmedAnchorReason(projectRoot, 'commit')
  const gitState = internal.gitStateOverride ?? (refused === null ? readGitState(projectRoot) : NO_GIT_STATE)
  const branchLabel = gitState.branch ?? '<no-branch>'
  const appendAudit = internal.auditWriter ?? appendAuditEntry
  const recordApproval = internal.approvalRecorder ?? recordConsumedApproval

  const advisories: string[] = []
  advisories.push(...anchorHints(projectRoot, config?.audit))
  const withAdvisories = (hints: string[]): string[] => [...advisories, ...hints]

  const installAdvisory = evaluateInstallAdvisory({
    projectRoot,
    rsctInstalled: resolution.rsct_installed,
    projectVersion: config?.rsct_version ?? null,
    auditConfig: config?.audit,
    tool: 'rsct_request_commit',
    auditWriter: appendAudit,
  })
  if (installAdvisory.hint) advisories.unshift(installAdvisory.hint)

  const rejectWith = (
    reject_kind: RequestCommitRejectKind,
    reason: string,
    context: {
      via: CommitAuthVia | null
      channel: CommitChannel | null
      signals: FabricationSignal[]
      auditExtra?: Record<string, unknown>
      shape?: Partial<Pick<RequestCommitOutput, 'branch_check' | 'secrets_check' | 'contract_check'>>
    },
  ): RequestCommitOutput => {
    const audit = appendAudit(
      projectRoot,
      {
        event: 'request_commit.rejected',
        tool: 'rsct_request_commit',
        reject_kind,
        reason,
        branch: gitState.branch,
        ...(context.via !== null && { channel: context.channel, authorized_via: context.via }),
        ...context.auditExtra,
      },
      config?.audit,
    )
    return {
      status: 'rejected',
      branch: gitState.branch,
      channel: context.channel,
      authorized_via: context.via,
      reject_kind,
      reason,
      fabrication_signals: context.signals,
      sha_before: gitState.head_sha,
      sha_after: null,
      branch_check: { protected: false, override_used: false },
      secrets_check: { findings_count: 0, findings: [], override_used: false },
      ...context.shape,
      plan_token: null,
      ...auditFields(audit),
      anti_replay_persisted: null,
      anti_replay_error: null,
      hints: withAdvisories([reason]),
    }
  }
  const earlyReject = (reject_kind: RequestCommitRejectKind, reason: string): RequestCommitOutput => {
    return rejectWith(reject_kind, reason, { via: null, channel: null, signals: [] })
  }
  if (refused !== null) return earlyReject('anchor_unconfirmed', refused)

  if (resolution.rsct_installed) {
    const stagedForDrift = internal.stagedPathsOverride ?? getStagedPaths(projectRoot)
    if (stagedForDrift === null) return earlyReject('staged_paths_unreadable', STAGED_PATHS_UNREADABLE)
    const drift = evaluateSettingsDrift({
      currentHash: hashSettingsFile(projectRoot),
      baseline: settingsBaseline(projectRoot, config),
      staged: stagedForDrift.includes(SETTINGS_REL_PATH),
      currentText: readTextOrNull(join(projectRoot, '.claude', 'settings.json')),
      head: settingsAtHead(projectRoot),
    })
    if (drift.hint) {
      advisories.push(drift.hint)
      appendAudit(
        projectRoot,
        {
          event: 'settings.drift_detected',
          tool: 'rsct_request_commit',
          added_count: drift.added_entries.length,
          excerpt: drift.added_entries[0]?.slice(0, 80) ?? null,
        },
        config?.audit,
      )
    }
  }

  const messageCheck = checkCommitMessage(input.message, config)
  if (!messageCheck.ok) {
    const audit = appendAudit(
      projectRoot,
      {
        event: 'request_commit.rejected',
        tool: 'rsct_request_commit',
        reject_kind: 'message_too_long',
        reason: messageCheck.reason,
        branch: gitState.branch,
        message_lines: messageCheck.lines,
        message_limit: messageCheck.limit,
      },
      config?.audit,
    )
    return {
      status: 'rejected',
      branch: gitState.branch,
      channel: null,
      authorized_via: null,
      reject_kind: 'message_too_long',
      reason: messageCheck.reason,
      fabrication_signals: [],
      sha_before: gitState.head_sha,
      sha_after: null,
      branch_check: { protected: false, override_used: false },
      secrets_check: { findings_count: 0, findings: [], override_used: false },
      plan_token: null,
      ...auditFields(audit),
      anti_replay_persisted: null,
      anti_replay_error: null,
      hints: withAdvisories([messageCheck.reason ?? 'commit message too long']),
    }
  }

  if (effectiveAuditor(projectRoot).enabled && mentionsPlanTrailer(input.message)) {
    return earlyReject(
      'plan_trailer_in_message',
      'the message carries an RSCT-Plan line: with the auditor on, RSCT writes that line itself (the hash of the frozen plan) — remove it from the message and ask again. No commit was made and no dialog was shown.',
    )
  }
  const link = planTrailer(projectRoot, recordDeps(internal.auditorDeps ?? {}))
  const trailed = link.state === 'linked' && !blankMessage(input.message)
  const message = link.state === 'linked' && trailed ? withPlanTrailer(input.message, link.trailer) : input.message
  const linkLines = link.state === 'unreadable' ? [`⚠ Auditor: the records could not be read (${link.reason}), so this commit carries no RSCT-Plan line and no acceptance will know its plan.`] : []

  const localRunAlone = readRunAlone(readPhaseState(projectRoot).state)
  const atHome = localRunAlone === null ? readHomeRunAlone(projectRoot) : null
  if (atHome !== null && 'unknown' in atHome) return earlyReject('anchor_unconfirmed', `${atHome.unknown}. No commit was made and no dialog was shown.`)
  const runAlone = localRunAlone ?? atHome?.block ?? null
  if (runAlone !== null) {
    const reason =
      `a task run alone (spec '${runAlone.spec_slug}') is not approved yet${runAlone.pending.length > 0 ? ` — waiting for the developer: ${describePending(runAlone.pending)}` : ''}. Its REVIEW must be approved first: call rsct_phase_review_complete when the developer is back. No commit was made and no dialog was shown.`
    const audit = appendAudit(
      projectRoot,
      {
        event: 'request_commit.rejected',
        tool: 'rsct_request_commit',
        reject_kind: 'run_alone_pending',
        reason,
        branch: gitState.branch,
        run_alone_pending: runAlone.pending.map((p) => p.phase),
      },
      config?.audit,
    )
    return {
      status: 'rejected',
      branch: gitState.branch,
      channel: null,
      authorized_via: null,
      reject_kind: 'run_alone_pending',
      reason,
      fabrication_signals: [],
      sha_before: gitState.head_sha,
      sha_after: null,
      branch_check: { protected: false, override_used: false },
      secrets_check: { findings_count: 0, findings: [], override_used: false },
      plan_token: null,
      ...auditFields(audit),
      anti_replay_persisted: null,
      anti_replay_error: null,
      hints: withAdvisories([reason]),
    }
  }

  const runSweepCheck = async (tree: string | null): Promise<StagedSweepCheck> => {
    const read = readPhaseState(projectRoot)
    const refusal = refuseUnreadableState(projectRoot, read)
    if (refusal && !refusal.ok && refusal.reason === 'unreadable_state') {
      return { ok: false, reject_kind: 'review_unreadable', reason: `${refusal.error} No commit was made.`, paths: [] }
    }
    const sweepState = read.state
    const ceiling = deriveAuditCeiling(projectRoot, config ?? null)
    return checkStagedSweep({
      projectRoot,
      options: { sqlDialect: config?.sql_dialect, shippedScriptsDir: internal.shippedScriptsDir },
      ledger: sweepState?.review_sweep,
      drift: sweepState?.review_drift,
      unverifiedDecisions: ceiling.unverifiedDecisions,
      legacyBaselineDecisions: ceiling.legacyBaselineDecisions,
      headUnborn: ceiling.legacyBaselineDecisions.size > 0 && readHeadBirth(projectRoot).status === 'unborn',
      tree,
    })
  }
  const rejectSweep = (check: Extract<StagedSweepCheck, { ok: false }>, stage: 'before_authorization' | 'before_commit'): RequestCommitOutput => {
    const audit = appendAudit(
      projectRoot,
      {
        event: 'request_commit.rejected',
        tool: 'rsct_request_commit',
        reject_kind: check.reject_kind,
        reason: check.reason,
        branch: gitState.branch,
        paths: check.paths,
        stage,
      },
      config?.audit,
    )
    return {
      status: 'rejected',
      branch: gitState.branch,
      channel: null,
      authorized_via: null,
      reject_kind: check.reject_kind,
      reason: check.reason,
      fabrication_signals: [],
      sha_before: gitState.head_sha,
      sha_after: null,
      branch_check: { protected: false, override_used: false },
      secrets_check: { findings_count: 0, findings: [], override_used: false },
      plan_token: null,
      ...auditFields(audit),
      anti_replay_persisted: null,
      anti_replay_error: null,
      hints: withAdvisories([check.reason]),
    }
  }
  const runDeadCodeCheck = async (
    entries: ReadonlyArray<{ path: string; unverified: boolean }>,
  ): Promise<StagedDeadCodeCheck> => {
    const paths = entries.map((entry) => entry.path)
    const ceiling = deriveAuditCeiling(projectRoot, config ?? null)
    try {
      return await checkStagedDeadCode({
        projectRoot,
        stagedPaths: paths,
        publicApi: config?.public_api,
        keeps: readDeadCodeKeeps(readPhaseState(projectRoot).state?.dead_code_keeps),
        keepDecisions: ceiling.deadCodeKeepDecisions,
        publicApiApprovals: ceiling.publicApiApprovals,
        exempt: entries.filter((entry) => entry.unverified).map((entry) => entry.path),
      })
    } catch (error) {
      const reason = `the dead-code check failed: ${error instanceof Error ? error.message : String(error)}`
      return { ok: false, reject_kind: 'dead_code_staged', reason, hints: [reason], paths }
    }
  }
  const rejectDeadCode = (
    check: Extract<StagedDeadCodeCheck, { ok: false }>,
    stage: 'before_authorization' | 'before_commit',
  ): RequestCommitOutput => {
    const audit = appendAudit(
      projectRoot,
      {
        event: 'request_commit.rejected',
        tool: 'rsct_request_commit',
        reject_kind: check.reject_kind,
        reason: check.reason,
        branch: gitState.branch,
        paths: check.paths,
        stage,
      },
      config?.audit,
    )
    return {
      status: 'rejected',
      branch: gitState.branch,
      channel: null,
      authorized_via: null,
      reject_kind: check.reject_kind,
      reason: check.reason,
      fabrication_signals: [],
      sha_before: gitState.head_sha,
      sha_after: null,
      branch_check: { protected: false, override_used: false },
      secrets_check: { findings_count: 0, findings: [], override_used: false },
      plan_token: null,
      ...auditFields(audit),
      anti_replay_persisted: null,
      anti_replay_error: null,
      hints: withAdvisories([check.reason, ...check.hints]),
    }
  }

  const approvedState = await readStagedTreeState(projectRoot)
  const baseTree = approvedState?.tree ? baseTreeOf(projectRoot, approvedState.head) : null
  if (approvedState === null || (approvedState.tree !== null && baseTree === null)) {
    return earlyReject('staged_state_unreadable', STAGED_STATE_UNREADABLE)
  }
  if (approvedState.tree !== null && approvedState.ref !== branchRef(gitState.branch)) {
    return earlyReject('staged_changed', BRANCH_MOVED)
  }
  internal.afterStagedStateRecorded?.()

  const sweepBefore = await runSweepCheck(approvedState.tree)
  if (!sweepBefore.ok) return rejectSweep(sweepBefore, 'before_authorization')
  const deadBefore = await runDeadCodeCheck(sweepBefore.checked)
  if (!deadBefore.ok) return rejectDeadCode(deadBefore, 'before_authorization')
  const { list: protectedList } = effectiveProtectedList(config)
  const branchProtected = isProtectedBranch(gitState.branch, protectedList)
  const extras = compileExtraPatterns(config?.secrets_extra_patterns ?? []).compiled
  const scan =
    internal.stagedDiffOverride !== undefined
      ? { ok: true as const, findings: scanDiffForSecrets(internal.stagedDiffOverride, extras) }
      : approvedState.tree === null || baseTree === null
        ? { ok: true as const, findings: [] }
        : await scanTreeDiff(projectRoot, baseTree, approvedState.tree, extras, internal.secretsScanTimeoutMs)
  if (!scan.ok) {
    return earlyReject(
      'secrets_unreadable',
      `the secrets scan could not read what this commit carries (${scan.reason}), so it is refused rather than let through unscanned — split the commit, or the developer commits this by hand in their own terminal`,
    )
  }
  const findings = scan.findings
  const sync = syncForGate({ projectRoot, config: config ?? null, executor: gitExecutor, auditWriter: appendAudit, now, fetcher: internal.universeFetcher }, 'a commit')
  advisories.push(...sync.lines)
  const readPaths = (): string[] | null =>
    internal.stagedPathsOverride ??
    (approvedState.tree === null || baseTree === null ? [] : getTreeDiffPaths(projectRoot, baseTree, approvedState.tree))
  const universe = gatherContractFacts({
    projectRoot,
    config: config ?? null,
    readPaths,
    executor: gitExecutor,
    ...(config?.audit !== undefined && { auditConfig: config.audit }),
  })
  const memory = committedMemory(projectRoot, readPaths)
  if (universe === null || memory === null) return earlyReject('staged_paths_unreadable', STAGED_PATHS_UNREADABLE)
  if ('unreadable' in memory) return earlyReject('staged_paths_unreadable', memory.unreadable)
  const auditorChange = auditorCommitFacts(
    projectRoot,
    readPaths(),
    approvedState.tree === null || baseTree === null ? null : { base: baseTree, tree: approvedState.tree },
    gitExecutor,
  )
  if (auditorChange === null) return earlyReject('staged_paths_unreadable', STAGED_PATHS_UNREADABLE)
  const contractFacts: CommitContractFacts = {
    mode: universe.multiRepo ? 'multi-repo' : confirmedTopologyMode(config ?? null),
    ids: universe.ids,
    consumers: universe.consumers,
    inactive: universe.multiRepo && universe.inactive,
  }
  const programs = checkGitPrograms(projectRoot, gitExecutor, config?.audit)
  if (!programs.ok) {
    return earlyReject(
      'programs_unreadable',
      `${programs.reason}, so the hooks and programs git would run inside this commit cannot be listed for the developer — the commit is refused; the developer commits this by hand in their own terminal`,
    )
  }
  const freshPrograms = programs.fresh

  const uncovered = (
    overrides: CommitOverrides,
    via: CommitAuthVia | null,
    ch: CommitChannel | null,
    signals: FabricationSignal[],
  ): RequestCommitOutput | null => {
    const tokenPath = via === 'plan_token'
    const refuse = (
      reject_kind: RequestCommitRejectKind,
      reason: string,
      auditExtra: Record<string, unknown>,
      shape: Pick<RequestCommitOutput, 'branch_check' | 'secrets_check'> & Partial<Pick<RequestCommitOutput, 'contract_check'>>,
    ): RequestCommitOutput => rejectWith(reject_kind, reason, { via, channel: ch, signals, auditExtra, shape })
    if (branchProtected && !overrides.branch) {
      return refuse(
        'protected_branch',
        `branch '${branchLabel}' is protected — ${
          tokenPath
            ? 'a plan authorization never covers protected branches; commit with a per-action dev_approval that includes override_protected_branch: { reason }'
            : 'pass dev_approval.override_protected_branch: { reason } to proceed'
        }`,
        {},
        { branch_check: { protected: true, override_used: false }, secrets_check: { findings_count: 0, findings: [], override_used: false } },
      )
    }
    if (findings.length > 0 && !overrides.secrets) {
      return refuse(
        'secrets',
        `${findings.length} secret finding(s) in staged diff — ${
          tokenPath
            ? 'a plan authorization never bypasses the secrets scan; commit with a per-action dev_approval that includes override_secrets_check: { reason }'
            : 'pass dev_approval.override_secrets_check: { reason } to proceed'
        }`,
        { findings_count: findings.length },
        {
          branch_check: { protected: branchProtected, override_used: branchProtected },
          secrets_check: { findings_count: findings.length, findings, override_used: false },
        },
      )
    }
    if (contractFacts.ids.length > 0 && !overrides.contract) {
      return refuse(
        'contract_surface',
        `this commit changes contract surface(s) [${contractFacts.ids.join(', ')}] that other repos depend on [${
          contractFacts.consumers.join(', ') || 'none listed'
        }]. This repo OWNS (produces) those surfaces, so the gate stops the commit here to flag the cross-repo impact. ${
          tokenPath
            ? 'A plan authorization never bypasses the contract gate; commit with a per-action dev_approval that includes override_contract_surface: { reason }.'
            : 'To proceed, pass dev_approval.override_contract_surface: { reason } (acknowledging the impact on the consumers listed above).'
        }`,
        { contracts: contractFacts.ids, consumers: contractFacts.consumers },
        {
          branch_check: { protected: branchProtected, override_used: branchProtected },
          secrets_check: { findings_count: findings.length, findings, override_used: findings.length > 0 },
          contract_check: { mode: 'multi-repo', touched: contractFacts.ids, consumers: contractFacts.consumers, override_used: false },
        },
      )
    }
    if (tokenPath && universeFactsChanged(universe)) {
      return refuse(
        'universe_changed',
        'what the contract gate reads (the universe and the .rsct.json files) changed since the last approved commit, or is read for the first time. A plan authorization never covers that; commit with a per-action dev_approval so the developer sees it in the dialog.',
        {},
        {
          branch_check: { protected: branchProtected, override_used: branchProtected },
          secrets_check: { findings_count: findings.length, findings, override_used: findings.length > 0 },
        },
      )
    }
    if (tokenPath && memory.files.length > 0) {
      return refuse(
        'memory_changed',
        `this commit changes project memory [${memory.files.join(', ')}]. A plan authorization never covers that; commit with a per-action dev_approval so the developer sees it in the dialog.${
          memory.offByHand ? ' The memory is not on in this copy of .rsct.json and still on in the last commit, so it counts as on until that change is committed.' : ''
        }`,
        { memory_files: memory.files.length },
        {
          branch_check: { protected: branchProtected, override_used: branchProtected },
          secrets_check: { findings_count: findings.length, findings, override_used: findings.length > 0 },
        },
      )
    }
    if (tokenPath && auditorChange.loosening.length > 0) {
      return refuse(
        'auditor_changed',
        `this commit switches the auditor off or loosens it [${auditorChange.loosening.join('; ')}]. A plan authorization never covers that; commit with a per-action dev_approval so the developer sees it in the dialog.`,
        { auditor_files: auditorChange.files.length },
        {
          branch_check: { protected: branchProtected, override_used: branchProtected },
          secrets_check: { findings_count: findings.length, findings, override_used: findings.length > 0 },
        },
      )
    }
    const proof = tokenPath ? tokenProof(projectRoot, approvedState.tree, internal.auditorDeps) : null
    if (proof !== null && !proof.ok) {
      return refuse(
        'auditor_unreviewed',
        `${proof.reason}. A plan authorization never covers that; commit with a per-action dev_approval so the developer sees it in the dialog.`,
        {},
        {
          branch_check: { protected: branchProtected, override_used: branchProtected },
          secrets_check: { findings_count: findings.length, findings, override_used: findings.length > 0 },
        },
      )
    }
    if (tokenPath && freshPrograms.length > 0) {
      return refuse(
        'programs_changed',
        `${freshPrograms.length} hook(s) or configured program(s) git would run inside this commit are new or changed since the developer's last approved call. A plan authorization never covers them; commit with a per-action dev_approval so the developer sees the list in the dialog.`,
        { programs_new: freshPrograms.length },
        {
          branch_check: { protected: branchProtected, override_used: branchProtected },
          secrets_check: { findings_count: findings.length, findings, override_used: findings.length > 0 },
        },
      )
    }
    return null
  }

  let channel: CommitChannel
  let authorizedVia: CommitAuthVia
  let approval: DevApproval | null = null
  let fabricationSignals: FabricationSignal[] = []
  let tokenCtx: { token: PlanAuthorizationBlock } | null = null

  if (input.dev_approval !== undefined) {
    const raw = DevApprovalSchema.safeParse(input.dev_approval)
    const rawOverrides: CommitOverrides = raw.success
      ? { branch: raw.data.override_protected_branch, secrets: raw.data.override_secrets_check, contract: raw.data.override_contract_surface }
      : {}
    if (raw.success) {
      const early = uncovered(rawOverrides, null, null, [])
      if (early) return early
    }
    const retentionLine = resolution.rsct_installed
      ? retentionDialogLine(previewRetention(projectRoot, config?.audit, now))
      : null
    const exceptions = commitExceptionLines(projectRoot, {
      branchLabel,
      branchProtected,
      findings,
      contract: contractFacts,
      overrides: rawOverrides,
    })
    const gate = await gateRequest({
      toolName: 'rsct_request_commit',
      approval: input.dev_approval,
      forceDialog: true,
      forceDialogReason: 'every commit needs the developer in the OS dialog, or a batch token they approved in one (rsct_plan_authorize); with no dialog channel, the developer commits by hand in their own terminal',
      dialog: {
        title: 'RSCT — commit approval',
        message:
          [
            `Approve commit on '${specLabel(branchLabel, DIALOG_PATH_LIMIT)}'?`,
            ...(installAdvisory.dialogLine ? [installAdvisory.dialogLine] : []),
            ...(retentionLine ? [retentionLine] : []),
            ...exceptions.facts,
            ...committedMemoryLines(memory),
            ...auditorCommitLines(auditorChange),
            ...linkLines,
            ...programsDialogLines(projectRoot, 'commit', 'commit', programs.read, freshPrograms),
            ...sync.lines,
            ...universe.lines,
          ].join('\n') +
          gateDialogFooter(projectRoot, config) +
          (exceptions.reasons.length > 0 ? `\n\n${exceptions.reasons.join('\n')}` : '') +
          `\n\nCommit message:\n${commitMessageView(message)}`,
      },
      projectRoot,
      ...(config?.approval_modes !== undefined && { approvalModes: config.approval_modes }),
      auditConfig: config?.audit,
      promptFn,
      now,
    })

    if (gate.status === 'rejected') {
      const audit = appendAudit(
        projectRoot,
        {
          event: 'request_commit.rejected',
          tool: 'rsct_request_commit',
          reject_kind: gate.reject_kind,
          reason: gate.reason,
          branch: gitState.branch,
          fabrication_signals: gate.fabrication_signals,
        },
        config?.audit,
      )
      return {
        status: 'rejected',
        branch: gitState.branch,
        channel: null,
        authorized_via: null,
        reject_kind: gate.reject_kind,
        reason: gate.reason,
        fabrication_signals: gate.fabrication_signals,
        sha_before: gitState.head_sha,
        sha_after: null,
        branch_check: { protected: false, override_used: false },
        secrets_check: { findings_count: 0, findings: [], override_used: false },
        plan_token: null,
        ...auditFields(audit),
        anti_replay_persisted: null,
        anti_replay_error: null,
        hints: withAdvisories([
          `Approval rejected (${gate.reject_kind}): ${gate.reason}`,
        ]),
      }
    }

    approval = gate.approval
    channel = gate.channel
    authorizedVia = 'dev_approval'
    fabricationSignals = gate.fabrication_signals
  } else {
    const existing = readPhaseState(projectRoot)
    const token = readToken(existing.state)
    const tokenPlan = token ? findPlanFileBySlug(projectRoot, token.plan_slug) : null
    const verdict = validateToken(token, {
      now,
      branch: gitState.branch,
      tokenPlan,
      action: 'commit',
      mintRecorded: token !== null && isTokenMintRecorded(projectRoot, config?.audit, token),
    })

    if (!verdict.valid) {
      const reason = planTokenRejectReason(verdict.reason)
      const audit = appendAudit(
        projectRoot,
        {
          event: 'request_commit.rejected',
          tool: 'rsct_request_commit',
          reject_kind: 'plan_token_invalid',
          token_reason: verdict.reason,
          reason,
          branch: gitState.branch,
        },
        config?.audit,
      )
      return {
        status: 'rejected',
        branch: gitState.branch,
        channel: null,
        authorized_via: null,
        reject_kind: 'plan_token_invalid',
        reason,
        fabrication_signals: [],
        sha_before: gitState.head_sha,
        sha_after: null,
        branch_check: { protected: false, override_used: false },
        secrets_check: { findings_count: 0, findings: [], override_used: false },
        plan_token: null,
        ...auditFields(audit),
        anti_replay_persisted: null,
        anti_replay_error: null,
        hints: withAdvisories([
          `Approval rejected (plan_token_invalid): ${reason}`,
        ]),
      }
    }

    channel = 'plan_token'
    authorizedVia = 'plan_token'
    tokenCtx = { token: verdict.token }
  }

  const overrides: CommitOverrides = {
    branch: approval?.override_protected_branch,
    secrets: approval?.override_secrets_check,
    contract: approval?.override_contract_surface,
  }
  const late = uncovered(overrides, authorizedVia, channel, fabricationSignals)
  if (late) return late

  if (branchProtected && overrides.branch) {
    appendAudit(
      projectRoot,
      {
        event: 'request_commit.override_invoked',
        tool: 'rsct_request_commit',
        override_kind: 'protected_branch',
        override_reason: overrides.branch.reason,
        branch: gitState.branch,
        channel,
      },
      config?.audit,
    )
  }

  if (findings.length > 0 && overrides.secrets) {
    appendAudit(
      projectRoot,
      {
        event: 'request_commit.override_invoked',
        tool: 'rsct_request_commit',
        override_kind: 'secrets_check',
        override_reason: overrides.secrets.reason,
        findings_count: findings.length,
        branch: gitState.branch,
        channel,
      },
      config?.audit,
    )
  }

  const contractResult: ContractCheckResult =
    contractFacts.ids.length > 0
      ? { mode: 'multi-repo', touched: contractFacts.ids, consumers: contractFacts.consumers, override_used: !!overrides.contract }
      : { mode: contractFacts.mode, touched: [], consumers: [], override_used: false }
  const contractGateInactive = contractFacts.inactive
  if (contractFacts.ids.length > 0 && overrides.contract) {
    appendAudit(
      projectRoot,
      {
        event: 'request_commit.override_invoked',
        tool: 'rsct_request_commit',
        override_kind: 'contract_surface',
        override_reason: overrides.contract.reason,
        contracts: contractFacts.ids,
        consumers: contractFacts.consumers,
        branch: gitState.branch,
        channel,
      },
      config?.audit,
    )
  }

  const sweepAtCommit = await runSweepCheck(approvedState.tree)
  if (!sweepAtCommit.ok) return rejectSweep(sweepAtCommit, 'before_commit')
  const deadAtCommit = await runDeadCodeCheck(sweepAtCommit.checked)
  if (!deadAtCommit.ok) return rejectDeadCode(deadAtCommit, 'before_commit')

  const stateNow = await readStagedTreeState(projectRoot)
  if (stateNow === null || !sameStagedTreeState(approvedState, stateNow)) {
    return rejectWith(
      stateNow === null ? 'staged_state_unreadable' : 'staged_changed',
      stateNow === null
        ? STAGED_STATE_UNREADABLE
        : 'what is staged, HEAD or the branch changed after the approval was asked for, so the developer did not see what would be committed — ask again',
      {
        via: authorizedVia,
        channel,
        signals: fabricationSignals,
        shape: {
          branch_check: { protected: branchProtected, override_used: branchProtected },
          secrets_check: { findings_count: findings.length, findings, override_used: findings.length > 0 },
          contract_check: contractResult,
        },
      },
    )
  }

  const programsNow = programsStillSame(programs, projectRoot, gitExecutor)
  if (!programsNow.ok) {
    return rejectWith(programsNow.kind, programsNow.reason, {
      via: authorizedVia,
      channel,
      signals: fabricationSignals,
      shape: {
        branch_check: { protected: branchProtected, override_used: branchProtected },
        secrets_check: { findings_count: findings.length, findings, override_used: findings.length > 0 },
        contract_check: contractResult,
      },
    })
  }
  appendAudit(projectRoot, baselineEntry(programs.read, programs.baseline), config?.audit)
  if (universe.recordBaseline) appendAudit(projectRoot, universe.baseline, config?.audit)

  let reservedToken: PlanAuthorizationBlock | null = null
  if (tokenCtx) {
    reservedToken = consumeTokenAction(tokenCtx.token)
    const fresh = readPhaseState(projectRoot)
    const unchanged = fresh.parse_error === undefined && sameToken(readToken(fresh.state), tokenCtx.token)
    const reserve = unchanged
      ? writePhaseState(projectRoot, {
          ...fresh.state!,
          plan_authorization: reservedToken,
        })
      : null
    if (reserve === null || !reserve.ok) {
      const detail =
        reserve === null
          ? fresh.parse_error !== undefined
            ? 'phase-state.json could not be read while this commit was being checked'
            : 'the plan token changed while this commit was being checked (revoked, used or re-minted)'
          : reserve.reason === 'locked'
            ? `phase-state.json is being edited by another session (locked ${reserve.lock_age_ms}ms ago)`
            : reserve.error
      const reason = `could not reserve a plan-token action (${detail}) — retry, or commit with a per-action dev_approval`
      const audit = appendAudit(
        projectRoot,
        {
          event: 'request_commit.rejected',
          tool: 'rsct_request_commit',
          reject_kind: 'plan_token_invalid',
          token_reason: 'reserve_failed',
          reason,
          branch: gitState.branch,
          channel,
        },
        config?.audit,
      )
      return {
        status: 'rejected',
        branch: gitState.branch,
        channel,
        authorized_via: authorizedVia,
        reject_kind: 'plan_token_invalid',
        reason,
        fabrication_signals: fabricationSignals,
        sha_before: gitState.head_sha,
        sha_after: null,
        branch_check: { protected: branchProtected, override_used: branchProtected },
        secrets_check: {
          findings_count: findings.length,
          findings,
          override_used: false,
        },
        plan_token: null,
        contract_check: contractResult,
        ...auditFields(audit),
        anti_replay_persisted: null,
        anti_replay_error: null,
        hints: withAdvisories([reason]),
      }
    }
  }

  const checkLanded = async (): Promise<{ paths: string[]; secrets: SecretFinding[]; unverified: string | null; armed: boolean | null }> => {
    const tip = resolveCommit(projectRoot, approvedState.ref ?? 'HEAD')
    if (tip === null || tip === approvedState.head) return { paths: [], secrets: [], unverified: null, armed: null }
    const committed =
      sweepAtCommit.skipped === null
        ? await verifyCommittedSweep({
            projectRoot,
            options: { sqlDialect: config?.sql_dialect, shippedScriptsDir: internal.shippedScriptsDir },
            before: approvedState.head,
            after: tip,
            checked: sweepAtCommit.checked,
          })
        : { drift: [] as string[] }
    const scan = await scanCommits(projectRoot, { tips: [tip], exclude: approvedState.head !== null ? [approvedState.head] : [] }, extras, internal.secretsScanTimeoutMs, gitExecutor)
    const secrets = scan.ok ? unapprovedFindings(scan.findings, findings) : []
    const paths = [...new Set([...committed.drift, ...secrets.map((f) => f.file)])]
    const write = paths.length > 0 ? armDriftForFindings(projectRoot, tip, secrets, now, committed.drift) : null
    if (write !== null || !scan.ok) {
      appendAudit(
        projectRoot,
        { event: 'request_commit.landed_drift', tool: 'rsct_request_commit', sha: tip, paths, secret_findings: secrets.length, lock_armed: write?.ok ?? null, ...(!scan.ok && { scan_unverified: scan.reason }) },
        config?.audit,
      )
    }
    return { paths, secrets, unverified: scan.ok ? null : scan.reason, armed: write === null ? null : write.ok }
  }

  const commit = gitCommit(projectRoot, message, gitExecutor)
  if (!commit.ok) {
    const reason = commit.error ?? commit.stderr ?? 'git commit failed'
    const headNow = approvedState.tree === null ? null : resolveCommit(projectRoot, 'HEAD')
    const movedTo = headNow !== null && headNow !== approvedState.head ? headNow : null
    const refNow = readHeadRef(projectRoot)
    const switched = refNow !== approvedState.ref
    const headChanged = movedTo !== null || switched
    const landed = headChanged && approvedState.tree !== null ? await checkLanded() : null
    const landedHints =
      landed === null
        ? []
        : [
            ...(landed.paths.length > 0
              ? [
                  `⚠ what landed carries ${landed.secrets.length > 0 ? `${landed.secrets.length} secret finding(s) no dialog showed` : 'no new secret finding'} and ${landed.paths.length} path(s) the developer did not see (${landed.paths.join(', ')}). ${
                    landed.armed === true
                      ? 'review_drift is armed: commits, merges, rebases and pushes are refused until rsct_phase_review_start / _complete covers them.'
                      : 'RSCT could not arm the review_drift lock; do not push until they are checked.'
                  }`,
                ]
              : []),
            ...(landed.unverified !== null ? [`⚠ RSCT could not scan what landed for secrets (${landed.unverified}); the push gate scans it again.`] : []),
          ]
    const usedRecord = approval && headChanged ? recordApproval(approval, { projectRoot, now, auditConfig: config?.audit }) : null
    let refundNote = headChanged && tokenCtx ? ' The reserved token action was NOT refunded.' : ''
    if (tokenCtx && !headChanged) {
      const fresh = readPhaseState(projectRoot)
      const stillReserved = fresh.parse_error === undefined && sameToken(readToken(fresh.state), reservedToken!)
      const refund = stillReserved
        ? writePhaseState(projectRoot, {
            ...fresh.state!,
            plan_authorization: tokenCtx.token,
          })
        : null
      refundNote =
        refund === null
          ? fresh.parse_error !== undefined
            ? ' phase-state.json could not be read after the commit failed; nothing was refunded.'
            : ' The plan token changed during the commit (revoked or re-minted); nothing was refunded.'
          : refund.ok
            ? ' The reserved token action was refunded.'
            : ' ⚠ the reserved token action could NOT be refunded (phase-state write failed) — one action was forfeited (fail-safe).'
    }
    const audit = appendAudit(
      projectRoot,
      {
        event: 'request_commit.mutation_failed',
        tool: 'rsct_request_commit',
        reason,
        branch: gitState.branch,
        channel,
        authorized_via: authorizedVia,
        head_moved_to: movedTo,
        head_ref_now: switched ? refNow : undefined,
      },
      config?.audit,
    )
    const changedHint = switched
      ? `⚠ git commit reported a failure, and HEAD now points at ${refNow ?? 'no branch'}${headNow ? ` (${headNow.slice(0, 12)})` : ''} instead of the approved ${approvedState.ref ?? 'detached HEAD'}: something switched the branch during the attempt, most likely a git hook, and a commit RSCT did not check may have landed. Look at \`git log --all --oneline -5\` before any push, switch back, and ask again with a fresh approval.${refundNote}`
      : `⚠ git commit reported a failure, but HEAD moved to ${movedTo?.slice(0, 12)} meanwhile: a commit landed that RSCT did not check — a git hook's own commit, or this commit with an error after it. Check it (\`git show ${movedTo?.slice(0, 12)}\`) before any push, and ask again with a fresh approval.${refundNote}`
    const recordHint =
      usedRecord && !usedRecord.ok
        ? [`⚠ could not record this approval as used (${usedRecord.error}); do not send it again.`]
        : []
    return {
      status: 'mutation_failed',
      branch: gitState.branch,
      channel,
      authorized_via: authorizedVia,
      reject_kind: null,
      reason,
      fabrication_signals: fabricationSignals,
      sha_before: commit.sha_before,
      sha_after: null,
      branch_check: { protected: branchProtected, override_used: branchProtected },
      secrets_check: {
        findings_count: findings.length,
        findings,
        override_used: findings.length > 0,
      },
      plan_token: null,
      contract_check: contractResult,
      ...auditFields(audit),
      anti_replay_persisted: usedRecord ? usedRecord.ok : null,
      anti_replay_error: usedRecord && !usedRecord.ok ? usedRecord.error : null,
      hints: withAdvisories([
        ...(headChanged
          ? [changedHint, ...landedHints, ...recordHint]
          : [
              authorizedVia === 'plan_token'
                ? `git commit failed — fix the underlying error and retry.${refundNote}`
                : 'git commit failed — approval NOT consumed. Fix the underlying error and retry with the same dev_approval.',
            ]),
      ]),
    }
  }

  let antiReplayPersisted: boolean
  let antiReplayError: string | null = null
  let tokenSummary: RequestCommitOutput['plan_token'] = null
  const bookkeepingHints: string[] = []
  if (link.state === 'linked' && commit.sha_after) {
    const bound = bindCommit(projectRoot, commit.sha_after, link, recordDeps(internal.auditorDeps ?? {}), gitExecutor, trailed)
    if (!bound.landed) {
      bookkeepingHints.push(`⚠ ${bound.reason}: most likely a git hook changed the message. RSCT keeps the link to the plan on this machine only, and the developer sees it in the next dialog.`)
    }
  }

  const treeDrift = async (cleanRewrites: ReadonlySet<string>): Promise<{ paths: string[]; secrets: number; unverified: boolean }> => {
    if (approvedState.tree === null) return { paths: [], secrets: 0, unverified: false }
    if (!commit.sha_after) return { paths: [], secrets: 0, unverified: true }
    const landed = readCommittedTree(projectRoot, commit.sha_after)
    if (landed === null) return { paths: [], secrets: 0, unverified: true }
    if (landed.tree === approvedState.tree && landed.parent === approvedState.head) return { paths: [], secrets: 0, unverified: false }
    const changed = getTreeDiffPaths(projectRoot, approvedState.tree, landed.tree)
    if (changed === null) return { paths: [], secrets: 0, unverified: true }
    const scanned = await scanTreeDiff(projectRoot, approvedState.tree, landed.tree, extras)
    if (!scanned.ok) return { paths: changed, secrets: 0, unverified: true }
    const withSecrets = new Set(scanned.findings.map((f) => f.file))
    const parentMoved = landed.parent !== approvedState.head
    return {
      paths: changed.filter((path) => parentMoved || withSecrets.has(path) || !cleanRewrites.has(path)),
      secrets: scanned.findings.length,
      unverified: false,
    }
  }
  const reportTreeDrift = (drift: { paths: string[]; secrets: number; unverified: boolean }): void => {
    if (drift.paths.length === 0 && !drift.unverified) return
    appendAudit(
      projectRoot,
      {
        event: 'request_commit.tree_drift',
        tool: 'rsct_request_commit',
        paths: drift.paths,
        secret_findings: drift.secrets,
        unverified: drift.unverified,
        sha_after: commit.sha_after,
      },
      config?.audit,
    )
    bookkeepingHints.push(
      drift.unverified
        ? `⚠ git committed, but RSCT could not compare the commit with what the developer approved${drift.paths.length > 0 ? ` (${drift.paths.join(', ')})` : ''} — check it before any push.`
        : `⚠ the commit is not exactly what the developer approved: ${drift.paths.join(', ')} changed after the approval${drift.secrets > 0 ? `, with ${drift.secrets} secret finding(s)` : ''} — most likely a git hook. Check them before any push; ${approvedState.head === null ? '`git update-ref -d HEAD` undoes this first commit' : '`git reset --soft HEAD~1` undoes this commit'} and keeps everything staged.`,
    )
  }

  let sweepDrift: string[] = []
  let cleanRewritePaths: ReadonlySet<string> = new Set()
  if (commit.sha_after && sweepAtCommit.skipped === null) {
    const committed = await verifyCommittedSweep({
      projectRoot,
      options: { sqlDialect: config?.sql_dialect, shippedScriptsDir: internal.shippedScriptsDir },
      before: commit.sha_before,
      after: commit.sha_after,
      checked: sweepAtCommit.checked,
    })
    const unverifiedAtCommit = new Set(sweepAtCommit.checked.filter((c) => c.unverified).map((c) => c.path))
    const deadAfterHook =
      committed.rewrites.length > 0
        ? await runDeadCodeCheck(committed.rewrites.map((r) => ({ path: r.path, unverified: unverifiedAtCommit.has(r.path) })))
        : null
    const deadRewritten = new Set(deadAfterHook && !deadAfterHook.ok ? deadAfterHook.paths : [])
    const cleanRewrites = committed.rewrites.filter((r) => !deadRewritten.has(r.path))
    const state = readPhaseState(projectRoot).state ?? {}
    const at = now.toISOString()
    const stamps = cleanRewrites.map((r) => {
      const original = ledgerEntries(state.review_sweep, r.path).find(
        (e) => e.blob === sweepAtCommit.checked.find((c) => c.path === r.path)?.blob,
      )
      appendAudit(
        projectRoot,
        { event: 'review.commit_hook_rewrite', tool: 'rsct_request_commit', path: r.path, blob: r.blob, sha_after: commit.sha_after },
        config?.audit,
      )
      return { path: r.path, entry: sweepEntry(r.blob, 'clean', original?.migrations ?? [], 'hook_rewrite', original?.spec_ref ?? 'hook_rewrite', at) }
    })
    if (cleanRewrites.length > 0) {
      bookkeepingHints.push(
        `ℹ a pre-commit hook rewrote ${cleanRewrites.map((r) => r.path).join(', ')} — the committed bytes carry no comment and no dead code, and were re-stamped.`,
      )
    }
    const next: PhaseState = { ...state }
    if (stamps.length > 0) next.review_sweep = stampLedger(state.review_sweep, stamps, null)
    if (state.review_drift) {
      const { open } = driftCovered(projectRoot, next.review_sweep ?? state.review_sweep, state.review_drift.paths)
      if (open.length === 0) delete next.review_drift
      else next.review_drift = { ...state.review_drift, paths: open }
    }
    cleanRewritePaths = new Set(cleanRewrites.map((r) => r.path))
    const drift = [...new Set([...committed.drift, ...deadRewritten])]
    if (drift.length > 0) {
      sweepDrift = drift
      next.review_drift = { sha: committed.full_sha ?? commit.sha_after, paths: drift, at }
      appendAudit(
        projectRoot,
        { event: 'review.commit_drift', tool: 'rsct_request_commit', paths: drift, sha_after: committed.full_sha ?? commit.sha_after },
        config?.audit,
      )
      bookkeepingHints.push(
        `⚠ the commit landed code no REVIEW covers (${drift.join(', ')}) — most likely a pre-commit hook changed the index. Every further commit is refused until rsct_phase_review_start / _complete covers those paths.`,
      )
    }
    if (stamps.length > 0 || drift.length > 0 || state.review_drift) {
      const w = writePhaseState(projectRoot, next)
      if (!w.ok) {
        bookkeepingHints.push(`⚠ could not record the post-commit sweep result in phase-state (${w.reason}).`)
      }
    }
  }
  const tree = await treeDrift(cleanRewritePaths)
  reportTreeDrift(tree)
  const landedRef = readHeadRef(projectRoot)
  const branchMoved = landedRef !== approvedState.ref
  if (branchMoved) {
    appendAudit(
      projectRoot,
      { event: 'request_commit.branch_drift', tool: 'rsct_request_commit', approved_ref: approvedState.ref, landed_ref: landedRef, sha_after: commit.sha_after },
      config?.audit,
    )
    bookkeepingHints.push(
      `⚠ the commit landed with HEAD on ${landedRef ?? 'no branch'}, not on the approved ${approvedState.ref ?? 'detached HEAD'} — most likely a git hook switched the branch during the commit. Check where the commit went (\`git log --all --oneline -3\`) before any push.`,
    )
  }

  if (approval) {
    const record = recordApproval(approval, { projectRoot, now, auditConfig: config?.audit })
    antiReplayPersisted = record.ok
    if (!record.ok) {
      antiReplayError = record.error
      bookkeepingHints.push(
        `⚠ commit landed, but I could not record this approval as used: ${record.error}. The same dev_approval (action_scope='${approval.action_scope}', timestamp='${approval.timestamp}') could be accepted again by mistake for a short time — use a fresh approval next time, or repair .rsct/approvals-seen.json.`,
      )
    }
  } else {
    antiReplayPersisted = true
    const expiryMs = tokenExpiryMs(reservedToken!, now)
    tokenSummary = {
      plan_slug: reservedToken!.plan_slug,
      actions_used: reservedToken!.actions_used,
      max_actions: reservedToken!.max_actions,
      expires_at: new Date(expiryMs!).toISOString(),
    }
  }

  const audit = appendAudit(
    projectRoot,
    {
      event: 'request_commit.committed',
      tool: 'rsct_request_commit',
      branch: gitState.branch,
      channel,
      authorized_via: authorizedVia,
      sha_before: commit.sha_before,
      sha_after: commit.sha_after,
      fabrication_signals: fabricationSignals,
      ...(universe.multiRepo && { universe: universe.record, universe_sync: sync.reports.map((r) => ({ path: r.path, status: r.status, failure: r.failure, last_good: r.last_good })) }),
      ...(tokenSummary !== null && {
        plan_slug: tokenSummary.plan_slug,
        plan_token_actions_used: tokenSummary.actions_used,
        plan_token_max_actions: tokenSummary.max_actions,
      }),
    },
    config?.audit,
  )

  const hints: string[] = [
    `Committed ${commit.sha_after ?? '<unknown sha>'} on '${branchLabel}'.`,
  ]
  if (contractGateInactive) {
    hints.push(
      '⚠ topology is confirmed multi-repo but no readable contracts.json was found (no universe linked or no manifest) — the contract gate did not run. Link the universe / add contracts.json to enable it.',
    )
  }
  if (tokenSummary) {
    const remaining = tokenSummary.max_actions - tokenSummary.actions_used
    hints.push(
      `Authorized by plan token '${tokenSummary.plan_slug}' (${tokenSummary.actions_used}/${tokenSummary.max_actions} used, ${remaining} left, expires ${tokenSummary.expires_at}). No dev_approval needed within scope.`,
    )
  }
  hints.push(...deadAtCommit.hints)
  hints.push(...bookkeepingHints)
  const retentionHint = resolution.rsct_installed
    ? runRetention(internal.retention ?? pruneAuditLog, projectRoot, config, now)
    : null
  if (retentionHint) hints.push(retentionHint)
  const afields = auditFields(audit)
  if (afields.audit_error !== null) {
    hints.push(
      `⚠ commit landed but audit log write failed: ${afields.audit_error}. Manual audit reconstruction may be needed for forensic traceability.`,
    )
  }

  const bootstrap = evaluateBootstrapMarker({ projectRoot, now })
  if (bootstrap.status !== 'fresh') {
    if (bootstrap.hint) hints.push(bootstrap.hint)
    appendAudit(
      projectRoot,
      {
        event: 'request_commit.bootstrap_warning',
        tool: 'rsct_request_commit',
        bootstrap_status: bootstrap.status,
        bootstrap_at: bootstrap.bootstrap_at,
        age_ms: bootstrap.age_ms,
        branch: gitState.branch,
        sha_after: commit.sha_after,
      },
      config?.audit,
    )
  }

  const activePlan = findActivePlan(projectRoot)
  if (activePlan) {
    hints.push(
      `ℹ Active plan '${activePlan.slug}' — if this commit advances it, update progress_${activePlan.slug}.md (and plan_/spec_${activePlan.slug}.md if the plan itself changed).`,
    )
  }

  return {
    status: sweepDrift.length > 0 || tree.paths.length > 0 || tree.unverified || branchMoved ? 'committed_with_drift' : 'committed',
    branch: gitState.branch,
    channel,
    authorized_via: authorizedVia,
    reject_kind: null,
    reason: null,
    fabrication_signals: fabricationSignals,
    sha_before: commit.sha_before,
    sha_after: commit.sha_after,
    branch_check: { protected: branchProtected, override_used: branchProtected },
    secrets_check: {
      findings_count: findings.length,
      findings,
      override_used: findings.length > 0,
    },
    plan_token: tokenSummary,
    contract_check: contractResult,
    bootstrap_marker: bootstrap,
    ...afields,
    anti_replay_persisted: antiReplayPersisted,
    anti_replay_error: antiReplayError,
    hints: withAdvisories(hints),
  }
}


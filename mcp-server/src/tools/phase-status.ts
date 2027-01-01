import { z } from 'zod/v3'
import type { Tool } from '@modelcontextprotocol/sdk/types.js'

import { resolveProjectRoot } from '../lib/project-root.js'
import { readPhaseState, type RunAloneBlock } from '../lib/phase-scope.js'
import { describePending, readRunAlone } from '../lib/run-alone.js'
import {
  readFindingsBaseline,
  summarizeEvidence,
  type EvidenceMix,
  type StoredFinding,
} from '../lib/findings.js'
import type { WorktreeInfo } from '../lib/git.js'
import { unconfirmedHints, worktreeInfoFor } from '../lib/repo-anchor.js'
import { readToken, tokenExpiryMs } from '../lib/plan-authorization.js'
import { isTokenMintRecorded } from '../lib/plan-token-record.js'
import {
  RSCT_PHASES,
  nextPhase,
  type RsctPhase,
} from '../lib/phase-machine.js'

export const phaseStatusInputSchema = z
  .object({
    project_root: z.string().optional(),
  })
  .strict()

export type PhaseStatusInput = z.infer<typeof phaseStatusInputSchema>

export interface PhaseStatusVerificationSummary {
  spec_ref: string | null
  spec_tier: string | null
  findings_count: number
  open_findings: StoredFinding[]
  evidence_mix: EvidenceMix
  findings_run_id: string | null
  started_at: string | null
}

export interface PhaseStatusReviewSummary {
  spec_ref: string | null
  completed: boolean
  completed_at: string | null
  open_findings: StoredFinding[]
  evidence_mix: EvidenceMix
  findings_run_id: string | null
}

export interface PhaseStatusPlanAuthSummary {
  plan_slug: string
  branch: string
  covers: string[]
  expires_at: string
  max_actions: number
  actions_used: number
}

export interface PhaseStatusOutput {
  rsct_installed: boolean
  phase_state_exists: boolean
  active_phase: RsctPhase | null
  spec_slug: string | null
  started_at: string | null
  scope_globs: string[]
  verification: PhaseStatusVerificationSummary | null
  review: PhaseStatusReviewSummary | null
  plan_authorization: PhaseStatusPlanAuthSummary | null
  run_alone?: RunAloneBlock
  worktree: WorktreeInfo
  next_recommended_phase: RsctPhase | null
  rsct_phase_order: readonly RsctPhase[]
  hints: string[]
}

export const phaseStatusTool: Tool = {
  name: 'rsct_phase_status',
  description:
    'Pure query: returns the current state of the RSCT phase machine from .rsct/phase-state.json. Reports the active phase (or null), spec_slug, scope globs, verification block summary when active, the last completed REVIEW and its open findings when present, a run_alone record (present only when the developer chose run alone: the phases closed with no dialog that wait for the developer), and the next recommended phase per the canonical R→S→V→C→T→REVIEW order. Use to check where the task is mid-session before starting a new phase.',
  inputSchema: {
    type: 'object',
    properties: {
      project_root: { type: 'string' },
    },
    additionalProperties: false,
  },
}

function isKnownPhase(value: string | undefined): value is RsctPhase {
  return value !== undefined && (RSCT_PHASES as readonly string[]).includes(value)
}

export async function phaseStatusHandler(
  rawInput: unknown,
): Promise<PhaseStatusOutput> {
  const input = phaseStatusInputSchema.parse(rawInput ?? {})
  const resolution = resolveProjectRoot(input.project_root)
  const read = readPhaseState(resolution.root)
  const worktree = worktreeInfoFor(resolution.root)

  const hints: string[] = [...unconfirmedHints(resolution.root)]
  if (!resolution.rsct_installed) {
    hints.push(
      'Project is not rsct-managed — phase machine state will be unknown. Run /rsct-setup before relying on this tool.',
    )
  }
  if (!read.exists) {
    hints.push(
      'No .rsct/phase-state.json yet — no active phase. Call rsct_classify_task to choose a tier, then rsct_phase_<phase>_start.',
    )
    return {
      rsct_installed: resolution.rsct_installed,
      phase_state_exists: false,
      active_phase: null,
      spec_slug: null,
      started_at: null,
      scope_globs: [],
      verification: null,
      review: null,
      plan_authorization: null,
      worktree,
      next_recommended_phase: null,
      rsct_phase_order: RSCT_PHASES,
      hints,
    }
  }

  const state = read.state
  const phaseValue = state?.phase
  const active: RsctPhase | null = isKnownPhase(phaseValue) ? phaseValue : null

  let verification: PhaseStatusVerificationSummary | null = null
  if (state?.verification) {
    const findings = state.verification.findings
    verification = {
      spec_ref: state.verification.spec_ref ?? null,
      spec_tier: state.verification.spec_tier ?? null,
      findings_count: Array.isArray(findings) ? findings.length : 0,
      open_findings: readFindingsBaseline(findings) ?? [],
      evidence_mix: summarizeEvidence(readFindingsBaseline(findings)),
      findings_run_id: state.verification.findings_run_id ?? null,
      started_at: state.verification.started_at ?? null,
    }
  }

  let review: PhaseStatusReviewSummary | null = null
  if (state?.review || state?.review_findings) {
    review = {
      spec_ref: state.review?.spec_ref ?? state.review_findings?.spec_ref ?? null,
      completed: state.review?.completed_at != null,
      completed_at: state.review?.completed_at ?? null,
      open_findings: readFindingsBaseline(state.review_findings?.findings) ?? [],
      evidence_mix: summarizeEvidence(readFindingsBaseline(state.review_findings?.findings)),
      findings_run_id: state.review_findings?.run_id ?? null,
    }
  }

  const recommended = active ? nextPhase(active) : null

  if (active === null && phaseValue !== undefined) {
    hints.push(
      `phase-state.json holds an unrecognized phase value '${phaseValue}'. Either the file was hand-edited or a future phase tool wrote it; M3 expects one of [${RSCT_PHASES.join(', ')}].`,
    )
  } else if (active) {
    hints.push(
      `Active phase: ${active}${state?.spec_slug ? ` (spec_slug='${state.spec_slug}')` : ''}.${
        recommended
          ? ` Next recommended: '${recommended}' — call rsct_phase_${active}_complete before rsct_phase_${recommended}_start.`
          : ' This is the last phase; rsct_phase_test_complete ends the cycle.'
      }`,
    )
    if (active === 'verification' && verification) {
      hints.push(
        `Verification has ${verification.findings_count} finding(s). Resolve actions and call rsct_phase_verification_complete with findings_actions[] + dev_approval.`,
      )
    }
  } else {
    hints.push(
      'phase-state.json present but no active phase field. Start a phase with rsct_phase_<phase>_start.',
    )
  }

  const token = readToken(state)
  let planAuth: PhaseStatusPlanAuthSummary | null = null
  if (token) {
    const checkedAt = new Date()
    const expiryMs = tokenExpiryMs(token, checkedAt)
    const expired = expiryMs === null || expiryMs <= checkedAt.getTime()
    const recorded = !expired && isTokenMintRecorded(resolution.root, resolution.config?.audit, token)
    const expiresAt = expiryMs === null ? token.expires_at : new Date(expiryMs).toISOString()
    planAuth = {
      plan_slug: token.plan_slug,
      branch: token.branch,
      covers: token.covers,
      expires_at: expiresAt,
      max_actions: token.max_actions,
      actions_used: token.actions_used,
    }
    hints.push(
      expired || !recorded
        ? `Plan-scoped batch token for '${token.plan_slug}' on '${token.branch}' is NOT usable (${expired ? 'expired' : 'no matching plan_authorize.authorized line in the audit log'}): rsct_request_commit needs a per-action dev_approval, or the developer authorizes again with rsct_plan_authorize.`
        : `Plan-scoped batch token ACTIVE for '${token.plan_slug}' on '${token.branch}' (${token.actions_used}/${token.max_actions} commits used, expires ${expiresAt}). rsct_request_commit needs no per-action dev_approval within scope; rsct_plan_revoke ends it early.`,
    )
  }
  const runAlone = readRunAlone(state)
  if (runAlone) {
    hints.push(
      runAlone.pending.length > 0
        ? `Run alone for '${runAlone.spec_slug}': waiting for the developer — ${describePending(runAlone.pending)}. They are approved, in order, at rsct_phase_review_complete; commits are refused until that REVIEW is approved.`
        : `Run alone for '${runAlone.spec_slug}'${runAlone.active ? '' : ' (ended by a No)'}: commits are refused until a REVIEW is approved.`,
    )
  }
  if (worktree.is_worktree) {
    hints.push(
      `Linked git worktree${worktree.name ? ` ('${worktree.name}')` : ''} — this phase-state + token are isolated to THIS worktree.`,
    )
  }

  return {
    rsct_installed: resolution.rsct_installed,
    phase_state_exists: true,
    active_phase: active,
    spec_slug: state?.spec_slug ?? null,
    started_at: state?.started_at ?? null,
    scope_globs: state?.scope_globs ?? [],
    verification,
    review,
    plan_authorization: planAuth,
    ...(runAlone && { run_alone: runAlone }),
    worktree,
    next_recommended_phase: recommended,
    rsct_phase_order: RSCT_PHASES,
    hints,
  }
}

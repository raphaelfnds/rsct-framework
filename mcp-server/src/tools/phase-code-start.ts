import { z } from 'zod/v3'
import type { Tool } from '@modelcontextprotocol/sdk/types.js'

import { resolveProjectRoot } from '../lib/project-root.js'
import {
  startPhaseGeneric,
  type StartPhaseInput,
  type StartPhaseResult,
} from '../lib/phase-machine.js'
import {
  readPhaseState,
  tierRank,
  evaluateBootstrapMarker,
  type BootstrapMarker,
  type PhaseState,
} from '../lib/phase-scope.js'
import { appendAuditEntry, auditFields } from '../lib/audit-log.js'
import { findPlanBySlug, phaseSpecExists } from '../lib/plan.js'
import {
  evaluateEvidenceGate,
  gateCeremonyBypass,
  type CeremonyBypass,
} from '../lib/ceremony-gate.js'
import type { GateRejectKind } from '../lib/request-gate.js'
import type { DialogOptions, DialogResult } from '../lib/os-dialog.js'
import { DevApprovalSchema, recordConsumedApproval } from '../lib/dev-approval.js'
import { gateRunAloneChoice, readRunAlone, runAloneHome, startWouldBeRefused } from '../lib/run-alone.js'
import { effectiveAuditor } from '../lib/auditor-project.js'
import { effectiveTier, freezePlan } from '../lib/auditor-plan.js'
import { planLock, type AuditorLockKind } from '../lib/auditor-locks.js'
import { TASK_SLUG_SHAPE } from '../lib/auditor-hash.js'
import type { AuditorDeps } from '../lib/auditor-records.js'

const TIER_VALUES = ['trivial', 'small', 'standard', 'complex'] as const
type Tier = (typeof TIER_VALUES)[number]

export const TIERS_BYPASSING_CEREMONY: ReadonlySet<Tier> = new Set(['trivial', 'small'])

export const phaseCodeStartInputSchema = z
  .object({
    project_root: z.string().optional(),
    spec_ref: z.string().min(1),
    spec_slug: z.string().optional(),
    scope_globs: z.array(z.string()).optional(),
    persona: z.string().optional(),
    spec_tier: z
      .enum(TIER_VALUES)
      .default('standard')
      .describe(
        'Tier per rsct_classify_task. trivial+small bypass the verification gate; standard+complex require a completed V phase OR override_verification_skip=true.',
      ),
    override_verification_skip: z
      .boolean()
      .default(false)
      .describe(
        'When true, allows code phase to start without a completed verification block for tier ∈ {standard, complex}. Requires dev_approval and always forces the OS dialog. The override is logged to audit.',
      ),
    override_classify_downgrade: z
      .boolean()
      .default(false)
      .describe(
        'CAP-30: when true, allows spec_tier lower than the highest tier ever returned by rsct_classify_task (`last_classify.tier_max` in phase-state). Requires dev_approval and always forces the OS dialog. Override is audit-logged.',
      ),
    plan_slug: z
      .string()
      .optional()
      .describe(
        'PH-1: the master-plan slug. Required for tier ∈ {standard, complex} — the plan-tracking gate verifies plan_<slug>.md + progress_<slug>.md exist at the project root. When spec_slug is also present and differs from plan_slug, the plan is treated as multi-phase and spec_<spec_slug>.md is additionally required.',
      ),
    override_plan_tracking: z
      .boolean()
      .default(false)
      .describe(
        'PH-1: when true, bypass the plan-tracking gate (missing plan_/progress_/phase-spec files). Requires dev_approval and always forces the OS dialog. Override is audit-logged.',
      ),
    run_alone: z
      .boolean()
      .default(false)
      .describe(
        'When true, asks the developer in a forced OS dialog whether the agent may run code → tests → review on its own and stop before the commit. Requires dev_approval; trust_allowed_for is ignored and no dialog channel means refused. On Yes, rsct_phase_code_complete and rsct_phase_test_complete close with no dialog and wait in run_alone.pending; rsct_phase_review_complete asks for each of them first, and rsct_request_commit refuses until that REVIEW is approved. Refused while a run_alone record already exists, and below the root of the repository or worktree.',
      ),
    dev_approval: z
      .unknown()
      .optional()
      .describe(
        'Required only when one of the override_* flags, or run_alone, is true; action_scope starts with code_start:. Validated via lib/dev-approval; the OS dialog is forced and trust_allowed_for is ignored, because a bypass of V, the classification or plan tracking, and running alone, are per-call decisions, not a pre-authorised tool.',
      ),
  })
  .strict()

export type PhaseCodeStartInput = z.infer<typeof phaseCodeStartInputSchema>

export type VerificationGateStatus =
  | 'satisfied'
  | 'bypassed_tier'
  | 'overridden'
  | 'rejected_required'
  | 'rejected_incomplete'

export interface VerificationGate {
  status: VerificationGateStatus
  spec_tier: Tier
  v_block_found: boolean
  v_spec_ref: string | null
  v_completed_at: string | null
  hint: string
}

export interface PhaseCodeStartGateRejectedOutput {
  status:
    | 'verification_gate_rejected'
    | 'classify_gate_rejected'
    | 'plan_tracking_gate_rejected'
    | 'bypass_gate_rejected'
    | 'run_alone_gate_rejected'
    | 'auditor_gate_rejected'
  reject_kind:
    | 'verification_required'
    | 'verification_incomplete'
    | 'classify_downgrade'
    | 'classify_evidence_absent'
    | 'plan_tracking'
    | 'run_alone_exists'
    | 'run_alone_not_at_root'
    | 'auditor_plan_changed'
    | AuditorLockKind
    | GateRejectKind
  reason: string
  spec_ref: string
  verification_gate: VerificationGate
  classify_gate: ClassifyGate
  plan_tracking_gate: PlanTrackingGate
  phase_state_path: string
  phase_state_written: false
  audit_path: string | null
  audit_error: string | null
  hints: string[]
}

export type ClassifyGateStatus =
  | 'no_record'
  | 'not_evaluated'
  | 'satisfied'
  | 'overridden'
  | 'rejected_downgrade'

export interface ClassifyGate {
  status: ClassifyGateStatus
  spec_tier: Tier
  tier_max_recorded: string | null
  classified_at: string | null
  hint: string
}

export type PlanTrackingGateStatus =
  | 'not_evaluated'
  | 'satisfied'
  | 'bypassed_tier'
  | 'overridden'
  | 'rejected_slug_indeterminate'
  | 'rejected_invalid_slug'
  | 'rejected_plan_missing'
  | 'rejected_progress_missing'
  | 'rejected_phase_spec_missing'

export interface PlanTrackingGate {
  status: PlanTrackingGateStatus
  spec_tier: Tier
  plan_slug: string | null
  is_multi_phase: boolean
  plan_present: boolean
  progress_present: boolean
  phase_spec_present: boolean | null
  hint: string
}

export type PhaseCodeStartOutput =
  | (StartPhaseResult & {
      verification_gate: VerificationGate
      classify_gate: ClassifyGate
      plan_tracking_gate: PlanTrackingGate
      bootstrap_marker: BootstrapMarker
      anti_replay_persisted?: boolean
      anti_replay_error?: string | null
    })
  | PhaseCodeStartGateRejectedOutput

export const phaseCodeStartTool: Tool = {
  name: 'rsct_phase_code_start',
  description:
    'Start the C (Code) phase. Writes phase="code" into .rsct/phase-state.json and emits code.start audit. `scope_globs[]` are honored by rsct_check_edit_scope to gate which files may be edited during this phase. **CAP-28: verification gate** — for spec_tier ∈ {standard, complex} this tool reads phase-state.json and rejects unless a verification block matching spec_ref has completed_at set. Pass `override_verification_skip=true` to bypass. **CAP-30: classify gate** — also rejects when `spec_tier` is lower than `last_classify.tier_max` (the highest tier ever returned by rsct_classify_task for this project). Pass `override_classify_downgrade=true` to bypass. **EVERY `override_*` flag requires `dev_approval` and FORCES the OS dialog** (`trust_allowed_for` is ignored), because a bypass of V, the classification or plan tracking is a per-call decision. **Run alone** — `run_alone=true` asks the developer, in a forced OS dialog shown after every other gate passed, whether the agent may run code → tests → review on its own and stop before the commit; on Yes, code and test close with no dialog and the developer approves each of them, then the REVIEW, when back. **Evidence gate** — `spec_tier ∈ {trivial, small}` skips V and plan tracking (never REVIEW, which is mandatory at every tier), so it is refused (`classify_evidence_absent`) unless an rsct_classify_task verdict is on record for this project: classify first, then pass the tier it returned. **CAP-31: bootstrap visibility** — warns (hint + audit) if `bootstrap_at` is missing or older than 4 hours. For spec_tier ∈ {trivial, small} the V gate is automatically bypassed. **Auditor** — with the auditor on in .rsct.json, refuses a plan_slug other than the one the V of this spec_ref recorded (`auditor_plan_changed`), and a start that goes through freezes the plan for the auditor.',
  inputSchema: {
    type: 'object',
    required: ['spec_ref'],
    properties: {
      project_root: { type: 'string' },
      spec_ref: { type: 'string' },
      spec_slug: { type: 'string' },
      scope_globs: { type: 'array', items: { type: 'string' } },
      persona: { type: 'string' },
      spec_tier: {
        type: 'string',
        enum: [...TIER_VALUES],
        default: 'standard',
        description:
          'trivial+small bypass V gate; standard+complex require completed V or override.',
      },
      override_verification_skip: {
        type: 'boolean',
        default: false,
        description:
          'When true, bypass the V gate for standard+complex (audit-logged).',
      },
      override_classify_downgrade: {
        type: 'boolean',
        default: false,
        description:
          'When true, bypass the CAP-30 classify-downgrade gate (audit-logged).',
      },
      plan_slug: {
        type: 'string',
        description:
          'PH-1: master-plan slug. Required for standard/complex — gate checks plan_<slug>.md + progress_<slug>.md exist; multi-phase (spec_slug≠plan_slug) also requires spec_<spec_slug>.md.',
      },
      override_plan_tracking: {
        type: 'boolean',
        default: false,
        description:
          'PH-1: when true, bypass the plan-tracking gate. Requires dev_approval and forces the OS dialog (audit-logged).',
      },
      run_alone: {
        type: 'boolean',
        default: false,
        description:
          'When true, a forced OS dialog asks the developer whether the agent may run code → tests → review on its own and stop before the commit (requires dev_approval; only at the root of the repository or worktree). On Yes, code and test close with no dialog and wait for the developer, who approves each one at rsct_phase_review_complete before any commit.',
      },
      dev_approval: {
        type: 'object',
        description:
          'The dev_approval payload (timestamp, action_scope, reason). Required only when one of the override_* flags, or run_alone, is true.',
      },
    },
    additionalProperties: false,
  },
}

export function evaluateVerificationGate(args: {
  projectRoot: string
  specRef: string
  specTier: Tier
  overrideVerificationSkip: boolean
}): VerificationGate {
  const { specRef, specTier, overrideVerificationSkip } = args

  if (TIERS_BYPASSING_CEREMONY.has(specTier)) {
    return {
      status: 'bypassed_tier',
      spec_tier: specTier,
      v_block_found: false,
      v_spec_ref: null,
      v_completed_at: null,
      hint: `tier=${specTier} bypasses verification gate per canonical tier table.`,
    }
  }

  const stateRead = readPhaseState(args.projectRoot)
  const vBlock = stateRead.state?.verification
  const vSpecRef = vBlock?.spec_ref ?? null
  const vCompletedAt = vBlock?.completed_at ?? null
  const vMatchesSpec = vSpecRef !== null && vSpecRef === specRef

  if (vMatchesSpec && vCompletedAt !== null) {
    return {
      status: 'satisfied',
      spec_tier: specTier,
      v_block_found: true,
      v_spec_ref: vSpecRef,
      v_completed_at: vCompletedAt,
      hint: `Verification phase completed at ${vCompletedAt} for this spec_ref. Code phase may proceed.`,
    }
  }

  if (vMatchesSpec && vCompletedAt === null) {
    return {
      status: 'rejected_incomplete',
      spec_tier: specTier,
      v_block_found: true,
      v_spec_ref: vSpecRef,
      v_completed_at: null,
      hint: `Verification phase started for spec_ref='${specRef}' but not completed. Call rsct_phase_verification_complete first, OR pass override_verification_skip=true to bypass.`,
    }
  }

  if (overrideVerificationSkip) {
    return {
      status: 'overridden',
      spec_tier: specTier,
      v_block_found: vBlock !== undefined,
      v_spec_ref: vSpecRef,
      v_completed_at: vCompletedAt,
      hint: `override_verification_skip=true acknowledged. Override logged to audit (.rsct/audit.log).`,
    }
  }

  return {
    status: 'rejected_required',
    spec_tier: specTier,
    v_block_found: vBlock !== undefined,
    v_spec_ref: vSpecRef,
    v_completed_at: vCompletedAt,
    hint:
      `tier='${specTier}' requires a completed verification phase for spec_ref='${specRef}'. Run rsct_phase_verification_start + _complete, OR pass override_verification_skip=true (logged to audit) when V is intentionally skipped.`,
  }
}

export function evaluateClassifyGate(args: {
  projectRoot: string
  specTier: Tier
  overrideClassifyDowngrade: boolean
}): ClassifyGate {
  const { specTier, overrideClassifyDowngrade } = args
  const stateRead = readPhaseState(args.projectRoot)
  const block = stateRead.state?.last_classify
  if (!block) {
    return {
      status: 'no_record',
      spec_tier: specTier,
      tier_max_recorded: null,
      classified_at: null,
      hint: `No classify_task verdict on record — gate inactive. Run rsct_classify_task before code_start to enable the downgrade guard.`,
    }
  }
  const requestedRank = tierRank(specTier)
  const maxRank = tierRank(block.tier_max)
  if (requestedRank >= maxRank) {
    return {
      status: 'satisfied',
      spec_tier: specTier,
      tier_max_recorded: block.tier_max,
      classified_at: block.classified_at,
      hint: `spec_tier='${specTier}' ≥ recorded tier_max='${block.tier_max}'. Classify gate satisfied.`,
    }
  }
  if (overrideClassifyDowngrade) {
    return {
      status: 'overridden',
      spec_tier: specTier,
      tier_max_recorded: block.tier_max,
      classified_at: block.classified_at,
      hint: `override_classify_downgrade=true acknowledged. Downgrade from '${block.tier_max}' to '${specTier}' logged to audit.`,
    }
  }
  return {
    status: 'rejected_downgrade',
    spec_tier: specTier,
    tier_max_recorded: block.tier_max,
    classified_at: block.classified_at,
    hint: `spec_tier='${specTier}' is lower than recorded tier_max='${block.tier_max}' (classified at ${block.classified_at}). Pass override_classify_downgrade=true (audit-logged) to bypass. Re-classifying does NOT lower the ceiling: tier_max only ever rises, and it now survives rsct_phase_abandon (ADR-017).`,
  }
}

function verificationState(gate: VerificationGate): string {
  if (gate.status === 'bypassed_tier') return `tier '${gate.spec_tier}' skips V anyway — not needed`
  if (gate.status === 'satisfied') return `V completed at ${gate.v_completed_at} — not needed`
  if (gate.status === 'rejected_incomplete') return 'V for this spec was started and not completed'
  return gate.v_spec_ref !== null ? 'no V for this spec (the last V was for another spec)' : 'no V started for this spec'
}

function classifyState(gate: ClassifyGate): string {
  if (gate.status === 'no_record') return 'no classification on record — not needed'
  if (gate.status === 'satisfied') return `asked '${gate.spec_tier}' is not below the recorded '${gate.tier_max_recorded}' — not needed`
  return `recorded tier_max '${gate.tier_max_recorded}' (classified at ${gate.classified_at}); asked '${gate.spec_tier}'`
}

function planTrackingState(gate: PlanTrackingGate): string {
  switch (gate.status) {
    case 'bypassed_tier':
      return `tier '${gate.spec_tier}' skips plan tracking anyway — not needed`
    case 'satisfied':
      return 'the plan files are present — not needed'
    case 'rejected_slug_indeterminate':
      return 'no plan_slug given'
    case 'rejected_invalid_slug':
      return 'plan_slug or spec_slug is not a valid slug'
    case 'rejected_plan_missing':
      return 'the plan file is missing'
    case 'rejected_progress_missing':
      return 'the progress file is missing'
    case 'rejected_phase_spec_missing':
      return 'the phase spec file is missing'
    default:
      return gate.status
  }
}

function bypassStates(projectRoot: string, input: PhaseCodeStartInput): Partial<Record<CeremonyBypass, string>> {
  const states: Partial<Record<CeremonyBypass, string>> = {}
  if (input.override_verification_skip) {
    states.verification_skip = verificationState(
      evaluateVerificationGate({ projectRoot, specRef: input.spec_ref, specTier: input.spec_tier, overrideVerificationSkip: false }),
    )
  }
  if (input.override_classify_downgrade) {
    states.classify_downgrade = classifyState(evaluateClassifyGate({ projectRoot, specTier: input.spec_tier, overrideClassifyDowngrade: false }))
  }
  if (input.override_plan_tracking) {
    states.plan_tracking = planTrackingState(
      evaluatePlanTrackingGate({ projectRoot, planSlug: input.plan_slug, specSlug: input.spec_slug, specTier: input.spec_tier, overridePlanTracking: false }),
    )
  }
  return states
}

const SLUG_RE = TASK_SLUG_SHAPE

const PLAN_TRACKING_REJECTS: ReadonlySet<PlanTrackingGateStatus> = new Set([
  'rejected_slug_indeterminate',
  'rejected_invalid_slug',
  'rejected_plan_missing',
  'rejected_progress_missing',
  'rejected_phase_spec_missing',
])

export function evaluatePlanTrackingGate(args: {
  projectRoot: string
  planSlug: string | undefined
  specSlug: string | undefined
  specTier: Tier
  overridePlanTracking: boolean
}): PlanTrackingGate {
  const { projectRoot, planSlug, specSlug, specTier, overridePlanTracking } =
    args
  const planSlugOrNull = planSlug ?? null

  if (TIERS_BYPASSING_CEREMONY.has(specTier)) {
    return {
      status: 'bypassed_tier',
      spec_tier: specTier,
      plan_slug: planSlugOrNull,
      is_multi_phase: false,
      plan_present: false,
      progress_present: false,
      phase_spec_present: null,
      hint: `tier=${specTier} bypasses the plan-tracking gate per canonical tier table.`,
    }
  }

  const specSlugGiven =
    specSlug !== undefined && specSlug.length > 0 ? specSlug : null
  const isMultiPhase =
    planSlug !== undefined &&
    planSlug.length > 0 &&
    specSlugGiven !== null &&
    specSlugGiven !== planSlug

  const overriddenGate = (hint: string): PlanTrackingGate => ({
    status: 'overridden',
    spec_tier: specTier,
    plan_slug: planSlugOrNull,
    is_multi_phase: isMultiPhase,
    plan_present: false,
    progress_present: false,
    phase_spec_present: isMultiPhase ? false : null,
    hint,
  })

  if (planSlug === undefined || planSlug.length === 0) {
    if (overridePlanTracking) {
      return overriddenGate(
        'override_plan_tracking=true acknowledged (no plan_slug). Override logged to audit.',
      )
    }
    return {
      status: 'rejected_slug_indeterminate',
      spec_tier: specTier,
      plan_slug: null,
      is_multi_phase: false,
      plan_present: false,
      progress_present: false,
      phase_spec_present: null,
      hint: `tier='${specTier}' requires plan_slug so the gate can verify plan_<slug>.md + progress_<slug>.md exist. Pass plan_slug (the master-plan slug), OR override_plan_tracking=true (audit-logged).`,
    }
  }

  if (
    !SLUG_RE.test(planSlug) ||
    (specSlugGiven !== null && !SLUG_RE.test(specSlugGiven))
  ) {
    if (overridePlanTracking) {
      return overriddenGate(
        'override_plan_tracking=true acknowledged (invalid slug). Override logged to audit.',
      )
    }
    return {
      status: 'rejected_invalid_slug',
      spec_tier: specTier,
      plan_slug: planSlugOrNull,
      is_multi_phase: isMultiPhase,
      plan_present: false,
      progress_present: false,
      phase_spec_present: isMultiPhase ? false : null,
      hint: `plan_slug/spec_slug must match ${SLUG_RE.source} (no path separators). Rejected before any filesystem read.`,
    }
  }

  const plan = findPlanBySlug(projectRoot, planSlug)
  const planPresent = plan !== null
  const progressPresent = plan?.progress_path != null
  const phaseSpecPresent = isMultiPhase
    ? phaseSpecExists(projectRoot, specSlugGiven!)
    : null

  const gateBase = {
    spec_tier: specTier,
    plan_slug: planSlugOrNull,
    is_multi_phase: isMultiPhase,
    plan_present: planPresent,
    progress_present: progressPresent,
    phase_spec_present: phaseSpecPresent,
  }

  if (overridePlanTracking) {
    return {
      ...gateBase,
      status: 'overridden',
      hint: 'override_plan_tracking=true acknowledged. Override logged to audit.',
    }
  }
  if (!planPresent) {
    return {
      ...gateBase,
      status: 'rejected_plan_missing',
      hint: `plan_${planSlug}.md not found at the project root. Write it immediately after the dev approves the plan (rules/B §6), before starting Code.`,
    }
  }
  if (!progressPresent) {
    return {
      ...gateBase,
      status: 'rejected_progress_missing',
      hint: `progress_${planSlug}.md not found at the project root. Create the running progress log alongside the plan before starting Code.`,
    }
  }
  if (isMultiPhase && phaseSpecPresent === false) {
    return {
      ...gateBase,
      status: 'rejected_phase_spec_missing',
      hint: `multi-phase plan: spec_${specSlugGiven}.md not found. Each phase needs its own spec file before its Code phase. (Single-phase? omit spec_slug or set it equal to plan_slug.)`,
    }
  }
  return {
    ...gateBase,
    status: 'satisfied',
    hint: isMultiPhase
      ? `plan_${planSlug}.md + progress + spec_${specSlugGiven}.md present. Plan-tracking gate satisfied.`
      : `plan_${planSlug}.md + progress present (single-phase; spec in memory/chat). Plan-tracking gate satisfied.`,
  }
}

export interface PhaseCodeStartInternal {
  promptFn?: (options: DialogOptions) => Promise<DialogResult>
  now?: Date
  approvalRecorder?: typeof recordConsumedApproval
  auditorDeps?: AuditorDeps
}

export async function phaseCodeStartHandler(
  rawInput: unknown,
  internal: PhaseCodeStartInternal = {},
): Promise<PhaseCodeStartOutput> {
  const input = phaseCodeStartInputSchema.parse(rawInput ?? {})
  const resolution = resolveProjectRoot(input.project_root)

  const notEvaluatedPlanTracking: PlanTrackingGate = {
    status: 'not_evaluated',
    spec_tier: input.spec_tier,
    plan_slug: input.plan_slug ?? null,
    is_multi_phase: false,
    plan_present: false,
    progress_present: false,
    phase_spec_present: null,
    hint: 'plan-tracking gate not evaluated (an earlier gate rejected first).',
  }

  const evidenceGate = evaluateEvidenceGate({
    projectRoot: resolution.root,
    config: resolution.config,
    specTier: input.spec_tier,
    toolName: 'rsct_phase_code_start',
  })

  if (evidenceGate.status === 'absent') {
    const audit = appendAuditEntry(
      resolution.root,
      {
        event: 'code.start.rejected',
        tool: 'rsct_phase_code_start',
        spec_ref: input.spec_ref,
        spec_tier: input.spec_tier,
        reject_kind: 'classify_evidence_absent',
      },
      resolution.config?.audit,
    )
    const fields = auditFields(audit)
    return {
      status: 'classify_gate_rejected',
      reject_kind: 'classify_evidence_absent',
      reason: evidenceGate.hint,
      spec_ref: input.spec_ref,
      verification_gate: {
        status: 'bypassed_tier',
        spec_tier: input.spec_tier,
        v_block_found: false,
        v_spec_ref: null,
        v_completed_at: null,
        hint: 'evidence gate rejected before V evaluation',
      },
      classify_gate: {
        status: 'no_record',
        spec_tier: input.spec_tier,
        tier_max_recorded: null,
        classified_at: null,
        hint: evidenceGate.hint,
      },
      plan_tracking_gate: notEvaluatedPlanTracking,
      phase_state_path: '',
      phase_state_written: false,
      audit_path: fields.audit_path,
      audit_error: fields.audit_error,
      hints: [evidenceGate.hint],
    }
  }

  const auditor = effectiveAuditor(resolution.root)
  const current = auditor.enabled ? readPhaseState(resolution.root).state : null
  const verified = current?.verification
  const ownVerification = verified !== undefined && verified.spec_ref === input.spec_ref ? verified : undefined
  const checkedPlan = ownVerification?.plan_slug ?? null
  const auditorRefusal = (reject_kind: 'auditor_plan_changed' | AuditorLockKind, reason: string): PhaseCodeStartGateRejectedOutput => {
    const audit = appendAuditEntry(
      resolution.root,
      { event: `code.start.${reject_kind}`, tool: 'rsct_phase_code_start', spec_ref: input.spec_ref },
      resolution.config?.audit,
    )
    const fields = auditFields(audit)
    return {
      status: 'auditor_gate_rejected',
      reject_kind,
      reason,
      spec_ref: input.spec_ref,
      verification_gate: {
        status: 'bypassed_tier',
        spec_tier: input.spec_tier,
        v_block_found: false,
        v_spec_ref: null,
        v_completed_at: null,
        hint: 'verification gate not evaluated (the auditor gate rejected first)',
      },
      classify_gate: {
        status: 'not_evaluated',
        spec_tier: input.spec_tier,
        tier_max_recorded: null,
        classified_at: null,
        hint: 'classify gate not evaluated (the auditor gate rejected first).',
      },
      plan_tracking_gate: notEvaluatedPlanTracking,
      phase_state_path: '',
      phase_state_written: false,
      audit_path: fields.audit_path,
      audit_error: fields.audit_error,
      hints: [reason],
    }
  }
  if (auditor.enabled && checkedPlan !== null && checkedPlan !== (input.plan_slug ?? null)) {
    return auditorRefusal(
      'auditor_plan_changed',
      `The V of '${input.spec_ref}' checked plan_${checkedPlan}.md, and this code start names ${input.plan_slug === undefined ? 'no master plan' : `plan_${input.plan_slug}.md`}. With the auditor on, the code start names the master plan its V named: pass plan_slug '${checkedPlan}', or run the V again with the other plan.`,
    )
  }
  const pmLock = auditor.enabled ? planLock(resolution.root, input.spec_slug ?? current?.spec_slug ?? input.spec_ref, input.plan_slug ?? null, ownVerification, internal.auditorDeps) : null
  if (pmLock !== null) return auditorRefusal(pmLock.reject_kind, pmLock.reason)

  const requestedBypasses: CeremonyBypass[] = []
  if (input.override_verification_skip) requestedBypasses.push('verification_skip')
  if (input.override_classify_downgrade) requestedBypasses.push('classify_downgrade')
  if (input.override_plan_tracking) requestedBypasses.push('plan_tracking')

  const rawApproval = DevApprovalSchema.safeParse(input.dev_approval)
  const bypassGate = await gateCeremonyBypass({
    projectRoot: resolution.root,
    config: resolution.config,
    toolName: 'rsct_phase_code_start',
    specRef: input.spec_ref,
    specTier: input.spec_tier,
    bypasses: requestedBypasses,
    states: bypassStates(resolution.root, input),
    agentReason: rawApproval.success ? rawApproval.data.reason : null,
    devApproval: input.dev_approval,
    ...(internal.promptFn !== undefined && { promptFn: internal.promptFn }),
    ...(internal.now !== undefined && { now: internal.now }),
  })

  if (bypassGate.status === 'rejected') {
    const audit = appendAuditEntry(
      resolution.root,
      {
        event: 'code.start.rejected',
        tool: 'rsct_phase_code_start',
        spec_ref: input.spec_ref,
        spec_tier: input.spec_tier,
        reject_kind: bypassGate.reject_kind,
        reason: bypassGate.reason,
        bypasses_requested: requestedBypasses,
      },
      resolution.config?.audit,
    )
    const fields = auditFields(audit)
    return {
      status: 'bypass_gate_rejected',
      reject_kind: bypassGate.reject_kind,
      reason: bypassGate.reason,
      spec_ref: input.spec_ref,
      verification_gate: {
        status: 'bypassed_tier',
        spec_tier: input.spec_tier,
        v_block_found: false,
        v_spec_ref: null,
        v_completed_at: null,
        hint: 'bypass gate rejected before V evaluation',
      },
      classify_gate: {
        status: 'not_evaluated',
        spec_tier: input.spec_tier,
        tier_max_recorded: null,
        classified_at: null,
        hint: 'classify gate not evaluated (the bypass gate rejected first).',
      },
      plan_tracking_gate: notEvaluatedPlanTracking,
      phase_state_path: '',
      phase_state_written: false,
      audit_path: fields.audit_path,
      audit_error: fields.audit_error,
      hints: [bypassGate.reason],
    }
  }

  const classifyGate = evaluateClassifyGate({
    projectRoot: resolution.root,
    specTier: input.spec_tier,
    overrideClassifyDowngrade: input.override_classify_downgrade,
  })

  if (classifyGate.status === 'rejected_downgrade') {
    const audit = appendAuditEntry(
      resolution.root,
      {
        event: 'code.start.rejected',
        tool: 'rsct_phase_code_start',
        spec_ref: input.spec_ref,
        spec_tier: input.spec_tier,
        reject_kind: 'classify_downgrade',
        tier_max_recorded: classifyGate.tier_max_recorded,
        classified_at: classifyGate.classified_at,
      },
      resolution.config?.audit,
    )
    const fields = auditFields(audit)
    const placeholderVGate: VerificationGate = {
      status: 'bypassed_tier',
      spec_tier: input.spec_tier,
      v_block_found: false,
      v_spec_ref: null,
      v_completed_at: null,
      hint: 'classify gate rejected before V evaluation',
    }
    return {
      status: 'classify_gate_rejected',
      reject_kind: 'classify_downgrade',
      reason: classifyGate.hint,
      spec_ref: input.spec_ref,
      verification_gate: placeholderVGate,
      classify_gate: classifyGate,
      plan_tracking_gate: notEvaluatedPlanTracking,
      phase_state_path: '',
      phase_state_written: false,
      audit_path: fields.audit_path,
      audit_error: fields.audit_error,
      hints: [classifyGate.hint],
    }
  }

  if (classifyGate.status === 'overridden') {
    appendAuditEntry(
      resolution.root,
      {
        event: 'code.start.classify_downgrade_override',
        tool: 'rsct_phase_code_start',
        spec_ref: input.spec_ref,
        spec_tier: input.spec_tier,
        tier_max_recorded: classifyGate.tier_max_recorded,
      },
      resolution.config?.audit,
    )
  }

  const planTrackingGate = evaluatePlanTrackingGate({
    projectRoot: resolution.root,
    planSlug: input.plan_slug,
    specSlug: input.spec_slug,
    specTier: input.spec_tier,
    overridePlanTracking: input.override_plan_tracking,
  })

  if (PLAN_TRACKING_REJECTS.has(planTrackingGate.status)) {
    const audit = appendAuditEntry(
      resolution.root,
      {
        event: 'code.start.rejected',
        tool: 'rsct_phase_code_start',
        spec_ref: input.spec_ref,
        spec_tier: input.spec_tier,
        reject_kind: 'plan_tracking',
        plan_tracking_status: planTrackingGate.status,
        plan_slug: planTrackingGate.plan_slug,
        is_multi_phase: planTrackingGate.is_multi_phase,
      },
      resolution.config?.audit,
    )
    const fields = auditFields(audit)
    const placeholderVGate: VerificationGate = {
      status: 'bypassed_tier',
      spec_tier: input.spec_tier,
      v_block_found: false,
      v_spec_ref: null,
      v_completed_at: null,
      hint: 'verification gate not evaluated (plan-tracking gate rejected first)',
    }
    return {
      status: 'plan_tracking_gate_rejected',
      reject_kind: 'plan_tracking',
      reason: planTrackingGate.hint,
      spec_ref: input.spec_ref,
      verification_gate: placeholderVGate,
      classify_gate: classifyGate,
      plan_tracking_gate: planTrackingGate,
      phase_state_path: '',
      phase_state_written: false,
      audit_path: fields.audit_path,
      audit_error: fields.audit_error,
      hints: [planTrackingGate.hint],
    }
  }

  if (planTrackingGate.status === 'overridden') {
    appendAuditEntry(
      resolution.root,
      {
        event: 'code.start.plan_tracking_override',
        tool: 'rsct_phase_code_start',
        spec_ref: input.spec_ref,
        spec_tier: input.spec_tier,
        plan_slug: planTrackingGate.plan_slug,
        is_multi_phase: planTrackingGate.is_multi_phase,
      },
      resolution.config?.audit,
    )
  }

  const gate = evaluateVerificationGate({
    projectRoot: resolution.root,
    specRef: input.spec_ref,
    specTier: input.spec_tier,
    overrideVerificationSkip: input.override_verification_skip,
  })

  if (gate.status === 'rejected_required' || gate.status === 'rejected_incomplete') {
    const rejectKind =
      gate.status === 'rejected_required'
        ? 'verification_required'
        : 'verification_incomplete'
    const audit = appendAuditEntry(
      resolution.root,
      {
        event: 'code.start.rejected',
        tool: 'rsct_phase_code_start',
        spec_ref: input.spec_ref,
        spec_tier: input.spec_tier,
        reject_kind: rejectKind,
        v_block_found: gate.v_block_found,
        v_spec_ref: gate.v_spec_ref,
        v_completed_at: gate.v_completed_at,
      },
      resolution.config?.audit,
    )
    const fields = auditFields(audit)
    return {
      status: 'verification_gate_rejected',
      reject_kind: rejectKind,
      reason: gate.hint,
      spec_ref: input.spec_ref,
      verification_gate: gate,
      classify_gate: classifyGate,
      plan_tracking_gate: planTrackingGate,
      phase_state_path: '',
      phase_state_written: false,
      audit_path: fields.audit_path,
      audit_error: fields.audit_error,
      hints: [gate.hint],
    }
  }

  if (gate.status === 'overridden') {
    appendAuditEntry(
      resolution.root,
      {
        event: 'code.start.verification_override',
        tool: 'rsct_phase_code_start',
        spec_ref: input.spec_ref,
        spec_tier: input.spec_tier,
        v_block_found: gate.v_block_found,
        v_spec_ref: gate.v_spec_ref,
      },
      resolution.config?.audit,
    )
  }

  const bootstrap = evaluateBootstrapMarker({ projectRoot: resolution.root })
  if (bootstrap.status !== 'fresh') {
    appendAuditEntry(
      resolution.root,
      {
        event: 'code.start.bootstrap_warning',
        tool: 'rsct_phase_code_start',
        spec_ref: input.spec_ref,
        bootstrap_status: bootstrap.status,
        bootstrap_at: bootstrap.bootstrap_at,
        age_ms: bootstrap.age_ms,
      },
      resolution.config?.audit,
    )
  }

  let runAlonePatch: ((state: PhaseState) => void) | null = null
  if (input.run_alone) {
    const currentRead = readPhaseState(resolution.root)
    const current = currentRead.state ?? {}
    const rejectRunAlone = (rejectKind: 'run_alone_exists' | 'run_alone_not_at_root' | GateRejectKind, reason: string): PhaseCodeStartGateRejectedOutput => {
      const audit = appendAuditEntry(
        resolution.root,
        {
          event: rejectKind === 'dialog_no' || rejectKind === 'dialog_failed' || rejectKind === 'force_dialog_no_channel' || rejectKind === 'no_channel' ? 'run_alone.declined' : 'code.start.rejected',
          tool: 'rsct_phase_code_start',
          spec_ref: input.spec_ref,
          spec_tier: input.spec_tier,
          reject_kind: rejectKind,
          reason,
        },
        resolution.config?.audit,
      )
      const fields = auditFields(audit)
      return {
        status: 'run_alone_gate_rejected',
        reject_kind: rejectKind,
        reason,
        spec_ref: input.spec_ref,
        verification_gate: gate,
        classify_gate: classifyGate,
        plan_tracking_gate: planTrackingGate,
        phase_state_path: '',
        phase_state_written: false,
        audit_path: fields.audit_path,
        audit_error: fields.audit_error,
        hints: [`${reason} Nothing was started.`],
      }
    }
    const existingBlock = readRunAlone(current)
    if (existingBlock !== null) {
      return rejectRunAlone(
        'run_alone_exists',
        `A run-alone record already exists for spec '${existingBlock.spec_slug}'${existingBlock.pending.length > 0 ? ` with phases waiting for the developer (${existingBlock.pending.map((p) => p.phase).join(', ')})` : ''}. It ends when a REVIEW is approved with nothing pending, or with rsct_phase_abandon while a phase is active. Start the code phase without run_alone, or finish that run first.`,
      )
    }
    const home = runAloneHome(resolution.root)
    if (home.state === 'unknown') return rejectRunAlone('anchor_unconfirmed', `${home.reason}. Run alone was not started and no dialog was shown.`)
    if (home.state === 'home') {
      return rejectRunAlone(
        'run_alone_not_at_root',
        `Run alone is only available at the root of the repository or worktree (${home.home.replace(/\\/g, '/')}): the record must live where every commit and REVIEW of this repository reads it. Start it from that root.`,
      )
    }
    if (currentRead.parse_error === undefined && !startWouldBeRefused(current, input.spec_ref, input.spec_slug)) {
      const specSlug = input.spec_slug ?? current.spec_slug ?? input.spec_ref
      const choice = await gateRunAloneChoice({
        projectRoot: resolution.root,
        config: resolution.config,
        rsctInstalled: resolution.rsct_installed,
        specSlug,
        devApproval: input.dev_approval,
        ...(internal.promptFn !== undefined && { promptFn: internal.promptFn }),
        ...(internal.now !== undefined && { now: internal.now }),
      })
      if (choice.status === 'rejected') {
        return rejectRunAlone(choice.reject_kind, `Run alone was not approved (${choice.reject_kind}): ${choice.reason}.`)
      }
      runAlonePatch = (state) => {
        state.run_alone = { spec_slug: state.spec_slug!, approved_at: choice.approved_at, active: true, pending: [] }
      }
    }
  }

  const args: StartPhaseInput = {
    projectRoot: resolution.root,
    phase: 'code',
    specRef: input.spec_ref,
  }
  if (input.spec_slug !== undefined) args.specSlug = input.spec_slug
  if (input.scope_globs !== undefined) args.scopeGlobs = input.scope_globs
  if (input.persona !== undefined) args.persona = input.persona
  const result = startPhaseGeneric(args, resolution.config, runAlonePatch ? { patch: runAlonePatch } : {})
  const extras = {
    verification_gate: gate,
    classify_gate: classifyGate,
    plan_tracking_gate: planTrackingGate,
    bootstrap_marker: bootstrap,
  }
  const baseHints = result.hints ?? []
  if (runAlonePatch && result.status === 'started') {
    appendAuditEntry(
      resolution.root,
      {
        event: 'run_alone.approved',
        tool: 'rsct_phase_code_start',
        spec_ref: input.spec_ref,
        spec_slug: result.spec_slug,
        spec_tier: input.spec_tier,
      },
      resolution.config?.audit,
    )
    baseHints.push(
      `Run alone approved by the developer: rsct_phase_code_complete and rsct_phase_test_complete close with no dialog; each waits for the developer, who approves it at rsct_phase_review_complete before any commit. Follow the approved plan; stop when the review work is done.`,
    )
  }
  if (bootstrap.status !== 'fresh' && bootstrap.hint) {
    baseHints.push(bootstrap.hint)
  }
  if (auditor.enabled && result.status === 'started') {
    const tier = effectiveTier(ownVerification?.spec_tier, input.spec_tier)
    const frozen = freezePlan(resolution.root, { planSlug: input.plan_slug ?? null, specSlug: result.spec_slug ?? input.spec_ref, tier }, internal.auditorDeps ?? {})
    const planned = tier === 'standard' || tier === 'complex'
    baseHints.push(
      !frozen.ok
        ? `⚠ Auditor: the plan could not be frozen (${frozen.reason}); the auditor's locks ask for a new rsct_phase_code_start before they open.`
        : frozen.hash === null
          ? `${planned ? '⚠ ' : ''}Auditor: no plan or spec file was found for this task (tier ${tier}), so the auditor has no plan to check the work against.`
          : `Auditor: this task's plan is frozen (sha256 ${frozen.hash.slice(0, 12)}, tier ${tier}); the auditor's roles read this copy, never the live plan.`,
    )
  }
  const dialogApproved = bypassGate.status === 'approved' || runAlonePatch !== null
  if (result.status !== 'started' || !dialogApproved || !rawApproval.success) {
    return { ...result, ...extras, hints: baseHints }
  }
  const record = (internal.approvalRecorder ?? recordConsumedApproval)(rawApproval.data, {
    projectRoot: resolution.root,
    ...(internal.now !== undefined && { now: internal.now }),
    auditConfig: resolution.config?.audit,
  })
  if (!record.ok) {
    baseHints.push(
      `⚠ the code phase started, but I could not record this approval as used: ${record.error}. The same dev_approval (action_scope='${rawApproval.data.action_scope}', timestamp='${rawApproval.data.timestamp}') could be accepted again by mistake for a short time — use a fresh approval next time, or repair .rsct/approvals-seen.json.`,
    )
  }
  return {
    ...result,
    ...extras,
    anti_replay_persisted: record.ok,
    anti_replay_error: record.ok ? null : record.error,
    hints: baseHints,
  }
}

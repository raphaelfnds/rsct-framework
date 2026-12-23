import type { AuditorLockKind } from './auditor-locks.js'
import { type RsctConfig } from './project-root.js'
import { type FindingsGateRejectKind } from './findings.js'
import { type RoadmapAnchorRejectKind } from './roadmap-anchor.js'
import {
  readPhaseState,
  refuseUnreadableState,
  writePhaseState,
  type PhaseState,
} from './phase-scope.js'
import { appendAuditEntry, auditFields } from './audit-log.js'
import {
  gateRequest,
  type GateChannel,
  type GateRejectKind,
} from './request-gate.js'
import {
  promptYesNo,
  type DialogOptions,
  type DialogResult,
} from './os-dialog.js'
import {
  recordConsumedApproval,
  type FabricationSignal,
} from './dev-approval.js'
import { gateDialogFooter } from './gate-dialog.js'
import { DIALOG_UNCUT, specLabel } from './dialog-text.js'

export const RSCT_PHASES = [
  'research',
  'spec',
  'verification',
  'code',
  'test',
  'review',
] as const

export type RsctPhase = (typeof RSCT_PHASES)[number]

const PHASE_ORDER: readonly RsctPhase[] = [
  'research',
  'spec',
  'verification',
  'code',
  'test',
  'review',
]

export function nextPhase(current: RsctPhase): RsctPhase | null {
  const idx = PHASE_ORDER.indexOf(current)
  if (idx < 0 || idx >= PHASE_ORDER.length - 1) return null
  return PHASE_ORDER[idx + 1]!
}

export interface StartPhaseInput {
  projectRoot: string
  phase: RsctPhase
  specRef: string
  specSlug?: string
  scopeGlobs?: string[]
  persona?: string
}

export type StartPhaseStatus =
  | 'started'
  | 'phase_already_active'
  | 'previous_task_pending'
  | 'state_write_failed'

export interface StartPhaseResult {
  status: StartPhaseStatus
  phase: RsctPhase
  spec_ref: string
  spec_slug: string | null
  started_at: string
  scope_globs: string[]
  requested_persona: string | null
  phase_state_path: string
  phase_state_written: boolean
  existing_phase: string | null
  audit_path: string | null
  audit_error: string | null
  hints: string[]
}

export interface StartPhaseInternal {
  auditWriter?: typeof appendAuditEntry
  now?: Date
  patch?: (state: PhaseState) => void
}

export function isStaleVerificationLabel(state: PhaseState): boolean {
  return state.phase === 'verification' && state.verification?.completed_at != null
}

export function leftoverTaskSlug(
  state: PhaseState,
  phase: RsctPhase,
  specRef: string,
  specSlug: string | undefined,
): string | null {
  if (specSlug !== undefined) return null
  const leftover = state.spec_slug
  if (!leftover || leftover === specRef) return null
  if (state.phase === phase && !isStaleVerificationLabel(state)) return null
  return leftover
}

export function leftoverTaskHint(phase: RsctPhase, leftover: string, specRef: string, startedAt: string | null): string {
  return `Task '${leftover}'${startedAt ? ` (last phase started ${startedAt})` : ''} is still recorded in phase-state.json, and this start names '${specRef}'. Nothing was started. Ask the developer whether to continue task '${leftover}' or start a new one, then call rsct_phase_${phase}_start again with spec_slug='${leftover}' (continue) or spec_slug='${specRef}' (new task). Keep passing that same spec_slug on every later start of this task, so the question is not asked again.`
}

export function startPhaseGeneric(
  input: StartPhaseInput,
  config: RsctConfig | null,
  internal: StartPhaseInternal = {},
): StartPhaseResult {
  const appendAudit = internal.auditWriter ?? appendAuditEntry
  const startedAt = (internal.now ?? new Date()).toISOString()

  const existing = readPhaseState(input.projectRoot)
  const unreadable = refuseUnreadableState(input.projectRoot, existing)
  if (unreadable && !unreadable.ok && unreadable.reason === 'unreadable_state') {
    const audit = appendAudit(
      input.projectRoot,
      {
        event: `${input.phase}.start.rejected`,
        tool: `rsct_phase_${input.phase}_start`,
        spec_ref: input.specRef,
        reject_kind: 'state_unreadable',
      },
      config?.audit,
    )
    const fields = auditFields(audit)
    return {
      status: 'state_write_failed',
      phase: input.phase,
      spec_ref: input.specRef,
      spec_slug: null,
      started_at: startedAt,
      scope_globs: input.scopeGlobs ?? [],
      requested_persona: input.persona ?? null,
      phase_state_path: unreadable.path,
      phase_state_written: false,
      existing_phase: null,
      audit_path: fields.audit_path,
      audit_error: fields.audit_error,
      hints: [`⚠ ${unreadable.error} No phase was started.`],
    }
  }
  const baseState: PhaseState = existing.state ?? {}
  const existingPhase = baseState.phase

  const staleVerificationLabel = isStaleVerificationLabel(baseState)

  if (existingPhase && existingPhase !== input.phase && !staleVerificationLabel) {
    const audit = appendAudit(
      input.projectRoot,
      {
        event: `${input.phase}.start.rejected`,
        tool: `rsct_phase_${input.phase}_start`,
        spec_ref: input.specRef,
        reject_kind: 'phase_already_active',
        existing_phase: existingPhase,
      },
      config?.audit,
    )
    const fields = auditFields(audit)
    return {
      status: 'phase_already_active',
      phase: input.phase,
      spec_ref: input.specRef,
      spec_slug: baseState.spec_slug ?? null,
      started_at: startedAt,
      scope_globs: input.scopeGlobs ?? [],
      requested_persona: input.persona ?? null,
      phase_state_path: '',
      phase_state_written: false,
      existing_phase: existingPhase,
      audit_path: fields.audit_path,
      audit_error: fields.audit_error,
      hints: [
        `Phase '${existingPhase}' is already active. Close it with rsct_phase_${existingPhase}_complete, or discard it with rsct_phase_abandon (records a reason in the audit log), before starting a different phase.`,
      ],
    }
  }

  const leftover = leftoverTaskSlug(baseState, input.phase, input.specRef, input.specSlug)
  if (leftover !== null) {
    const audit = appendAudit(
      input.projectRoot,
      {
        event: `${input.phase}.start.rejected`,
        tool: `rsct_phase_${input.phase}_start`,
        spec_ref: input.specRef,
        reject_kind: 'previous_task_pending',
        existing_spec_slug: leftover,
      },
      config?.audit,
    )
    const fields = auditFields(audit)
    return {
      status: 'previous_task_pending',
      phase: input.phase,
      spec_ref: input.specRef,
      spec_slug: leftover,
      started_at: startedAt,
      scope_globs: input.scopeGlobs ?? [],
      requested_persona: input.persona ?? null,
      phase_state_path: '',
      phase_state_written: false,
      existing_phase: existingPhase ?? null,
      audit_path: fields.audit_path,
      audit_error: fields.audit_error,
      hints: [leftoverTaskHint(input.phase, leftover, input.specRef, baseState.started_at ?? null)],
    }
  }

  const newState: PhaseState = {
    ...baseState,
    phase: input.phase,
    spec_slug: input.specSlug ?? baseState.spec_slug ?? input.specRef,
    started_at: startedAt,
  }
  if (input.scopeGlobs !== undefined) newState.scope_globs = input.scopeGlobs
  internal.patch?.(newState)

  const writeResult = writePhaseState(input.projectRoot, newState)

  if (staleVerificationLabel && existingPhase !== input.phase) {
    appendAudit(
      input.projectRoot,
      {
        event: 'phase.stale_label_cleared',
        tool: `rsct_phase_${input.phase}_start`,
        spec_ref: input.specRef,
        previous_phase: existingPhase,
        previous_spec_slug: baseState.spec_slug ?? null,
        verification_spec_ref: baseState.verification?.spec_ref ?? null,
        verification_completed_at: baseState.verification?.completed_at ?? null,
        phase_state_written: writeResult.ok,
      },
      config?.audit,
    )
  }

  const audit = appendAudit(
    input.projectRoot,
    {
      event: `${input.phase}.start`,
      tool: `rsct_phase_${input.phase}_start`,
      spec_ref: input.specRef,
      spec_slug: newState.spec_slug,
      requested_persona: input.persona ?? null,
      scope_globs: input.scopeGlobs ?? [],
      phase_state_written: writeResult.ok,
    },
    config?.audit,
  )
  const fields = auditFields(audit)

  const hints: string[] = []
  if (writeResult.ok) {
    hints.push(
      `Phase '${input.phase}' started for spec_ref='${input.specRef}'. State at ${writeResult.path}. Call rsct_phase_${input.phase}_complete with dev_approval (action_scope='${input.phase}_complete:spec_ref=${input.specRef}') when ready.`,
    )
  } else if (writeResult.reason === 'locked') {
    hints.push(
      `⚠ another session is editing phase-state.json (locked ${writeResult.lock_age_ms}ms ago by session ${writeResult.held_by_session ?? 'unknown'}). Wait and retry.`,
    )
  } else {
    hints.push(`⚠ phase-state.json write failed: ${writeResult.error}.`)
  }

  return {
    status: writeResult.ok ? 'started' : 'state_write_failed',
    phase: input.phase,
    spec_ref: input.specRef,
    spec_slug: newState.spec_slug ?? null,
    started_at: startedAt,
    scope_globs: input.scopeGlobs ?? [],
    requested_persona: input.persona ?? null,
    phase_state_path: writeResult.path,
    phase_state_written: writeResult.ok,
    existing_phase: null,
    audit_path: fields.audit_path,
    audit_error: fields.audit_error,
    hints,
  }
}

export interface CompletePhaseInput {
  projectRoot: string
  phase: RsctPhase
  specRef: string
  devApproval: unknown
}

export type CompletePhaseStatus =
  | 'completed'
  | 'deferred'
  | 'rejected'
  | 'state_write_failed'
  | 'no_active_phase'

export type CompletePhaseRejectKind =
  | GateRejectKind
  | 'spec_ref_mismatch'
  | 'phase_mismatch'
  | 'block_actions_present'
  | 'run_alone_rejected'
  | 'run_alone_state_write_failed'
  | 'run_alone_pending'
  | RoadmapAnchorRejectKind
  | FindingsGateRejectKind
  | AuditorLockKind

export interface CompletePhaseResult {
  status: CompletePhaseStatus
  phase: RsctPhase
  channel: GateChannel | null
  reject_kind: CompletePhaseRejectKind | null
  reason: string | null
  fabrication_signals: FabricationSignal[]
  spec_ref: string
  cleared: boolean
  next_recommended_phase: RsctPhase | null
  audit_path: string | null
  audit_error: string | null
  anti_replay_persisted: boolean | null
  anti_replay_error: string | null
  hints: string[]
}

export interface CompletePhaseInternal {
  promptFn?: (options: DialogOptions) => Promise<DialogResult>
  now?: Date
  auditWriter?: typeof appendAuditEntry
  approvalRecorder?: typeof recordConsumedApproval
  dialogFacts?: string
  dialogDetail?: string
  forceDialog?: boolean
  forceDialogReason?: string
  completeAuditFields?: Record<string, unknown>
}

export function precheckPhaseComplete(
  input: CompletePhaseInput,
  config: RsctConfig | null,
  internal: CompletePhaseInternal = {},
): CompletePhaseResult | null {
  const appendAudit = internal.auditWriter ?? appendAuditEntry
  const existing = readPhaseState(input.projectRoot)
  if (!existing.exists || !existing.state?.phase) {
    return {
      status: 'no_active_phase',
      phase: input.phase,
      channel: null,
      reject_kind: null,
      reason:
        'no active phase in .rsct/phase-state.json — call rsct_phase_*_start first',
      fabrication_signals: [],
      spec_ref: input.specRef,
      cleared: false,
      next_recommended_phase: null,
      audit_path: null,
      audit_error: null,
      anti_replay_persisted: null,
      anti_replay_error: null,
      hints: [
        `No active phase in phase-state.json. Run rsct_phase_${input.phase}_start before _complete.`,
      ],
    }
  }

  const state = existing.state

  if (state.phase !== input.phase) {
    const audit = appendAudit(
      input.projectRoot,
      {
        event: `${input.phase}.complete.rejected`,
        tool: `rsct_phase_${input.phase}_complete`,
        spec_ref: input.specRef,
        reject_kind: 'phase_mismatch',
        active_phase: state.phase,
      },
      config?.audit,
    )
    const fields = auditFields(audit)
    return {
      status: 'rejected',
      phase: input.phase,
      channel: null,
      reject_kind: 'phase_mismatch',
      reason: `active phase is '${state.phase}', not '${input.phase}'`,
      fabrication_signals: [],
      spec_ref: input.specRef,
      cleared: false,
      next_recommended_phase: null,
      audit_path: fields.audit_path,
      audit_error: fields.audit_error,
      anti_replay_persisted: null,
      anti_replay_error: null,
      hints: [
        `phase-state.json holds phase='${state.phase}', not '${input.phase}'. Call rsct_phase_${state.phase}_complete instead, or discard that phase with rsct_phase_abandon.`,
      ],
    }
  }

  if (state.spec_slug && state.spec_slug !== input.specRef) {
    const audit = appendAudit(
      input.projectRoot,
      {
        event: `${input.phase}.complete.rejected`,
        tool: `rsct_phase_${input.phase}_complete`,
        spec_ref: input.specRef,
        reject_kind: 'spec_ref_mismatch',
        existing_spec_slug: state.spec_slug,
      },
      config?.audit,
    )
    const fields = auditFields(audit)
    return {
      status: 'rejected',
      phase: input.phase,
      channel: null,
      reject_kind: 'spec_ref_mismatch',
      reason: `phase-state holds spec_slug='${state.spec_slug}' but input spec_ref is '${input.specRef}'`,
      fabrication_signals: [],
      spec_ref: input.specRef,
      cleared: false,
      next_recommended_phase: null,
      audit_path: fields.audit_path,
      audit_error: fields.audit_error,
      anti_replay_persisted: null,
      anti_replay_error: null,
      hints: [
        `spec_ref mismatch — pass spec_ref='${state.spec_slug}' to match the active phase.`,
      ],
    }
  }

  return null
}

export async function gatePhaseComplete(
  input: CompletePhaseInput,
  config: RsctConfig | null,
  internal: CompletePhaseInternal = {},
): Promise<CompletePhaseResult> {
  const promptFn = internal.promptFn ?? promptYesNo
  const now = internal.now ?? new Date()
  const appendAudit = internal.auditWriter ?? appendAuditEntry
  const recordApproval = internal.approvalRecorder ?? recordConsumedApproval

  const precheck = precheckPhaseComplete(input, config, internal)
  if (precheck) return precheck
  const state = readPhaseState(input.projectRoot).state as PhaseState

  const gate = await gateRequest({
    toolName: `rsct_phase_${input.phase}_complete`,
    approval: input.devApproval,
    ...(internal.forceDialog === true && { forceDialog: true }),
    ...(internal.forceDialogReason !== undefined && { forceDialogReason: internal.forceDialogReason }),
    dialog: {
      title: `RSCT — ${input.phase} complete`,
      message:
        `Complete the ${input.phase} phase?` +
        (internal.dialogFacts ? `\n\n${internal.dialogFacts}` : '') +
        gateDialogFooter(input.projectRoot) +
        (internal.dialogDetail ? `\n\n${internal.dialogDetail}` : '') +
        `\n\nSpec: '${specLabel(input.specRef, DIALOG_UNCUT)}'`,
    },
    projectRoot: input.projectRoot,
    ...(config?.approval_modes !== undefined && {
      approvalModes: config.approval_modes,
    }),
    auditConfig: config?.audit,
    promptFn,
    now,
  })

  if (gate.status === 'rejected') {
    const audit = appendAudit(
      input.projectRoot,
      {
        event: `${input.phase}.complete.rejected`,
        tool: `rsct_phase_${input.phase}_complete`,
        spec_ref: input.specRef,
        reject_kind: gate.reject_kind,
        reason: gate.reason,
        fabrication_signals: gate.fabrication_signals,
      },
      config?.audit,
    )
    const fields = auditFields(audit)
    return {
      status: 'rejected',
      phase: input.phase,
      channel: null,
      reject_kind: gate.reject_kind,
      reason: gate.reason,
      fabrication_signals: gate.fabrication_signals,
      spec_ref: input.specRef,
      cleared: false,
      next_recommended_phase: null,
      audit_path: fields.audit_path,
      audit_error: fields.audit_error,
      anti_replay_persisted: null,
      anti_replay_error: null,
      hints: [`Approval rejected (${gate.reject_kind}): ${gate.reason}`],
    }
  }

  const newState: PhaseState = { ...state }
  delete newState.phase
  delete newState.scope_globs
  delete newState.started_at
  if (nextPhase(input.phase) === null) {
    newState.context_stale = { since: now.toISOString(), reason: 'plan_closed' }
  }

  const writeResult = writePhaseState(input.projectRoot, newState)
  const record = recordApproval(gate.approval, {
    projectRoot: input.projectRoot,
    now,
    auditConfig: config?.audit,
  })

  const recommended = nextPhase(input.phase)
  const completedAt = now.toISOString()

  const completeAudit = appendAudit(
    input.projectRoot,
    {
      event: `${input.phase}.complete`,
      tool: `rsct_phase_${input.phase}_complete`,
      spec_ref: input.specRef,
      channel: gate.channel,
      fabrication_signals: gate.fabrication_signals,
      next_recommended_phase: recommended,
      completed_at: completedAt,
      phase_state_written: writeResult.ok,
      ...internal.completeAuditFields,
    },
    config?.audit,
  )
  const fields = auditFields(completeAudit)

  const hints: string[] = []
  if (writeResult.ok) {
    if (recommended) {
      hints.push(
        `${input.phase} complete for '${input.specRef}'. Next recommended phase: '${recommended}' — call rsct_phase_${recommended}_start when ready.`,
      )
    } else {
      hints.push(
        `${input.phase} complete for '${input.specRef}' — task cycle finished. spec_slug retained for traceability.`,
      )
    }
  } else if (writeResult.reason === 'locked') {
    hints.push(
      `⚠ ${input.phase} complete approved but another session is editing phase-state.json (locked ${writeResult.lock_age_ms}ms ago). State may be inconsistent.`,
    )
  } else {
    hints.push(
      `⚠ ${input.phase} complete approved but phase-state.json write failed: ${writeResult.error}.`,
    )
  }
  if (!record.ok) {
    hints.push(
      `⚠ I could not record this approval as used: ${record.error}. The dev_approval could be accepted again by mistake for a short time — use a fresh one next time, or repair .rsct/approvals-seen.json.`,
    )
  }
  if (fields.audit_error !== null) {
    hints.push(`⚠ ${input.phase}.complete audit write failed: ${fields.audit_error}.`)
  }

  return {
    status: writeResult.ok ? 'completed' : 'state_write_failed',
    phase: input.phase,
    channel: gate.channel,
    reject_kind: null,
    reason: null,
    fabrication_signals: gate.fabrication_signals,
    spec_ref: input.specRef,
    cleared: writeResult.ok,
    next_recommended_phase: recommended,
    audit_path: fields.audit_path,
    audit_error: fields.audit_error,
    anti_replay_persisted: record.ok,
    anti_replay_error: record.ok ? null : (record.error ?? null),
    hints,
  }
}

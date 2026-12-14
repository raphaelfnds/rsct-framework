import { z } from 'zod/v3'
import type { Tool } from '@modelcontextprotocol/sdk/types.js'

import { appendAuditEntry, auditFields } from '../lib/audit-log.js'
import { resolveProjectRoot } from '../lib/project-root.js'
import {
  gatePhaseComplete,
  precheckPhaseComplete,
  type CompletePhaseInput,
  type CompletePhaseInternal,
  type CompletePhaseResult,
} from '../lib/phase-machine.js'
import { anchorAudit, anchorDialog, anchorPlan, planSlugOf } from '../lib/roadmap-anchor.js'
import { detectRemovedOptions, type RemovedOptionsRejection } from '../lib/removed-options.js'

export const PHASE_SPEC_COMPLETE_REMOVED_OPTIONS = ['include_review'] as const

export const phaseSpecCompleteInputSchema = z
  .object({
    project_root: z.string().optional(),
    spec_ref: z.string().min(1),
    plan_slug: z.string().min(1).optional(),
    dev_approval: z.unknown(),
  })
  .strict()

export type PhaseSpecCompleteInput = z.infer<
  typeof phaseSpecCompleteInputSchema
>
export type PhaseSpecCompleteOutput = CompletePhaseResult | RemovedOptionsRejection

export const phaseSpecCompleteTool: Tool = {
  name: 'rsct_phase_spec_complete',
  description:
    '§C-gated S phase closure. Reads .rsct/phase-state.json (must hold phase="spec" + matching spec_slug), reads the approved plan from plan_<plan_slug>.md at the project root (plan_slug defaults to spec_ref; write the file after the developer\'s OK in the chat, BEFORE this call), refuses with no dialog when its "## Roadmap item" section does not hold one line — `RM-NNN — advances`, `RM-NNN — completes` (an open item of documentation/roadmap.md) or `outside the roadmap: <reason>` —, validates dev_approval, pops the OS dialog when required, and clears the active phase on success. Suggested action_scope: "spec_complete:spec_ref=<X>". Next recommended phase: verification (call rsct_phase_verification_start to run the audit-level sweep; required before code for standard+complex). The cycle is R→S→V→C→T→REVIEW, and REVIEW is mandatory at every tier — there is no decision to record here. include_review was removed in 2.11.0 and is rejected with reject_kind="review_option_removed".',
  inputSchema: {
    type: 'object',
    required: ['spec_ref', 'dev_approval'],
    properties: {
      project_root: { type: 'string' },
      spec_ref: { type: 'string' },
      plan_slug: {
        type: 'string',
        description: 'Slug of plan_<slug>.md at the project root. Defaults to spec_ref (or the <slug> in it, when spec_ref is the path of plan_<slug>.md); pass it when they differ, as in a plan of several phases.',
      },
      dev_approval: { type: 'object' },
    },
    additionalProperties: false,
  },
}

export async function phaseSpecCompleteHandler(
  rawInput: unknown,
  internal: CompletePhaseInternal = {},
): Promise<PhaseSpecCompleteOutput> {
  const removed = detectRemovedOptions(rawInput, PHASE_SPEC_COMPLETE_REMOVED_OPTIONS)
  if (removed) return removed
  const input = phaseSpecCompleteInputSchema.parse(rawInput ?? {})
  const resolution = resolveProjectRoot(input.project_root)
  const args: CompletePhaseInput = {
    projectRoot: resolution.root,
    phase: 'spec',
    specRef: input.spec_ref,
    devApproval: input.dev_approval,
  }
  const precheck = precheckPhaseComplete(args, resolution.config, internal)
  if (precheck) return precheck

  const appendAudit = internal.auditWriter ?? appendAuditEntry
  const anchored = anchorPlan(resolution.root, input.plan_slug ?? planSlugOf(input.spec_ref))
  if (!anchored.ok) {
    const audit = appendAudit(
      resolution.root,
      {
        event: 'spec.complete.rejected',
        tool: 'rsct_phase_spec_complete',
        spec_ref: input.spec_ref,
        plan_slug: input.plan_slug ?? null,
        reject_kind: anchored.kind,
        reason: anchored.reason,
      },
      resolution.config?.audit,
    )
    return {
      status: 'rejected',
      phase: 'spec',
      channel: null,
      reject_kind: anchored.kind,
      reason: anchored.reason,
      fabrication_signals: [],
      spec_ref: input.spec_ref,
      cleared: false,
      next_recommended_phase: null,
      ...auditFields(audit),
      anti_replay_persisted: null,
      anti_replay_error: null,
      hints: [`${anchored.reason} No dialog was shown.`],
    }
  }

  const { anchor } = anchored
  const dialog = anchorDialog(anchor)
  const result = await gatePhaseComplete(args, resolution.config, {
    ...internal,
    dialogFacts: dialog.facts,
    ...(dialog.detail !== null && { dialogDetail: dialog.detail }),
    completeAuditFields: anchorAudit(anchor),
  })
  if (result.status === 'completed' && anchor.line.relation === 'outside') {
    appendAudit(
      resolution.root,
      {
        event: 'roadmap.outside',
        tool: 'rsct_phase_spec_complete',
        spec_ref: input.spec_ref,
        plan_slug: anchor.plan_slug,
        reason: anchor.line.reason,
        channel: result.channel,
      },
      resolution.config?.audit,
    )
  }
  return result
}

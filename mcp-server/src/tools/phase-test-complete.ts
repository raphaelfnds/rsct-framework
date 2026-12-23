import { z } from 'zod/v3'
import type { Tool } from '@modelcontextprotocol/sdk/types.js'

import { appendAuditEntry, auditFields } from '../lib/audit-log.js'
import { markNoticesShown, pendingNotices, phaseLock, windowShown } from '../lib/auditor-locks.js'
import type { AuditorRunDeps } from '../lib/auditor-run.js'
import { resolveProjectRoot } from '../lib/project-root.js'
import {
  gatePhaseComplete,
  precheckPhaseComplete,
  type CompletePhaseInternal,
  type CompletePhaseResult,
} from '../lib/phase-machine.js'
import { deferPhaseComplete } from '../lib/run-alone.js'

export const phaseTestCompleteInputSchema = z
  .object({
    project_root: z.string().optional(),
    spec_ref: z.string().min(1),
    dev_approval: z.unknown(),
  })
  .strict()

export type PhaseTestCompleteInput = z.infer<
  typeof phaseTestCompleteInputSchema
>
export type PhaseTestCompleteOutput = CompletePhaseResult

export const phaseTestCompleteTool: Tool = {
  name: 'rsct_phase_test_complete',
  description:
    '§C-gated T phase closure. Reads .rsct/phase-state.json (must hold phase="test" + matching spec_slug), validates dev_approval, pops the OS dialog when required, and clears the active phase on success. When the developer chose run alone at rsct_phase_code_start, it closes with NO dialog (status "deferred"): the phase waits in run_alone.pending for the developer, who approves it in its own dialog at rsct_phase_review_complete, before any commit. Suggested action_scope: "test_complete:spec_ref=<X>". Next recommended phase: review — the mandatory REVIEW over code and tests together closes the cycle (R→S→V→C→T→REVIEW).',
  inputSchema: {
    type: 'object',
    required: ['spec_ref', 'dev_approval'],
    properties: {
      project_root: { type: 'string' },
      spec_ref: { type: 'string' },
      dev_approval: { type: 'object' },
    },
    additionalProperties: false,
  },
}

export async function phaseTestCompleteHandler(
  rawInput: unknown,
  internal: CompletePhaseInternal & { auditorDeps?: AuditorRunDeps } = {},
): Promise<PhaseTestCompleteOutput> {
  const input = phaseTestCompleteInputSchema.parse(rawInput ?? {})
  const resolution = resolveProjectRoot(input.project_root)
  const args = {
    projectRoot: resolution.root,
    phase: 'test' as const,
    specRef: input.spec_ref,
    devApproval: input.dev_approval,
  }
  const precheck = precheckPhaseComplete(args, resolution.config, internal)
  if (precheck) return precheck
  const lock = phaseLock(resolution.root, internal.auditorDeps)
  if (lock !== null) {
    const audit = (internal.auditWriter ?? appendAuditEntry)(
      resolution.root,
      { event: 'test.complete.rejected', tool: 'rsct_phase_test_complete', spec_ref: input.spec_ref, reject_kind: lock.reject_kind },
      resolution.config?.audit,
    )
    const fields = auditFields(audit)
    return {
      status: 'rejected',
      phase: 'test',
      channel: null,
      reject_kind: lock.reject_kind,
      reason: lock.reason,
      fabrication_signals: [],
      spec_ref: input.spec_ref,
      cleared: false,
      next_recommended_phase: null,
      audit_path: fields.audit_path,
      audit_error: fields.audit_error,
      anti_replay_persisted: null,
      anti_replay_error: null,
      hints: [lock.reason],
    }
  }
  const deferred = deferPhaseComplete(args, resolution.config, internal)
  if (deferred !== null) return deferred
  const notices = pendingNotices(resolution.root, internal.auditorDeps)
  const facts = [internal.dialogFacts, notices.text].filter((t): t is string => t !== undefined && t.length > 0).join('\n\n')
  const result = await gatePhaseComplete(args, resolution.config, facts.length > 0 ? { ...internal, dialogFacts: facts } : internal)
  if (windowShown(result.status !== 'rejected', result.channel, result.reject_kind)) markNoticesShown(resolution.root, notices.shown, internal.auditorDeps)
  return result
}

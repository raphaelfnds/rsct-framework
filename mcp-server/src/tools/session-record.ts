import { z } from 'zod/v3'
import type { Tool } from '@modelcontextprotocol/sdk/types.js'

import { appendAuditEntry, auditFields, auditOrigin } from '../lib/audit-log.js'
import { recordConsumedApproval, type FabricationSignal } from '../lib/dev-approval.js'
import { getHeadShaFull, readGitState } from '../lib/git.js'
import { promptYesNo, type DialogOptions, type DialogResult } from '../lib/os-dialog.js'
import { memoryEnabled, resolveProjectRoot } from '../lib/project-root.js'
import { gateRequest, type GateChannel, type GateRejectKind } from '../lib/request-gate.js'
import { readSessionFacts, SESSION_RECORD_SAVED } from '../lib/session-facts.js'
import {
  contradiction,
  prepareMemoryFolder,
  recordPath,
  recordText,
  renderAgentSections,
  saveRecord,
  secretSections,
  sessionDialog,
} from '../lib/session-memory.js'

const items = (what: string) => z.array(z.string().trim().min(1)).max(10).describe(what)

export const sessionRecordInputSchema = z
  .object({
    project_root: z.string().optional(),
    tried_and_failed: items('What was tried in this period and did not work, one item each. Required: pass [] only when nothing failed. The dialog says so when the facts show otherwise.'),
    developer_said: items("The developer's own words that decide something, quoted literally, one item each.").default([]),
    still_to_do: items('What is left open, one item each.').default([]),
    dev_approval: z.unknown().optional().describe('Leave it out to preview the facts without a dialog. Pass it (action_scope starting with "session_record:") to ask the developer to save the record.'),
  })
  .strict()

export type SessionRecordStatus = 'disabled' | 'preview' | 'too_long' | 'secret_found' | 'not_ignored' | 'anchor_unconfirmed' | 'rejected' | 'write_failed' | 'saved'

export interface SessionRecordOutput {
  status: SessionRecordStatus
  path: string | null
  facts: string[]
  since: string | null
  reason: string | null
  reject_kind: GateRejectKind | null
  channel: GateChannel | null
  fabrication_signals: FabricationSignal[]
  audit_path: string | null
  audit_error: string | null
  anti_replay_persisted: boolean | null
  anti_replay_error: string | null
  hints: string[]
}

export interface SessionRecordInternal {
  promptFn?: (options: DialogOptions) => Promise<DialogResult>
  now?: Date
  auditWriter?: typeof appendAuditEntry
  approvalRecorder?: typeof recordConsumedApproval
}

const AGENT_LIST = { type: 'array', items: { type: 'string', minLength: 1 }, maxItems: 10 }

export const sessionRecordTool: Tool = {
  name: 'rsct_session_record',
  description:
    'Save a short record of the work since the last one, for the next session to read. Works only when the project turns its memory on ("memory": {"enabled": true} in .rsct.json); otherwise it answers "disabled" and does nothing. RSCT builds the facts itself, from git and the audit log: commits, work done outside RSCT or undone, pushes and merges, phases, refusals, exceptions and files not committed. They cover everything since the last record of this folder, so a session that left no record is not lost. You add only three short lists, saved apart and marked as told by the agent: what the developer said (literal quotes), what was tried and failed, what is still to do. Call it without dev_approval to preview the facts, then with dev_approval: a FORCED OS dialog (trust_allowed_for does not apply) shows the developer the facts, one line each, and your lists in full, and no record is saved without a Yes. The file stays on this machine, under .rsct/memory/sessions/, ignored by git.',
  inputSchema: {
    type: 'object',
    required: ['tried_and_failed'],
    properties: {
      project_root: { type: 'string' },
      tried_and_failed: { ...AGENT_LIST, description: 'What was tried and did not work, one item each. [] only when nothing failed.' },
      developer_said: { ...AGENT_LIST, description: "The developer's own words that decide something, quoted literally." },
      still_to_do: { ...AGENT_LIST, description: 'What is left open.' },
      dev_approval: { type: 'object', description: 'Leave out to preview. action_scope starts with "session_record:".' },
    },
    additionalProperties: false,
  },
}

export async function sessionRecordHandler(rawInput: unknown, internal: SessionRecordInternal = {}): Promise<SessionRecordOutput> {
  const input = sessionRecordInputSchema.parse(rawInput ?? {})
  const { root: projectRoot, config } = resolveProjectRoot(input.project_root)
  const now = internal.now ?? new Date()
  const appendAudit = internal.auditWriter ?? appendAuditEntry
  const recordApproval = internal.approvalRecorder ?? recordConsumedApproval

  const output: SessionRecordOutput = {
    status: 'disabled',
    path: null,
    facts: [],
    since: null,
    reason: null,
    reject_kind: null,
    channel: null,
    fabrication_signals: [],
    audit_path: null,
    audit_error: null,
    anti_replay_persisted: null,
    anti_replay_error: null,
    hints: [],
  }
  if (!memoryEnabled(config)) {
    return { ...output, reason: 'the project memory is off', hints: ['Nothing was read or written. The developer turns it on with "memory": {"enabled": true} in .rsct.json.'] }
  }

  const { facts } = readSessionFacts(projectRoot, config, now)
  const seen = { ...output, facts: facts.lines, since: facts.since }
  const sections = { developer_said: input.developer_said, tried_and_failed: input.tried_and_failed, still_to_do: input.still_to_do }

  const secrets = secretSections(sections, config)
  if (secrets.length > 0) {
    return { ...seen, status: 'secret_found', reason: `${secrets.join(', ')}: an item looks like a credential`, hints: ['Nothing was written. Take the credential out of the text; a record never holds one.'] }
  }
  const { agent, oversized } = renderAgentSections(sections)
  if (oversized !== null) {
    return { ...seen, status: 'too_long', reason: oversized, hints: ['Nothing was written. The developer approves exactly what the dialog shows, so it has to fit: shorten the sections named above, without dropping a failure.'] }
  }
  const warning = contradiction(facts, sections)
  if (input.dev_approval === undefined) {
    return {
      ...seen,
      status: 'preview',
      hints: [...(warning === null ? [] : [warning]), ...facts.gaps.map((gap) => `⚠ ${gap}`), 'Preview only, nothing was written. Pass dev_approval to show the record to the developer.'],
    }
  }
  const folder = prepareMemoryFolder(projectRoot)
  if (!folder.ok) return { ...seen, status: folder.kind, reason: folder.reason, hints: ['Nothing was written. Tell the developer.'] }

  const gate = await gateRequest({
    toolName: 'rsct_session_record',
    approval: input.dev_approval,
    forceDialog: true,
    forceDialogReason: 'nothing enters the project memory without the developer',
    dialog: { title: 'RSCT — save session record', message: sessionDialog(projectRoot, facts, agent, warning).message },
    projectRoot,
    ...(config?.approval_modes !== undefined && { approvalModes: config.approval_modes }),
    auditConfig: config?.audit,
    promptFn: internal.promptFn ?? promptYesNo,
    now,
  })
  if (gate.status === 'rejected') {
    const audit = appendAudit(
      projectRoot,
      { event: 'session_record.rejected', tool: 'rsct_session_record', reject_kind: gate.reject_kind, reason: gate.reason, fabrication_signals: gate.fabrication_signals },
      config?.audit,
    )
    return {
      ...seen,
      ...auditFields(audit),
      status: 'rejected',
      reason: gate.reason,
      reject_kind: gate.reject_kind,
      fabrication_signals: gate.fabrication_signals,
      hints: [`Approval rejected (${gate.reject_kind}): ${gate.reason}`],
    }
  }

  const { branch } = readGitState(projectRoot)
  const saved = saveRecord(folder.root, branch, recordText(facts, agent, branch, warning), now)
  const approved = { ...seen, channel: gate.channel, fabrication_signals: gate.fabrication_signals }
  if (!saved.ok) return { ...approved, status: 'write_failed', reason: saved.error, hints: ['The developer said Yes, but the file could not be written.'] }

  const used = recordApproval(gate.approval, { projectRoot, now, auditConfig: config?.audit })
  const origin = auditOrigin(projectRoot)
  const audit = auditFields(
    appendAudit(
      projectRoot,
      {
        event: SESSION_RECORD_SAVED,
        tool: 'rsct_session_record',
        path: saved.path,
        branch,
        head_sha: getHeadShaFull(projectRoot),
        since: facts.since,
        until: facts.until,
        worktrees: [...(origin === null ? [] : [origin.worktree]), ...facts.lost.map((one) => one.worktree)],
        channel: gate.channel,
        fabrication_signals: gate.fabrication_signals,
      },
      config?.audit,
    ),
  )
  const path = recordPath(folder.root, saved.path)
  return {
    ...approved,
    ...audit,
    status: 'saved',
    path,
    anti_replay_persisted: used.ok,
    anti_replay_error: used.ok ? null : used.error,
    hints: [
      `Saved ${path}. It stays on this machine; the developer may delete it at any time.`,
      ...(used.ok ? [] : [`⚠ I could not record this approval as used: ${used.error}. Use a fresh dev_approval next time, or repair .rsct/approvals-seen.json.`]),
      ...(audit.audit_error === null ? [] : [`⚠ The audit log did not record it (${audit.audit_error}), so the next record will cover this period again.`]),
    ],
  }
}

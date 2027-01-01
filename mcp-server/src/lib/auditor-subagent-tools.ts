import { homedir } from 'node:os'
import { effectiveAuditor } from './auditor-project.js'
import { parseVerdict, type AuditorVerdict } from './auditor-provider.js'
import { appendAuditorRecord, canonicalJson, placeReason, projectIdentity, type AuditorRecord } from './auditor-records.js'
import { findingLines, recordDeps, removeReport, stamp, writeReport, type AuditorRunDeps, type ShownFinding } from './auditor-run.js'
import { loadAuditorState, noteTampered } from './auditor-state.js'
import { addAuditorNotice, anchorRejection, auditorHome, ensureMachineSecret } from './auditor-store.js'
import {
  boundRecord,
  callerUsed,
  checkAuditorDefinition,
  closedText,
  codeState,
  isCodeShape,
  openCodes,
  PACKAGE_TOOL,
  pagesServed,
  readPending,
  removePending,
  runCallFor,
  sha256,
  startedRecord,
  startedTwice,
  VERDICT_TOOL,
  verifyCaller,
  type Caller,
  type PendingPackage,
} from './auditor-subagent.js'
import { checkVerdict, ruleIndex } from './auditor-verdict.js'

export type SubagentToolOutcome =
  | { status: 'off' | 'refused' | 'retry' | 'unreadable' | 'record_failed'; message: string }
  | { status: 'page'; page: number; pages: number; content: string; next: string }
  | { status: 'invalid'; error: string; message: string }
  | { status: 'fallback'; message: string }
  | { status: 'recorded'; decision: string; message: string }

interface Checked {
  records: AuditorRecord[]
  index: number
  pendingRecord: AuditorRecord
  pending: PendingPackage
  caller: Caller
  codeSha256: string
}

function nowOf(deps: AuditorRunDeps): Date {
  return deps.now?.() ?? new Date()
}

function refused(message: string): SubagentToolOutcome {
  return { status: 'refused', message: `${message} Reply with this message and stop.` }
}

function stillOpen(projectRoot: string, codeSha256: string, deps: AuditorRunDeps): boolean {
  const read = loadAuditorState(projectRoot, recordDeps(deps))
  return read.unreadable === null && codeState(read.records, codeSha256, nowOf(deps)).state === 'open'
}

const CLOSED_MEANWHILE = 'RSCT refused this call: the code was closed while the call was checked.'

function close(projectRoot: string, r: AuditorRecord, codeSha256: string, cause: string, deps: AuditorRunDeps): boolean {
  const fell = appendAuditorRecord(projectRoot, 'fallback', r.spec_slug, { role: r.role, artifact_hash: r.artifact_hash, from_level: 2, to_level: 3, cause, code_sha256: codeSha256 }, recordDeps(deps))
  if (fell.ok) removePending(projectRoot, codeSha256)
  return fell.ok
}

function check(projectRoot: string, code: string, toolName: string, subject: string, caller: unknown, deps: AuditorRunDeps): { ok: true; c: Checked } | { ok: false; outcome: SubagentToolOutcome } {
  if (!effectiveAuditor(projectRoot).enabled) return { ok: false, outcome: { status: 'off', message: 'The auditor is off in this project. Nothing was read.' } }
  if (!isCodeShape(code)) return { ok: false, outcome: refused('The code is not an RSCT auditor code.') }
  const now = nowOf(deps)
  const codeSha256 = sha256(code)
  const pending = readPending(projectRoot, codeSha256)
  const read = loadAuditorState(projectRoot, recordDeps(deps))
  if (read.unreadable !== null) return { ok: false, outcome: { status: 'unreadable', message: `The auditor records could not be read (${read.unreadable}).` } }
  const state = codeState(read.records, codeSha256, now)
  if (state.state === 'expired') {
    const closed = close(projectRoot, state.record, codeSha256, 'subagent_timeout', deps)
    return { ok: false, outcome: refused(`RSCT refused this call: the code is past its time, ${closedText(closed)}.`) }
  }
  if (state.state !== 'open') return { ok: false, outcome: refused(`RSCT refused this call: the code is ${state.state === 'none' ? 'not known' : 'already closed'}.`) }
  const twins = openCodes(read.records, now).filter((o) => o.codeSha256 !== codeSha256 && o.record.role === state.record.role && o.record.artifact_hash === state.record.artifact_hash && o.record.spec_slug === state.record.spec_slug)
  if (twins.length > 0) {
    const closed = [{ record: state.record, codeSha256 }, ...twins].map((o) => close(projectRoot, o.record, o.codeSha256, 'subagent_duplicate', deps))
    return { ok: false, outcome: refused(`RSCT refused this call: two codes are open for the same change, ${closed.every(Boolean) ? 'so RSCT closed both and recorded why' : 'and RSCT could not record the end of both'}.`) }
  }
  if (caller === undefined) {
    const closed = close(projectRoot, state.record, codeSha256, 'no_caller', deps)
    return { ok: false, outcome: refused(`RSCT refused this call: it came without the caller the RSCT hook fills (the hooks are not running), ${closedText(closed)}. Tell the agent that started you to call ${runCallFor(state.record.role, true)}.`) }
  }
  const secret = ensureMachineSecret(deps.home ?? auditorHome(), now)
  if (!secret.ok) return { ok: false, outcome: { status: 'unreadable', message: `The machine secret is not available (${secret.reason}).` } }
  const project = projectIdentity(projectRoot)
  if (project === null) return { ok: false, outcome: refused(`RSCT refused this call: ${placeReason(projectRoot)}.`) }
  const verified = verifyCaller(secret, caller, { tool_name: toolName, code_sha256: codeSha256, subject, project }, now)
  if (!verified.ok) return { ok: false, outcome: refused(`RSCT refused this call: ${verified.reason}.`) }
  if (callerUsed(read.records, verified.caller.sig)) return { ok: false, outcome: refused('RSCT refused this call: its caller was already used.') }
  if (startedRecord(read.records, state.index, codeSha256) === undefined) return { ok: false, outcome: refused('RSCT refused this call: no subagent was started with this code.') }
  if (startedTwice(read.records, state.index, codeSha256)) {
    const closed = close(projectRoot, state.record, codeSha256, 'subagent_duplicate', deps)
    return { ok: false, outcome: refused(`RSCT refused this call: two subagents were started or bound with this code, ${closedText(closed)}.`) }
  }
  const bound = boundRecord(read.records, state.index, codeSha256)
  if (bound === undefined || bound.agent_id !== verified.caller.agent_id) return { ok: false, outcome: refused('RSCT refused this call: this subagent is not the one started with this code.') }
  if (pending.state !== 'present' || pending.sha !== state.record.package_sha256) {
    const flagged = appendAuditorRecord(projectRoot, 'tampered', state.record.spec_slug, { what: 'pending', role: state.record.role, artifact_hash: state.record.artifact_hash, code_sha256: codeSha256, path: `pending/${codeSha256}.json` }, recordDeps(deps))
    if (!flagged.ok) return { ok: false, outcome: refused(`RSCT refused this call: the package kept for this code is not the one RSCT wrote, and that could not be recorded (${flagged.reason}).`) }
    noteTampered(projectRoot, 'pending', state.record.spec_slug, recordDeps(deps))
    removePending(projectRoot, codeSha256)
    return { ok: false, outcome: refused('RSCT refused this call: the package kept for this code is not the one RSCT wrote.') }
  }
  const definition = checkAuditorDefinition(projectRoot, deps.claudeHome ?? homedir())
  if (!definition.ok || definition.sha256 !== state.record.definition_sha256) {
    const closed = close(projectRoot, state.record, codeSha256, 'definition_changed', deps)
    return { ok: false, outcome: refused(`RSCT refused this call: the rsct-auditor definition changed after the code was given, ${closedText(closed)}.`) }
  }
  return { ok: true, c: { records: read.records, index: state.index, pendingRecord: state.record, pending: pending.pending, caller: verified.caller, codeSha256 } }
}

export function servePage(projectRoot: string, input: { code: string; page: number; caller?: unknown }, deps: AuditorRunDeps = {}): SubagentToolOutcome {
  const checked = check(projectRoot, input.code, PACKAGE_TOOL, String(input.page), input.caller, deps)
  if (!checked.ok) return checked.outcome
  const { c } = checked
  const pages = c.pending.pages.length
  if (!Number.isInteger(input.page) || input.page < 1 || input.page > pages) return { status: 'retry', message: `There are ${pages} page(s): call rsct_auditor_package with the same code and one of them.` }
  if (!stillOpen(projectRoot, c.codeSha256, deps)) return refused(CLOSED_MEANWHILE)
  const recorded = appendAuditorRecord(
    projectRoot,
    'subagent_page',
    c.pendingRecord.spec_slug,
    { role: c.pendingRecord.role, artifact_hash: c.pendingRecord.artifact_hash, code_sha256: c.codeSha256, page: input.page, agent_id: c.caller.agent_id, caller_sig: c.caller.sig },
    recordDeps(deps),
  )
  if (!recorded.ok) return { status: 'record_failed', message: `The page could not be recorded (${recorded.reason}). Ask for it again.` }
  return {
    status: 'page',
    page: input.page,
    pages,
    content: c.pending.pages[input.page - 1]!,
    next: input.page < pages ? `Call rsct_auditor_package with the same code and page ${input.page + 1}.` : 'Every page is read: call rsct_auditor_verdict.',
  }
}

function levelOneCause(records: readonly AuditorRecord[], r: AuditorRecord): string {
  for (let i = records.length - 1; i >= 0; i -= 1) {
    const x = records[i]!
    if (x.type === 'fallback' && x.from_level === 1 && x.role === r.role && x.artifact_hash === r.artifact_hash && x.spec_slug === r.spec_slug) return String(x.cause)
  }
  return 'unknown'
}

function report(pending: PendingPackage, verdict: AuditorVerdict): string {
  return [
    `# RSCT auditor — ${pending.role}`,
    '',
    `- Task: ${pending.report.task}`,
    ...(pending.report.plan_hash !== null && pending.report.range !== null ? [`- Plan (sha256): ${pending.report.plan_hash}`, `- Integrated: ${pending.report.range}`] : []),
    `- Change audited (sha256): ${pending.artifact_hash}`,
    '- Auditor: the rsct-auditor subagent (level 2)',
    `- Decision: ${verdict.decision}`,
    ...(pending.report.masked.length > 0 ? [`- Masked before sending: ${pending.report.masked.map((m) => `${m.source} line(s) ${m.lines.join(', ')}`).join('; ')}`] : []),
    '',
    '## Findings',
    '',
    ...(verdict.findings.length === 0 ? ['None.', ''] : findingLines(verdict.findings as ShownFinding[])),
  ].join('\n')
}

export function takeVerdict(projectRoot: string, input: { code: string; verdict: unknown; caller?: unknown }, deps: AuditorRunDeps = {}): SubagentToolOutcome {
  const checked = check(projectRoot, input.code, VERDICT_TOOL, sha256(canonicalJson(input.verdict ?? null)), input.caller, deps)
  if (!checked.ok) return checked.outcome
  const { c } = checked
  const served = pagesServed(c.records, c.index, c.codeSha256, c.caller.agent_id)
  if (served.size < c.pending.pages.length) {
    const missing = c.pending.pages.map((_, i) => i + 1).filter((n) => !served.has(n))
    return { status: 'retry', message: `Read every page first: page(s) ${missing.join(', ')} of ${c.pending.pages.length} not read yet. Call rsct_auditor_package with the same code for each, then call rsct_auditor_verdict again.` }
  }
  const parsed = parseVerdict(JSON.stringify(input.verdict ?? null))
  const role = c.pending.role as AuditorVerdict['role']
  const result = parsed.ok ? checkVerdict({ role, rules: ruleIndex(c.pending.rules), roadmapItem: c.pending.roadmap_item, previous: c.pending.previous as never })(parsed.verdict) : parsed
  if (!result.ok) {
    const earlier = c.records.some((r, i) => i > c.index && r.type === 'subagent_invalid' && r.code_sha256 === c.codeSha256)
    if (earlier) {
      const closed = close(projectRoot, c.pendingRecord, c.codeSha256, 'subagent_invalid', deps)
      return closed
        ? { status: 'fallback', message: 'The verdict was not valid twice, so this audit ends. Reply "fallback" and stop.' }
        : { status: 'record_failed', message: 'The second invalid verdict could not be recorded. Reply with this message and stop.' }
    }
    const noted = appendAuditorRecord(projectRoot, 'subagent_invalid', c.pendingRecord.spec_slug, { role: c.pendingRecord.role, artifact_hash: c.pendingRecord.artifact_hash, code_sha256: c.codeSha256, agent_id: c.caller.agent_id, caller_sig: c.caller.sig }, recordDeps(deps))
    if (!noted.ok) return { status: 'record_failed', message: `The invalid verdict could not be recorded (${noted.reason}). Send it again.` }
    return { status: 'invalid', error: result.error, message: 'The verdict is not valid. Fix what the error names and call rsct_auditor_verdict once more; a second invalid verdict ends the audit.' }
  }
  const verdict = result.verdict
  if (!stillOpen(projectRoot, c.codeSha256, deps)) return refused(CLOSED_MEANWHILE)
  const now = nowOf(deps)
  const reportPath = writeReport(projectRoot, `auditor-${stamp(now)}-${c.pending.role}.md`, report(c.pending, verdict))
  const body = {
    ...c.pending.verdict_body,
    decision: verdict.decision,
    findings: verdict.findings,
    previous_blocks: c.pending.previous.length === 0 ? null : c.pending.previous.map((p) => ({ title: p.title, resolved: verdict.previous_blocks.find((b) => b.id === p.id)?.resolved === true })),
    agent_id: c.caller.agent_id,
    code_sha256: c.codeSha256,
    caller_sig: c.caller.sig,
    report: reportPath,
  }
  const recorded = appendAuditorRecord(projectRoot, 'verdict', c.pendingRecord.spec_slug, body, recordDeps(deps))
  if (!recorded.ok) {
    removeReport(projectRoot, reportPath)
    return { status: 'record_failed', message: `The verdict could not be recorded (${recorded.reason}). Send it again.` }
  }
  removePending(projectRoot, c.codeSha256)
  const home = deps.home ?? auditorHome()
  if (verdict.decision === 'reject') anchorRejection(projectIdentity(projectRoot), recorded.record, home)
  const noticed = addAuditorNotice(projectIdentity(projectRoot), { at: now.toISOString(), spec_slug: c.pendingRecord.spec_slug ?? '', role: String(c.pendingRecord.role), artifact_hash: String(c.pendingRecord.artifact_hash), cause: levelOneCause(c.records, c.pendingRecord), model: null, level: 2 }, home)
  return {
    status: 'recorded',
    decision: verdict.decision,
    message: noticed.ok
      ? 'The verdict is recorded. Reply "recorded" and stop.'
      : `The verdict is recorded, but the notice for the developer could not be written (${noticed.reason}). Reply "recorded; tell the developer the auditor subagent did the role: ${noticed.reason}" and stop.`,
  }
}

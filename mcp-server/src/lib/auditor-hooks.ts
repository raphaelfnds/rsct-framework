import { homedir } from 'node:os'
import { effectiveAuditor } from './auditor-project.js'
import { appendAuditorRecordWith, auditorPlace, placeReason, projectIdentity, readAuditorRecordsWith, type AuditorRecord, type MachineSecret } from './auditor-records.js'
import { readMachineSecret } from './auditor-secret.js'
import { resolveProjectRootFromArgs } from './hook-project-root.js'
import {
  AGENT_DESCRIPTION,
  AGENT_INPUT_KEYS,
  boundRecord,
  callerSubject,
  checkAuditorDefinition,
  closedText,
  codeState,
  isAuditorType,
  isCodeShape,
  openCodes,
  PACKAGE_TOOL,
  pendingDir,
  pendingNames,
  readPending,
  pendingWrittenWithin,
  removePending,
  runCallFor,
  sha256,
  signCaller,
  startedRecord,
  startedTwice,
  SUBAGENT_NAME,
  tooLateToStart,
  VERDICT_TOOL,
  waitingDir,
  waitingNames,
} from './auditor-subagent.js'

export interface HookDecision {
  exitCode: 0 | 2
  stdout?: string
  stderr?: string
}

export interface AuditorHookDeps {
  home?: string
  claudeHome?: string
  now?: Date
}

type HookInput = Record<string, unknown>

const PASS: HookDecision = { exitCode: 0 }
const STARTING_WINDOW_MS = 2 * 60_000

function deny(message: string): HookDecision {
  return { exitCode: 2, stderr: `RSCT auditor: ${message}` }
}

export function parseHookInput(raw: string): HookInput | null {
  try {
    const parsed: unknown = JSON.parse(raw)
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as HookInput) : null
  } catch {
    return null
  }
}

export function hookProjectRoot(input: HookInput, env: NodeJS.ProcessEnv, cwd: string): string {
  return resolveProjectRootFromArgs({ argv: [], env, cwd: typeof input.cwd === 'string' && input.cwd.length > 0 ? input.cwd : cwd })
}

function codesFolder(projectRoot: string): string {
  return pendingDir(projectRoot) ?? 'the auditor state folder'
}

function unlistable(projectRoot: string): HookDecision {
  return deny(`a message cannot be checked: the folder of the auditor codes (${codesFolder(projectRoot)}) cannot be listed. Make it a plain folder RSCT can read, or delete it.`)
}

function markersOnly(projectRoot: string, waiting: readonly string[], reason: string): HookDecision {
  return waiting.length === 0 ? PASS : deny(`a message cannot be checked while an auditor code is waiting (markers in ${waitingDir(projectRoot)}): ${reason}.`)
}

function markersRefused(projectRoot: string): string {
  return `the folder of the auditor markers (${waitingDir(projectRoot)}) is a link or a file, cannot be listed, or holds an entry RSCT cannot check`
}

function unlistableWaiting(projectRoot: string): HookDecision {
  return deny(`a message cannot be checked: ${markersRefused(projectRoot)}. Make it a plain folder RSCT can list and read, keeping the markers in it.`)
}

function codesIn(projectRoot: string): string {
  return `codes in ${codesFolder(projectRoot)}, markers in ${waitingDir(projectRoot)}`
}

export function sendMessageOnError(projectRoot: string, now: Date = new Date()): HookDecision {
  try {
    const waiting = waitingNames(projectRoot, now)
    if (waiting === null) return unlistableWaiting(projectRoot)
    const place = auditorPlace(projectRoot)
    if (!place.ok) return markersOnly(projectRoot, waiting, place.reason)
    const names = pendingNames(projectRoot)
    if (names === null) return unlistable(projectRoot)
    if (names.length === 0 && waiting.length === 0) return PASS
    return waiting.length > 0 || pendingInTime(projectRoot, names, now) ? deny(`a message cannot be checked while an auditor code is waiting (${codesIn(projectRoot)}).`) : PASS
  } catch {
    return deny('a message cannot be checked while an auditor code may be waiting.')
  }
}

function toolInput(input: HookInput): Record<string, unknown> {
  const ti = input.tool_input
  return ti !== null && typeof ti === 'object' && !Array.isArray(ti) ? (ti as Record<string, unknown>) : {}
}

function secretAndRecords(projectRoot: string, deps: AuditorHookDeps): { ok: true; secret: MachineSecret; records: AuditorRecord[] } | { ok: false; reason: string } {
  const secret = readMachineSecret(deps.home ?? homedir())
  if (!secret.ok) return { ok: false, reason: secret.reason }
  const read = readAuditorRecordsWith(secret.secret, projectRoot)
  if (read.unreadable !== null) return { ok: false, reason: `the auditor records could not be read (${read.unreadable})` }
  return { ok: true, secret: secret.secret, records: read.records }
}

function closeByHook(secret: MachineSecret, projectRoot: string, r: AuditorRecord, codeSha256: string, cause: string, now: Date): boolean {
  const fell = appendAuditorRecordWith(secret, projectRoot, 'fallback', r.spec_slug, { role: r.role, artifact_hash: r.artifact_hash, from_level: 2, to_level: 3, cause, code_sha256: codeSha256, declared_by: 'hook' }, now)
  if (fell.ok) removePending(projectRoot, codeSha256)
  return fell.ok
}

function lateStart(secret: MachineSecret, projectRoot: string, record: AuditorRecord, codeSha256: string, now: Date): HookDecision {
  const closed = closeByHook(secret, projectRoot, record, codeSha256, 'subagent_timeout', now)
  return deny(`the code is past its time or too close to it for the subagent to finish, ${closedText(closed)}. Call ${runCallFor(record.role)} again.`)
}

export function isAgentTool(name: unknown): boolean {
  return name === 'Agent' || name === 'Task'
}

export function decideAgentStart(input: HookInput, projectRoot: string, deps: AuditorHookDeps = {}): HookDecision {
  const ti = toolInput(input)
  if (!isAuditorType(ti.subagent_type)) return PASS
  try {
    if (!effectiveAuditor(projectRoot).enabled) return PASS
    const now = deps.now ?? new Date()
    const state = secretAndRecords(projectRoot, deps)
    if (!state.ok) return deny(`the ${SUBAGENT_NAME} subagent cannot start: ${state.reason}.`)
    const prompt = typeof ti.prompt === 'string' ? ti.prompt : ''
    const code = isCodeShape(prompt) ? codeState(state.records, sha256(prompt), now) : { state: 'none' as const }
    if (code.state === 'expired') return lateStart(state.secret, projectRoot, code.record, sha256(prompt), now)
    if (code.state !== 'open') {
      const loose = typeof ti.prompt === 'string' ? ti.prompt.trim() : ''
      const known = code.state === 'closed' ? code : isCodeShape(loose) ? codeState(state.records, sha256(loose), now) : code
      const next = known.state === 'open' ? 'Call the Agent tool again with the code alone as the prompt; the code is still open.' : `Call ${known.state === 'none' ? 'rsct_auditor_run' : runCallFor(known.record.role)} to get one.`
      return deny(`the ${SUBAGENT_NAME} subagent starts only with an open RSCT code as its whole prompt, with nothing around it. ${next}`)
    }
    const codeSha256 = sha256(prompt)
    const extra = Object.keys(ti).filter((k) => !AGENT_INPUT_KEYS.includes(k))
    if (extra.length > 0 || startedRecord(state.records, code.index, codeSha256) !== undefined) {
      const closed = closeByHook(state.secret, projectRoot, code.record, codeSha256, 'subagent_call_refused', now)
      return deny(
        `${extra.length > 0 ? `the call to the ${SUBAGENT_NAME} subagent carried ${extra.join(', ')}, which RSCT does not allow` : `a ${SUBAGENT_NAME} subagent was already started with this code`}, ${closedText(closed)}. Call ${runCallFor(code.record.role)} again.`,
      )
    }
    if (tooLateToStart(code.record, now)) return lateStart(state.secret, projectRoot, code.record, codeSha256, now)
    if (ti.description !== undefined && ti.description !== AGENT_DESCRIPTION) return deny(`the ${SUBAGENT_NAME} subagent starts with description "${AGENT_DESCRIPTION}" exactly. Call the Agent tool again with it; the code is still open.`)
    const marks = waitingNames(projectRoot, now)
    if (marks === null) {
      return deny(`${markersRefused(projectRoot)}, so the marker of this code cannot be checked. Make it a plain folder RSCT can list and read, keeping the markers in it, and call the Agent tool again; if the subagent cannot run here, call ${runCallFor(code.record.role, true)}. The code is still open.`)
    }
    if (!marks.includes(codeSha256)) {
      return deny(`the marker of this code is not in this project's folder (${waitingDir(projectRoot)}), and RSCT keeps messages away from the subagent only where it finds that marker: the server and this hook may see different project folders, or the marker was deleted or changed. If the subagent cannot run here, call ${runCallFor(code.record.role, true)}; the code is still open.`)
    }
    const definition = checkAuditorDefinition(projectRoot, deps.claudeHome ?? homedir())
    if (!definition.ok || definition.sha256 !== code.record.definition_sha256) {
      const closed = closeByHook(state.secret, projectRoot, code.record, codeSha256, 'definition_changed', now)
      return deny(`the ${SUBAGENT_NAME} definition changed after the code was given, ${closedText(closed)}. Call ${runCallFor(code.record.role)}; if the subagent cannot run here, call ${runCallFor(code.record.role, true)}.`)
    }
    const started = appendAuditorRecordWith(
      state.secret,
      projectRoot,
      'subagent_started',
      code.record.spec_slug,
      { role: code.record.role, artifact_hash: code.record.artifact_hash, code_sha256: codeSha256, definition_sha256: definition.sha256, session_id: typeof input.session_id === 'string' ? input.session_id : null },
      now,
    )
    return started.ok ? PASS : deny(`the start of the subagent could not be recorded (${started.reason}). Try again.`)
  } catch (err) {
    return deny(`the check of the ${SUBAGENT_NAME} subagent failed (${err instanceof Error ? err.message : String(err)}).`)
  }
}

function targets(ti: Record<string, unknown>): string[] {
  return [ti.recipient, ti.to].filter((v): v is string => typeof v === 'string').map((v) => v.trim().toLowerCase())
}

function hits(target: string, agentId: string): boolean {
  const id = agentId.toLowerCase()
  const bare = target.replace(/\s*\[[^\]]*\]$/, '').trim()
  return target.includes(id) || bare === id || (bare.length >= 4 && id.startsWith(bare))
}

function pendingInTime(projectRoot: string, names: readonly string[], now: Date): boolean {
  try {
    return names.some((name) => {
      const read = readPending(projectRoot, name.slice(0, -'.json'.length))
      if (read.state === 'unreadable') return pendingWrittenWithin(projectRoot, name.slice(0, -'.json'.length), now)
      return read.state === 'present' && Date.parse(read.pending.until) > now.getTime()
    })
  } catch {
    return true
  }
}

function strayCode(projectRoot: string): HookDecision {
  return deny(`a message cannot be checked while an auditor code is waiting that no record of this project names (${codesIn(projectRoot)}). A code being written is named within seconds. If this lasts, tell the developer; the usual causes: git could not open this repository in one RSCT process, the server or this hook (the developer fixes git, then restarts Claude Code if new codes are refused too); the project folder was moved or renamed; or the records no longer name the code (the records file moved, deleted, emptied, edited or set aside, the machine secret created again, or the server stopped between writing the code and its record). A code no record names stops counting 30 minutes after it was written (a marker, at the time written in it).`)
}

function pendingNamed(records: readonly AuditorRecord[]): Set<string> {
  return new Set(records.flatMap((r) => (r.type === 'subagent_pending' && typeof r.code_sha256 === 'string' ? [r.code_sha256] : [])))
}

export function decideSendMessage(input: HookInput, projectRoot: string, deps: AuditorHookDeps = {}): HookDecision {
  const now = deps.now ?? new Date()
  let names: string[] | null
  try {
    names = pendingNames(projectRoot)
  } catch {
    names = null
  }
  let waiting: string[] | null
  try {
    waiting = waitingNames(projectRoot, now)
  } catch {
    waiting = null
  }
  if (waiting === null) return unlistableWaiting(projectRoot)
  const place = auditorPlace(projectRoot)
  if (!place.ok) return markersOnly(projectRoot, waiting, place.reason)
  if (names !== null && names.length === 0 && waiting.length === 0) return PASS
  const marked = waiting
  try {
    if (!effectiveAuditor(projectRoot).enabled) {
      if (marked.length === 0) return PASS
      const off = secretAndRecords(projectRoot, deps)
      if (!off.ok) return deny(`a message cannot be checked while an auditor code is waiting (${codesIn(projectRoot)}): ${off.reason}.`)
      const named = pendingNamed(off.records)
      return marked.every((sha) => named.has(sha)) ? PASS : strayCode(projectRoot)
    }
    if (names === null) return unlistable(projectRoot)
    const state = secretAndRecords(projectRoot, deps)
    if (!state.ok) return marked.length > 0 || pendingInTime(projectRoot, names, now) ? deny(`a message cannot be checked while an auditor code is waiting (${codesIn(projectRoot)}): ${state.reason}.`) : PASS
    const named = pendingNamed(state.records)
    const stray = names.filter((name) => !named.has(name.slice(0, -'.json'.length)) && pendingWrittenWithin(projectRoot, name.slice(0, -'.json'.length), now))
    if (marked.some((sha) => !named.has(sha)) || pendingInTime(projectRoot, stray, now)) return strayCode(projectRoot)
    const session = typeof input.session_id === 'string' ? input.session_id : null
    const wanted = targets(toolInput(input))
    for (const open of openCodes(state.records, now)) {
      const started = startedRecord(state.records, open.index, open.codeSha256)
      if (started === undefined) continue
      const bound = boundRecord(state.records, open.index, open.codeSha256)
      if (bound === undefined) {
        if (started.session_id !== session || now.getTime() - Date.parse(started.at) > STARTING_WINDOW_MS) continue
        return deny(`an ${SUBAGENT_NAME} subagent is starting; messages wait until it ends or its code expires (${String(open.record.until)}). If it did not start, call ${runCallFor(open.record.role, true)}.`)
      }
      if (typeof bound.agent_id === 'string' && wanted.some((t) => hits(t, bound.agent_id as string))) {
        return deny(`the ${SUBAGENT_NAME} subagent works alone: no message reaches it while its code is open. Wait for it, or call ${runCallFor(open.record.role, true)}.`)
      }
    }
    return PASS
  } catch (err) {
    if (names === null) return unlistable(projectRoot)
    return marked.length > 0 || pendingInTime(projectRoot, names, now) ? deny(`a message cannot be checked while an auditor code is waiting (${codesIn(projectRoot)}): ${err instanceof Error ? err.message : String(err)}.`) : PASS
  }
}

export function decideAgentHook(input: HookInput, projectRoot: string, deps: AuditorHookDeps = {}): HookDecision {
  if (isAgentTool(input.tool_name)) return decideAgentStart(input, projectRoot, deps)
  if (input.tool_name === 'SendMessage') return decideSendMessage(input, projectRoot, deps)
  return PASS
}

export function decideCallerHook(input: HookInput, projectRoot: string, deps: AuditorHookDeps = {}): HookDecision {
  const tool = input.tool_name
  if (tool !== PACKAGE_TOOL && tool !== VERDICT_TOOL) return PASS
  try {
    if (!effectiveAuditor(projectRoot).enabled) return PASS
    if (typeof input.agent_id !== 'string' || input.agent_id.length === 0 || !isAuditorType(input.agent_type)) return deny('only the rsct-auditor subagent RSCT started reads the package or gives the verdict.')
    const ti = toolInput(input)
    if (Object.prototype.hasOwnProperty.call(ti, 'caller')) return deny('the call brought a caller field; only RSCT fills it.')
    if (!isCodeShape(ti.code)) return deny('the code is not an RSCT auditor code.')
    const now = deps.now ?? new Date()
    const state = secretAndRecords(projectRoot, deps)
    if (!state.ok) return deny(`the call cannot be checked: ${state.reason}.`)
    const codeSha256 = sha256(ti.code)
    const code = codeState(state.records, codeSha256, now)
    if (code.state !== 'open') return deny('the code is not open.')
    if (startedTwice(state.records, code.index, codeSha256)) {
      const closed = closeByHook(state.secret, projectRoot, code.record, codeSha256, 'subagent_duplicate', now)
      return deny(`two subagents were started or bound with this code, ${closedText(closed)}.`)
    }
    const bound = boundRecord(state.records, code.index, codeSha256)
    if (bound === undefined || bound.agent_id !== input.agent_id) return deny('this subagent is not the one RSCT started with this code.')
    const project = projectIdentity(projectRoot)
    if (project === null) return deny(`the call cannot be checked: ${placeReason(projectRoot)}.`)
    const caller = signCaller(state.secret, {
      agent_id: input.agent_id,
      agent_type: SUBAGENT_NAME,
      code_sha256: codeSha256,
      tool_name: tool,
      subject: callerSubject(tool, ti),
      project,
      ts: now.toISOString(),
    })
    return { exitCode: 0, stdout: JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', permissionDecisionReason: 'RSCT auditor subagent', updatedInput: { ...ti, caller } } }) }
  } catch (err) {
    return deny(`the check of the auditor call failed (${err instanceof Error ? err.message : String(err)}).`)
  }
}

export function decideSubagentStart(input: HookInput, projectRoot: string, deps: AuditorHookDeps = {}): HookDecision {
  if (!isAuditorType(input.agent_type)) return PASS
  try {
    if (!effectiveAuditor(projectRoot).enabled) return PASS
    const agentId = typeof input.agent_id === 'string' && input.agent_id.length > 0 ? input.agent_id : null
    if (agentId === null) return PASS
    const now = deps.now ?? new Date()
    const state = secretAndRecords(projectRoot, deps)
    if (!state.ok) return PASS
    const session = typeof input.session_id === 'string' ? input.session_id : null
    const open = openCodes(state.records, now).map((o) => ({ ...o, started: startedRecord(state.records, o.index, o.codeSha256), bound: boundRecord(state.records, o.index, o.codeSha256) }))
    const resumed = open.find((o) => o.bound?.agent_id === agentId)
    if (resumed !== undefined) {
      closeByHook(state.secret, projectRoot, resumed.record, resumed.codeSha256, 'subagent_resumed', now)
      return PASS
    }
    if (state.records.some((r) => r.type === 'subagent_bound' && r.agent_id === agentId)) {
      for (const o of open.filter((x) => x.started?.session_id === session || x.bound?.session_id === session)) closeByHook(state.secret, projectRoot, o.record, o.codeSha256, 'subagent_resumed', now)
      return PASS
    }
    const waiting = open.filter((o) => o.started !== undefined && o.started.session_id === session && o.bound === undefined).sort((a, b) => state.records.indexOf(b.started!) - state.records.indexOf(a.started!))
    const recent = (o: (typeof waiting)[number]): boolean => now.getTime() - Date.parse(o.started!.at) <= STARTING_WINDOW_MS
    for (const o of waiting.filter((x) => !recent(x))) closeByHook(state.secret, projectRoot, o.record, o.codeSha256, 'subagent_resumed', now)
    const chosen = waiting.find(recent)
    if (chosen === undefined) {
      const running = open.filter((o) => o.bound !== undefined && o.bound.session_id === session)
      for (const o of running) closeByHook(state.secret, projectRoot, o.record, o.codeSha256, 'subagent_duplicate', now)
      return PASS
    }
    appendAuditorRecordWith(state.secret, projectRoot, 'subagent_bound', chosen.record.spec_slug, { role: chosen.record.role, artifact_hash: chosen.record.artifact_hash, code_sha256: chosen.codeSha256, agent_id: agentId, session_id: session }, now)
    return PASS
  } catch {
    return PASS
  }
}

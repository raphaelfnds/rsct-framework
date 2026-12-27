import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  PROJECT_SETTINGS_FILES,
  readClaudeSettings,
  type SettingsFile,
} from './claude-settings.js'
import { effectiveAuditor } from './auditor-project.js'
import { checkAuditorDefinition } from './auditor-subagent.js'
import { isNewer } from './update-check.js'
import { RSCT_MCP_VERSION } from './version.js'

type HookEvent = 'SessionStart' | 'PreToolUse' | 'SubagentStart'

interface CanonicalHook {
  matcher: string
  command: string
  onFailure: 'block'
}

interface EnforcementScript {
  event: HookEvent
  marker: string
  canonical?: CanonicalHook
}

export const EDIT_GUARD_HOOK: CanonicalHook = {
  matcher: '^(Edit|Write|MultiEdit|NotebookEdit)$',
  command: 'NODE_OPTIONS= node "${CLAUDE_PROJECT_DIR}/.rsct/scripts/edit-scope-guard.js" || exit 2',
  onFailure: 'block',
}

export const TERMINAL_GUARD_HOOK: CanonicalHook = {
  matcher: '^(Bash|PowerShell|Monitor)$',
  command: 'NODE_OPTIONS= node "${CLAUDE_PROJECT_DIR}/.rsct/scripts/terminal-guard.js" || exit 2',
  onFailure: 'block',
}

export const GOVERNANCE_GUARD_HOOK: CanonicalHook = {
  matcher: '[Nn][Oo][Tt][Ii][Oo][Nn]',
  command: 'NODE_OPTIONS= node "${CLAUDE_PROJECT_DIR}/.rsct/scripts/governance-guard.js" || exit 2',
  onFailure: 'block',
}

export const AUDITOR_AGENT_HOOK: CanonicalHook = {
  matcher: '^(Agent|Task|SendMessage)$',
  command: 'NODE_OPTIONS= node "${CLAUDE_PROJECT_DIR}/.rsct/scripts/auditor-agent-guard.js" || exit 2',
  onFailure: 'block',
}

export const AUDITOR_CALLER_HOOK: CanonicalHook = {
  matcher: '^mcp__rsct__rsct_auditor_(package|verdict)$',
  command: 'NODE_OPTIONS= node "${CLAUDE_PROJECT_DIR}/.rsct/scripts/auditor-caller-guard.js" || exit 2',
  onFailure: 'block',
}

export const AUDITOR_START_HOOK: CanonicalHook = {
  matcher: '[Rr][Ss][Cc][Tt]-[Aa][Uu][Dd][Ii][Tt][Oo][Rr]',
  command: 'NODE_OPTIONS= node "${CLAUDE_PROJECT_DIR}/.rsct/scripts/auditor-subagent-start.js" || exit 2',
  onFailure: 'block',
}

const AUDITOR_SCRIPTS: ReadonlyMap<string, EnforcementScript> = new Map([
  ['auditor-agent-guard.js', { event: 'PreToolUse', marker: '.rsct/scripts/auditor-agent-guard.js', canonical: AUDITOR_AGENT_HOOK }],
  ['auditor-caller-guard.js', { event: 'PreToolUse', marker: '.rsct/scripts/auditor-caller-guard.js', canonical: AUDITOR_CALLER_HOOK }],
  ['auditor-subagent-start.js', { event: 'SubagentStart', marker: '.rsct/scripts/auditor-subagent-start.js', canonical: AUDITOR_START_HOOK }],
])

const ENFORCEMENT_SCRIPTS: ReadonlyMap<string, EnforcementScript> = new Map([
  [
    'sanitize-permissions.js',
    { event: 'SessionStart', marker: '.rsct/scripts/sanitize-permissions.js' },
  ],
  ['edit-scope-guard.js', { event: 'PreToolUse', marker: '.rsct/scripts/edit-scope-guard.js', canonical: EDIT_GUARD_HOOK }],
  ['terminal-guard.js', { event: 'PreToolUse', marker: '.rsct/scripts/terminal-guard.js', canonical: TERMINAL_GUARD_HOOK }],
  ['governance-guard.js', { event: 'PreToolUse', marker: '.rsct/scripts/governance-guard.js', canonical: GOVERNANCE_GUARD_HOOK }],
])

export const STAMP_RE = /^\s*\/\/\s*rsct-mcp\s+v=([0-9]\S*)/

const STAMP_LINE_RE = /^\s*\/\/\s*rsct-mcp\s+v=/

export type DriftSeverity = 'normal' | 'security'

export type ScriptState = 'current' | 'stale' | 'inert' | 'absent' | 'unreadable'

const settingsLabel = (name: string): string => `.claude/${name}`

const SETUP_SETTINGS_FILE = settingsLabel('settings.json')

const INERT_GUARD_NAME = 'edit-scope-guard.js'
const INERT_GUARD_LINE = 'if (isCliEntry()) {'

export type RegistrationState = 'registered' | 'altered' | 'dropped' | 'unregistered' | 'unknown'

export interface ScriptEvidence {
  name: string
  state: ScriptState
  security_relevant: boolean
  stamp_version: string | null
  registration: RegistrationState
  without_on_failure?: string[]
}

export interface AffectedComponent {
  name: string
  state: ScriptState
  stamp_version: string | null
  registration: RegistrationState
  without_on_failure?: string[]
}

export interface HooksDisabled {
  file: string
}

export interface InstallDriftNotice {
  hint: string | null
  severity: DriftSeverity
  affected_components: AffectedComponent[]
  hooks_disabled?: HooksDisabled
}

function shippedScriptsDir(): string | null {
  try {
    return join(fileURLToPath(new URL('.', import.meta.url)), 'scripts')
  } catch {
    return null
  }
}

function readNormalized(path: string): string | null {
  try {
    return readFileSync(path, 'utf8').replace(/\r/g, '')
  } catch {
    return null
  }
}

function trimTrailingNewlines(text: string): string {
  return text.replace(/\n+$/, '')
}

function installedBody(text: string): string {
  const lines = text.split('\n')
  const from = STAMP_LINE_RE.test(lines[1] ?? '') ? 2 : 1
  return trimTrailingNewlines(lines.slice(from).join('\n'))
}

function shippedBody(text: string): string {
  return trimTrailingNewlines(text.split('\n').slice(1).join('\n'))
}

const shippedCopies = new Map<string, Buffer | null>()

function shippedCopy(name: string, shippedDir: string): Buffer | null {
  const source = join(shippedDir, name)
  if (!shippedCopies.has(source)) {
    let copy: Buffer | null = null
    try {
      const shipped = readFileSync(source, 'utf8').replace(/\r\n/g, '\n')
      const body = trimTrailingNewlines(shipped.split('\n').slice(1).join('\n'))
      copy = Buffer.from(`#!/usr/bin/env node\n// rsct-mcp v=${RSCT_MCP_VERSION} — installed by /rsct-setup\n${body}\n`, 'utf8')
    } catch {
      copy = null
    }
    shippedCopies.set(source, copy)
  }
  return shippedCopies.get(source) ?? null
}

function withoutCrlf(bytes: Uint8Array): Buffer {
  const out: number[] = []
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === 0x0d && bytes[i + 1] === 0x0a) continue
    out.push(bytes[i]!)
  }
  return Buffer.from(out)
}

export function isShippedScriptCopy(
  projectPath: string,
  bytes: Uint8Array,
  shippedDir: string | null = shippedScriptsDir(),
): boolean {
  if (shippedDir === null) return false
  const prefix = '.rsct/scripts/'
  if (!projectPath.startsWith(prefix)) return false
  const name = projectPath.slice(prefix.length)
  if (!ENFORCEMENT_SCRIPTS.has(name) && !AUDITOR_SCRIPTS.has(name)) return false
  const expected = shippedCopy(name, shippedDir)
  return expected !== null && withoutCrlf(bytes).equals(expected)
}

function stampOf(text: string): string | null {
  const line2 = text.split('\n')[1] ?? ''
  const m = STAMP_RE.exec(line2)
  return m ? (m[1] ?? null) : null
}

interface HookEntry {
  matcher: unknown
  command: string
  onFailure: unknown
}

function hookEntries(data: unknown, event: HookEvent): HookEntry[] {
  const asRecord = (v: unknown): Record<string, unknown> | null =>
    typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : null

  const groups = asRecord(asRecord(data)?.hooks)?.[event]
  if (!Array.isArray(groups)) return []

  const entries: HookEntry[] = []
  for (const group of groups) {
    const g = asRecord(group)
    const inner = g?.hooks
    if (!Array.isArray(inner)) continue
    for (const entry of inner) {
      const hook = asRecord(entry)
      const command = hook?.command
      if (typeof command === 'string') entries.push({ matcher: g?.matcher, command, onFailure: hook?.onFailure })
    }
  }
  return entries
}

const GUARD_COMMANDS: readonly string[] = [EDIT_GUARD_HOOK.command, TERMINAL_GUARD_HOOK.command, GOVERNANCE_GUARD_HOOK.command, AUDITOR_AGENT_HOOK.command, AUDITOR_CALLER_HOOK.command]

const LOADABLE_ON_FAILURE: readonly unknown[] = [undefined, 'continue', 'block']

function isDropped(data: unknown): boolean {
  return [...hookEntries(data, 'PreToolUse'), ...hookEntries(data, 'SubagentStart').filter((e) => e.command === AUDITOR_START_HOOK.command)].some(
    (e) => (GUARD_COMMANDS.includes(e.command) || e.command === AUDITOR_START_HOOK.command) && !LOADABLE_ON_FAILURE.includes(e.onFailure),
  )
}

function readWithoutOnFailure(settings: SettingsFile[], script: EnforcementScript): string[] {
  const { canonical } = script
  if (!canonical) return []
  return settings
    .filter((file) =>
      hookEntries(file.data, script.event).some(
        (e) => e.command === canonical.command && e.onFailure !== canonical.onFailure,
      ),
    )
    .map((file) => settingsLabel(basename(file.path)))
}

function readRegistration(settings: SettingsFile[], script: EnforcementScript): RegistrationState {
  if (settings.length === 0) return 'unknown'

  let complete = true
  let altered = false
  let dropped = false
  for (const file of settings) {
    if (file.status === 'absent') continue
    if (file.status !== 'ok') {
      complete = false
      continue
    }
    const fileDropped = isDropped(file.data)
    for (const entry of hookEntries(file.data, script.event)) {
      if (!entry.command.replace(/\\/g, '/').includes(script.marker)) continue
      if (fileDropped) {
        dropped = true
        continue
      }
      if (!script.canonical) return 'registered'
      if (entry.matcher === script.canonical.matcher && entry.command === script.canonical.command) return 'registered'
      altered = true
    }
  }
  if (dropped) return 'dropped'
  if (altered) return 'altered'
  return complete ? 'unregistered' : 'unknown'
}

export function readHooksDisabled(projectRoot: string, home: string = homedir()): HooksDisabled | null {
  const candidates = [
    { path: join(projectRoot, '.claude', 'settings.local.json'), label: '.claude/settings.local.json' },
    { path: join(projectRoot, '.claude', 'settings.json'), label: '.claude/settings.json' },
    { path: join(home, '.claude', 'settings.json'), label: '~/.claude/settings.json' },
  ]
  for (const c of candidates) {
    const raw = readNormalized(c.path)
    if (raw === null) continue
    let parsed: unknown
    try {
      parsed = JSON.parse(raw.replace(/^﻿/, ''))
    } catch {
      continue
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue
    const value = (parsed as Record<string, unknown>).disableAllHooks
    if (typeof value === 'boolean') return value ? { file: c.label } : null
  }
  return null
}

export type AuditorHooksState = { ok: true } | { ok: false; detail: string }

type AuditorScriptState = 'ok' | 'stale' | 'absent' | 'unreadable'

function auditorScriptState(projectRoot: string, name: string, shippedDir: string | null): AuditorScriptState {
  const path = join(projectRoot, '.rsct', 'scripts', name)
  try {
    lstatSync(path)
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code
    return code === 'ENOENT' || code === 'ENOTDIR' ? 'absent' : 'unreadable'
  }
  const installed = readNormalized(path)
  if (installed === null) return 'unreadable'
  const shipped = shippedDir === null ? null : readNormalized(join(shippedDir, name))
  if (shipped === null) return 'ok'
  const a = installedBody(installed)
  const b = shippedBody(shipped)
  return a.length > 0 && b.length > 0 && a === b ? 'ok' : 'stale'
}

function plural(names: readonly string[], one: string, many: string): string {
  return names.length === 1 ? one : many
}

function missingScripts(projectRoot: string): string[] {
  return [...AUDITOR_SCRIPTS.keys()].filter((name) => {
    const state = auditorScriptState(projectRoot, name, null)
    return state === 'absent' || state === 'unreadable'
  })
}

function auditorInstallDetails(projectRoot: string): string[] {
  const settings = readClaudeSettings(projectRoot)
  const missing = [...AUDITOR_SCRIPTS.entries()].filter(([, script]) => readRegistration(settings, script) !== 'registered').map(([name]) => name)
  const gone = missingScripts(projectRoot)
  return [
    ...(missing.length > 0 ? [`the hook${plural(missing, '', 's')} of ${missing.join(', ')} ${plural(missing, 'is', 'are')} not registered as RSCT writes ${plural(missing, 'it', 'them')}: run /rsct-setup`] : []),
    ...(gone.length > 0 ? [`the script${plural(gone, '', 's')} ${gone.join(', ')} ${plural(gone, 'is', 'are')} missing or unreadable in .rsct/scripts: run /rsct-setup`] : []),
  ]
}

export function auditorHooksState(projectRoot: string, home: string = homedir()): AuditorHooksState {
  const disabled = readHooksDisabled(projectRoot, home)
  if (disabled !== null) return { ok: false, detail: `disableAllHooks is on in ${disabled.file}` }
  const details = auditorInstallDetails(projectRoot)
  return details.length === 0 ? { ok: true } : { ok: false, detail: details.join('; ') }
}

const REFUSED_BY: ReadonlyMap<string, string> = new Map([
  ['auditor-agent-guard.js', 'every Agent, Task and SendMessage call'],
  ['auditor-caller-guard.js', 'every call of the two auditor tools'],
])

export function auditorSetupHint(projectRoot: string, home: string = homedir(), shippedDir: string | null = shippedScriptsDir()): string | null {
  if (typeof projectRoot !== 'string' || projectRoot.length === 0 || !effectiveAuditor(projectRoot).enabled) return null
  const hooksOff = readHooksDisabled(projectRoot, home) !== null
  const install = auditorInstallDetails(projectRoot)
  const definition = checkAuditorDefinition(projectRoot, home)
  const missing = [install.length > 0 ? install.join('; ') : null, definition.ok ? null : definition.detail].filter((d): d is string => d !== null)
  const settings = readClaudeSettings(projectRoot)
  const refusing = (hooksOff ? [] : missingScripts(projectRoot)).flatMap((name) => {
    const script = AUDITOR_SCRIPTS.get(name)
    const what = REFUSED_BY.get(name)
    if (script === undefined || what === undefined) return []
    const registration = readRegistration(settings, script)
    if (registration === 'registered') return [`the entry of ${name} is still registered without its script and refuses ${what}`]
    if (registration === 'altered') return [`the entry of ${name}, edited from the form RSCT writes, may refuse ${what} or let it through`]
    return []
  })
  const stale = [...AUDITOR_SCRIPTS.keys()].filter((name) => auditorScriptState(projectRoot, name, shippedDir) === 'stale')
  const parts: string[] = []
  if (missing.length > 0) {
    const until = refusing.length > 0 ? ` Until then, ${refusing.join('; ')}.` : ''
    parts.push(`The auditor is on in this project, but its subagent mode is not ready (${missing.join('; ')}): each role the machine auditor cannot do skips the rsct-auditor subagent and falls to the agent's own review. Run /rsct-setup to install it.${until} (suggestion only)`)
  }
  if (stale.length > 0) parts.push(`The auditor script${plural(stale, '', 's')} ${stale.join(', ')} ${plural(stale, 'is', 'are')} not the copy this rsct-mcp ships: run /rsct-setup. (suggestion only)`)
  return parts.length > 0 ? parts.join(' ') : null
}

export function readScriptRegistration(projectRoot: string, name: string): RegistrationState {
  const script = ENFORCEMENT_SCRIPTS.get(name)
  if (!script) return 'unknown'
  return readRegistration(readClaudeSettings(projectRoot), script)
}

export function readScriptEvidence(
  projectRoot: string,
  shippedDir: string | null = shippedScriptsDir(),
): ScriptEvidence[] {
  if (typeof projectRoot !== 'string' || projectRoot.length === 0) return []
  const installedDir = join(projectRoot, '.rsct', 'scripts')
  const settings = readClaudeSettings(projectRoot)
  const hookOf = (name: string): Pick<ScriptEvidence, 'registration' | 'without_on_failure'> => {
    const script = ENFORCEMENT_SCRIPTS.get(name)
    if (!script) return { registration: 'unknown' }
    const without = readWithoutOnFailure(settings, script)
    return { registration: readRegistration(settings, script), ...(without.length > 0 && { without_on_failure: without }) }
  }

  let entries: string[] = []
  let listed = true
  try {
    entries = readdirSync(installedDir).filter((f) => f.endsWith('.js'))
  } catch (err) {
    listed = (err as NodeJS.ErrnoException)?.code === 'ENOENT'
  }

  const names = [...new Set([...entries, ...ENFORCEMENT_SCRIPTS.keys()])].sort()
  const evidence: ScriptEvidence[] = []

  for (const name of names) {
    const security_relevant = ENFORCEMENT_SCRIPTS.has(name)
    const hook = hookOf(name)

    if (!entries.includes(name)) {
      evidence.push({
        name,
        state: listed ? 'absent' : 'unreadable',
        security_relevant,
        stamp_version: null,
        ...hook,
      })
      continue
    }

    const installed = readNormalized(join(installedDir, name))
    if (installed === null) {
      evidence.push({
        name,
        state: 'unreadable',
        security_relevant,
        stamp_version: null,
        ...hook,
      })
      continue
    }

    const stamp_version = stampOf(installed)
    if (name === INERT_GUARD_NAME && installed.split('\n').includes(INERT_GUARD_LINE)) {
      evidence.push({ name, state: 'inert', security_relevant, stamp_version, ...hook })
      continue
    }
    const shipped = shippedDir === null ? null : readNormalized(join(shippedDir, name))
    if (shipped === null) {
      evidence.push({ name, state: 'unreadable', security_relevant, stamp_version, ...hook })
      continue
    }

    const a = installedBody(installed)
    const b = shippedBody(shipped)
    const state: ScriptState = a.length === 0 || b.length === 0 ? 'stale' : a === b ? 'current' : 'stale'
    evidence.push({ name, state, security_relevant, stamp_version, ...hook })
  }

  return evidence
}

function describeNotRunning(c: AffectedComponent): string {
  if (c.state === 'absent') return `${c.name} is not installed`
  if (c.state === 'inert') {
    return (
      `${c.name} is installed, but it is a build that cannot block an edit ` +
      `(every rsct-mcp from 2.2.0 to 2.12.3 shipped it that way)`
    )
  }
  if (c.registration === 'altered') {
    return (
      `${c.name} is installed, but its hook entry is not in the form this rsct-mcp installs ` +
      `(an older /rsct-setup, or an edit of the matcher or the command)`
    )
  }
  if (c.registration === 'dropped') {
    return (
      `${c.name} is installed, but Claude Code 2.1.295 and later drop the whole settings file its hook entry is in, ` +
      `because a guard entry there has an onFailure value other than "block" or "continue"`
    )
  }
  const event = ENFORCEMENT_SCRIPTS.get(c.name)?.event
  const searched = PROJECT_SETTINGS_FILES.map(settingsLabel).join(' or ')
  return (
    `${c.name} is installed, but no ${event ?? 'hook'} entry pointing at it was found in ` +
    `this project's ${searched}`
  )
}

function describeStale(c: AffectedComponent): string {
  const at = c.stamp_version ? ` (installed at v${c.stamp_version})` : ''
  return `${c.name} differs from this binary's copy${at}`
}

function describeWithoutOnFailure(components: AffectedComponent[]): string {
  const files = PROJECT_SETTINGS_FILES.map(settingsLabel).filter((f) =>
    components.some((c) => c.without_on_failure?.includes(f)),
  )
  const where = files.map((f) => {
    const names = components.filter((c) => c.without_on_failure?.includes(f)).map((c) => c.name)
    return `${names.join(' and ')} in ${f}`
  })
  const repair = files.map((f) =>
    f === SETUP_SETTINGS_FILE
      ? `re-run /rsct-setup to add it to ${f}`
      : `the developer adds it to ${f}, which /rsct-setup does not write and which Claude Code uses over ${SETUP_SETTINGS_FILE}`,
  )
  return (
    `The hook entry has no "onFailure": "block" (${where.join('; ')}): the guard still refuses what it judges, ` +
    `but a call goes through when the guard reaches its timeout or its shell is killed. Claude Code 2.1.295 and later honour the key; ` +
    `${repair.join('; ')}. (suggestion only)`
  )
}

const NOT_RUNNING: readonly RegistrationState[] = ['unregistered', 'altered', 'dropped']

function isNotRunning(e: ScriptEvidence): boolean {
  if (e.state === 'absent' || e.state === 'inert') return true
  if (e.state === 'current' || e.state === 'stale') return NOT_RUNNING.includes(e.registration)
  return false
}

export function getInstallDriftNotice(args: {
  projectRoot: string
  projectVersion: string | null | undefined
  mcpVersion: string
  evidence?: ScriptEvidence[]
  hooksDisabled?: HooksDisabled | null
  auditorHint?: string | null
}): InstallDriftNotice {
  const { projectRoot, projectVersion, mcpVersion } = args
  const evidence = args.evidence ?? readScriptEvidence(projectRoot)
  const hooksDisabled = args.hooksDisabled === undefined ? readHooksDisabled(projectRoot) : args.hooksDisabled

  const toComponent = (e: ScriptEvidence): AffectedComponent => ({
    name: e.name,
    state: e.state,
    stamp_version: e.stamp_version,
    registration: e.registration,
    ...(e.without_on_failure && { without_on_failure: e.without_on_failure }),
  })

  const relevant = evidence.filter((e) => e.security_relevant)
  const notRunning = relevant.filter(isNotRunning).map(toComponent)
  const affected_components: AffectedComponent[] = relevant
    .filter((e) => isNotRunning(e) || e.state === 'stale' || e.without_on_failure !== undefined)
    .map(toComponent)
  const stale = affected_components.filter((c) => c.state === 'stale')
  const withoutOnFailure = affected_components.filter((c) => c.without_on_failure !== undefined)

  const m = mcpVersion.replace(/^v/, '')
  const auditor = args.auditorHint === undefined ? auditorSetupHint(projectRoot) : args.auditorHint
  const withAuditor = (hint: string): string => (auditor === null ? hint : `${hint} ${auditor}`)

  if (hooksDisabled) {
    const rest = notRunning.length > 0 ? `; ${notRunning.map(describeNotRunning).join('; ')}` : ''
    const repair = notRunning.length > 0 ? ', run /rsct-setup to repair the rest' : ''
    return {
      severity: 'security',
      affected_components,
      hooks_disabled: hooksDisabled,
      hint: withAuditor(
        `⚠ SECURITY: RSCT enforcement is not running in this project — every Claude Code hook is ` +
          `switched off ("disableAllHooks": true in ${hooksDisabled.file})${rest}. ` +
          `Remove that setting yourself${repair}, then restart the IDE. ` +
          `See docs/troubleshooting.md. (never blocks)`,
      ),
    }
  }

  if (notRunning.length > 0) {
    return {
      severity: 'security',
      affected_components,
      hint: withAuditor(
        `⚠ SECURITY: RSCT enforcement is not running in this project — ` +
          `${notRunning.map(describeNotRunning).join('; ')}. ` +
          `Run /rsct-setup to repair it, then restart the IDE. ` +
          `See docs/troubleshooting.md. (never blocks)`,
      ),
    }
  }

  const hints: string[] = []
  if (stale.length > 0) {
    hints.push(
      `This project's RSCT enforcement scripts are not the ones rsct-mcp v${m} ships — ` +
        `${stale.map(describeStale).join('; ')}. ` +
        `That usually just means the project has not been re-synced since an update; re-run /rsct-setup. (suggestion only)`,
    )
  } else if (projectVersion && isNewer(mcpVersion, projectVersion)) {
    hints.push(
      `This project was set up with RSCT v${projectVersion.replace(/^v/, '')}; the installed rsct-mcp is v${m}. ` +
        `Re-run /rsct-setup to apply the current version's rules/prompts to this project. (suggestion only)`,
    )
  }
  if (withoutOnFailure.length > 0) hints.push(describeWithoutOnFailure(withoutOnFailure))
  if (auditor !== null) hints.push(auditor)

  return { severity: 'normal', affected_components, hint: hints.length > 0 ? hints.join(' ') : null }
}

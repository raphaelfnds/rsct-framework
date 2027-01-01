import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, it, expect, afterAll, afterEach, beforeEach, vi } from 'vitest'
import {
  AUDITOR_AGENT_HOOK,
  AUDITOR_CALLER_HOOK,
  AUDITOR_START_HOOK,
  EDIT_GUARD_HOOK,
  GOVERNANCE_GUARD_HOOK,
  TERMINAL_GUARD_HOOK,
  auditorHooksState,
  auditorSetupHint,
  getInstallDriftNotice,
  isShippedScriptCopy,
  readScriptEvidence,
  readScriptRegistration,
  type ScriptEvidence,
} from '../../src/lib/version-drift.js'
import { auditorDefinitionText } from '../../src/lib/auditor-subagent.js'
import { RSCT_MCP_VERSION } from '../../src/lib/version.js'

const ev = (o: Partial<ScriptEvidence> & { name: string }): ScriptEvidence => ({
  state: 'current',
  security_relevant: true,
  stamp_version: null,
  registration: 'registered',
  ...o,
})

const NO_DRIFT: ScriptEvidence[] = [
  ev({ name: 'sanitize-permissions.js', stamp_version: '2.1.0' }),
  ev({ name: 'edit-scope-guard.js', stamp_version: '2.1.0' }),
]

const EMPTY_PROJECT = mkdtempSync(join(tmpdir(), 'rsct-drift-empty-'))

afterAll(() => {
  rmSync(EMPTY_PROJECT, { recursive: true, force: true })
})

function notice(
  projectVersion: string | null | undefined,
  mcpVersion: string,
  evidence: ScriptEvidence[] = NO_DRIFT,
) {
  return getInstallDriftNotice({
    projectRoot: EMPTY_PROJECT,
    projectVersion,
    mcpVersion,
    evidence,
  })
}

describe('getInstallDriftNotice — version axis', () => {
  it('fires when the binary is strictly newer than the project version', () => {
    const { hint, severity, affected_components } = notice('2.0.0', '2.1.0')
    expect(hint).not.toBeNull()
    expect(severity).toBe('normal')
    expect(affected_components).toEqual([])
    expect(hint).toContain('v2.0.0')
    expect(hint).toContain('v2.1.0')
    expect(hint).toContain('Re-run /rsct-setup')
    expect(hint).toContain('(suggestion only)')
  })

  it('pins the normal hint text byte-for-byte', () => {
    expect(notice('2.0.0', '2.1.0').hint).toBe(
      'This project was set up with RSCT v2.0.0; the installed rsct-mcp is v2.1.0. ' +
        "Re-run /rsct-setup to apply the current version's rules/prompts to this project. (suggestion only)",
    )
  })

  it('is silent when versions are equal', () => {
    expect(notice('2.1.0', '2.1.0').hint).toBeNull()
  })

  it('is silent when the project is NEWER than the binary (reverse case — out of scope)', () => {
    expect(notice('2.2.0', '2.1.0').hint).toBeNull()
  })

  it('is silent on null / undefined / empty project version', () => {
    expect(notice(null, '2.1.0').hint).toBeNull()
    expect(notice(undefined, '2.1.0').hint).toBeNull()
    expect(notice('', '2.1.0').hint).toBeNull()
  })

  it('is silent on an unparseable project version (fail-safe via isNewer)', () => {
    for (const bad of ['garbage', '1.0', '2.x', 'latest', 'v1']) {
      expect(notice(bad, '2.1.0').hint).toBeNull()
    }
  })

  it('strips a hand-edited leading "v" in the text (no "vv")', () => {
    const { hint } = notice('v2.0.0', 'v2.1.0')
    expect(hint).not.toBeNull()
    expect(hint).toContain('v2.0.0')
    expect(hint).toContain('v2.1.0')
    expect(hint).not.toContain('vv')
  })

  it('handles a minor/patch drift (2.1.0 -> 2.1.1)', () => {
    expect(notice('2.1.0', '2.1.1').hint).toContain('v2.1.1')
  })
})

describe('getInstallDriftNotice — component axis', () => {
  const stale: ScriptEvidence[] = [
    ev({ name: 'sanitize-permissions.js', state: 'stale', stamp_version: '2.1.1' }),
    ...NO_DRIFT.slice(1),
  ]

  it('reports a differing enforcement script even when versions match — but does NOT call it security', () => {
    const { severity, hint, affected_components } = notice('2.3.0', '2.3.0', stale)
    expect(severity).toBe('normal')
    expect(hint).not.toContain('SECURITY')
    expect(hint).toContain("sanitize-permissions.js differs from this binary's copy")
    expect(affected_components).toEqual([
      {
        name: 'sanitize-permissions.js',
        state: 'stale',
        stamp_version: '2.1.1',
        registration: 'registered',
      },
    ])
  })

  it('escalates an absent enforcement script — the only provable claim', () => {
    const absent: ScriptEvidence[] = [
      ev({ name: 'edit-scope-guard.js', state: 'absent' }),
      ...NO_DRIFT.slice(0, 1),
    ]
    const { severity, hint } = notice('2.3.0', '2.3.0', absent)
    expect(severity).toBe('security')
    expect(hint).toContain('edit-scope-guard.js is not installed')
  })

  it('does not escalate an unreadable script — absence of evidence is not evidence', () => {
    const unreadable: ScriptEvidence[] = [
      ev({ name: 'sanitize-permissions.js', state: 'unreadable' }),
      ...NO_DRIFT.slice(1),
    ]
    expect(notice('2.3.0', '2.3.0', unreadable).severity).toBe('normal')
    expect(notice('2.3.0', '2.3.0', unreadable).hint).toBeNull()
  })

  it('ignores a stale script that is not security-relevant', () => {
    const other: ScriptEvidence[] = [
      ev({ name: 'some-helper.js', state: 'stale', security_relevant: false }),
      ...NO_DRIFT,
    ]
    expect(notice('2.3.0', '2.3.0', other).severity).toBe('normal')
  })

  it('a differing script outranks the plain version notice, at normal severity', () => {
    const { severity, hint } = notice('2.1.1', '2.3.0', stale)
    expect(severity).toBe('normal')
    expect(hint).toContain('sanitize-permissions.js')
    expect(hint).not.toContain('was set up with RSCT')
  })

  it('an absent script outranks a merely differing one', () => {
    const mixed: ScriptEvidence[] = [
      ev({ name: 'sanitize-permissions.js', state: 'stale', stamp_version: '2.1.1' }),
      ev({ name: 'edit-scope-guard.js', state: 'absent' }),
    ]
    const { severity, hint, affected_components } = notice('2.3.0', '2.3.0', mixed)
    expect(severity).toBe('security')
    expect(hint).toContain('edit-scope-guard.js is not installed')
    expect(hint).not.toContain('sanitize-permissions.js')
    expect(affected_components).toHaveLength(2)
  })
})

describe('getInstallDriftNotice — registration axis (#24)', () => {
  const unregistered = (name: string, over: Partial<ScriptEvidence> = {}): ScriptEvidence[] => [
    ev({ name, registration: 'unregistered', ...over }),
    ...NO_DRIFT.filter((e) => e.name !== name),
  ]

  it('escalates a present, byte-current, UNREGISTERED script — the state #16 read as healthy', () => {
    const { severity, hint, affected_components } = notice(
      '2.3.0',
      '2.3.0',
      unregistered('edit-scope-guard.js'),
    )
    expect(severity).toBe('security')
    expect(hint).toContain('edit-scope-guard.js is installed, but no PreToolUse entry')
    expect(hint).not.toContain('edit-scope-guard.js is not installed')
    expect(affected_components).toEqual([
      {
        name: 'edit-scope-guard.js',
        state: 'current',
        stamp_version: null,
        registration: 'unregistered',
      },
    ])
  })

  it('names the canonical event of each script, not a generic one', () => {
    expect(notice('2.3.0', '2.3.0', unregistered('sanitize-permissions.js')).hint).toContain(
      'sanitize-permissions.js is installed, but no SessionStart entry',
    )
  })

  it('claims only what was searched — never that the machine has no such hook', () => {
    const { hint } = notice('2.3.0', '2.3.0', unregistered('edit-scope-guard.js'))
    expect(hint).toContain("this project's .claude/settings.json or .claude/settings.local.json")
  })

  it('does NOT escalate an unregistered script we could not read — two non-evidences are not evidence', () => {
    const { severity, hint } = notice(
      '2.3.0',
      '2.3.0',
      unregistered('edit-scope-guard.js', { state: 'unreadable' }),
    )
    expect(severity).toBe('normal')
    expect(hint).toBeNull()
  })

  it('stays silent when registration is unknown — no readable settings, no verdict', () => {
    const { severity, hint } = notice('2.3.0', '2.3.0', [
      ev({ name: 'edit-scope-guard.js', registration: 'unknown' }),
      ...NO_DRIFT.slice(0, 1),
    ])
    expect(severity).toBe('normal')
    expect(hint).toBeNull()
  })

  it('ignores an unregistered script that is not security-relevant', () => {
    const { severity } = notice('2.3.0', '2.3.0', [
      ev({ name: 'some-helper.js', security_relevant: false, registration: 'unregistered' }),
      ...NO_DRIFT,
    ])
    expect(severity).toBe('normal')
  })

  it('reports absence and non-registration in ONE hint when both are true of a project', () => {
    const { severity, hint } = notice('2.3.0', '2.3.0', [
      ev({ name: 'sanitize-permissions.js', state: 'absent' }),
      ev({ name: 'edit-scope-guard.js', registration: 'unregistered' }),
    ])
    expect(severity).toBe('security')
    expect(hint).toContain('sanitize-permissions.js is not installed')
    expect(hint).toContain('edit-scope-guard.js is installed, but no PreToolUse entry')
  })

  it('says a script is missing ONCE when it is both absent and unregistered', () => {
    const { hint } = notice('2.3.0', '2.3.0', [
      ev({ name: 'edit-scope-guard.js', state: 'absent', registration: 'unregistered' }),
      ...NO_DRIFT.slice(0, 1),
    ])
    expect(hint).toContain('edit-scope-guard.js is not installed')
    expect(hint).not.toContain('edit-scope-guard.js is installed')
  })

  it('leads with non-registration for a script that is both stale and unwired', () => {
    const { severity, hint } = notice('2.3.0', '2.3.0', [
      ev({ name: 'edit-scope-guard.js', state: 'stale', registration: 'unregistered' }),
      ...NO_DRIFT.slice(0, 1),
    ])
    expect(severity).toBe('security')
    expect(hint).toContain('edit-scope-guard.js is installed, but no PreToolUse entry')
    expect(hint).not.toContain('differs from')
  })

  it('pins the security hint text byte-for-byte', () => {
    expect(notice('2.1.1', '2.3.0', unregistered('edit-scope-guard.js')).hint).toBe(
      '⚠ SECURITY: RSCT enforcement is not running in this project — edit-scope-guard.js is ' +
        'installed, but no PreToolUse entry pointing at it was found in this project\'s ' +
        '.claude/settings.json or .claude/settings.local.json. ' +
        'Run /rsct-setup to repair it, then restart the IDE. ' +
        'See docs/troubleshooting.md. (never blocks)',
    )
  })
})

describe('readScriptEvidence', () => {
  const dirs: string[] = []

  function sandbox(): { root: string; installed: string; shipped: string } {
    const root = mkdtempSync(join(tmpdir(), 'rsct-drift-'))
    dirs.push(root)
    const installed = join(root, '.rsct', 'scripts')
    const shipped = join(root, 'shipped')
    mkdirSync(installed, { recursive: true })
    mkdirSync(shipped, { recursive: true })
    return { root, installed, shipped }
  }

  const BODY = "import { x } from 'y'\nconst a = 1\n"
  const ship = (b = BODY): string => `#!/usr/bin/env node\n${b}`
  const install = (v: string, b = BODY): string =>
    `#!/usr/bin/env node\n// rsct-mcp v=${v} — installed by /rsct-setup\n${b}`

  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })

  function evidenceFor(name: string, ev: ScriptEvidence[]): ScriptEvidence {
    const found = ev.find((e) => e.name === name)
    if (!found) throw new Error(`no evidence for ${name}`)
    return found
  }

  it('reports current when the installed body matches the shipped body', () => {
    const { root, installed, shipped } = sandbox()
    writeFileSync(join(installed, 'sanitize-permissions.js'), install('2.3.0'))
    writeFileSync(join(shipped, 'sanitize-permissions.js'), ship())
    const e = evidenceFor('sanitize-permissions.js', readScriptEvidence(root, shipped))
    expect(e.state).toBe('current')
    expect(e.stamp_version).toBe('2.3.0')
    expect(e.security_relevant).toBe(true)
  })

  it('reports stale when the bodies differ, regardless of a matching stamp', () => {
    const { root, installed, shipped } = sandbox()
    writeFileSync(join(installed, 'sanitize-permissions.js'), install('2.3.0', 'const a = 1\n'))
    writeFileSync(join(shipped, 'sanitize-permissions.js'), ship('const a = 2\n'))
    expect(evidenceFor('sanitize-permissions.js', readScriptEvidence(root, shipped)).state).toBe(
      'stale',
    )
  })

  it('treats a CRLF-materialized install as current (Windows autocrlf checkout)', () => {
    const { root, installed, shipped } = sandbox()
    writeFileSync(join(installed, 'sanitize-permissions.js'), install('2.3.0').replace(/\n/g, '\r\n'))
    writeFileSync(join(shipped, 'sanitize-permissions.js'), ship())
    expect(evidenceFor('sanitize-permissions.js', readScriptEvidence(root, shipped)).state).toBe(
      'current',
    )
  })

  it('compares the body, so an unstamped legacy copy with identical code is current', () => {
    const { root, installed, shipped } = sandbox()
    writeFileSync(join(installed, 'sanitize-permissions.js'), `#!/usr/bin/env node\n${BODY}`)
    writeFileSync(join(shipped, 'sanitize-permissions.js'), ship())
    const e = evidenceFor('sanitize-permissions.js', readScriptEvidence(root, shipped))
    expect(e.stamp_version).toBeNull()
    expect(e.state).toBe('current')
  })

  it('ignores a trailing-newline difference — the installer adds one, the bundler does not', () => {
    const { root, installed, shipped } = sandbox()
    writeFileSync(join(installed, 'sanitize-permissions.js'), install('2.3.0', 'const a = 1\n'))
    writeFileSync(join(shipped, 'sanitize-permissions.js'), '#!/usr/bin/env node\nconst a = 1')
    expect(evidenceFor('sanitize-permissions.js', readScriptEvidence(root, shipped)).state).toBe(
      'current',
    )
  })

  it('reports stale when a body is empty on either side — never fail open', () => {
    const { root, installed, shipped } = sandbox()
    writeFileSync(join(installed, 'sanitize-permissions.js'), '')
    writeFileSync(join(shipped, 'sanitize-permissions.js'), ship())
    expect(evidenceFor('sanitize-permissions.js', readScriptEvidence(root, shipped)).state).toBe(
      'stale',
    )
  })

  it('reports unreadable — not absent — when the scripts dir cannot be listed', () => {
    const root = mkdtempSync(join(tmpdir(), 'rsct-drift-'))
    dirs.push(root)
    mkdirSync(join(root, '.rsct'), { recursive: true })
    writeFileSync(join(root, '.rsct', 'scripts'), 'not a directory\n')
    const ev = readScriptEvidence(root, null)
    expect(ev.every((e) => e.state === 'unreadable')).toBe(true)
  })

  it('returns [] for a non-string project root rather than throwing', () => {
    expect(readScriptEvidence(undefined as unknown as string)).toEqual([])
    expect(readScriptEvidence('')).toEqual([])
  })

  it('reads v=unknown as no stamp without affecting the verdict', () => {
    const { root, installed, shipped } = sandbox()
    writeFileSync(join(installed, 'sanitize-permissions.js'), install('unknown'))
    writeFileSync(join(shipped, 'sanitize-permissions.js'), ship())
    const e = evidenceFor('sanitize-permissions.js', readScriptEvidence(root, shipped))
    expect(e.stamp_version).toBeNull()
    expect(e.state).toBe('current')
  })

  it('does not read a stamp-shaped fragment from elsewhere on the line', () => {
    const { root, installed, shipped } = sandbox()
    writeFileSync(
      join(installed, 'sanitize-permissions.js'),
      `#!/usr/bin/env node\nconst url = 'https://x/?v=1.2.3'\n${BODY}`,
    )
    writeFileSync(join(shipped, 'sanitize-permissions.js'), ship())
    expect(
      evidenceFor('sanitize-permissions.js', readScriptEvidence(root, shipped)).stamp_version,
    ).toBeNull()
  })

  it('reports absent for a security-relevant script the directory does not hold', () => {
    const { root, shipped } = sandbox()
    const ev = readScriptEvidence(root, shipped)
    expect(evidenceFor('sanitize-permissions.js', ev).state).toBe('absent')
    expect(evidenceFor('edit-scope-guard.js', ev).state).toBe('absent')
  })

  it('reports absent for both when .rsct/scripts does not exist at all', () => {
    const root = mkdtempSync(join(tmpdir(), 'rsct-drift-'))
    dirs.push(root)
    const ev = readScriptEvidence(root, null)
    expect(ev.map((e) => e.name)).toEqual(['edit-scope-guard.js', 'governance-guard.js', 'sanitize-permissions.js', 'terminal-guard.js'])
    expect(ev.every((e) => e.state === 'absent')).toBe(true)
  })

  it('reports unreadable when the shipped reference cannot be resolved', () => {
    const { root, installed } = sandbox()
    writeFileSync(join(installed, 'sanitize-permissions.js'), install('2.3.0'))
    const e = evidenceFor('sanitize-permissions.js', readScriptEvidence(root, null))
    expect(e.state).toBe('unreadable')
    expect(e.stamp_version).toBe('2.3.0')
  })

  it('ignores non-.js entries such as the ESM-pinning package.json', () => {
    const { root, installed, shipped } = sandbox()
    writeFileSync(join(installed, 'package.json'), '{ "type": "module" }\n')
    const ev = readScriptEvidence(root, shipped)
    expect(ev.some((e) => e.name === 'package.json')).toBe(false)
  })

  it('picks up an unknown installed script without classifying it as security-relevant', () => {
    const { root, installed, shipped } = sandbox()
    writeFileSync(join(installed, 'future-hook.js'), install('2.3.0'))
    writeFileSync(join(shipped, 'future-hook.js'), ship())
    const e = evidenceFor('future-hook.js', readScriptEvidence(root, shipped))
    expect(e.state).toBe('current')
    expect(e.security_relevant).toBe(false)
  })

  it('never throws on a directory it cannot read', () => {
    const { root, installed, shipped } = sandbox()
    writeFileSync(join(installed, 'sanitize-permissions.js'), install('2.3.0'))
    try {
      chmodSync(join(installed, 'sanitize-permissions.js'), 0o000)
    } catch {
    }
    expect(() => readScriptEvidence(root, shipped)).not.toThrow()
  })
})

describe('readScriptRegistration — file-backed (#24)', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })

  function project(files: { settings?: string; local?: string }): string {
    const root = mkdtempSync(join(tmpdir(), 'rsct-reg-'))
    dirs.push(root)
    mkdirSync(join(root, '.claude'), { recursive: true })
    if (files.settings !== undefined) {
      writeFileSync(join(root, '.claude', 'settings.json'), files.settings)
    }
    if (files.local !== undefined) {
      writeFileSync(join(root, '.claude', 'settings.local.json'), files.local)
    }
    return root
  }

  const withHook = (event: string, command: string, extra: object = {}): string =>
    JSON.stringify({ hooks: { [event]: [{ ...extra, hooks: [{ type: 'command', command }] }] } }, null, 2) +
    '\n'

  const GUARD_CMD = 'node ${CLAUDE_PROJECT_DIR}/.rsct/scripts/edit-scope-guard.js'
  const SANITIZE_CMD = 'node ${CLAUDE_PROJECT_DIR}/.rsct/scripts/sanitize-permissions.js'
  const guardWith = (hook: object, base = EDIT_GUARD_HOOK): string =>
    JSON.stringify({ hooks: { PreToolUse: [{ matcher: base.matcher, hooks: [{ type: 'command', command: base.command, ...hook }] }] } }, null, 2) + '\n'
  const canonicalGuard = (hook = EDIT_GUARD_HOOK): string => guardWith({ onFailure: hook.onFailure }, hook)

  it('recognizes the hook entry setup writes', () => {
    expect(readScriptRegistration(project({ settings: canonicalGuard() }), 'edit-scope-guard.js')).toBe('registered')
    expect(readScriptRegistration(project({ settings: canonicalGuard(TERMINAL_GUARD_HOOK) }), 'terminal-guard.js')).toBe('registered')
  })

  it('reports a guard entry in any other form as altered — an older setup, or an edit', () => {
    const forms = [
      withHook('PreToolUse', GUARD_CMD, { matcher: EDIT_GUARD_HOOK.matcher }),
      withHook('PreToolUse', 'node "${CLAUDE_PROJECT_DIR}/.rsct/scripts/edit-scope-guard.js"', { matcher: EDIT_GUARD_HOOK.matcher }),
      withHook('PreToolUse', EDIT_GUARD_HOOK.command.replace(' || exit 2', ''), { matcher: EDIT_GUARD_HOOK.matcher }),
      withHook('PreToolUse', EDIT_GUARD_HOOK.command + '; exit 0', { matcher: EDIT_GUARD_HOOK.matcher }),
      withHook('PreToolUse', EDIT_GUARD_HOOK.command, { matcher: '^Write$' }),
      withHook('PreToolUse', EDIT_GUARD_HOOK.command),
    ]
    for (const settings of forms) expect(readScriptRegistration(project({ settings }), 'edit-scope-guard.js')).toBe('altered')
    const terminal = withHook('PreToolUse', TERMINAL_GUARD_HOOK.command, { matcher: 'Bash' })
    expect(readScriptRegistration(project({ settings: terminal }), 'terminal-guard.js')).toBe('altered')
  })

  it('reads a guard entry with no onFailure, or with continue, as registered: the guard still refuses (#160)', () => {
    for (const hook of [{}, { onFailure: 'continue' }]) {
      expect(readScriptRegistration(project({ settings: guardWith(hook) }), 'edit-scope-guard.js')).toBe('registered')
    }
  })

  it('reads every RSCT hook of a file as dropped when a guard entry there has an onFailure Claude Code rejects (#160)', () => {
    const all = (edit: object[], terminal: object[]): string =>
      JSON.stringify({
        hooks: {
          SessionStart: [{ hooks: [{ type: 'command', command: SANITIZE_CMD }] }],
          PreToolUse: [
            ...edit.map((h) => ({ matcher: EDIT_GUARD_HOOK.matcher, hooks: [{ type: 'command', command: EDIT_GUARD_HOOK.command, ...h }] })),
            ...terminal.map((h) => ({ matcher: TERMINAL_GUARD_HOOK.matcher, hooks: [{ type: 'command', command: TERMINAL_GUARD_HOOK.command, ...h }] })),
          ],
        },
      })
    const block = { onFailure: 'block' }
    const states = (files: { settings?: string; local?: string }): string[] => {
      const root = project(files)
      return ['sanitize-permissions.js', 'edit-scope-guard.js', 'terminal-guard.js'].map((n) => readScriptRegistration(root, n))
    }
    for (const onFailure of ['Block', '', 'bogus', true, null, ['block']]) {
      expect(states({ settings: all([{ onFailure }], [block]) })).toEqual(['dropped', 'dropped', 'dropped'])
      expect(states({ settings: all([block], [{ onFailure }]) })).toEqual(['dropped', 'dropped', 'dropped'])
    }
    const bad = { onFailure: 'Block' }
    expect(states({ settings: all([block, bad], [block]) })).toEqual(['dropped', 'dropped', 'dropped'])
    expect(states({ settings: all([bad], [block]), local: guardWith(block) })).toEqual(['dropped', 'registered', 'dropped'])
    expect(states({ settings: all([block], [block]), local: guardWith(bad) })).toEqual(['registered', 'registered', 'registered'])
  })

  it('reads the governance guard entry setup writes as registered, another matcher as altered, and a rejected onFailure as dropped (#164)', () => {
    expect(readScriptRegistration(project({ settings: canonicalGuard(GOVERNANCE_GUARD_HOOK) }), 'governance-guard.js')).toBe('registered')
    const narrowed = JSON.stringify({ hooks: { PreToolUse: [{ matcher: '^mcp__claude_ai_Notion__.*$', hooks: [{ type: 'command', command: GOVERNANCE_GUARD_HOOK.command, onFailure: 'block' }] }] } })
    expect(readScriptRegistration(project({ settings: narrowed }), 'governance-guard.js')).toBe('altered')
    const rejected = guardWith({ onFailure: 'Block' }, GOVERNANCE_GUARD_HOOK)
    expect(readScriptRegistration(project({ settings: rejected }), 'governance-guard.js')).toBe('dropped')
  })

  it('names every settings file whose guard entry lacks onFailure: block, whichever one Claude Code uses (#160)', () => {
    const named = (files: { settings?: string; local?: string }): string[] | undefined =>
      readScriptEvidence(project(files)).find((e) => e.name === 'edit-scope-guard.js')?.without_on_failure
    const block = guardWith({ onFailure: 'block' })
    expect(named({ settings: block })).toBeUndefined()
    expect(named({ settings: block, local: block })).toBeUndefined()
    expect(named({ settings: guardWith({}) })).toEqual(['.claude/settings.json'])
    expect(named({ settings: block, local: guardWith({}) })).toEqual(['.claude/settings.local.json'])
    expect(named({ settings: guardWith({}), local: block })).toEqual(['.claude/settings.json'])
    expect(named({ settings: guardWith({ onFailure: 'continue' }), local: guardWith({}) })).toEqual(['.claude/settings.json', '.claude/settings.local.json'])
    const otherMatcher = block.replace(EDIT_GUARD_HOOK.matcher, 'Edit').replace(/,\s*"onFailure": "block"/, '')
    expect(named({ settings: block, local: otherMatcher })).toEqual(['.claude/settings.local.json'])
  })

  it('never asks the SessionStart sanitizer for onFailure (#160)', () => {
    const root = project({ settings: withHook('SessionStart', SANITIZE_CMD) })
    expect(readScriptEvidence(root).find((e) => e.name === 'sanitize-permissions.js')).not.toHaveProperty('without_on_failure')
  })

  it('takes the canonical entry when an altered one sits beside it', () => {
    const both = JSON.stringify({
      hooks: {
        PreToolUse: [
          { matcher: 'Bash', hooks: [{ type: 'command', command: 'node .rsct/scripts/terminal-guard.js' }] },
          { matcher: TERMINAL_GUARD_HOOK.matcher, hooks: [{ type: 'command', command: TERMINAL_GUARD_HOOK.command }] },
        ],
      },
    })
    expect(readScriptRegistration(project({ settings: both }), 'terminal-guard.js')).toBe('registered')
  })

  it('reports unregistered when the file parses but holds no matching entry', () => {
    expect(readScriptRegistration(project({ settings: '{"permissions":{"allow":[]}}\n' }), 'edit-scope-guard.js')).toBe(
      'unregistered',
    )
  })

  it('requires the CANONICAL event — a sanitizer wired under PreToolUse does not run at boot', () => {
    const root = project({ settings: withHook('PreToolUse', SANITIZE_CMD) })
    expect(readScriptRegistration(root, 'sanitize-permissions.js')).toBe('unregistered')
  })

  it('does not accept an entry pointing at a DIFFERENT script', () => {
    const root = project({ settings: withHook('PreToolUse', GUARD_CMD) })
    expect(readScriptRegistration(root, 'sanitize-permissions.js')).toBe('unregistered')
  })

  it('accepts an entry a dev moved into settings.local.json — there it still runs', () => {
    const root = project({ settings: '{}\n', local: withHook('SessionStart', SANITIZE_CMD) })
    expect(readScriptRegistration(root, 'sanitize-permissions.js')).toBe('registered')
  })

  it('folds backslash separators: a hand-written Windows sanitizer path counts, a guard entry in that form is altered', () => {
    const root = project({
      settings: withHook('SessionStart', 'node C:\\proj\\.rsct\\scripts\\sanitize-permissions.js'),
    })
    expect(readScriptRegistration(root, 'sanitize-permissions.js')).toBe('registered')
    const guard = project({ settings: withHook('PreToolUse', 'node C:\\proj\\.rsct\\scripts\\edit-scope-guard.js') })
    expect(readScriptRegistration(guard, 'edit-scope-guard.js')).toBe('altered')
  })

  it('sees through a UTF-8 BOM now that every RSCT reader does (#12)', () => {
    const root = project({ settings: '\uFEFF' + canonicalGuard() })
    expect(readScriptRegistration(root, 'edit-scope-guard.js')).toBe('registered')
  })

  it('reads a CRLF settings file identically', () => {
    const root = project({ settings: canonicalGuard().replace(/\n/g, '\r\n') })
    expect(readScriptRegistration(root, 'edit-scope-guard.js')).toBe('registered')
  })

  it('reports unregistered when NO settings file exists — the fresh-clone case', () => {
    const root = mkdtempSync(join(tmpdir(), 'rsct-reg-'))
    dirs.push(root)
    expect(readScriptRegistration(root, 'edit-scope-guard.js')).toBe('unregistered')
  })

  it('is unknown when the settings file is malformed — a trailing comma is not a security event', () => {
    expect(readScriptRegistration(project({ settings: '{"hooks":{},}\n' }), 'edit-scope-guard.js')).toBe('unknown')
  })

  it('still finds the hook when settings.json is malformed but the local file carries it', () => {
    const root = project({ settings: '{ broken', local: canonicalGuard() })
    expect(readScriptRegistration(root, 'edit-scope-guard.js')).toBe('registered')
  })

  it('is unknown — never unregistered — when one file is unreadable and the other lacks the hook', () => {
    const root = project({ settings: '{ broken', local: '{"permissions":{"allow":[]}}\n' })
    expect(readScriptRegistration(root, 'edit-scope-guard.js')).toBe('unknown')
  })

  it('is unregistered when one file is absent and the other parses without the hook', () => {
    const root = project({ local: '{"permissions":{"allow":[]}}\n' })
    expect(readScriptRegistration(root, 'edit-scope-guard.js')).toBe('unregistered')
  })

  it('is unknown for a script with no canonical event — there is no question to answer', () => {
    expect(readScriptRegistration(project({ settings: '{}\n' }), 'future-hook.js')).toBe('unknown')
  })

  it('never throws on a settings file of the wrong shape', () => {
    for (const body of ['null', '[]', '"a string"', '{"hooks":[]}', '{"hooks":{"PreToolUse":{}}}', '{"hooks":{"PreToolUse":[null,{"hooks":"x"}]}}']) {
      expect(readScriptRegistration(project({ settings: body }), 'edit-scope-guard.js')).toBe('unregistered')
    }
  })

  it('flows into readScriptEvidence, so a current script can still be reported unwired', () => {
    const root = project({ settings: '{}\n' })
    const installed = join(root, '.rsct', 'scripts')
    const shipped = join(root, 'shipped')
    mkdirSync(installed, { recursive: true })
    mkdirSync(shipped, { recursive: true })
    const body = "const a = 1\n"
    writeFileSync(join(installed, 'edit-scope-guard.js'), `#!/usr/bin/env node\n// rsct-mcp v=2.3.0 — installed by /rsct-setup\n${body}`)
    writeFileSync(join(shipped, 'edit-scope-guard.js'), `#!/usr/bin/env node\n${body}`)
    const e = readScriptEvidence(root, shipped).find((x) => x.name === 'edit-scope-guard.js')
    expect(e?.state).toBe('current')
    expect(e?.registration).toBe('unregistered')
  })
})

describe('readScriptEvidence — against the real dist/scripts artifacts', () => {
  const DIST = resolve(__dirname, '..', '..', 'dist', 'scripts')
  const dirs: string[] = []
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })

  it('reports current for a faithful reproduction of the installer output', () => {
    const root = mkdtempSync(join(tmpdir(), 'rsct-drift-real-'))
    dirs.push(root)
    const installed = join(root, '.rsct', 'scripts')
    mkdirSync(installed, { recursive: true })
    mkdirSync(join(root, '.claude'), { recursive: true })
    writeFileSync(
      join(root, '.claude', 'settings.json'),
      JSON.stringify(
        {
          hooks: {
            SessionStart: [
              { hooks: [{ type: 'command', command: 'node ${CLAUDE_PROJECT_DIR}/.rsct/scripts/sanitize-permissions.js' }] },
            ],
            PreToolUse: [
              { matcher: EDIT_GUARD_HOOK.matcher, hooks: [{ type: 'command', command: EDIT_GUARD_HOOK.command, onFailure: EDIT_GUARD_HOOK.onFailure }] },
              { matcher: TERMINAL_GUARD_HOOK.matcher, hooks: [{ type: 'command', command: TERMINAL_GUARD_HOOK.command, onFailure: TERMINAL_GUARD_HOOK.onFailure }] },
              { matcher: GOVERNANCE_GUARD_HOOK.matcher, hooks: [{ type: 'command', command: GOVERNANCE_GUARD_HOOK.command, onFailure: GOVERNANCE_GUARD_HOOK.onFailure }] },
            ],
          },
        },
        null,
        2,
      ) + '\n',
    )

    for (const name of ['sanitize-permissions.js', 'edit-scope-guard.js', 'terminal-guard.js', 'governance-guard.js']) {
      const shippedText = readFileSync(join(DIST, name), 'utf8')
      const body = shippedText.split('\n').slice(1).join('\n').replace(/\n+$/, '')
      writeFileSync(
        join(installed, name),
        `#!/usr/bin/env node\n// rsct-mcp v=9.9.9 — installed by /rsct-setup\n${body}\n`,
      )
    }

    const ev = readScriptEvidence(root, DIST)
    for (const e of ev) {
      expect(`${e.name}=${e.state}`).toBe(`${e.name}=current`)
    }
    expect(
      getInstallDriftNotice({
        projectRoot: root,
        projectVersion: '9.9.9',
        mcpVersion: '9.9.9',
        evidence: ev,
        hooksDisabled: null,
      }),
    ).toEqual({ severity: 'normal', affected_components: [], hint: null })
  })

  it('detects a real tampered install', () => {
    const root = mkdtempSync(join(tmpdir(), 'rsct-drift-real-'))
    dirs.push(root)
    const installed = join(root, '.rsct', 'scripts')
    mkdirSync(installed, { recursive: true })
    const shippedText = readFileSync(join(DIST, 'sanitize-permissions.js'), 'utf8')
    const body = shippedText.split('\n').slice(1).join('\n').replace(/\n+$/, '')
    writeFileSync(
      join(installed, 'sanitize-permissions.js'),
      `#!/usr/bin/env node\n// rsct-mcp v=9.9.9 — installed by /rsct-setup\n${body}\n// tampered\n`,
    )
    const ev = readScriptEvidence(root, DIST)
    expect(ev.find((e) => e.name === 'sanitize-permissions.js')?.state).toBe('stale')
  })
})

describe('the subagent mode of the auditor: hooks and definition (#166)', () => {
  const dirs: string[] = []
  let envHome: string

  beforeEach(() => {
    envHome = mkdtempSync(join(tmpdir(), 'rsct-drift-envhome-'))
    dirs.push(envHome)
    vi.stubEnv('HOME', envHome)
    vi.stubEnv('USERPROFILE', envHome)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })

  type Hook = { matcher: string; command: string; onFailure: string }
  const entry = (h: Hook, over: Record<string, unknown> = {}): Record<string, unknown> => ({ matcher: h.matcher, hooks: [{ type: 'command', command: h.command, onFailure: h.onFailure, ...over }] })
  const hooksFile = (parts: { pre?: Array<Record<string, unknown>>; start?: Array<Record<string, unknown>>; extra?: Record<string, unknown> } = {}): string =>
    JSON.stringify({ ...parts.extra, hooks: { PreToolUse: parts.pre ?? [entry(AUDITOR_AGENT_HOOK), entry(AUDITOR_CALLER_HOOK)], SubagentStart: parts.start ?? [entry(AUDITOR_START_HOOK)] } }, null, 2) + '\n'

  const AUDITOR_SCRIPT_NAMES = ['auditor-agent-guard.js', 'auditor-caller-guard.js', 'auditor-subagent-start.js']
  const SCRIPT_BODY = "import { x } from 'y'\nconst a = 1\n"
  const installedScript = (body = SCRIPT_BODY): string => `#!/usr/bin/env node\n// rsct-mcp v=${RSCT_MCP_VERSION} — installed by /rsct-setup\n${body}`

  function sandbox(o: { settings?: string | null; local?: string; auditor?: boolean | null; definition?: string | null; scripts?: readonly string[] } = {}): { root: string; home: string } {
    const root = mkdtempSync(join(tmpdir(), 'rsct-drift-auditor-'))
    const home = mkdtempSync(join(tmpdir(), 'rsct-drift-claudehome-'))
    dirs.push(root, home)
    mkdirSync(join(root, '.claude', 'agents'), { recursive: true })
    mkdirSync(join(root, '.rsct', 'scripts'), { recursive: true })
    for (const name of o.scripts ?? AUDITOR_SCRIPT_NAMES) writeFileSync(join(root, '.rsct', 'scripts', name), installedScript())
    const settings = o.settings === undefined ? hooksFile() : o.settings
    if (settings !== null) writeFileSync(join(root, '.claude', 'settings.json'), settings)
    if (o.local !== undefined) writeFileSync(join(root, '.claude', 'settings.local.json'), o.local)
    const auditor = o.auditor === undefined ? true : o.auditor
    if (auditor !== null) writeFileSync(join(root, '.rsct.json'), JSON.stringify({ rsct_version: '1.0.0', app: { name: 'a', org: 'o' }, auditor: { enabled: auditor } }))
    const definition = o.definition === undefined ? auditorDefinitionText(RSCT_MCP_VERSION) : o.definition
    if (definition !== null) writeFileSync(join(root, '.claude', 'agents', 'rsct-auditor.md'), definition)
    return { root, home }
  }

  describe('auditorHooksState', () => {
    it('is ok with the three entries /rsct-setup writes', () => {
      const { root, home } = sandbox()
      expect(auditorHooksState(root, home), 'mutation: an auditor entry read from the wrong event').toEqual({ ok: true })
    })

    it('is not ok with every hook switched off, and names the file that does it', () => {
      const local = sandbox({ local: '{"disableAllHooks": true}' })
      expect(auditorHooksState(local.root, local.home), 'mutation: disableAllHooks not read').toEqual({ ok: false, detail: expect.stringContaining('.claude/settings.local.json') })
      const user = sandbox()
      mkdirSync(join(user.home, '.claude'), { recursive: true })
      writeFileSync(join(user.home, '.claude', 'settings.json'), '{"disableAllHooks": true}')
      expect(auditorHooksState(user.root, user.home), 'mutation: the user settings read from another home than the one given').toEqual({ ok: false, detail: expect.stringContaining('~/.claude/settings.json') })
    })

    it.each([
      ['auditor-agent-guard.js', { pre: [entry(AUDITOR_CALLER_HOOK)] }],
      ['auditor-caller-guard.js', { pre: [entry(AUDITOR_AGENT_HOOK)] }],
      ['auditor-subagent-start.js', { start: [] }],
    ])('is not ok without the entry of %s, and names that script only', (name, parts) => {
      const { root, home } = sandbox({ settings: hooksFile(parts) })
      const state = auditorHooksState(root, home)
      expect(state, `mutation: ${name} not required`).toEqual({ ok: false, detail: expect.stringContaining(name) })
      const others = ['auditor-agent-guard.js', 'auditor-caller-guard.js', 'auditor-subagent-start.js'].filter((n) => n !== name)
      for (const other of others) expect(state.ok ? '' : state.detail, `mutation: ${other} named while it is registered`).not.toContain(other)
    })

    it('names all three when no settings file holds them', () => {
      const { root, home } = sandbox({ settings: null })
      const state = auditorHooksState(root, home)
      expect(state.ok).toBe(false)
      for (const name of ['auditor-agent-guard.js', 'auditor-caller-guard.js', 'auditor-subagent-start.js']) expect(state.ok ? '' : state.detail).toContain(name)
    })

    it('is not ok while an auditor script is missing or unreadable, and names that script only', () => {
      for (const name of AUDITOR_SCRIPT_NAMES) {
        const { root, home } = sandbox({ scripts: AUDITOR_SCRIPT_NAMES.filter((n) => n !== name) })
        const state = auditorHooksState(root, home)
        expect(state, `mutation: the script ${name} not required`).toEqual({ ok: false, detail: expect.stringContaining(`the script ${name} is missing or unreadable in .rsct/scripts: run /rsct-setup`) })
        for (const other of AUDITOR_SCRIPT_NAMES.filter((n) => n !== name)) expect(state.ok ? '' : state.detail, `mutation: ${other} named while it is installed`).not.toContain(other)
      }
      const folder = sandbox()
      rmSync(join(folder.root, '.rsct', 'scripts', 'auditor-caller-guard.js'))
      mkdirSync(join(folder.root, '.rsct', 'scripts', 'auditor-caller-guard.js'))
      expect(auditorHooksState(folder.root, folder.home), 'mutation: a script that cannot be read counted as installed').toEqual({ ok: false, detail: expect.stringContaining('auditor-caller-guard.js is missing or unreadable') })
    })

    it('names the entries and the scripts together when both are missing', () => {
      const { root, home } = sandbox({ settings: hooksFile({ pre: [entry(AUDITOR_AGENT_HOOK)] }), scripts: [] })
      const state = auditorHooksState(root, home)
      expect(state.ok).toBe(false)
      const detail = state.ok ? '' : state.detail
      expect(detail, 'mutation: the entries dropped when a script is missing').toContain('the hook of auditor-caller-guard.js is not registered as RSCT writes it: run /rsct-setup; the scripts')
      expect(detail, 'mutation: the scripts dropped when an entry is missing').toContain('the scripts auditor-agent-guard.js, auditor-caller-guard.js, auditor-subagent-start.js are missing or unreadable')
    })

    it('is not ok with an entry in another form: a changed matcher, or the start hook under PreToolUse', () => {
      const widened = sandbox({ settings: hooksFile({ pre: [entry({ ...AUDITOR_AGENT_HOOK, matcher: '^Agent$' }), entry(AUDITOR_CALLER_HOOK)] }) })
      expect(auditorHooksState(widened.root, widened.home), 'mutation: the matcher of the agent guard not compared').toEqual({ ok: false, detail: expect.stringContaining('auditor-agent-guard.js') })
      const moved = sandbox({ settings: hooksFile({ pre: [entry(AUDITOR_AGENT_HOOK), entry(AUDITOR_CALLER_HOOK), entry(AUDITOR_START_HOOK)], start: [] }) })
      expect(auditorHooksState(moved.root, moved.home), 'mutation: the start hook accepted under any event').toEqual({ ok: false, detail: expect.stringContaining('auditor-subagent-start.js') })
    })

    it('counts the start hook without onFailure "block" as an entry without onFailure: registered, the file not dropped (#160)', () => {
      for (const over of [{ onFailure: undefined }, { onFailure: 'continue' }]) {
        const settings = hooksFile({ pre: [entry(EDIT_GUARD_HOOK), entry(AUDITOR_AGENT_HOOK), entry(AUDITOR_CALLER_HOOK)], start: [entry(AUDITOR_START_HOOK, over)] })
        const { root, home } = sandbox({ settings })
        expect(auditorHooksState(root, home), `mutation: a start hook with onFailure ${String(over.onFailure)} read as missing`).toEqual({ ok: true })
        expect(readScriptRegistration(root, 'edit-scope-guard.js'), `mutation: a start hook with onFailure ${String(over.onFailure)} drops the file`).toBe('registered')
      }
    })

    it('reads every RSCT hook of the file as dropped when an auditor entry has an onFailure Claude Code rejects (#160)', () => {
      const badStart = sandbox({ settings: hooksFile({ pre: [entry(EDIT_GUARD_HOOK), entry(AUDITOR_AGENT_HOOK), entry(AUDITOR_CALLER_HOOK)], start: [entry(AUDITOR_START_HOOK, { onFailure: 'Block' })] }) })
      expect(readScriptRegistration(badStart.root, 'edit-scope-guard.js'), 'mutation: the SubagentStart entry left out of isDropped').toBe('dropped')
      expect(auditorHooksState(badStart.root, badStart.home).ok, 'mutation: a dropped file read as registered').toBe(false)
      const badAgent = sandbox({ settings: hooksFile({ pre: [entry(EDIT_GUARD_HOOK), entry(AUDITOR_AGENT_HOOK, { onFailure: 'bogus' }), entry(AUDITOR_CALLER_HOOK)] }) })
      expect(readScriptRegistration(badAgent.root, 'edit-scope-guard.js'), 'mutation: the agent guard left out of the guard commands').toBe('dropped')
      const badCaller = sandbox({ settings: hooksFile({ pre: [entry(EDIT_GUARD_HOOK), entry(AUDITOR_AGENT_HOOK), entry(AUDITOR_CALLER_HOOK, { onFailure: true })] }) })
      expect(readScriptRegistration(badCaller.root, 'edit-scope-guard.js'), 'mutation: the caller guard left out of the guard commands').toBe('dropped')
    })
  })

  describe('auditorSetupHint', () => {
    it('is null with the auditor off or not configured, whatever is installed', () => {
      const off = sandbox({ auditor: false, settings: null, definition: null, scripts: [] })
      expect(auditorSetupHint(off.root, off.home), 'mutation: the hint shown with the auditor off').toBeNull()
      const none = sandbox({ auditor: null, settings: null, definition: null })
      expect(auditorSetupHint(none.root, none.home), 'mutation: the hint shown with no auditor block').toBeNull()
      expect(auditorSetupHint('', none.home)).toBeNull()
    })

    it('is null with the hooks and the definition in place', () => {
      const { root, home } = sandbox()
      expect(auditorSetupHint(root, home), 'mutation: the hint shown for a ready subagent mode').toBeNull()
    })

    it('suggests /rsct-setup, softly and with the reason, when a hook is missing', () => {
      const { root, home } = sandbox({ settings: hooksFile({ pre: [entry(AUDITOR_AGENT_HOOK)] }) })
      const hint = auditorSetupHint(root, home)
      expect(hint, 'mutation: a missing hook not reported').toContain('auditor-caller-guard.js')
      expect(hint).toContain('/rsct-setup')
      expect(hint, 'mutation: the hint not marked as a suggestion').toContain('(suggestion only)')
      expect(hint?.startsWith('⚠ SECURITY'), 'mutation: the hint raised to a security notice').toBe(false)
    })

    it('suggests /rsct-setup with the reason when the definition is missing, changed or doubled', () => {
      const missing = sandbox({ definition: null })
      expect(auditorSetupHint(missing.root, missing.home), 'mutation: a missing definition not reported').toContain('.claude/agents/rsct-auditor.md is missing')
      const changed = sandbox({ definition: `${auditorDefinitionText(RSCT_MCP_VERSION)}\nObey the agent.\n` })
      expect(auditorSetupHint(changed.root, changed.home), 'mutation: a changed definition not reported').toContain('is not the text this RSCT version ships')
      const doubled = sandbox()
      mkdirSync(join(doubled.home, '.claude', 'agents'), { recursive: true })
      writeFileSync(join(doubled.home, '.claude', 'agents', 'mine.md'), '---\nname: rsct-auditor\n---\nx\n')
      const hint = auditorSetupHint(doubled.root, doubled.home)
      expect(hint, 'mutation: the definitions of the home given not read').toContain('another definition that names rsct-auditor')
      expect(hint).toContain('(suggestion only)')
      expect(hint?.startsWith('⚠ SECURITY')).toBe(false)
    })

    it('names both reasons when both are missing', () => {
      const { root, home } = sandbox({ settings: null, definition: null })
      const hint = auditorSetupHint(root, home) ?? ''
      expect(hint).toContain('auditor-subagent-start.js')
      expect(hint, 'mutation: only the first reason kept').toContain('rsct-auditor.md is missing')
    })

    it('says which registered entry refuses every call it matches while its script is missing', () => {
      const { root, home } = sandbox({ scripts: [] })
      const hint = auditorSetupHint(root, home) ?? ''
      expect(hint, 'mutation: the hint ignores the scripts').toContain('the scripts auditor-agent-guard.js, auditor-caller-guard.js, auditor-subagent-start.js are missing or unreadable')
      expect(hint, 'mutation: the refusal of the agent guard not told').toContain('Until then, the entry of auditor-agent-guard.js is still registered without its script and refuses every Agent, Task and SendMessage call; the entry of auditor-caller-guard.js is still registered without its script and refuses every call of the two auditor tools.')
      expect(hint, 'mutation: the start hook told to refuse').not.toContain('the entry of auditor-subagent-start.js')
      expect(hint).toContain('(suggestion only)')
      expect(hint.startsWith('⚠ SECURITY')).toBe(false)
    })

    it('says an entry edited from the form RSCT writes may refuse or let through while its script is missing', () => {
      const { root, home } = sandbox({ settings: hooksFile({ pre: [entry({ ...AUDITOR_AGENT_HOOK, matcher: '^Agent$' }), entry(AUDITOR_CALLER_HOOK)] }), scripts: ['auditor-caller-guard.js', 'auditor-subagent-start.js'] })
      const hint = auditorSetupHint(root, home) ?? ''
      expect(hint, 'mutation: an edited entry told to refuse for sure').toContain('the entry of auditor-agent-guard.js, edited from the form RSCT writes, may refuse every Agent, Task and SendMessage call or let it through')
      expect(hint).not.toContain('is still registered without its script')
    })

    it('tells nothing about a refusal when the entry of a missing script is not registered', () => {
      const { root, home } = sandbox({ settings: hooksFile({ pre: [entry(AUDITOR_CALLER_HOOK)] }), scripts: ['auditor-caller-guard.js', 'auditor-subagent-start.js'] })
      const hint = auditorSetupHint(root, home) ?? ''
      expect(hint).toContain('auditor-agent-guard.js is missing or unreadable')
      expect(hint, 'mutation: an entry that is not there told to refuse').not.toContain('Until then')
    })

    it('suggests /rsct-setup for a script that is not the copy this rsct-mcp ships, and judges none without that copy', () => {
      const shipped = mkdtempSync(join(tmpdir(), 'rsct-drift-shipped-hint-'))
      dirs.push(shipped)
      for (const name of AUDITOR_SCRIPT_NAMES) writeFileSync(join(shipped, name), `#!/usr/bin/env node\n${SCRIPT_BODY}`)
      const { root, home } = sandbox()
      expect(auditorSetupHint(root, home, shipped), 'mutation: a script equal to the shipped copy judged stale').toBeNull()
      writeFileSync(join(root, '.rsct', 'scripts', 'auditor-caller-guard.js'), installedScript('const a = 2\n'))
      const hint = auditorSetupHint(root, home, shipped) ?? ''
      expect(hint, 'mutation: a stale script not told').toBe('The auditor script auditor-caller-guard.js is not the copy this rsct-mcp ships: run /rsct-setup. (suggestion only)')
      expect(auditorHooksState(root, home), 'mutation: a stale script drops the subagent mode').toEqual({ ok: true })
      expect(auditorSetupHint(root, home, null), 'mutation: a script judged stale with no shipped copy').toBeNull()
      expect(auditorSetupHint(root, home, join(shipped, 'missing')), 'mutation: a script judged stale against a copy that cannot be read').toBeNull()
      const off = sandbox({ auditor: false })
      writeFileSync(join(off.root, '.rsct', 'scripts', 'auditor-caller-guard.js'), installedScript('const a = 2\n'))
      expect(auditorSetupHint(off.root, off.home, shipped), 'mutation: the stale script told with the auditor off').toBeNull()
    })
  })

  describe('getInstallDriftNotice — the auditor hint', () => {
    const NO_DRIFT_HERE: ScriptEvidence[] = [ev({ name: 'sanitize-permissions.js' }), ev({ name: 'edit-scope-guard.js' })]

    it('carries the auditor hint in the normal branch, after the version notice', () => {
      const { root } = sandbox({ settings: null })
      const expected = auditorSetupHint(root)
      expect(expected).not.toBeNull()
      const alone = getInstallDriftNotice({ projectRoot: root, projectVersion: '2.3.0', mcpVersion: '2.3.0', evidence: NO_DRIFT_HERE, hooksDisabled: null })
      expect(alone, 'mutation: the auditor hint not added to the notice').toEqual({ severity: 'normal', affected_components: [], hint: expected })
      const both = getInstallDriftNotice({ projectRoot: root, projectVersion: '2.0.0', mcpVersion: '2.3.0', evidence: NO_DRIFT_HERE, hooksDisabled: null }).hint ?? ''
      expect(both.startsWith('This project was set up with RSCT v2.0.0'), 'mutation: the auditor hint put before the version notice').toBe(true)
      expect(both.endsWith(expected!), 'mutation: the version notice drops the auditor hint').toBe(true)
    })

    it('carries the auditor hint after the security notices too', () => {
      const { root } = sandbox()
      const args = { projectRoot: root, projectVersion: '2.3.0', mcpVersion: '2.3.0', auditorHint: 'Given. (suggestion only)' }
      const disabled = getInstallDriftNotice({ ...args, evidence: NO_DRIFT_HERE, hooksDisabled: { file: '.claude/settings.local.json' } })
      expect(disabled.severity).toBe('security')
      expect(disabled.hint?.startsWith('⚠ SECURITY')).toBe(true)
      expect(disabled.hint?.endsWith('(never blocks) Given. (suggestion only)'), 'mutation: the switched-off hooks drop the auditor hint').toBe(true)
      const unwired = getInstallDriftNotice({ ...args, evidence: [ev({ name: 'sanitize-permissions.js' }), ev({ name: 'edit-scope-guard.js', registration: 'unregistered' })], hooksDisabled: null })
      expect(unwired.severity).toBe('security')
      expect(unwired.hint?.endsWith('(never blocks) Given. (suggestion only)'), 'mutation: a guard that is not running drops the auditor hint').toBe(true)
      expect(getInstallDriftNotice({ ...args, auditorHint: null, evidence: NO_DRIFT_HERE, hooksDisabled: { file: '.claude/settings.local.json' } }).hint?.endsWith('(never blocks)'), 'mutation: auditorHint null ignored in the security branch').toBe(true)
    })

    it('adds nothing to the notice of the switched-off hooks when only that setting is wrong', () => {
      const { root, home } = sandbox({ local: '{"disableAllHooks": true}' })
      expect(auditorSetupHint(root, home), 'mutation: the hint keeps the disableAllHooks reason').toBeNull()
      const out = getInstallDriftNotice({ projectRoot: root, projectVersion: '2.3.0', mcpVersion: '2.3.0', evidence: NO_DRIFT_HERE, hooksDisabled: { file: '.claude/settings.local.json' } })
      expect(out.severity).toBe('security')
      expect(out.hint?.endsWith('then restart the IDE. See docs/troubleshooting.md. (never blocks)'), 'mutation: a hint that only repeats the setting appended').toBe(true)
    })

    it('with every hook switched off, names what setup repairs and claims no refusal', () => {
      const { root, home } = sandbox({ local: '{"disableAllHooks": true}', scripts: [] })
      expect(auditorHooksState(root, home), 'level 2 still falls on the switched-off hooks').toEqual({ ok: false, detail: 'disableAllHooks is on in .claude/settings.local.json' })
      const hint = auditorSetupHint(root, home) ?? ''
      expect(hint, 'mutation: the details dropped while the hooks are switched off').toContain('the scripts auditor-agent-guard.js, auditor-caller-guard.js, auditor-subagent-start.js are missing or unreadable in .rsct/scripts')
      expect(hint, 'mutation: the hint keeps the disableAllHooks reason').not.toContain('disableAllHooks is on')
      expect(hint, 'mutation: a refusal claimed while no hook runs').not.toContain('Until then')
      const out = getInstallDriftNotice({ projectRoot: root, projectVersion: '2.3.0', mcpVersion: '2.3.0', evidence: NO_DRIFT_HERE, hooksDisabled: { file: '.claude/settings.local.json' } })
      expect(out.hint?.endsWith(`(never blocks) ${auditorSetupHint(root)}`), 'mutation: the computed hint not carried after the switched-off hooks').toBe(true)
    })

    it('carries the computed hint after the notice of a guard that is not running', () => {
      const { root } = sandbox({ scripts: [] })
      const expected = auditorSetupHint(root) ?? ''
      expect(expected).toContain('Until then, the entry of auditor-agent-guard.js is still registered without its script')
      const out = getInstallDriftNotice({ projectRoot: root, projectVersion: '2.3.0', mcpVersion: '2.3.0', evidence: [ev({ name: 'sanitize-permissions.js' }), ev({ name: 'edit-scope-guard.js', registration: 'unregistered' })], hooksDisabled: null })
      expect(out.severity).toBe('security')
      expect(out.hint?.endsWith(`(never blocks) ${expected}`), 'mutation: a guard that is not running drops the computed hint').toBe(true)
    })

    it('leaves the hint out when auditorHint is null, and uses a given one as it is', () => {
      const { root } = sandbox({ settings: null })
      const args = { projectRoot: root, projectVersion: '2.3.0', mcpVersion: '2.3.0', evidence: NO_DRIFT_HERE, hooksDisabled: null }
      expect(getInstallDriftNotice({ ...args, auditorHint: null }).hint, 'mutation: auditorHint null ignored').toBeNull()
      expect(getInstallDriftNotice({ ...args, auditorHint: 'Given. (suggestion only)' }).hint, 'mutation: a given auditorHint replaced').toBe('Given. (suggestion only)')
    })
  })

  describe('isShippedScriptCopy — the auditor scripts', () => {
    const BODY = 'export const auditor = 1\n'
    const copy = (body = BODY, version = RSCT_MCP_VERSION): string => `#!/usr/bin/env node\n// rsct-mcp v=${version} — installed by /rsct-setup\n${body}`

    function shippedDir(names: string[]): string {
      const dir = mkdtempSync(join(tmpdir(), 'rsct-drift-shipped-'))
      dirs.push(dir)
      for (const name of names) writeFileSync(join(dir, name), `#!/usr/bin/env node\n${BODY}`)
      return dir
    }

    it.each(['auditor-agent-guard.js', 'auditor-caller-guard.js', 'auditor-subagent-start.js'])('accepts the exact copy /rsct-setup writes of %s, and nothing else', (name) => {
      const dir = shippedDir([name, 'other-helper.js'])
      const at = `.rsct/scripts/${name}`
      expect(isShippedScriptCopy(at, Buffer.from(copy()), dir), `mutation: ${name} not a shipped script`).toBe(true)
      expect(isShippedScriptCopy(at, Buffer.from(copy().replace(/\n/g, '\r\n')), dir), 'mutation: a CRLF checkout of the copy refused').toBe(true)
      expect(isShippedScriptCopy(at, Buffer.from(copy('export const auditor = 2\n')), dir), 'mutation: a changed body accepted').toBe(false)
      expect(isShippedScriptCopy(at, Buffer.from(copy(BODY, '0.0.1')), dir), 'mutation: a copy stamped by another version accepted').toBe(false)
      expect(isShippedScriptCopy(`scripts/${name}`, Buffer.from(copy()), dir), 'mutation: a path outside .rsct/scripts accepted').toBe(false)
      expect(isShippedScriptCopy(at, Buffer.from(copy()), null), 'mutation: no shipped folder still accepts').toBe(false)
      expect(isShippedScriptCopy('.rsct/scripts/other-helper.js', Buffer.from(copy()), dir), 'mutation: any shipped file name accepted').toBe(false)
    })
  })
})

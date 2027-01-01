import { describe, it, expect, afterEach } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { AuditEntry } from '../../src/lib/audit-log.js'
import { evaluateInstallAdvisory } from '../../src/lib/install-advisory.js'
import type { GitExecutor, GitState } from '../../src/lib/git.js'
import type { DialogOptions, DialogResult } from '../../src/lib/os-dialog.js'
import {
  EDIT_GUARD_HOOK,
  GOVERNANCE_GUARD_HOOK,
  TERMINAL_GUARD_HOOK,
  getInstallDriftNotice,
  readHooksDisabled,
  type InstallDriftNotice,
  type ScriptEvidence,
} from '../../src/lib/version-drift.js'
import { planAuthorizeHandler, type PlanAuthorizeOutput } from '../../src/tools/plan-authorize.js'
import { requestRebaseHandler, type RequestRebaseOutput } from '../../src/tools/request-rebase.js'
import { withEmptyPrograms } from './fake-git-programs.js'

const DIST = resolve(__dirname, '..', '..', 'dist', 'scripts')
const WARNING = '⚠ RSCT enforcement is NOT running in this project (see hints).'
const roots: string[] = []

afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true })
})

function temp(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix))
  roots.push(d)
  return d
}

function settingsFiles(root: string, files: { local?: unknown; project?: unknown }): void {
  mkdirSync(join(root, '.claude'), { recursive: true })
  if (files.local !== undefined) writeFileSync(join(root, '.claude', 'settings.local.json'), typeof files.local === 'string' ? files.local : JSON.stringify(files.local))
  if (files.project !== undefined) writeFileSync(join(root, '.claude', 'settings.json'), typeof files.project === 'string' ? files.project : JSON.stringify(files.project))
}

function userDir(value: unknown | undefined): string {
  const home = temp('rsct-user-home-')
  mkdirSync(join(home, '.claude'), { recursive: true })
  if (value !== undefined) writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify({ disableAllHooks: value }))
  return home
}

describe('readHooksDisabled — the value Claude Code ends up with', () => {
  it('reads the local file first, then the project file, then the user file', () => {
    const a = temp('rsct-hooks-off-')
    settingsFiles(a, { local: { disableAllHooks: true } })
    expect(readHooksDisabled(a, userDir(undefined))).toEqual({ file: '.claude/settings.local.json' })

    const b = temp('rsct-hooks-off-')
    settingsFiles(b, { project: { disableAllHooks: true } })
    expect(readHooksDisabled(b, userDir(undefined))).toEqual({ file: '.claude/settings.json' })

    const c = temp('rsct-hooks-off-')
    expect(readHooksDisabled(c, userDir(true))).toEqual({ file: '~/.claude/settings.json' })
  })

  it('lets a false nearer the project win over a true further away', () => {
    const a = temp('rsct-hooks-off-')
    settingsFiles(a, { local: { disableAllHooks: false }, project: { disableAllHooks: true } })
    expect(readHooksDisabled(a, userDir(true))).toBeNull()
    const b = temp('rsct-hooks-off-')
    settingsFiles(b, { project: { disableAllHooks: false } })
    expect(readHooksDisabled(b, userDir(true))).toBeNull()
  })

  it('skips a file that does not parse or does not hold a boolean, and reads through a BOM', () => {
    const a = temp('rsct-hooks-off-')
    settingsFiles(a, { local: '{ broken', project: { disableAllHooks: 'yes' } })
    expect(readHooksDisabled(a, userDir(true))).toEqual({ file: '~/.claude/settings.json' })
    const b = temp('rsct-hooks-off-')
    settingsFiles(b, { local: '﻿{"disableAllHooks": true}' })
    expect(readHooksDisabled(b, userDir(undefined))).toEqual({ file: '.claude/settings.local.json' })
  })

  it('is null when nothing switches hooks off', () => {
    expect(readHooksDisabled(temp('rsct-hooks-off-'), userDir(undefined))).toBeNull()
  })
})

describe('getInstallDriftNotice — hooks switched off', () => {
  it('raises the security notice with its own sentence and field', () => {
    const n = getInstallDriftNotice({ projectRoot: temp('rsct-hooks-off-'), projectVersion: null, mcpVersion: '9.9.9', evidence: [], hooksDisabled: { file: '.claude/settings.local.json' } })
    expect(n.severity).toBe('security')
    expect(n.hooks_disabled).toEqual({ file: '.claude/settings.local.json' })
    expect(n.hint).toBe(
      '⚠ SECURITY: RSCT enforcement is not running in this project — every Claude Code hook is switched off ' +
        '("disableAllHooks": true in .claude/settings.local.json). Remove that setting yourself, then restart the IDE. ' +
        'See docs/troubleshooting.md. (never blocks)',
    )
  })

  it('reads the project when the caller does not say, and adds nothing when hooks are on', () => {
    const root = temp('rsct-hooks-off-')
    settingsFiles(root, { local: { disableAllHooks: true } })
    expect(getInstallDriftNotice({ projectRoot: root, projectVersion: null, mcpVersion: '9.9.9', evidence: [] }).hooks_disabled).toEqual({
      file: '.claude/settings.local.json',
    })
    const on = getInstallDriftNotice({ projectRoot: temp('rsct-hooks-off-'), projectVersion: null, mcpVersion: '9.9.9', evidence: [] })
    expect(on).toEqual({ hint: null, severity: 'normal', affected_components: [] })
  })

  it('records the file in the audit entry the gated tools write', () => {
    const root = temp('rsct-hooks-off-')
    settingsFiles(root, { local: { disableAllHooks: true } })
    const written: AuditEntry[] = []
    const advisory = evaluateInstallAdvisory({
      projectRoot: root,
      rsctInstalled: true,
      projectVersion: null,
      auditConfig: undefined,
      tool: 'rsct_request_commit',
      auditWriter: (_root, entry) => {
        written.push(entry as AuditEntry)
        return { ok: true, path: 'x' }
      },
    })
    expect(advisory.dialogLine).toBe(WARNING)
    expect(written[0]).toMatchObject({ event: 'install.drift_detected', hooks_disabled: { file: '.claude/settings.local.json' } })
  })
})

function healthyManaged(): string {
  const root = temp('rsct-hooks-dialog-')
  writeFileSync(join(root, '.rsct.json'), JSON.stringify({ rsct_version: '1.0.0', app: { name: 'a', org: 'o' } }))
  mkdirSync(join(root, '.rsct', 'scripts'), { recursive: true })
  for (const name of ['sanitize-permissions.js', 'edit-scope-guard.js', 'terminal-guard.js', 'governance-guard.js']) {
    const body = readFileSync(join(DIST, name), 'utf8').split('\n').slice(1).join('\n').replace(/\n+$/, '')
    writeFileSync(join(root, '.rsct', 'scripts', name), `#!/usr/bin/env node\n// rsct-mcp v=9.9.9 — installed by /rsct-setup\n${body}\n`)
  }
  settingsFiles(root, {
    project: {
      hooks: {
        SessionStart: [{ hooks: [{ type: 'command', command: 'node "${CLAUDE_PROJECT_DIR}/.rsct/scripts/sanitize-permissions.js"' }] }],
        PreToolUse: [
          { matcher: EDIT_GUARD_HOOK.matcher, hooks: [{ type: 'command', command: EDIT_GUARD_HOOK.command, onFailure: EDIT_GUARD_HOOK.onFailure }] },
          { matcher: TERMINAL_GUARD_HOOK.matcher, hooks: [{ type: 'command', command: TERMINAL_GUARD_HOOK.command, onFailure: TERMINAL_GUARD_HOOK.onFailure }] },
          { matcher: GOVERNANCE_GUARD_HOOK.matcher, hooks: [{ type: 'command', command: GOVERNANCE_GUARD_HOOK.command, onFailure: GOVERNANCE_GUARD_HOOK.onFailure }] },
        ],
      },
    },
  })
  return root
}

function capture(dialogs: string[]): (o: DialogOptions) => Promise<DialogResult> {
  return async (o) => {
    dialogs.push(o.message)
    return { response: 'no', channel: 'windows' }
  }
}

const NOW = new Date('2026-07-11T12:00:00.000Z')
const TS = '2026-07-11T11:59:45.000Z'
let headBranch = ''
const branch = (b: string): GitState => {
  headBranch = b
  return { available: true, branch: b, head_sha: 'aaaa111', is_clean: false, failure: null }
}
const okExec: GitExecutor = withEmptyPrograms((_r, args) => ({
  ok: true,
  stdout:
    args[0] === 'rev-parse'
      ? args[3]?.endsWith('^{commit}') ? `${'c'.repeat(40)}\n` : 'bbbb222'
      : args[0] === 'symbolic-ref' ? `refs/heads/${headBranch}\n` : '',
  stderr: '',
  exitCode: 0,
}))

async function rebaseDialog(root: string): Promise<string[]> {
  const dialogs: string[] = []
  ;(await requestRebaseHandler(
    {
      project_root: root,
      ref: 'main',
      dev_approval: { timestamp: TS, action_scope: 'rebase:feat/x', reason: 'rebase feat/x onto main for a clean history' },
      pre_merge_ack: { plan_complete: true, adr_confirmed: true, issues_resolved: true, hygiene_swept: true, note: 'ADR-1; issue #2 closed; swept' },
    },
    { gitStateOverride: branch('feat/x'), gitExecutor: okExec, promptFn: capture(dialogs), now: NOW, rangeReader: () => ({ status: 'ok', paths: [] }) },
  )) as RequestRebaseOutput
  return dialogs
}

async function authorizeDialog(root: string): Promise<string[]> {
  writeFileSync(join(root, 'plan_t3.md'), '# Plan\n\n| Status | in progress |\n\n## Phases\n\n| Phase | Goal |\n|---|---|\n| 1 | model |\n| 2 | api |\n')
  const dialogs: string[] = []
  ;(await planAuthorizeHandler(
    { project_root: root, dev_approval: { timestamp: TS, action_scope: 'plan_authorize:t3', reason: 'authorize a batch of commits for the t3 plan run' } },
    { gitStateOverride: branch('feat/t3'), promptFn: capture(dialogs), now: NOW },
  )) as PlanAuthorizeOutput
  return dialogs
}

describe('the not-running line reaches the rebase and the batch-authorization dialogs', () => {
  it('shows it when hooks are switched off, once, right after the question', async () => {
    const off = healthyManaged()
    settingsFiles(off, { local: { disableAllHooks: true } })
    for (const dialogs of [await rebaseDialog(off), await authorizeDialog(off)]) {
      expect(dialogs).toHaveLength(1)
      const lines = dialogs[0]!.split('\n')
      expect(lines[1]).toBe(WARNING)
      expect(lines.filter((l) => l === WARNING)).toHaveLength(1)
    }
  })

  it('keeps both dialogs plain, and the audit log without a drift line, when the guards only lack onFailure (#160)', async () => {
    const root = healthyManaged()
    const file = join(root, '.claude', 'settings.json')
    writeFileSync(file, readFileSync(file, 'utf8').replace(/,\s*"onFailure":\s*"block"/g, ''))
    expect(readFileSync(file, 'utf8')).not.toContain('onFailure')
    for (const dialogs of [await rebaseDialog(root), await authorizeDialog(root)]) {
      expect(dialogs).toHaveLength(1)
      expect(dialogs[0]).not.toContain('RSCT enforcement')
    }
    const audit = join(root, '.rsct', 'audit.log')
    expect(existsSync(audit) ? readFileSync(audit, 'utf8') : '').not.toContain('install.drift_detected')
  })

  it('keeps both dialogs plain when enforcement is running', async () => {
    const healthy = healthyManaged()
    for (const dialogs of [await rebaseDialog(healthy), await authorizeDialog(healthy)]) {
      expect(dialogs).toHaveLength(1)
      expect(dialogs[0]).not.toContain('RSCT enforcement')
    }
  })
})

describe('getInstallDriftNotice — a guard entry without onFailure: block (#160)', () => {
  const notice = (evidence: ScriptEvidence[]): InstallDriftNotice =>
    getInstallDriftNotice({ projectRoot: temp('rsct-hooks-off-'), projectVersion: '9.9.9', mcpVersion: '9.9.9', hooksDisabled: null, evidence })
  const entry = (name: string, extra: Partial<ScriptEvidence> = {}): ScriptEvidence => ({
    name, state: 'current', security_relevant: true, stamp_version: '9.9.9', registration: 'registered', ...extra,
  })
  const shared = '.claude/settings.json'
  const local = '.claude/settings.local.json'

  it('is a suggestion to re-run /rsct-setup, never enforcement not running', () => {
    const n = notice([entry('edit-scope-guard.js', { without_on_failure: [shared] }), entry('terminal-guard.js', { without_on_failure: [shared] })])
    expect(n.severity).toBe('normal')
    expect(n.hint).toContain('edit-scope-guard.js and terminal-guard.js in .claude/settings.json')
    expect(n.hint).toContain('re-run /rsct-setup to add it to .claude/settings.json')
    expect(n.hint).not.toContain('not running')
    expect(n.hint).not.toContain(local)
    expect(n.affected_components.map((c) => c.without_on_failure)).toEqual([[shared], [shared]])
  })

  it('sends the developer, not /rsct-setup, to an entry in settings.local.json, and never tells them to remove it', () => {
    const n = notice([entry('terminal-guard.js', { without_on_failure: [local] })])
    expect(n.hint).toContain('terminal-guard.js in .claude/settings.local.json')
    expect(n.hint).toContain('the developer adds it to .claude/settings.local.json')
    expect(n.hint).not.toContain('re-run /rsct-setup')
    expect(n.hint).not.toMatch(/remove|delete/i)
  })

  it('names each guard under the file that holds its entry', () => {
    const n = notice([entry('edit-scope-guard.js', { without_on_failure: [shared] }), entry('terminal-guard.js', { without_on_failure: [local] })])
    expect(n.hint).toContain('(edit-scope-guard.js in .claude/settings.json; terminal-guard.js in .claude/settings.local.json)')
    expect(n.hint).toContain('re-run /rsct-setup to add it to .claude/settings.json; the developer adds it to .claude/settings.local.json')
  })

  it('keeps the older-project notice beside it, and alone when no key is missing', () => {
    const older = (evidence: ScriptEvidence[]): InstallDriftNotice =>
      getInstallDriftNotice({ projectRoot: temp('rsct-hooks-off-'), projectVersion: '9.9.8', mcpVersion: '9.9.9', hooksDisabled: null, evidence })
    const both = older([entry('terminal-guard.js', { without_on_failure: [local] })])
    expect(both.hint).toContain('set up with RSCT v9.9.8; the installed rsct-mcp is v9.9.9')
    expect(both.hint).toContain('terminal-guard.js in .claude/settings.local.json')
    const alone = older([entry('terminal-guard.js')])
    expect(alone.hint).toContain('set up with RSCT v9.9.8')
    expect(alone.hint).not.toContain('onFailure')
    expect(older([entry('terminal-guard.js', { state: 'stale' })]).hint).not.toContain('set up with RSCT')
  })

  it('says both when a script also differs, and names only the differing script there', () => {
    const n = notice([entry('edit-scope-guard.js', { without_on_failure: [shared] }), entry('terminal-guard.js', { state: 'stale' })])
    expect(n.severity).toBe('normal')
    expect(n.hint).toContain("terminal-guard.js differs from this binary's copy")
    expect(n.hint).not.toContain('edit-scope-guard.js differs')
    expect(n.hint).toContain('edit-scope-guard.js in .claude/settings.json')
  })

  it('stays behind a guard that is not running', () => {
    const n = notice([entry('edit-scope-guard.js', { without_on_failure: [shared] }), entry('terminal-guard.js', { state: 'absent' })])
    expect(n.severity).toBe('security')
    expect(n.hint).toContain('terminal-guard.js is not installed')
  })
})

describe('getInstallDriftNotice — a settings file Claude Code drops (#160)', () => {
  it('is enforcement not running, and names the cause', () => {
    const n = getInstallDriftNotice({
      projectRoot: temp('rsct-hooks-off-'),
      projectVersion: null,
      mcpVersion: '9.9.9',
      hooksDisabled: null,
      evidence: [{ name: 'sanitize-permissions.js', state: 'current', security_relevant: true, stamp_version: '9.9.9', registration: 'dropped' }],
    })
    expect(n.severity).toBe('security')
    expect(n.hint).toContain('sanitize-permissions.js is installed, but Claude Code 2.1.295 and later drop the whole settings file')
    expect(n.hint).toContain('onFailure value other than "block" or "continue"')
    expect(n.hint).toContain('Run /rsct-setup to repair it')
  })
})

describe('getInstallDriftNotice — a guard entry in another form', () => {
  it('is enforcement not running, and says the entry is not in the installed form', () => {
    const n = getInstallDriftNotice({
      projectRoot: temp('rsct-hooks-off-'),
      projectVersion: null,
      mcpVersion: '9.9.9',
      hooksDisabled: null,
      evidence: [{ name: 'terminal-guard.js', state: 'current', security_relevant: true, stamp_version: '9.9.9', registration: 'altered' }],
    })
    expect(n.severity).toBe('security')
    expect(n.hint).toContain('terminal-guard.js is installed, but its hook entry is not in the form this rsct-mcp installs')
    expect(n.hint).toContain('Run /rsct-setup to repair it')
  })
})

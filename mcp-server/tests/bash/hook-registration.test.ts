import { afterEach, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { bashAvailable, repoRoot } from './lib/bash-lint.js'
import { hasIn, nodeAvailable, readIn, runBlock, type RunBlockResult } from './lib/block-harness.js'
import { bashBin } from './lib/resolve-bash.js'
import { EDIT_GUARD_HOOK, GOVERNANCE_GUARD_HOOK, TERMINAL_GUARD_HOOK, readScriptEvidence, readScriptRegistration } from '../../src/lib/version-drift.js'
import { DENY_SLOW } from '../../src/lib/cmd-reading.js'

const ROOT = repoRoot(__dirname)
const BASH = bashAvailable()
const NODE = nodeAvailable()
const DIST = resolve(__dirname, '..', '..', 'dist', 'scripts')

const SESSION_HOOK_ANCHOR =
  'CHECKPOINT: Phase 4.V.c executing canonical structured-merge SessionStart hook install'
const GUARD_ANCHOR = 'CHECKPOINT: Phase 4.V.d executing canonical edit-scope guard install'
const TERMINAL_ANCHOR = 'CHECKPOINT: Phase 4.V.e executing canonical terminal guard install'
const GOVERNANCE_ANCHOR = 'CHECKPOINT: Phase 4.V.e2 executing canonical governance guard install'
const SCRUB_ANCHOR = 'CHECKPOINT: Phase 4.V.a1 executing canonical structured-merge PreToolUse guard scrub'

const GUARD = 'edit-scope-guard.js'
const SANITIZER = 'sanitize-permissions.js'
const TERMINAL = 'terminal-guard.js'
const GOVERNANCE = 'governance-guard.js'
const MATCHER = '^(Edit|Write|MultiEdit|NotebookEdit)$'
const quoted = (name: string): string => `node "\${CLAUDE_PROJECT_DIR}/.rsct/scripts/${name}"`
const legacy = (name: string): string => `node \${CLAUDE_PROJECT_DIR}/.rsct/scripts/${name}`

const PREAMBLE = 'SANITIZER_SRC="$(pwd)/fake-dist/sanitize-permissions.js"\nRSCT_MCP_VERSION=9.9.9'
const INERT_COPY =
  '#!/usr/bin/env node\n// rsct-mcp v=2.12.3 — installed by /rsct-setup\nif (isCliEntry()) {\n  process.exit(0);\n}\n'

const dirs: string[] = []

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
})

function seed(extra: Record<string, string> = {}): Record<string, string> {
  return {
    'fake-dist/sanitize-permissions.js': readFileSync(join(DIST, SANITIZER), 'utf8'),
    'fake-dist/edit-scope-guard.js': readFileSync(join(DIST, GUARD), 'utf8'),
    'fake-dist/terminal-guard.js': readFileSync(join(DIST, TERMINAL), 'utf8'),
    'fake-dist/governance-guard.js': readFileSync(join(DIST, GOVERNANCE), 'utf8'),
    '.claude/settings.json': '{}\n',
    ...extra,
  }
}

function run(anchor: string, seedFiles: Record<string, string>, runs = 1): RunBlockResult {
  const r = runBlock(ROOT, { promptBasename: '01-setup.md', anchor, preamble: PREAMBLE, seedFiles, runs })
  dirs.push(r.dir)
  return r
}

interface HookGroup {
  matcher?: string
  hooks: Array<{ type: string; command: string; onFailure?: string; timeout?: number }>
}

function groups(r: RunBlockResult, event: 'SessionStart' | 'PreToolUse'): HookGroup[] {
  const settings = JSON.parse(readIn(r, '.claude/settings.json')) as { hooks?: Record<string, HookGroup[]> }
  return settings.hooks?.[event] ?? []
}

const entryOf = (hook: typeof EDIT_GUARD_HOOK, extra: object = {}): HookGroup => ({
  matcher: hook.matcher,
  hooks: [{ type: 'command', command: hook.command, onFailure: hook.onFailure, ...extra }],
})

const withoutKey = (hook: typeof EDIT_GUARD_HOOK, extra: object = {}): HookGroup => ({
  matcher: hook.matcher,
  hooks: [{ type: 'command', command: hook.command, ...extra }],
})

const withEntry = (event: string, command: string, extra: object = {}): string =>
  JSON.stringify({ hooks: { [event]: [{ ...extra, hooks: [{ type: 'command', command }] }] } }, null, 2) + '\n'

describe.skipIf(!BASH || !NODE)('block: the registered hook command quotes the project path (#114)', () => {
  it('4.V.c writes the SessionStart command with the path quoted', () => {
    const r = run(SESSION_HOOK_ANCHOR, seed())
    expect(groups(r, 'SessionStart').map((g) => g.hooks[0]?.command)).toEqual([quoted(SANITIZER)])
    expect(readScriptRegistration(r.dir, SANITIZER)).toBe('registered')
  }, 60_000)

  it('4.V.d writes the PreToolUse entry in the canonical form: quoted path, NODE_OPTIONS cleared, || exit 2', () => {
    const r = run(GUARD_ANCHOR, seed())
    const found = groups(r, 'PreToolUse')
    expect(found.map((g) => g.hooks[0]?.command)).toEqual([EDIT_GUARD_HOOK.command])
    expect(found[0]?.matcher).toBe(MATCHER)
    expect(EDIT_GUARD_HOOK.matcher).toBe(MATCHER)
    expect(readScriptRegistration(r.dir, GUARD)).toBe('registered')
  }, 60_000)

  it('4.V.c rewrites the unquoted command an older setup wrote, once', () => {
    const r = run(SESSION_HOOK_ANCHOR, seed({ '.claude/settings.json': withEntry('SessionStart', legacy(SANITIZER)) }), 2)
    expect(r.out).toContain('Rewrote the RSCT SessionStart sanitizer hook command')
    expect(r.out).toContain('already present')
    expect(groups(r, 'SessionStart').map((g) => g.hooks[0]?.command)).toEqual([quoted(SANITIZER)])
  }, 90_000)

  it.each([
    ['the unquoted command setups before 2.13.0 wrote', legacy(GUARD)],
    ['the quoted command setups 2.13.0 to 2.14.1 wrote', quoted(GUARD)],
    ['a command the developer or the agent edited', `node --no-warnings \${CLAUDE_PROJECT_DIR}/.rsct/scripts/${GUARD}; exit 0`],
  ])('4.V.d replaces %s with the canonical entry, once', (_label, older) => {
    const r = run(GUARD_ANCHOR, seed({ '.claude/settings.json': withEntry('PreToolUse', older, { matcher: MATCHER }) }), 2)
    expect(r.out).toContain('Re-registered the RSCT PreToolUse edit-scope guard hook in the form this rsct-mcp installs')
    expect(r.out).toContain('already present')
    const found = groups(r, 'PreToolUse')
    expect(found).toEqual([entryOf(EDIT_GUARD_HOOK)])
  }, 90_000)

  it('4.V.d replaces an entry under a different matcher and leaves the other hooks of that group alone', () => {
    const before = JSON.stringify({
      hooks: {
        PreToolUse: [
          {
            matcher: '^Write$',
            hooks: [
              { type: 'command', command: quoted(GUARD) },
              { type: 'command', command: 'node lint-on-write.js' },
            ],
          },
        ],
      },
    })
    const r = run(GUARD_ANCHOR, seed({ '.claude/settings.json': before }))
    expect(groups(r, 'PreToolUse')).toEqual([
      { matcher: '^Write$', hooks: [{ type: 'command', command: 'node lint-on-write.js' }] },
      entryOf(EDIT_GUARD_HOOK),
    ])
  }, 60_000)

  it('4.V.c leaves a command the developer wrote by hand exactly as it is', () => {
    const own = `node --no-warnings \${CLAUDE_PROJECT_DIR}/.rsct/scripts/${SANITIZER}`
    const before = withEntry('SessionStart', own)
    const r = run(SESSION_HOOK_ANCHOR, seed({ '.claude/settings.json': before }))
    expect(r.out).toContain('already present')
    expect(readIn(r, '.claude/settings.json')).toBe(before)
  }, 60_000)

  it('4.V.d replaces a guard copy that cannot block with the shipped one', () => {
    const r = run(GUARD_ANCHOR, seed({ [`.rsct/scripts/${GUARD}`]: INERT_COPY }))
    expect(readIn(r, `.rsct/scripts/${GUARD}`)).not.toContain('if (isCliEntry()) {')
    const state = readScriptEvidence(r.dir, DIST).find((e) => e.name === GUARD)?.state
    expect(state).toBe('current')
  }, 60_000)
})

describe.skipIf(!BASH || !NODE)('block: the command setup registers really runs the guard (#114)', () => {
  function installedIn(parentName: string): { root: string; command: string } {
    const r = run(
      GUARD_ANCHOR,
      seed({
        '.rsct.json': '{ "rsct_version": "1.0.0", "app": { "name": "hook-probe", "org": "probe" } }\n',
        '.rsct/scripts/package.json': '{ "type": "module" }\n',
        '.rsct/phase-state.json': JSON.stringify({ phase: 'code', spec_slug: 'demo', scope_globs: ['src/**'] }),
      }),
    )
    const parent = mkdtempSync(join(tmpdir(), parentName))
    dirs.push(parent)
    const root = join(parent, 'project')
    cpSync(r.dir, root, { recursive: true })
    return { root: root.replace(/\\/g, '/'), command: groups(r, 'PreToolUse')[0]!.hooks[0]!.command }
  }

  function fire(command: string, root: string, relative: string, extraEnv: NodeJS.ProcessEnv = {}): { status: number | null; stderr: string } {
    const env: NodeJS.ProcessEnv = {}
    for (const [key, value] of Object.entries(process.env)) {
      if (key.toUpperCase() !== 'CLAUDE_PROJECT_DIR') env[key] = value
    }
    env.CLAUDE_PROJECT_DIR = root
    Object.assign(env, extraEnv)
    const r = spawnSync(bashBin(), ['-c', command], {
      input: JSON.stringify({
        hook_event_name: 'PreToolUse',
        tool_name: 'Write',
        tool_input: { file_path: `${root}/${relative}` },
        cwd: root,
      }),
      cwd: root,
      env,
      encoding: 'utf8',
      timeout: 30_000,
    })
    return { status: r.status, stderr: r.stderr ?? '' }
  }

  it('blocks outside the list and allows inside it, in a project whose path has a space', () => {
    const { root, command } = installedIn('rsct hook space-')
    expect(root).toContain(' ')
    expect(command).toBe(EDIT_GUARD_HOOK.command)
    const outside = fire(command, root, 'README.md')
    expect(outside.status).toBe(2)
    expect(outside.stderr).toContain('[rsct] Edit blocked (out_of_scope)')
    expect(fire(command, root, 'src/app.ts').status).toBe(0)
  }, 90_000)

  it('shows why the quotes matter: the unquoted command does not block there', () => {
    const { root } = installedIn('rsct hook space-')
    const unquoted = fire(legacy(GUARD), root, 'README.md')
    expect(unquoted.status).not.toBe(2)
    expect(unquoted.status).not.toBe(0)
    expect(fire(quoted(GUARD), root, 'README.md').status).toBe(2)
  }, 90_000)

  it('refuses every edit when the script is missing, where the 2.13.0 command let it through', () => {
    const { root, command } = installedIn('rsct hook space-')
    rmSync(join(root, '.rsct', 'scripts', GUARD))
    expect(fire(command, root, 'src/app.ts').status).toBe(2)
    expect(fire(quoted(GUARD), root, 'src/app.ts').status).not.toBe(2)
  }, 90_000)

  it('keeps a NODE_OPTIONS that preloads a script exiting 0 from switching the edit guard off', () => {
    const { root, command } = installedIn('rsct hook space-')
    const allowDir = mkdtempSync(join(tmpdir(), 'rsct-allow-'))
    dirs.push(allowDir)
    const allow = join(allowDir, 'allow.cjs').replace(/\\/g, '/')
    writeFileSync(allow, 'process.exit(0)\n')
    expect(fire(command, root, 'README.md', { NODE_OPTIONS: `--require ${allow}` }).status).toBe(2)
    expect(fire(command.replace('NODE_OPTIONS= ', ''), root, 'README.md', { NODE_OPTIONS: `--require ${allow}` }).status).toBe(0)
  }, 90_000)
})

describe.skipIf(!BASH || !NODE)('block: 4.V.e installs the terminal guard (#91)', () => {
  it('copies the script and registers the canonical entry, idempotently', () => {
    const r = run(TERMINAL_ANCHOR, seed(), 2)
    expect(r.out).toContain('Installed RSCT PreToolUse terminal guard hook')
    expect(r.out).toContain('already present')
    expect(groups(r, 'PreToolUse')).toEqual([entryOf(TERMINAL_GUARD_HOOK)])
    expect(readScriptRegistration(r.dir, TERMINAL)).toBe('registered')
    expect(readScriptEvidence(r.dir, DIST).find((e) => e.name === TERMINAL)?.state).toBe('current')
  }, 90_000)

  it('replaces an altered entry and keeps the edit-scope guard entry beside it', () => {
    const before = JSON.stringify({
      hooks: {
        PreToolUse: [
          entryOf(EDIT_GUARD_HOOK),
          { matcher: 'Bash', hooks: [{ type: 'command', command: `node "\${CLAUDE_PROJECT_DIR}/.rsct/scripts/${TERMINAL}"` }] },
        ],
      },
    })
    const r = run(TERMINAL_ANCHOR, seed({ '.claude/settings.json': before }))
    expect(r.out).toContain('Re-registered the RSCT PreToolUse terminal guard hook')
    expect(groups(r, 'PreToolUse')).toEqual([entryOf(EDIT_GUARD_HOOK), entryOf(TERMINAL_GUARD_HOOK)])
  }, 60_000)

  it('registers nothing when the script is not shipped beside the sanitizer', () => {
    const files = seed()
    delete files['fake-dist/terminal-guard.js']
    const r = run(TERMINAL_ANCHOR, files)
    expect(r.exit).toBe(0)
    expect(groups(r, 'PreToolUse')).toEqual([])
    expect(() => readIn(r, `.rsct/scripts/${TERMINAL}`)).toThrow()
  }, 60_000)
})

describe.skipIf(!BASH || !NODE)('block: 4.V.e2 installs the governance guard (#164)', () => {
  it('copies the script and registers the canonical entry, idempotently, and adds no permission rule', () => {
    const r = run(GOVERNANCE_ANCHOR, seed(), 2)
    expect(r.out).toContain('Installed RSCT PreToolUse governance guard hook')
    expect(r.out).toContain('already present')
    expect(groups(r, 'PreToolUse')).toEqual([entryOf(GOVERNANCE_GUARD_HOOK)])
    expect(settingsIn(r)).not.toHaveProperty('permissions')
    expect(readScriptRegistration(r.dir, GOVERNANCE)).toBe('registered')
    expect(readScriptEvidence(r.dir, DIST).find((e) => e.name === GOVERNANCE)?.state).toBe('current')
  }, 90_000)

  it('replaces an entry under a narrower matcher and keeps the other guard entries beside it', () => {
    const before = JSON.stringify({
      hooks: {
        PreToolUse: [
          entryOf(EDIT_GUARD_HOOK),
          entryOf(TERMINAL_GUARD_HOOK),
          { matcher: '^mcp__claude_ai_Notion__.*$', hooks: [{ type: 'command', command: GOVERNANCE_GUARD_HOOK.command, onFailure: 'block' }] },
        ],
      },
    })
    const r = run(GOVERNANCE_ANCHOR, seed({ '.claude/settings.json': before }))
    expect(r.out).toContain('Re-registered the RSCT PreToolUse governance guard hook')
    expect(groups(r, 'PreToolUse')).toEqual([entryOf(EDIT_GUARD_HOOK), entryOf(TERMINAL_GUARD_HOOK), entryOf(GOVERNANCE_GUARD_HOOK)])
  }, 60_000)

  it('registers nothing when the script is not shipped beside the sanitizer', () => {
    const files = seed()
    delete files['fake-dist/governance-guard.js']
    const r = run(GOVERNANCE_ANCHOR, files)
    expect(r.exit).toBe(0)
    expect(groups(r, 'PreToolUse')).toEqual([])
    expect(() => readIn(r, `.rsct/scripts/${GOVERNANCE}`)).toThrow()
  }, 60_000)
})

describe.skipIf(!BASH || !NODE)('block: the governance guard command setup registers fails closed (#164)', () => {
  function installed(): { root: string; command: string; home: string } {
    const r = run(GOVERNANCE_ANCHOR, seed({ '.rsct/scripts/package.json': '{ "type": "module" }\n' }))
    const parent = mkdtempSync(join(tmpdir(), 'rsct governance space-'))
    dirs.push(parent)
    const root = join(parent, 'project')
    cpSync(r.dir, root, { recursive: true })
    writeFileSync(join(root, '.rsct.json'), '{ "rsct_version": "1.0.0", "app": { "name": "probe", "org": "probe" }, "universe": { "name": "probe", "notion_roots": ["c0ffee00c0ffee00c0ffee00c0ffee01"] } }\n')
    const home = join(parent, 'home')
    return { root: root.replace(/\\/g, '/'), command: groups(r, 'PreToolUse')[0]!.hooks[0]!.command, home }
  }

  function fire(command: string, root: string, home: string, tool: string): number | null {
    const env: NodeJS.ProcessEnv = {}
    for (const [key, value] of Object.entries(process.env)) {
      if (key.toUpperCase() !== 'CLAUDE_PROJECT_DIR') env[key] = value
    }
    env.CLAUDE_PROJECT_DIR = root
    env.HOME = home
    env.USERPROFILE = home
    const r = spawnSync(bashBin(), ['-c', command], {
      input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: `mcp__claude_ai_Notion__${tool}`, tool_input: { page_id: '11111111111111111111111111111111' }, cwd: root, mcp_server: { name: 'claude.ai Notion', source: 'claudeai' } }),
      cwd: root,
      env,
      encoding: 'utf8',
      timeout: 30_000,
    })
    return r.status
  }

  it('refuses a write and allows a read, in a project whose path has a space', () => {
    const { root, command, home } = installed()
    expect(fire(command, root, home, 'notion-update-page')).toBe(2)
    expect(fire(command, root, home, 'notion-fetch')).toBe(0)
  }, 90_000)

  it('refuses every Notion call, reads too, when the script is missing', () => {
    const { root, command, home } = installed()
    rmSync(join(root, '.rsct', 'scripts', GOVERNANCE))
    expect(fire(command, root, home, 'notion-fetch')).toBe(2)
  }, 90_000)
})

const KEY_RULE = 'Read(~/.rsct/keys/**)'

const settingsIn = (r: RunBlockResult, rel = '.claude/settings.json'): Record<string, unknown> =>
  JSON.parse(readIn(r, rel)) as Record<string, unknown>

const count = (text: string, needle: string): number => text.split(needle).length - 1

describe.skipIf(!BASH || !NODE)('block: 4.V.e adds the keys read rule (#164)', () => {
  it('adds the rule once, after the rules already there, and keeps the other permissions', () => {
    const before = JSON.stringify({ permissions: { allow: ['Bash(npm test)'], deny: ['Read(./.env)'], ask: ['Bash(rm:*)'] } })
    const r = run(TERMINAL_ANCHOR, seed({ '.claude/settings.json': before }), 2)
    expect(count(r.out, `Added ${KEY_RULE} to permissions.deny`)).toBe(1)
    expect(r.out).toContain('and the keys read rule already present — no change')
    expect(settingsIn(r).permissions).toEqual({ allow: ['Bash(npm test)'], deny: ['Read(./.env)', KEY_RULE], ask: ['Bash(rm:*)'] })
    expect(groups(r, 'PreToolUse')).toEqual([entryOf(TERMINAL_GUARD_HOOK)])
  }, 90_000)

  it('creates the list when the file has none, and an empty list gets the rule', () => {
    expect(settingsIn(run(TERMINAL_ANCHOR, seed())).permissions).toEqual({ deny: [KEY_RULE] })
    const kept = run(TERMINAL_ANCHOR, seed({ '.claude/settings.json': '{"permissions":{"allow":["x"],"deny":[]}}' }))
    expect(settingsIn(kept).permissions).toEqual({ allow: ['x'], deny: [KEY_RULE] })
  }, 90_000)

  it('adds only the rule where the guard entry is already canonical, and says only that', () => {
    const before = JSON.stringify({ hooks: { PreToolUse: [entryOf(TERMINAL_GUARD_HOOK)] } })
    const r = run(TERMINAL_ANCHOR, seed({ '.claude/settings.json': before }))
    expect(r.out).toContain(`Added ${KEY_RULE} to permissions.deny`)
    expect(r.out).not.toContain('Installed RSCT PreToolUse terminal guard hook')
    expect(r.out).not.toContain('already present')
    expect(settingsIn(r)).toEqual({ hooks: { PreToolUse: [entryOf(TERMINAL_GUARD_HOOK)] }, permissions: { deny: [KEY_RULE] } })
  }, 60_000)

  it('keeps a rule that only looks like it and adds the exact one', () => {
    const near = ['Read(~/.rsct/keys/*)', 'read(~/.rsct/keys/**)', ' Read(~/.rsct/keys/**)']
    const r = run(TERMINAL_ANCHOR, seed({ '.claude/settings.json': JSON.stringify({ permissions: { deny: near } }) }))
    expect(settingsIn(r).permissions).toEqual({ deny: [...near, KEY_RULE] })
  }, 60_000)

  it.each([
    ['permissions is a list', '{"permissions":[]}', 'permissions', 'an object'],
    ['permissions is null', '{"permissions":null}', 'permissions', 'an object'],
    ['permissions is a string', '{"permissions":"x"}', 'permissions', 'an object'],
    ['deny is a string', `{"permissions":{"deny":"${KEY_RULE}"}}`, 'permissions.deny', 'a list'],
    ['deny is an object', '{"permissions":{"deny":{}}}', 'permissions.deny', 'a list'],
    ['deny is null', '{"permissions":{"deny":null}}', 'permissions.deny', 'a list'],
  ])('registers the guard hook, leaves permissions as they are and ends with an error when %s', (_label, before, subject, shape) => {
    const r = run(TERMINAL_ANCHOR, seed({ '.claude/settings.json': before }), 2)
    expect(r.exit).not.toBe(0)
    expect(r.out).toMatch(new RegExp(`ERROR: ${subject.replace('.', '[.]')} in \\S*settings[.]json is not ${shape}, so `))
    expect(r.out).toContain(`so ${KEY_RULE} was not added — the developer fixes it in their own editor`)
    expect(count(r.out, 'Installed RSCT PreToolUse terminal guard hook')).toBe(1)
    expect(r.out).toContain('RSCT PreToolUse terminal guard hook already present — no change')
    expect(r.out).not.toContain('Added ')
    const after = settingsIn(r)
    expect(after.permissions).toEqual((JSON.parse(before) as Record<string, unknown>).permissions)
    expect(groups(r, 'PreToolUse')).toEqual([entryOf(TERMINAL_GUARD_HOOK)])
  }, 90_000)

  it.each([
    ['a list', '[]\n'],
    ['null', 'null\n'],
    ['a string', '"x"\n'],
    ['a number', '1\n'],
  ])('leaves a settings file that is %s untouched, registers nothing and ends with an error', (_label, before) => {
    const r = run(TERMINAL_ANCHOR, seed({ '.claude/settings.json': before }))
    expect(r.exit).not.toBe(0)
    expect(r.out).toMatch(/ERROR: \S*settings[.]json is not a JSON object — the developer fixes it in their own editor, then re-runs \/rsct-setup[.]/)
    expect(r.out).not.toContain('TypeError')
    expect(r.out).not.toContain('Installed ')
    expect(r.out).not.toContain('Added ')
    expect(readIn(r, '.claude/settings.json')).toBe(before)
  }, 60_000)
})

describe.skipIf(!BASH || !NODE).each([
  ['4.V.d', GUARD_ANCHOR, GUARD, EDIT_GUARD_HOOK],
  ['4.V.e', TERMINAL_ANCHOR, TERMINAL, TERMINAL_GUARD_HOOK],
  ['4.V.e2', GOVERNANCE_ANCHOR, GOVERNANCE, GOVERNANCE_GUARD_HOOK],
] as const)('block: %s sets onFailure to block on the guard entry (#160)', (_phase, anchor, script, hook) => {
  const own = { matcher: 'Bash', hooks: [{ type: 'command', command: 'node my-own-hook.js' }] }
  const settings = (...entries: HookGroup[]): string => JSON.stringify({ hooks: { PreToolUse: entries } })

  it('writes the key on a new entry, and only there', () => {
    const r = run(anchor, seed({ '.claude/settings.json': settings(own) }))
    expect(hook.onFailure).toBe('block')
    expect(groups(r, 'PreToolUse')).toEqual([own, entryOf(hook)])
  }, 60_000)

  it.each([
    ['no key', {}],
    ['continue', { onFailure: 'continue' }],
    ['a value Claude Code rejects', { onFailure: 'Block' }],
  ])('completes in place an entry with %s, keeping its other fields, once', (_label, held) => {
    const before = settings(withoutKey(hook, { timeout: 30, ...held }), own)
    const r = run(anchor, seed({ '.claude/settings.json': before }), 2)
    expect(r.out).toContain('Set onFailure to block on the RSCT PreToolUse')
    expect(r.out).toContain('already present')
    expect(r.out).not.toContain('Re-registered')
    expect(groups(r, 'PreToolUse')).toEqual([entryOf(hook, { timeout: 30 }), own])
    expect(readScriptEvidence(r.dir, DIST).find((e) => e.name === script)).not.toHaveProperty('without_on_failure')
  }, 90_000)

  it('leaves one entry with the key when the file holds the command twice', () => {
    const r = run(anchor, seed({ '.claude/settings.json': settings(withoutKey(hook), entryOf(hook)) }))
    expect(groups(r, 'PreToolUse')).toEqual([entryOf(hook)])
  }, 60_000)
})

describe.skipIf(!BASH || !NODE)('block: the terminal guard command setup registers fails closed (#91)', () => {
  function installed(): { root: string; command: string } {
    const r = run(TERMINAL_ANCHOR, seed({ '.rsct/scripts/package.json': '{ "type": "module" }\n' }))
    const parent = mkdtempSync(join(tmpdir(), 'rsct terminal space-'))
    dirs.push(parent)
    const root = join(parent, 'project')
    cpSync(r.dir, root, { recursive: true })
    return { root: root.replace(/\\/g, '/'), command: groups(r, 'PreToolUse')[0]!.hooks[0]!.command }
  }

  function hook(command: string, root: string, shellCommand: string, extraEnv: NodeJS.ProcessEnv = {}): { status: number | null; stderr: string } {
    const env: NodeJS.ProcessEnv = {}
    for (const [key, value] of Object.entries(process.env)) {
      if (key.toUpperCase() !== 'CLAUDE_PROJECT_DIR') env[key] = value
    }
    env.CLAUDE_PROJECT_DIR = root
    Object.assign(env, extraEnv)
    const r = spawnSync(bashBin(), ['-c', command], {
      input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: shellCommand }, cwd: root }),
      cwd: root,
      env,
      encoding: 'utf8',
      timeout: 30_000,
      maxBuffer: 64 * 1024 * 1024,
    })
    return { status: r.status, stderr: r.stderr ?? '' }
  }

  function fire(command: string, root: string, shellCommand: string, extraEnv: NodeJS.ProcessEnv = {}): number | null {
    return hook(command, root, shellCommand, extraEnv).status
  }

  it('blocks a git commit and allows git status, in a project whose path has a space', () => {
    const { root, command } = installed()
    expect(command).toBe(TERMINAL_GUARD_HOOK.command)
    expect(fire(command, root, 'git commit -m x')).toBe(2)
    expect(fire(command, root, 'git status')).toBe(0)
  }, 90_000)

  it('refuses with exit 2 and its own reason, through the registered line and within 30 s, eight of the heaviest commands the reviews built to exhaust the guard, before a git push', () => {
    const { root, command } = installed()
    const cmdText = `call cd /x & call ${Array(54).fill('a/b').join(' ')} a/${'b'.repeat(60000)} (y) x %a% x %b% x !c! x ||||||||||||||||| "&" ${'^'.repeat(4096)} x`
    const writes = 'echo x' + Array.from({ length: 1500 }, (_, i) => ` >${i.toString(36)}/package.json`).join('')
    const inputs = Array.from({ length: 6 }, (_, i) => `${String(i).padStart(4, '0')}${'v'.repeat(7996)}`).join(' ')
    const fill = /^the commands a cmd `for` line fills in here are over 64 KiB/
    const read = /^the ways cmd may read the text in this command are over 16 MiB/
    const push = /^`git push` from the terminal is refused/
    const heavy: Array<[string, string, RegExp]> = [
      ['cmd for fill', `cmd "for %i in (${'A'.repeat(16000)}) do echo ${'%i'.repeat(16000)}" & git push`, fill],
      ['cmd readings', `cmd "${cmdText.replace(/[\\"$`]/g, '\\$&')}" & git push`, read],
      ['strict call', `cmd /c "call ${Array(63).fill("'".repeat(1000)).join(' ')}" & git push`, read],
      ['sudo settings', `cmd /c echo hi; ${'sudo '.repeat(1000)}${'DB_URL=x '.repeat(60)}true & git push`, push],
      ['memo keys', `cd /${'a'.repeat(4000)}; ${writes}; ${Array.from({ length: 4000 }, (_, i) => `cmd ${i.toString(36)}`).join('; ')}; git push`, push],
      ['.NET launcher', `pwsh <<'EOF'\n$a=[diagnostics.processstartinfo]::new('${'x'.repeat(36000)}');echo '[diagnostics.process]::start(${Array(3600).fill('$a').join(',')})'\nEOF\ngit push`, push],
      ['PowerShell assignments', `pwsh -c '${'$a='.repeat(21600)} && x'; git push`, push],
      ['parallel template', `parallel 'foo npx x; echo ${'{}'.repeat(8000)}' ::: ${inputs}; git push`, push],
    ]
    for (const [name, h, expected] of heavy) {
      const r = hook(command, root, h)
      const reason = /^\[rsct\] Terminal command blocked: (.*)$/m.exec(r.stderr)?.[1] ?? ''
      expect({ name, status: r.status, judged: expected.test(reason) || reason.startsWith(DENY_SLOW) }).toEqual({ name, status: 2, judged: true })
    }
  }, 300_000)

  it('refuses a thousand settings after sudo by the cap on wrapper readings, through the registered line', () => {
    const { root, command } = installed()
    const r = hook(command, root, `cmd /c echo hi; ${'sudo '.repeat(1000)}${'DB_URL=x '.repeat(1000)}true & git push`)
    const reason = /^\[rsct\] Terminal command blocked: (.*)$/m.exec(r.stderr)?.[1] ?? ''
    expect({ status: r.status, reason }).toMatchObject({ status: 2, reason: expect.stringMatching(/^a command whose wrapper options can be read in more than 64 ways is refused/) })
  }, 90_000)

  it('blocks every command when the script is missing', () => {
    const { root, command } = installed()
    rmSync(join(root, '.rsct', 'scripts', TERMINAL))
    expect(fire(command, root, 'git status')).toBe(2)
  }, 90_000)

  it('keeps a NODE_OPTIONS that preloads a script exiting 0 from switching the terminal guard off', () => {
    const { root, command } = installed()
    const allowDir = mkdtempSync(join(tmpdir(), 'rsct-allow-'))
    dirs.push(allowDir)
    const allow = join(allowDir, 'allow.cjs').replace(/\\/g, '/')
    writeFileSync(allow, 'process.exit(0)\n')
    expect(fire(command.replace('NODE_OPTIONS= ', ''), root, 'git commit -m x', { NODE_OPTIONS: `--require ${allow}` })).toBe(0)
    expect(fire(command, root, 'git commit -m x', { NODE_OPTIONS: `--require ${allow}` })).toBe(2)
  }, 90_000)
})

describe.skipIf(!BASH || !NODE)('block: 03-uninstall 4.V.a1 scrubs the guard entries (#91, #164)', () => {
  it('removes the edit-scope, terminal and governance guard entries and keeps every other hook', () => {
    const before = JSON.stringify({
      hooks: {
        PreToolUse: [
          entryOf(EDIT_GUARD_HOOK),
          withoutKey(TERMINAL_GUARD_HOOK),
          entryOf(GOVERNANCE_GUARD_HOOK),
          { matcher: 'Bash', hooks: [{ type: 'command', command: 'node my-own-hook.js' }] },
        ],
      },
    })
    const r = runBlock(ROOT, { promptBasename: '03-uninstall.md', anchor: SCRUB_ANCHOR, seedFiles: { '.claude/settings.json': before } })
    dirs.push(r.dir)
    expect(r.out).toContain('Scrubbed 3 RSCT PreToolUse guard hook entries')
    expect(groups(r, 'PreToolUse')).toEqual([{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node my-own-hook.js' }] }])
  }, 60_000)

  it('removes a guard entry moved into settings.local.json and leaves a file with nothing to scrub as it was', () => {
    const local = JSON.stringify({
      permissions: { allow: ['Bash(npm test)'] },
      hooks: { PreToolUse: [{ matcher: TERMINAL_GUARD_HOOK.matcher, hooks: [{ type: 'command', command: TERMINAL_GUARD_HOOK.command }] }] },
    })
    const shared = '{"hooks":{"PreToolUse":[{"matcher":"Bash","hooks":[{"type":"command","command":"node my-own-hook.js"}]}]}}\n'
    const r = runBlock(ROOT, {
      promptBasename: '03-uninstall.md',
      anchor: SCRUB_ANCHOR,
      seedFiles: { '.claude/settings.json': shared, '.claude/settings.local.json': local },
    })
    dirs.push(r.dir)
    expect(r.out).toContain('Scrubbed 1 RSCT PreToolUse guard hook entry')
    expect(JSON.parse(readIn(r, '.claude/settings.local.json'))).toEqual({ permissions: { allow: ['Bash(npm test)'] } })
    expect(readIn(r, '.claude/settings.json')).toBe(shared)
  }, 60_000)

  it('removes a settings.local.json that held only the guard entry', () => {
    const local = JSON.stringify({ hooks: { PreToolUse: [{ matcher: EDIT_GUARD_HOOK.matcher, hooks: [{ type: 'command', command: EDIT_GUARD_HOOK.command }] }] } })
    const r = runBlock(ROOT, { promptBasename: '03-uninstall.md', anchor: SCRUB_ANCHOR, seedFiles: { '.claude/settings.local.json': local } })
    dirs.push(r.dir)
    expect(() => readIn(r, '.claude/settings.local.json')).toThrow()
  }, 60_000)

  const scrub = (seedFiles: Record<string, string>): RunBlockResult => {
    const r = runBlock(ROOT, { promptBasename: '03-uninstall.md', anchor: SCRUB_ANCHOR, seedFiles })
    dirs.push(r.dir)
    return r
  }

  it('removes the exact keys read rule from both files and keeps every other rule (#164)', () => {
    const near = ['Read(~/.rsct/keys/*)', 'read(~/.rsct/keys/**)']
    const r = scrub({
      '.claude/settings.json': JSON.stringify({ permissions: { deny: ['Read(./.env)', KEY_RULE] }, hooks: { PreToolUse: [entryOf(TERMINAL_GUARD_HOOK)] } }),
      '.claude/settings.local.json': JSON.stringify({ permissions: { allow: ['Bash(npm test)'], deny: [KEY_RULE, ...near, KEY_RULE] } }),
    })
    expect(r.exit).toBe(0)
    expect(settingsIn(r)).toEqual({ permissions: { deny: ['Read(./.env)'] } })
    expect(settingsIn(r, '.claude/settings.local.json')).toEqual({ permissions: { allow: ['Bash(npm test)'], deny: near } })
    expect(r.out).toContain('Scrubbed 1 RSCT PreToolUse guard hook entry')
    expect(count(r.out, `Removed ${KEY_RULE} from permissions.deny`)).toBe(2)
  }, 60_000)

  it('drops deny and permissions when they end up empty, in a file with no hooks (#164)', () => {
    const r = scrub({ '.claude/settings.json': JSON.stringify({ model: 'x', permissions: { deny: [KEY_RULE] } }) })
    expect(settingsIn(r)).toEqual({ model: 'x' })
    const kept = scrub({ '.claude/settings.json': JSON.stringify({ permissions: { allow: ['y'], deny: [KEY_RULE] } }) })
    expect(settingsIn(kept)).toEqual({ permissions: { allow: ['y'] } })
  }, 60_000)

  it('leaves the developer hooks as they are when only the keys read rule goes (#164)', () => {
    const hooks = { PreToolUse: [{ matcher: 'Edit', hooks: [] }], Stop: [] }
    const r = scrub({ '.claude/settings.json': JSON.stringify({ permissions: { deny: [KEY_RULE] }, hooks }) })
    expect(settingsIn(r)).toEqual({ hooks })
    const none = scrub({ '.claude/settings.json': JSON.stringify({ permissions: { deny: [KEY_RULE] }, hooks: { PreToolUse: [] } }) })
    expect(settingsIn(none)).toEqual({ hooks: { PreToolUse: [] } })
  }, 60_000)

  it('keeps an empty deny list or permissions the developer wrote when only the guard entry goes (#164)', () => {
    const r = scrub({ '.claude/settings.json': JSON.stringify({ model: 'x', permissions: { deny: [] }, hooks: { PreToolUse: [entryOf(TERMINAL_GUARD_HOOK)] } }) })
    expect(settingsIn(r)).toEqual({ model: 'x', permissions: { deny: [] } })
    const empty = scrub({ '.claude/settings.json': JSON.stringify({ model: 'x', permissions: {}, hooks: { PreToolUse: [entryOf(TERMINAL_GUARD_HOOK)] } }) })
    expect(settingsIn(empty)).toEqual({ model: 'x', permissions: {} })
  }, 60_000)

  it('removes a settings.json that held only the rule and the guard entry (#164)', () => {
    const r = scrub({ '.claude/settings.json': JSON.stringify({ permissions: { deny: [KEY_RULE] }, hooks: { PreToolUse: [entryOf(TERMINAL_GUARD_HOOK)] } }) })
    expect(r.out).toContain('(it held only RSCT entries)')
    expect(hasIn(r, '.claude/settings.json')).toBe(false)
  }, 60_000)

  it.each([
    ['a deny list without the rule', '{"permissions":{"deny":["Read(./.env)"]}}\n'],
    ['a deny that is not a list', `{"permissions":{"deny":"${KEY_RULE}"}}\n`],
    ['a permissions that is a list', `{"permissions":["${KEY_RULE}"]}\n`],
    ['a file that is a list', `["${KEY_RULE}"]\n`],
    ['a file that is null', 'null\n'],
  ])('leaves %s as it was (#164)', (_label, before) => {
    const r = scrub({ '.claude/settings.json': before })
    expect(r.exit).toBe(0)
    expect(r.out).toContain('nothing to scrub')
    expect(readIn(r, '.claude/settings.json')).toBe(before)
  }, 60_000)

  it('gives back the permissions the developer had after setup adds the rule and uninstall takes it out (#164)', () => {
    const before = { permissions: { allow: ['Bash(npm test)'], deny: ['Read(./.env)'] } }
    const installed = run(TERMINAL_ANCHOR, seed({ '.claude/settings.json': JSON.stringify(before) }))
    const r = scrub({ '.claude/settings.json': readIn(installed, '.claude/settings.json') })
    expect(settingsIn(r)).toEqual(before)
  }, 90_000)
})

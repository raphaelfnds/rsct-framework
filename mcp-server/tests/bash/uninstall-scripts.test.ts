import { chmodSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { bashAvailable, loadPromptBlocks, repoRoot } from './lib/bash-lint.js'
import { hasIn, nodeAvailable, readIn, runBlock, type RunBlockResult } from './lib/block-harness.js'
import { EDIT_GUARD_HOOK, TERMINAL_GUARD_HOOK } from '../../src/lib/version-drift.js'

const ROOT = repoRoot(__dirname)
const BASH = bashAvailable()
const NODE = nodeAvailable()
const LAST = 'CHECKPOINT: Phase 4.8 removing .rsct/scripts/ and pruning .rsct/ and .claude/ when nothing is left in them'
const SCRUB = 'CHECKPOINT: Phase 4.V.a1 executing canonical structured-merge PreToolUse guard scrub'
const CLASSIFY = 'CHECKPOINT: Phase 1.10 classifying the rsct-auditor definition and hooks (read-only)'
const IN_SCOPE = 'CATEGORY_E_IN_SCOPE=yes\nexec 2>&1'
const RESTART = 'RESTART Claude Code before anything else'
const GUARDS = ['edit-scope-guard.js', 'terminal-guard.js', 'governance-guard.js', 'auditor-agent-guard.js', 'auditor-caller-guard.js', 'auditor-subagent-start.js']
const SANITIZER = 'sanitize-permissions.js'
const ALL = [...GUARDS, SANITIZER, 'package.json']
const PKG = '{ "type": "module" }\n'
const STAMPED = '#!/usr/bin/env node\n// rsct-mcp v=9.9.9 — installed by /rsct-setup\n'
const MINE = JSON.stringify({ model: 'x', hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node my-own-hook.js' }] }] } })
const OWN = !(process.platform === 'win32' || process.getuid?.() === 0)

const dirs: string[] = []

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
})

type HookGroup = { matcher?: string; hooks: { type: string; command: string; onFailure?: string }[] }
const entryOf = (hook: typeof EDIT_GUARD_HOOK): HookGroup => ({ matcher: hook.matcher, hooks: [{ type: 'command', command: hook.command, onFailure: hook.onFailure }] })

function scripts(extra: Record<string, string> = {}): Record<string, string> {
  const files: Record<string, string> = { '.rsct/scripts/package.json': PKG }
  for (const name of [...GUARDS, SANITIZER]) files[`.rsct/scripts/${name}`] = STAMPED
  return { ...files, ...extra }
}

function run(anchor: string, seedFiles: Record<string, string>, preamble: string): RunBlockResult {
  const r = runBlock(ROOT, { promptBasename: '03-uninstall.md', anchor, preamble, seedFiles })
  dirs.push(r.dir)
  return r
}

const last = (seedFiles: Record<string, string>, preamble = IN_SCOPE): RunBlockResult => run(LAST, seedFiles, preamble)
const scrub = (seedFiles: Record<string, string>, preamble = 'exec 2>&1'): RunBlockResult => run(SCRUB, seedFiles, preamble)

describe.skipIf(!BASH || !NODE)('uninstall 4.8 removes .rsct/scripts/ last (#197)', () => {
  it('deletes the six guard scripts, the sanitizer script and package.json, drops the folder and asks for a restart', () => {
    const r = last(scripts())
    expect(r.exit, 'mutation: the block ends on the status of git status outside a repository').toBe(0)
    for (const name of ALL) expect(hasIn(r, `.rsct/scripts/${name}`), `mutation: ${name} kept`).toBe(false)
    expect(hasIn(r, '.rsct')).toBe(false)
    expect(r.out).toContain('removed 7 script(s) from .rsct/scripts/')
    expect(r.out).toContain(RESTART)
    expect(r.out, 'mutation: the restart line leaves out the governance guard').toContain('Notion tools')
    expect(last({}).out, 'mutation: the restart line printed when nothing was deleted').not.toContain(RESTART)
    const sanitizerOnly = last({ [`.rsct/scripts/${SANITIZER}`]: STAMPED, '.rsct/scripts/package.json': PKG })
    expect(hasIn(sanitizerOnly, '.rsct')).toBe(false)
    expect(sanitizerOnly.out, 'mutation: the restart line printed when no guard script was deleted').not.toContain(RESTART)
  }, 60_000)

  it('deletes only the RSCT names, keeps a file of the developer, and keeps package.json while a script still needs it', () => {
    const r = last(scripts({ '.rsct/scripts/mine.sh': 'echo mine\n' }))
    expect(readIn(r, '.rsct/scripts/mine.sh'), 'mutation: the folder removed whole').toBe('echo mine\n')
    for (const name of GUARDS) expect(hasIn(r, `.rsct/scripts/${name}`)).toBe(false)
    expect(hasIn(r, '.rsct/scripts/package.json')).toBe(false)
    expect(r.out).toContain('kept .rsct/scripts/ — other files are still in it')
    const js = last(scripts({ '.rsct/scripts/mine.js': 'x\n' }))
    expect(readIn(js, '.rsct/scripts/package.json'), 'mutation: package.json removed while a .js is left').toBe(PKG)
    const edited = last(scripts({ '.rsct/scripts/package.json': '{ "type": "module", "x": 1 }\n' }))
    expect(readIn(edited, '.rsct/scripts/package.json'), 'mutation: a package.json RSCT did not write removed').toBe('{ "type": "module", "x": 1 }\n')
    const crlf = last(scripts({ '.rsct/scripts/package.json': '{ "type": "module" }\r\n' }))
    expect(hasIn(crlf, '.rsct/scripts/package.json'), 'mutation: the CR read as an edit').toBe(false)
  }, 60_000)

  it.skipIf(process.platform === 'win32')('deletes nothing through a link at .rsct/scripts or at .rsct', () => {
    const folder = last({ 'elsewhere/terminal-guard.js': STAMPED }, `${IN_SCOPE}\nmkdir -p .rsct && ln -s ../elsewhere .rsct/scripts`)
    expect(hasIn(folder, 'elsewhere/terminal-guard.js'), 'mutation: a script deleted through a linked folder').toBe(true)
    expect(folder.out).toContain('is a link, and nothing is deleted through one')
    const top = last({ 'other/scripts/terminal-guard.js': STAMPED }, `${IN_SCOPE}\nln -s other .rsct`)
    expect(hasIn(top, 'other/scripts/terminal-guard.js'), 'mutation: a script deleted through a linked .rsct').toBe(true)
  }, 60_000)

  it('leaves the scripts alone when Category E is out of scope or its answer was never stored', () => {
    for (const preamble of ['exec 2>&1', 'CATEGORY_E_IN_SCOPE=no\nexec 2>&1']) {
      const r = last(scripts(), preamble)
      for (const name of ALL) expect(hasIn(r, `.rsct/scripts/${name}`), `mutation: ${name} deleted without the answer`).toBe(true)
      expect(r.out).toContain('Category E is out of scope')
      expect(r.out).not.toContain(RESTART)
    }
  }, 60_000)

  it.each([
    ['malformed JSON', '{ broken'],
    ['an empty file', ''],
    ['a list', '[]\n'],
    ['null', 'null\n'],
    ['hooks that are a list', '{"hooks":[]}\n'],
  ])('keeps every script when settings.local.json holds %s, and names the file', (label, text) => {
    const r = last(scripts({ '.claude/settings.local.json': text }))
    for (const name of ALL) expect(hasIn(r, `.rsct/scripts/${name}`), `mutation: ${name} deleted next to ${label}`).toBe(true)
    expect(r.out).toContain('kept .rsct/scripts/ — could not read .claude/settings.local.json')
    expect(r.out).toContain('Manual uninstall fallback')
    expect(r.out).not.toContain(RESTART)
  }, 60_000)

  it.skipIf(!OWN)('keeps every script when a settings file cannot be read', () => {
    const r = last(scripts({ '.claude/settings.json': MINE }), `${IN_SCOPE}\nchmod 000 .claude/settings.json`)
    try {
      for (const name of ALL) expect(hasIn(r, `.rsct/scripts/${name}`), `mutation: ${name} deleted next to an unreadable file`).toBe(true)
      expect(r.out).toContain('could not read .claude/settings.json')
    } finally {
      chmodSync(join(r.dir, '.claude', 'settings.json'), 0o644)
    }
  }, 60_000)

  it('keeps every script while either file registers a guard, with either slash, under any event', () => {
    const local = JSON.stringify({ hooks: { SubagentStart: [{ hooks: [{ type: 'command', command: 'node .rsct\\scripts\\auditor-subagent-start.js' }] }] } })
    const r = last(scripts({ '.claude/settings.json': MINE, '.claude/settings.local.json': local }))
    for (const name of ALL) expect(hasIn(r, `.rsct/scripts/${name}`), `mutation: only settings.json read, or only / matched (${name})`).toBe(true)
    expect(r.out).toContain('.claude/settings.local.json still registers an RSCT guard')
    const other = last(scripts({ '.claude/settings.json': JSON.stringify({ hooks: { Stop: [entryOf(TERMINAL_GUARD_HOOK)] } }) }))
    expect(hasIn(other, '.rsct/scripts/terminal-guard.js'), 'mutation: an entry under another event missed').toBe(true)
  }, 60_000)

  it('deletes the scripts when the settings files hold only the developer hooks, with or without a BOM', () => {
    const r = last(scripts({ '.claude/settings.json': MINE, '.claude/settings.local.json': `\uFEFF${MINE}` }))
    for (const name of ALL) expect(hasIn(r, `.rsct/scripts/${name}`), `mutation: the BOM read as a broken file (${name} kept)`).toBe(false)
    expect(readIn(r, '.claude/settings.json')).toBe(MINE)
    expect(r.out).toContain(RESTART)
  }, 60_000)

  it('keeps the sanitizer script and package.json while its SessionStart entry is kept, and deletes the guards', () => {
    const kept = JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'node "${CLAUDE_PROJECT_DIR}/.rsct/scripts/sanitize-permissions.js"' }] }] } })
    const r = last(scripts({ '.claude/settings.json': kept }))
    expect(readIn(r, `.rsct/scripts/${SANITIZER}`), 'mutation: the kept sanitizer entry ignored').toBe(STAMPED)
    expect(readIn(r, '.rsct/scripts/package.json')).toBe(PKG)
    for (const name of GUARDS) expect(hasIn(r, `.rsct/scripts/${name}`)).toBe(false)
    expect(r.out).toContain(`kept .rsct/scripts/${SANITIZER} — its SessionStart entry is kept in .claude/settings.json`)
  }, 60_000)
})

describe.skipIf(!BASH || !NODE)('uninstall 4.V.a1 leaves no guard entry behind for 4.8 (#197)', () => {
  it('takes out a guard entry written with backslashes and one under another event', () => {
    const settings = JSON.stringify({
      hooks: {
        PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node .rsct\\scripts\\terminal-guard.js || exit 2' }] }],
        PostToolUse: [entryOf(EDIT_GUARD_HOOK)],
        Stop: [{ hooks: [{ type: 'command', command: 'node mine.js' }] }],
      },
    })
    const r = scrub({ '.claude/settings.json': settings })
    expect(JSON.parse(readIn(r, '.claude/settings.json')), 'mutation: the old match, PreToolUse and / only').toEqual({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'node mine.js' }] }] } })
    expect(r.out).toContain('Scrubbed 2 RSCT PreToolUse guard hook entries')
  }, 60_000)

  it.skipIf(!OWN)('names a settings file it cannot write, leaves it as it was, and goes on to the next one', () => {
    const settings = JSON.stringify({ model: 'x', hooks: { PreToolUse: [entryOf(TERMINAL_GUARD_HOOK)] } })
    const local = JSON.stringify({ hooks: { PreToolUse: [entryOf(EDIT_GUARD_HOOK)] } })
    const r = scrub({ '.claude/settings.json': settings, '.claude/settings.local.json': local }, 'exec 2>&1\nchmod 444 .claude/settings.json')
    try {
      expect(r.out, 'mutation: the write error not caught').toMatch(/ERROR: could not write \S*\.claude\/settings\.json — its RSCT entries are still registered there/)
      expect(readIn(r, '.claude/settings.json')).toBe(settings)
      expect(hasIn(r, '.claude/settings.local.json')).toBe(false)
    } finally {
      chmodSync(join(r.dir, '.claude', 'settings.json'), 0o644)
    }
  }, 60_000)
})

describe('uninstall order and shared reading (#197)', () => {
  it('runs 4.8 after the 4.V.c removals and the 4.7 review, and before Phase 5', () => {
    const text = readFileSync(join(ROOT, 'prompts', '03-uninstall.md'), 'utf8').replace(/\r/g, '')
    const marks = ['\n**4.V.c — ', '\n### 4.7 — Review the changes before the last terminal step', '\n### 4.8 — ', '\n## Phase 5 — Commit']
    const at = marks.map((m) => text.indexOf(m))
    marks.forEach((m, i) => expect(at[i], `${m.trim()} not found`).toBeGreaterThan(0))
    expect([...at].sort((x, y) => x - y), 'mutation: 4.8 before 4.7, or a step out of order').toEqual(at)
  })

  it('reads the settings files in 4.8 with the same read as Phase 1.10', () => {
    const blocks = loadPromptBlocks(ROOT).filter((b) => b.source === '03-uninstall.md')
    const readOf = (anchor: string): string => {
      const code = blocks.find((b) => b.code.includes(anchor))!.code
      const from = code.indexOf('var isObject = ')
      return code.slice(from, code.indexOf('\n};\n', code.indexOf('var read = ', from)))
    }
    const classify = readOf(CLASSIFY)
    expect(classify).toContain('JSON.parse(raw)')
    expect(readOf(LAST), 'mutation: one copy of read changed').toBe(classify)
  })
})

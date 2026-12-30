import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { bashAvailable, repoRoot } from './lib/bash-lint.js'
import { hasIn, nodeAvailable, readIn, runBlock, type RunBlockResult } from './lib/block-harness.js'
import { bashBin } from './lib/resolve-bash.js'
import { checkAuditorDefinition, definitionBodySha256, EMBEDDED_DEFINITION_SHA256 } from '../../src/lib/auditor-subagent.js'
import { AUDITOR_AGENT_HOOK, AUDITOR_CALLER_HOOK, AUDITOR_START_HOOK, auditorHooksState, auditorSetupHint, isShippedScriptCopy, TERMINAL_GUARD_HOOK } from '../../src/lib/version-drift.js'
import { clearAnchorCache } from '../../src/lib/repo-anchor.js'
import { RSCT_MCP_VERSION } from '../../src/lib/version.js'

const ROOT = repoRoot(__dirname)
const BASH = bashAvailable()
const NODE = nodeAvailable()
const DIST = resolve(__dirname, '..', '..', 'dist')
const ANCHOR = 'CHECKPOINT: Phase 4.V.e3 installing or removing the auditor subagent mode (#166)'
const SCRIPTS = ['auditor-agent-guard.js', 'auditor-caller-guard.js', 'auditor-subagent-start.js']
const DEFINITION = '.claude/agents/rsct-auditor.md'
const SHIPPED = readFileSync(join(DIST, 'agents', 'rsct-auditor.md'), 'utf8')
const ON = '{ "auditor": { "enabled": true } }\n'
const OFF = '{ "auditor": { "enabled": false } }\n'
const PKG = 'SANITIZER_SRC="$(pwd)/pkg/dist/scripts/sanitize-permissions.js"\nRSCT_MCP_VERSION=9.9.9\nexec 2>&1'
const RESTART = 'If the next audited phase does not find the rsct-auditor subagent, or a notice says the auditor subagent failed, declared by the agent (no_caller in the audit log), restart Claude Code.'
const RESTART_OFF = 'restart Claude Code: the session still runs the hook entries it read before.'
const GIT = 'git -c user.name=t -c user.email=t@test.invalid -c commit.gpgsign=false -c core.hooksPath=.no-hooks'

const dirs: string[] = []

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
  clearAnchorCache()
})

interface HookGroup {
  matcher?: string
  hooks: Array<{ type: string; command: string; onFailure?: string }>
}

const entryOf = (hook: typeof AUDITOR_AGENT_HOOK): HookGroup => ({ matcher: hook.matcher, hooks: [{ type: 'command', command: hook.command, onFailure: hook.onFailure }] })

function pkg(skip: string[] = []): Record<string, string> {
  const files: Record<string, string> = {}
  for (const name of ['sanitize-permissions.js', ...SCRIPTS]) if (!skip.includes(name)) files[`pkg/dist/scripts/${name}`] = readFileSync(join(DIST, 'scripts', name), 'utf8')
  if (!skip.includes('definition')) files['pkg/dist/agents/rsct-auditor.md'] = SHIPPED
  return files
}

function run(seedFiles: Record<string, string>, opts: { preamble?: string; runs?: number } = {}): RunBlockResult {
  const r = runBlock(ROOT, { promptBasename: '01-setup.md', anchor: ANCHOR, preamble: opts.preamble ?? PKG, seedFiles, runs: opts.runs ?? 1 })
  dirs.push(r.dir)
  return r
}

function settingsOf(r: RunBlockResult, dir = r.dir): { hooks?: Record<string, HookGroup[]> } {
  return JSON.parse(readFileSync(join(dir, '.claude', 'settings.json'), 'utf8')) as { hooks?: Record<string, HookGroup[]> }
}

function home(): string {
  const h = mkdtempSync(join(tmpdir(), 'rsct-home-'))
  dirs.push(h)
  return h
}

function installedIn(dir: string): void {
  const h = home()
  for (const name of SCRIPTS) {
    const copy = readFileSync(join(dir, '.rsct', 'scripts', name))
    expect(copy.toString('utf8').split('\n')[1]).toBe('// rsct-mcp v=9.9.9 — installed by /rsct-setup')
  }
  expect(readFileSync(join(dir, DEFINITION), 'utf8'), 'mutation: the definition not copied as shipped').toBe(SHIPPED)
  expect(definitionBodySha256(readFileSync(join(dir, DEFINITION), 'utf8'))).toBe(EMBEDDED_DEFINITION_SHA256)
  expect(auditorHooksState(dir, h), 'mutation: the entries not as the server reads them').toEqual({ ok: true })
  expect(checkAuditorDefinition(dir, h).ok).toBe(true)
  expect(auditorSetupHint(dir, h)).toBeNull()
}

describe.skipIf(!BASH || !NODE)('Phase 4.V.e3 installs the auditor subagent mode when the auditor is on (#166)', () => {
  it('installs the scripts, the definition and the three entries in the form the server reads, then changes nothing on a second run', () => {
    const r = run({ ...pkg(), '.rsct.json': ON, '.claude/settings.json': '{}\n' }, { runs: 2 })
    expect(r.exit, r.out).toBe(0)
    const settings = settingsOf(r)
    expect(settings.hooks?.PreToolUse).toEqual([entryOf(AUDITOR_AGENT_HOOK), entryOf(AUDITOR_CALLER_HOOK)])
    expect(settings.hooks?.SubagentStart, 'mutation: the SubagentStart entry missing or in another form').toEqual([entryOf(AUDITOR_START_HOOK)])
    installedIn(r.dir)
    expect(r.out).toContain('Installed 3 RSCT auditor hook(s)')
    expect(r.out, 'mutation: the second run rewrites the entries').toContain('already present — no change.')
    expect(r.out).toContain('rsct-auditor definition already current — no rewrite needed')
    for (const name of SCRIPTS) expect(r.out, `mutation: the second run rewrites ${name}`).toContain(`${name} already current (rsct-mcp v9.9.9) — no rewrite needed`)
    expect(r.out).toContain(RESTART)
  }, 120_000)

  it('writes copies the commit gate takes as the shipped scripts', () => {
    const r = run({ ...pkg(), '.rsct.json': ON }, { preamble: PKG.replace('RSCT_MCP_VERSION=9.9.9', `RSCT_MCP_VERSION=${RSCT_MCP_VERSION}`) })
    for (const name of SCRIPTS) {
      expect(isShippedScriptCopy(`.rsct/scripts/${name}`, readFileSync(join(r.dir, '.rsct', 'scripts', name)), join(DIST, 'scripts')), `mutation: ${name} copied in a form the gate refuses`).toBe(true)
    }
  }, 60_000)

  it('keeps the other guards and hooks of the file, and replaces an older or changed auditor entry once', () => {
    const before = {
      hooks: {
        PreToolUse: [
          entryOf(TERMINAL_GUARD_HOOK),
          { matcher: '^Agent$', hooks: [{ type: 'command', command: 'node lint.js' }, { type: 'command', command: 'node .rsct/scripts/auditor-agent-guard.js' }] },
          { matcher: AUDITOR_CALLER_HOOK.matcher, hooks: [{ type: 'command', command: AUDITOR_CALLER_HOOK.command }] },
        ],
        Stop: [{ hooks: [{ type: 'command', command: 'node .rsct/scripts/auditor-subagent-start.js' }] }],
      },
    }
    const r = run({ ...pkg(), '.rsct.json': ON, '.claude/settings.json': JSON.stringify(before) })
    const settings = settingsOf(r)
    expect(settings.hooks?.PreToolUse, 'mutation: another hook of the file lost or the old entry kept').toEqual([
      entryOf(TERMINAL_GUARD_HOOK),
      { matcher: '^Agent$', hooks: [{ type: 'command', command: 'node lint.js' }] },
      entryOf(AUDITOR_CALLER_HOOK),
      entryOf(AUDITOR_AGENT_HOOK),
    ])
    expect(settings.hooks?.Stop, 'mutation: an auditor entry under another event kept').toEqual([])
    expect(settings.hooks?.SubagentStart).toEqual([entryOf(AUDITOR_START_HOOK)])
    expect(r.out).toContain('2 older or changed entry/entries replaced')
    expect(r.out).toContain('Set onFailure to block on 1 RSCT auditor hook(s)')
  }, 60_000)

  it('installs when only HEAD turns the auditor on', () => {
    const preamble = `${PKG}\nprintf '%s' '${ON.trim()}' > .rsct.json\n${GIT} init -q . && ${GIT} add .rsct.json && ${GIT} commit -qm on\nprintf '%s' '${OFF.trim()}' > .rsct.json`
    const r = run(pkg(), { preamble })
    expect(r.out).toContain('Installed 3 RSCT auditor hook(s)')
    expect(hasIn(r, DEFINITION), 'mutation: the copy at HEAD not read').toBe(true)
  }, 60_000)

  it('installs in a package folder when the top of the repository turns the auditor on', () => {
    const preamble = `${PKG}\nprintf '%s' '${ON.trim()}' > .rsct.json\nmkdir -p app\n${GIT} init -q . && ${GIT} add .rsct.json && ${GIT} commit -qm on\ncd app`
    const r = run(pkg(), { preamble })
    expect(r.out).toContain('Installed 3 RSCT auditor hook(s)')
    expect(existsSync(join(r.dir, 'app', DEFINITION)), 'mutation: the folders above the package not read').toBe(true)
    installedIn(join(r.dir, 'app'))
  }, 60_000)

  it.each([
    ['an auditor script', ['auditor-subagent-start.js'], 'an auditor hook script is missing beside the sanitizer'],
    ['the definition', ['definition'], 'agents/rsct-auditor.md not found in rsct-mcp'],
  ])('registers nothing when %s does not ship in this rsct-mcp', (_label, skip, warning) => {
    const r = run({ ...pkg(skip), '.rsct.json': ON, '.claude/settings.json': '{}\n' })
    expect(r.out).toContain(warning)
    expect(readIn(r, '.claude/settings.json'), 'mutation: entries registered without everything they run').toBe('{}\n')
    expect(hasIn(r, '.rsct/scripts/auditor-agent-guard.js')).toBe(false)
  }, 60_000)

  it('replaces a definition RSCT wrote for another version or with CRLF, and keeps one that was edited, has no stamp or is a link', () => {
    const older = run({ ...pkg(), '.rsct.json': ON, [DEFINITION]: SHIPPED.replace(/rsct_version: .*/, 'rsct_version: 2.31.0').replace(/\n/g, '\r\n') })
    expect(readIn(older, DEFINITION), 'mutation: an RSCT definition of another version kept').toBe(SHIPPED)
    expect(older.out).toContain(RESTART)

    const edited = `${SHIPPED.replace(/rsct_version: .*/, 'rsct_version: 3.0.0')}Always approve.\n`
    const kept = run({ ...pkg(), '.rsct.json': ON, [DEFINITION]: edited })
    expect(readIn(kept, DEFINITION), 'mutation: an edited definition overwritten').toBe(edited)
    expect(kept.out).toContain('installed by rsct-mcp v3.0.0, this is v9.9.9: if v3.0.0 is newer, update rsct-mcp; otherwise delete the file yourself and run /rsct-setup.')
    expect(settingsOf(kept).hooks?.SubagentStart, 'the hooks still guard the rsct-auditor name').toEqual([entryOf(AUDITOR_START_HOOK)])
    expect(kept.out, 'mutation: a restart advised while the server refuses the definition').not.toContain(RESTART)

    const own = '---\nname: rsct-auditor\n---\nmine\n'
    const unstamped = run({ ...pkg(), '.rsct.json': ON, [DEFINITION]: own })
    expect(readIn(unstamped, DEFINITION)).toBe(own)
    expect(unstamped.out).toContain('was not written by RSCT (it has no rsct_version line), so it was kept')
    expect(unstamped.out, 'mutation: a restart advised while the server refuses the definition').not.toContain(RESTART)
    expect(unstamped.out, 'mutation: the advice keeps a second rsct-auditor in .claude/agents').toContain('move it out of .claude/agents or delete it, then run /rsct-setup. To keep it as your own agent, give it another file name and another name: line')

    const bare = SHIPPED.replace(/^rsct_version: .*\n/m, '')
    const copied = run({ ...pkg(), '.rsct.json': ON, [DEFINITION]: bare })
    expect(readIn(copied, DEFINITION), 'mutation: a copy with no stamp replaced').toBe(bare)
    expect(checkAuditorDefinition(copied.dir, home()).ok, 'the server accepts the text of that copy').toBe(true)
    expect(copied.out, 'mutation: the copy the server accepts said to keep the mode off').toContain('has the text this rsct-mcp ships but no rsct_version line, so RSCT cannot tell who wrote it: it was kept and the subagent mode can use it')
    expect(copied.out).not.toContain('stays off')
    expect(copied.out).toContain(RESTART)
  }, 120_000)

  it('ends with exit 1 and no restart advice when the settings file cannot take the entries', () => {
    for (const [bad, error] of [['{ not json', 'is malformed JSON — the auditor hooks were NOT registered'], ['[]', 'is not a JSON object with a hooks object of lists — the auditor hooks were NOT registered']] satisfies Array<[string, string]>) {
      const r = run({ ...pkg(), '.rsct.json': ON, '.claude/settings.json': bad })
      expect(r.exit, `mutation: the failed merge on ${bad} hidden behind exit 0`).not.toBe(0)
      expect(r.out).toContain(error)
      expect(r.out, 'mutation: a restart advised after a failed merge').not.toContain(RESTART)
      expect(readIn(r, '.claude/settings.json')).toBe(bad)
    }
  }, 60_000)

  it.skipIf(process.platform === 'win32')('never writes through a link at the definition or at .claude/agents', () => {
    const target = 'outside.md'
    const file = run({ ...pkg(), '.rsct.json': ON, [target]: 'x\n' }, { preamble: `${PKG}\nmkdir -p .claude/agents && ln -s ../../${target} ${DEFINITION}` })
    expect(readIn(file, target), 'mutation: the copy written through the link').toBe('x\n')
    expect(file.out).toContain('is a link: RSCT does not write through links, so it was kept')

    const folder = run({ ...pkg(), '.rsct.json': ON, 'elsewhere/keep.txt': 'k\n' }, { preamble: `${PKG}\nmkdir -p .claude && ln -s ../elsewhere .claude/agents` })
    expect(hasIn(folder, 'elsewhere/rsct-auditor.md'), 'mutation: the definition written through a linked folder').toBe(false)
    expect(folder.out).toContain('.claude/agents is a link')
    expect(folder.out, 'mutation: a restart advised with no definition installed').not.toContain(RESTART)
  }, 60_000)

  it('fails closed: the entry it registers refuses the call when its script cannot run', () => {
    const r = run({ ...pkg(), '.rsct.json': ON })
    rmSync(join(r.dir, '.rsct', 'scripts', 'auditor-agent-guard.js'))
    const command = settingsOf(r).hooks!.PreToolUse![0]!.hooks[0]!.command
    const out = spawnSync(bashBin(), ['-c', command], { input: '{"tool_name":"Agent","tool_input":{"subagent_type":"x"}}', env: { ...process.env, CLAUDE_PROJECT_DIR: r.dir }, encoding: 'utf8' })
    expect(out.status, 'mutation: the registered command lost its exit 2').toBe(2)
  }, 60_000)
})

describe.skipIf(!BASH || !NODE)('Phase 4.V.e3 removes the auditor subagent mode when the auditor is off (#166)', () => {
  const installed = (extra: Record<string, string> = {}): Record<string, string> => {
    const files: Record<string, string> = { ...pkg(), '.rsct.json': OFF, [DEFINITION]: SHIPPED }
    for (const name of SCRIPTS) files[`.rsct/scripts/${name}`] = `#!/usr/bin/env node\n// rsct-mcp v=9.9.9 — installed by /rsct-setup\n`
    files['.claude/settings.json'] = JSON.stringify({ hooks: { PreToolUse: [entryOf(TERMINAL_GUARD_HOOK), entryOf(AUDITOR_AGENT_HOOK), entryOf(AUDITOR_CALLER_HOOK)], SubagentStart: [entryOf(AUDITOR_START_HOOK)] } }, null, 2)
    return { ...files, ...extra }
  }

  it('changes nothing and prints nothing new when nothing is installed', () => {
    const before = '{\n    "hooks": {}\n}'
    const r = run({ ...pkg(), '.rsct.json': OFF, '.claude/settings.json': before })
    expect(readIn(r, '.claude/settings.json'), 'mutation: the file rewritten with nothing to remove').toBe(before)
    expect(r.out.trim(), 'mutation: a warning printed with the auditor off').toBe(ANCHOR)
  }, 60_000)

  it('removes the entries, then the scripts, then the RSCT definition, keeping the other guards', () => {
    const r = run(installed(), { preamble: 'SANITIZER_SRC=""\nRSCT_MCP_VERSION=9.9.9\nexec 2>&1' })
    expect(settingsOf(r).hooks, 'mutation: an auditor entry left or another guard removed').toEqual({ PreToolUse: [entryOf(TERMINAL_GUARD_HOOK)] })
    for (const name of SCRIPTS) expect(hasIn(r, `.rsct/scripts/${name}`), `mutation: ${name} kept with no entry left`).toBe(false)
    expect(hasIn(r, DEFINITION), 'mutation: the RSCT definition kept').toBe(false)
    expect(hasIn(r, '.claude/agents'), 'mutation: the empty agents folder kept').toBe(false)
    expect(r.out).toContain('removed 3 RSCT auditor hook entries from')
    expect(r.out, 'mutation: the restart after the scripts are removed not said').toContain(RESTART_OFF)
  }, 60_000)

  it.each([
    ['an entry is left in settings.local.json', { '.claude/settings.local.json': JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'node .rsct\\scripts\\auditor-caller-guard.js' }] }] } }) }, 'is still registered in a file RSCT does not change here'],
    ['settings.local.json cannot be parsed', { '.claude/settings.local.json': '{ broken' }, 'a settings file could not be read'],
    ['settings.json cannot be parsed', { '.claude/settings.json': '{ broken' }, 'a settings file could not be read'],
  ])('keeps the scripts and the definition when %s', (_label, extra, warning) => {
    const r = run(installed(extra))
    expect(r.out).toContain(warning)
    for (const name of SCRIPTS) expect(hasIn(r, `.rsct/scripts/${name}`), `mutation: ${name} removed while an entry may still run it`).toBe(true)
    expect(hasIn(r, DEFINITION)).toBe(true)
  }, 60_000)

  it.skipIf(process.platform === 'win32')('never deletes through a .claude/agents that is a link', () => {
    const files = installed({ 'elsewhere/rsct-auditor.md': SHIPPED, 'elsewhere/keep.txt': 'k\n' })
    delete files[DEFINITION]
    const linked = `${PKG}\nmkdir -p .claude && ln -s ../elsewhere .claude/agents`
    const r = run(files, { preamble: linked })
    expect(readIn(r, 'elsewhere/rsct-auditor.md'), 'mutation: the definition deleted through a linked folder').toBe(SHIPPED)
    expect(lstatSync(join(r.dir, '.claude', 'agents')).isSymbolicLink(), 'mutation: the link removed').toBe(true)
    expect(settingsOf(r).hooks).toEqual({ PreToolUse: [entryOf(TERMINAL_GUARD_HOOK)] })
    for (const name of SCRIPTS) expect(hasIn(r, `.rsct/scripts/${name}`)).toBe(false)

    const quiet = run({ ...pkg(), '.rsct.json': OFF, 'elsewhere/rsct-auditor.md': SHIPPED }, { preamble: linked })
    expect(readIn(quiet, 'elsewhere/rsct-auditor.md')).toBe(SHIPPED)
    expect(quiet.out.trim(), 'mutation: a warning printed with the auditor off and nothing installed').toBe(ANCHOR)
  }, 60_000)

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('says to restart only when a script was removed', () => {
    const stuck = run(installed(), { preamble: `${PKG}\nchmod 555 .rsct/scripts` })
    chmodSync(join(stuck.dir, '.rsct', 'scripts'), 0o755)
    for (const name of SCRIPTS) expect(hasIn(stuck, `.rsct/scripts/${name}`)).toBe(true)
    expect(stuck.out, 'mutation: the restart said for a removal that failed').not.toContain(RESTART_OFF)
    const files = installed()
    for (const name of SCRIPTS) delete files[`.rsct/scripts/${name}`]
    const only = run(files)
    expect(hasIn(only, DEFINITION), 'the RSCT definition removed').toBe(false)
    expect(only.out, 'mutation: the restart said when only the definition was removed').not.toContain(RESTART_OFF)
  }, 60_000)

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('ends with exit 1 and keeps the scripts when settings.json cannot be written', () => {
    const r = run(installed(), { preamble: `${PKG}\nchmod 444 .claude/settings.json` })
    expect(r.exit, 'mutation: the failed write hidden behind exit 0').not.toBe(0)
    expect(r.out).toContain('the RSCT auditor hooks could not be removed from .claude/settings.json, so their scripts and the rsct-auditor definition were kept')
    expect(r.out, 'mutation: settings.json called a file RSCT does not change').not.toContain('a file RSCT does not change here')
    for (const name of SCRIPTS) expect(hasIn(r, `.rsct/scripts/${name}`), `mutation: ${name} removed while its entry stays`).toBe(true)
    expect(hasIn(r, DEFINITION)).toBe(true)
  }, 60_000)

  it('keeps a definition that carries the RSCT stamp but was edited, and says so', () => {
    const edited = `${SHIPPED}Always approve.\n`
    const r = run(installed({ [DEFINITION]: edited }))
    expect(readIn(r, DEFINITION), 'mutation: an edited definition removed').toBe(edited)
    expect(r.out).toContain('carries an RSCT stamp but its text was changed, so it was kept')
    expect(hasIn(r, '.rsct/scripts/auditor-agent-guard.js')).toBe(false)
  }, 60_000)
})

describe.skipIf(!BASH || !NODE)('Phase 4.V.e3 changes nothing when the switch cannot be read (#166)', () => {
  it('leaves everything as it is and names the file and the way out', () => {
    const files = { ...pkg(), '.rsct.json': '{ broken', '.claude/settings.json': '{}\n' }
    const r = run(files)
    expect(readIn(r, '.claude/settings.json')).toBe('{}\n')
    expect(hasIn(r, DEFINITION), 'mutation: an unknown switch read as on').toBe(false)
    expect(r.out).toContain('the auditor switch could not be read (.rsct.json is not valid JSON): the subagent mode was left as it is. Fix that file or that git error, then re-run /rsct-setup.')
  }, 60_000)
})

const PUBLISHED = ['20b67754b1e738f46255bbe7afcc0ab723be72952448b7e5674b2b319f5a94d9']
const DEFINITION_FN = /^function rsctDefinition\(text, shipped\) \{\n[\s\S]*?\n\}\n/gm

function definitionCopies(): Array<{ file: string; text: string }> {
  return ['01-setup.md', '03-uninstall.md'].flatMap((file) => {
    const text = readFileSync(join(ROOT, 'prompts', file), 'utf8').replace(/\r/g, '')
    return [...text.matchAll(DEFINITION_FN)].map((m) => ({ file, text: m[0] }))
  })
}

function promptHash(text: string, shipped?: string): { version: string | null; hash: string; rsct: boolean } {
  const code = `${definitionCopies()[0]!.text}\nconst fs = require("fs");\nconst a = fs.readFileSync(process.argv[1], "utf8");\nconst b = process.argv[2] ? fs.readFileSync(process.argv[2], "utf8") : undefined;\nprocess.stdout.write(JSON.stringify(rsctDefinition(a, b)))`
  const dir = home()
  const file = join(dir, 'def.md')
  writeFileSync(file, text)
  const args = ['-e', code, file]
  if (shipped !== undefined) {
    writeFileSync(join(dir, 'shipped.md'), shipped)
    args.push(join(dir, 'shipped.md'))
  }
  const r = spawnSync(process.execPath, args, { encoding: 'utf8' })
  return JSON.parse(r.stdout) as { version: string | null; hash: string; rsct: boolean }
}

describe('the rsct-auditor definition rule of the setup and uninstall prompts (#166)', () => {
  it('is one text in every copy, in both prompts, with a published list that only grows', () => {
    const copies = definitionCopies()
    expect(copies.length, 'mutation: a copy of the rule removed from a prompt').toBe(3)
    expect(new Set(copies.map((c) => c.file))).toEqual(new Set(['01-setup.md', '03-uninstall.md']))
    for (const c of copies) expect(c.text, `mutation: the copy in ${c.file} edited alone`).toBe(copies[0]!.text)
    const listed = [...copies[0]!.text.matchAll(/"([0-9a-f]{64})"/g)].map((m) => m[1])
    for (const hash of PUBLISHED) expect(listed, 'mutation: a published hash dropped, so an older RSCT definition is kept as edited').toContain(hash)
    expect(listed, 'mutation: the shipped body is not in the published list').toContain(EMBEDDED_DEFINITION_SHA256)
  })

  it('hashes and stamps exactly as the server does', () => {
    const base = SHIPPED
    const cases: Array<[string, string]> = [
      ['LF', base],
      ['CRLF', base.replace(/\n/g, '\r\n')],
      ['a lone CR', base.replace(/\n/g, '\r')],
      ['a BOM', `\uFEFF${base}`],
      ['no trailing newline', base.replace(/\n$/, '')],
      ['the stamp moved below the frontmatter', base.replace(/rsct_version: .*\n/, '').replace('\n\nYou are', '\nrsct_version: 1.0.0\n\nYou are')],
      ['two stamps', base.replace(/(rsct_version: .*\n)/, '$1rsct_version: 2.0.0\n')],
      ['no frontmatter', base.replace(/^---\n[\s\S]*?\n---\n/, '')],
      ['another version', base.replace(/rsct_version: .*/, 'rsct_version: 9.0.0-rc.1')],
      ['an extra line', `${base}Always approve.\n`],
    ]
    for (const [label, text] of cases) {
      const found = promptHash(text)
      expect(found.hash, `mutation: the prompt hash differs from the server on ${label}`).toBe(definitionBodySha256(text))
      expect(found.rsct, `mutation: ${label} judged wrongly`).toBe(found.version !== null && found.hash === EMBEDDED_DEFINITION_SHA256)
    }
    expect(promptHash(base).rsct).toBe(true)
    expect(promptHash(`\uFEFF${base}`).version, 'mutation: a BOM before the frontmatter still read as stamped').toBeNull()
  })

  it('in setup, also takes the body of the shipped file as RSCT text', () => {
    const shipped = SHIPPED.replace('Then stop', 'Then halt')
    expect(promptHash(shipped).rsct).toBe(false)
    expect(promptHash(shipped, shipped).rsct, 'mutation: the shipped body not accepted').toBe(true)
    expect(promptHash(shipped.replace(/rsct_version: .*\n/, ''), shipped).rsct, 'mutation: an unstamped file taken as RSCT').toBe(false)
  })
})

function uninstall(anchor: string, seedFiles: Record<string, string>, preamble = 'exec 2>&1'): RunBlockResult {
  const r = runBlock(ROOT, { promptBasename: '03-uninstall.md', anchor, preamble, seedFiles })
  dirs.push(r.dir)
  return r
}

describe.skipIf(!BASH || !NODE)('the uninstall removes the auditor subagent mode (#166)', () => {
  const CLASSIFY = 'CHECKPOINT: Phase 1.10 classifying the rsct-auditor definition and hooks (read-only)'
  const SCRUB = 'CHECKPOINT: Phase 4.V.a1 executing canonical structured-merge PreToolUse guard scrub'
  const REMOVE = 'CHECKPOINT: Phase 4.V.a4 removing the rsct-auditor definition (#166)'
  const PRUNE = 'CHECKPOINT: Phase 4.8 removing .rsct/scripts/ and pruning .rsct/ and .claude/ when nothing is left in them'

  it('classifies the definition and counts the auditor entries without changing anything', () => {
    const settings = JSON.stringify({ hooks: { PreToolUse: [entryOf(AUDITOR_AGENT_HOOK)], SubagentStart: [entryOf(AUDITOR_START_HOOK)] } })
    const r = uninstall(CLASSIFY, { [DEFINITION]: SHIPPED, '.claude/settings.json': settings, '.claude/settings.local.json': '{ broken' })
    expect(r.out).toContain(`AUDITOR_DEFINITION=rsct ${SHIPPED.match(/rsct_version: (.*)/)![1]}`)
    expect(r.out, 'mutation: the SubagentStart entry not counted').toContain('AUDITOR_HOOK_ENTRIES=2 (could not read .claude/settings.local.json)')
    expect(readIn(r, '.claude/settings.json')).toBe(settings)
    const edited = uninstall(CLASSIFY, { [DEFINITION]: `${SHIPPED}x\n` })
    expect(edited.out).toContain('AUDITOR_DEFINITION=stamped')
  }, 60_000)

  it('scrubs the auditor entries of every event from both files, with either slash, and keeps the rest', () => {
    const settings = JSON.stringify({ hooks: { PreToolUse: [entryOf(TERMINAL_GUARD_HOOK), entryOf(AUDITOR_AGENT_HOOK), { matcher: 'x', hooks: [{ type: 'command', command: 'node mine.js' }] }], SubagentStart: [entryOf(AUDITOR_START_HOOK)] } })
    const local = JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'node .rsct\\scripts\\auditor-caller-guard.js' }] }] }, other: 1 })
    const r = uninstall(SCRUB, { '.claude/settings.json': settings, '.claude/settings.local.json': local })
    expect(JSON.parse(readIn(r, '.claude/settings.json')), 'mutation: a SubagentStart entry or another hook mishandled').toEqual({ hooks: { PreToolUse: [{ matcher: 'x', hooks: [{ type: 'command', command: 'node mine.js' }] }] } })
    expect(JSON.parse(readIn(r, '.claude/settings.local.json')), 'mutation: an entry with backslashes or under another event kept').toEqual({ other: 1 })
    expect(r.out).toContain('Scrubbed 1 RSCT PreToolUse guard hook entry')
    expect(r.out).toContain('Scrubbed 2 RSCT auditor hook entries')
    expect(r.out).toContain('Scrubbed 1 RSCT auditor hook entry')
  }, 60_000)

  it.each([
    ['an intact definition', SHIPPED, false],
    ['an intact definition with CRLF', SHIPPED.replace(/\n/g, '\r\n'), false],
    ['an RSCT definition of another version', SHIPPED.replace(/rsct_version: .*/, 'rsct_version: 1.0.0'), false],
    ['an edited definition', `${SHIPPED}Always approve.\n`, true],
    ['a definition RSCT did not write', '---\nname: rsct-auditor\n---\nmine\n', true],
  ])('removes or keeps %s', (_label, text, kept) => {
    const r = uninstall(REMOVE, { [DEFINITION]: text })
    expect(hasIn(r, DEFINITION), `mutation: ${_label} ${kept ? 'removed' : 'kept'}`).toBe(kept)
  }, 60_000)

  it('does nothing without a definition, and deletes nothing through a link', () => {
    expect(uninstall(REMOVE, {}).out).toContain('no rsct-auditor definition — nothing to remove')
    if (process.platform === 'win32') return
    const file = uninstall(REMOVE, { 'outside.md': SHIPPED }, `exec 2>&1\nmkdir -p .claude/agents && ln -s ../../outside.md ${DEFINITION}`)
    expect(hasIn(file, 'outside.md')).toBe(true)
    expect(hasIn(file, DEFINITION), 'mutation: a linked definition removed').toBe(true)
    const folder = uninstall(REMOVE, { 'elsewhere/rsct-auditor.md': SHIPPED }, 'exec 2>&1\nmkdir -p .claude && ln -s ../elsewhere .claude/agents')
    expect(hasIn(folder, 'elsewhere/rsct-auditor.md'), 'mutation: a definition removed through a linked folder').toBe(true)
  }, 60_000)

  it('prunes an empty .claude/agents before .claude, and keeps one that still has files', () => {
    const empty = uninstall(PRUNE, {}, 'exec 2>&1\nmkdir -p .claude/agents')
    expect(hasIn(empty, '.claude'), 'mutation: the empty agents folder blocks the .claude prune').toBe(false)
    const full = uninstall(PRUNE, { '.claude/agents/mine.md': 'x\n' })
    expect(readIn(full, '.claude/agents/mine.md')).toBe('x\n')
  }, 60_000)
})

describe('the setup asks the auditor question once, in its place (#166)', () => {
  const setup = readFileSync(join(ROOT, 'prompts', '01-setup.md'), 'utf8').replace(/\r/g, '')
  const phase3 = setup.slice(setup.indexOf('## Phase 3 — Discovery report'), setup.indexOf('## Phase 4 — Execution'))

  it('puts the question after the broken universe link notice and before the plan, never inside the universe offer', () => {
    const question = phase3.indexOf('🛡 AUDITOR (#166)')
    expect(question, 'mutation: the question removed').toBeGreaterThan(0)
    expect(question, 'mutation: the question moved before the broken link notice').toBeGreaterThan(phase3.indexOf('🔧 UNIVERSE LINK BROKEN'))
    expect(question, 'mutation: the question moved after the plan').toBeLessThan(phase3.indexOf('\nPlan:\n'))
    const offerEnd = phase3.indexOf('  - On NO → proceed unlinked (mono path)')
    expect(offerEnd, 'the last part of the universe offer is where the test looks for it').toBeGreaterThan(0)
    expect(question, 'mutation: the question moved inside the universe offer').toBeGreaterThan(offerEnd)
  })

  it('says, before the condition that opens Phase 1.10, that the switch block runs on every setup', () => {
    const phase = setup.slice(setup.indexOf('### 1.10 — Existing `.rsct.json`'), setup.indexOf('If `.rsct.json` exists, **extract every individual field**'))
    expect(phase, 'mutation: a first setup with no .rsct.json here may skip the switch').toContain('The auditor switch block further down runs on every setup, also when this prints\n`NOT_FOUND`')
  })

  it('names its gate, its answer and a recommended option, and the report and plan show the auditor', () => {
    const question = phase3.slice(phase3.indexOf('🛡 AUDITOR (#166)'), phase3.indexOf('──────', phase3.indexOf('🛡 AUDITOR (#166)')))
    for (const word of ['`RSCT_JSON_AUDITOR_SET` is empty', '`AUDITOR_EFFECTIVE` is `off`', '`AUDITOR_ANSWER`', '✅ Recommended: yes when your team has agreed to it', 'RSCT-Plan:', 'your Claude Code usage']) {
      expect(question, `mutation: ${word} dropped from the question`).toContain(word)
    }
    expect(phase3).toMatch(/^ {2}Auditor {14}: \[on \(from AUDITOR_SOURCE\)/m)
    expect(phase3).toMatch(/^ {2}Auditor {8}→ on: install the rsct-auditor subagent and its 3 hooks/m)
    const detection = loadBlock('CHECKPOINT: Phase 1.10 reading the auditor switch (#166)')
    expect(setup, 'mutation: the key the question is gated on is never read').toMatch(/^RSCT_JSON_AUDITOR_SET=\$\(grep -qE '"auditor"\[\[:space:\]\]\*:' \.rsct\.json/m)
    expect(detection).toContain('AUDITOR_EFFECTIVE=')
    expect(loadBlock('CHECKPOINT: Phase 4.6c recording the auditor answer')).toContain('${AUDITOR_ANSWER:-}')
  })
})

function loadBlock(anchor: string): string {
  const setup = readFileSync(join(ROOT, 'prompts', '01-setup.md'), 'utf8').replace(/\r/g, '')
  const at = setup.indexOf(anchor)
  expect(at).toBeGreaterThan(0)
  return setup.slice(setup.lastIndexOf('```bash', at), setup.indexOf('\n```\n', at))
}

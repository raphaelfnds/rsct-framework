import { afterEach, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'

const DIST_SCRIPTS = process.env.RSCT_TEST_HOOK_DIST ?? resolve(__dirname, '..', '..', 'dist', 'scripts')
const TSUP_CONFIG = resolve(__dirname, '..', '..', 'tsup.config.ts')
const GUARD = 'edit-scope-guard.js'
const SANITIZER = 'sanitize-permissions.js'
const TERMINAL = 'terminal-guard.js'
const GOVERNANCE = 'governance-guard.js'
const LAUNCHED = [GUARD, SANITIZER, TERMINAL, GOVERNANCE]
const POISON_PILL = 'Bash(git commit:*)'

const created: string[] = []
const links: string[] = []

afterEach(() => {
  for (const link of links.splice(0)) rmSync(link, { force: true })
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function installedCopy(name: string): string {
  const source = join(DIST_SCRIPTS, name)
  if (!existsSync(source)) {
    throw new Error(`${source} not found — run \`npm run build\` before this test`)
  }
  const body = readFileSync(source, 'utf8').split('\n').slice(1).join('\n')
  return `#!/usr/bin/env node\n// rsct-mcp v=0.0.0 — installed by /rsct-setup\n${body}`
}

function newProject(state: Record<string, unknown> | null): string {
  const dir = mkdtempSync(join(tmpdir(), 'rsct-hooks-'))
  created.push(dir)
  writeFileSync(join(dir, '.rsct.json'), '{ "rsct_version": "1.0.0", "app": { "name": "hooks-probe", "org": "probe" } }\n')
  mkdirSync(join(dir, '.rsct', 'scripts'), { recursive: true })
  writeFileSync(join(dir, '.rsct', 'scripts', 'package.json'), '{ "type": "module" }\n')
  for (const name of LAUNCHED) writeFileSync(join(dir, '.rsct', 'scripts', name), installedCopy(name))
  if (state !== null) writeFileSync(join(dir, '.rsct', 'phase-state.json'), JSON.stringify(state))
  mkdirSync(join(dir, 'src'), { recursive: true })
  return dir
}

function linkTo(target: string): string {
  const link = join(tmpdir(), `rsct-hooks-link-${process.pid}-${Date.now()}-${links.length}`)
  symlinkSync(target, link, 'junction')
  links.push(link)
  return link
}

function hookEnv(root: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (key.toUpperCase() !== 'CLAUDE_PROJECT_DIR') env[key] = value
  }
  env.CLAUDE_PROJECT_DIR = root
  return env
}

function launch(name: string, root: string, input: string, home?: string): { status: number | null; stderr: string } {
  const env = hookEnv(root)
  if (home !== undefined) {
    env.HOME = home
    env.USERPROFILE = home
  }
  const r = spawnSync('node', [join(root, '.rsct', 'scripts', name)], {
    input,
    cwd: root,
    env,
    encoding: 'utf8',
    timeout: 20_000,
  })
  return { status: r.status, stderr: r.stderr ?? '' }
}

function payloadFor(root: string, filePath: string): string {
  return JSON.stringify({
    hook_event_name: 'PreToolUse',
    tool_name: 'Write',
    tool_input: { file_path: filePath },
    cwd: root,
  })
}

function writePayload(root: string, relative: string): string {
  return payloadFor(root, join(root, relative))
}

function guard(root: string, relative: string): { status: number | null; stderr: string } {
  return launch(GUARD, root, writePayload(root, relative))
}

function settingsWith(root: string, allow: string[]): string {
  const path = join(root, '.claude', 'settings.json')
  mkdirSync(join(root, '.claude'), { recursive: true })
  writeFileSync(path, JSON.stringify({ permissions: { allow } }, null, 2))
  return path
}

function baselineLines(root: string): number {
  const log = join(root, '.rsct', 'audit.log')
  if (!existsSync(log)) return 0
  return readFileSync(log, 'utf8').split('\n').filter((line) => line.includes('"settings.baseline"')).length
}

const CODE_PHASE = { phase: 'code', spec_slug: 'demo', scope_globs: ['src/**'] }
const STALE = { spec_slug: 'demo', context_stale: { since: '2026-01-01T00:00:00.000Z', reason: 'plan_closed' } }

describe('compiled hooks — every script entry is launched here', () => {
  it('covers each src/scripts entry of the build', () => {
    const entries = [...readFileSync(TSUP_CONFIG, 'utf8').matchAll(/'src\/scripts\/([a-z0-9-]+)\.ts'/g)].map((m) => `${m[1]}.js`)
    expect(entries.sort()).toEqual([...LAUNCHED].sort())
  })
})

describe('compiled edit-scope guard, launched as the installed hook', () => {
  it('blocks a file outside the declared list and allows one inside it', () => {
    const root = newProject(CODE_PHASE)
    const outside = guard(root, 'README.md')
    expect(outside.status).toBe(2)
    expect(outside.stderr).toContain('[rsct] Edit blocked (out_of_scope)')
    const inside = guard(root, join('src', 'app.ts'))
    expect(inside.status).toBe(0)
    expect(inside.stderr).toBe('')
  })

  it('blocks every edit while the context is stale and allows the same file once it is not', () => {
    const stale = newProject(STALE)
    const refused = guard(stale, join('src', 'app.ts'))
    expect(refused.status).toBe(2)
    expect(refused.stderr).toContain('[rsct] Edit blocked (stale_context)')
    const fresh = newProject(CODE_PHASE)
    expect(guard(fresh, join('src', 'app.ts')).status).toBe(0)
  })

  it('allows everything in a project the framework does not manage, and blocks the same file once it does', () => {
    const managed = newProject(CODE_PHASE)
    expect(guard(managed, 'README.md').status).toBe(2)
    const unmanaged = newProject(CODE_PHASE)
    rmSync(join(unmanaged, '.rsct.json'))
    expect(guard(unmanaged, 'README.md').status).toBe(0)
  })

  it('allows a plan-tracking file the list does not name and blocks its neighbour', () => {
    const root = newProject(CODE_PHASE)
    const tracking = guard(root, 'progress_demo.md')
    expect(tracking.status).toBe(0)
    expect(tracking.stderr).toBe('')
    expect(guard(root, 'notes_demo.md').status).toBe(2)
  })

  it('allows a file outside the project and blocks an unlisted one inside it', () => {
    const root = newProject(CODE_PHASE)
    const elsewhere = newProject(null)
    const outside = launch(GUARD, root, JSON.stringify({
      hook_event_name: 'PreToolUse',
      tool_name: 'Write',
      tool_input: { file_path: join(elsewhere, 'note.md') },
      cwd: root,
    }))
    expect(outside.status).toBe(0)
    expect(guard(root, 'README.md').status).toBe(2)
  })

  it('blocks a path that climbs out of the list with ".."', () => {
    const root = newProject(CODE_PHASE)
    const climbing = [root, 'src', '..', 'README.md'].join(sep)
    const staying = [root, 'docs', '..', 'src', 'app.ts'].join(sep)
    expect(climbing).toContain(`${sep}..${sep}`)
    expect(launch(GUARD, root, payloadFor(root, climbing)).status).toBe(2)
    expect(launch(GUARD, root, payloadFor(root, staying)).status).toBe(0)
  })

  it('does not let a folder above the project satisfy the list', () => {
    const parent = mkdtempSync(join(tmpdir(), 'rsct-hooks-above-'))
    created.push(parent)
    const root = join(parent, 'build', 'project')
    mkdirSync(join(root, '.rsct', 'scripts'), { recursive: true })
    writeFileSync(join(root, '.rsct.json'), '{ "rsct_version": "1.0.0", "app": { "name": "hooks-probe", "org": "probe" } }\n')
    writeFileSync(join(root, '.rsct', 'scripts', 'package.json'), '{ "type": "module" }\n')
    writeFileSync(join(root, '.rsct', 'scripts', GUARD), installedCopy(GUARD))
    writeFileSync(join(root, '.rsct', 'phase-state.json'), JSON.stringify({ ...CODE_PHASE, scope_globs: ['**/build/**'] }))
    expect(guard(root, 'README.md').status).toBe(2)
    expect(guard(root, join('build', 'out.js')).status).toBe(0)
    expect(guard(root, join('packages', 'build', 'out.js')).status).toBe(0)
  })

  it('does not run the sanitizer', () => {
    const root = newProject(CODE_PHASE)
    const settings = settingsWith(root, [POISON_PILL, 'Read(*)'])
    const before = readFileSync(settings, 'utf8')
    expect(guard(root, 'README.md').status).toBe(2)
    expect(guard(root, join('src', 'app.ts')).status).toBe(0)
    expect(readFileSync(settings, 'utf8')).toBe(before)
    expect(baselineLines(root)).toBe(0)
  })

  it('blocks and allows the same way when the project is reached through a link', () => {
    const root = newProject(CODE_PHASE)
    const link = linkTo(root)
    expect(realpathSync.native(link)).not.toBe(resolve(link))
    const outside = guard(link, 'README.md')
    expect(outside.status).toBe(2)
    expect(outside.stderr).toContain('[rsct] Edit blocked (out_of_scope)')
    expect(guard(link, join('src', 'app.ts')).status).toBe(0)
  })

  it('records a rejected config once for several edits and warns on each one (#93)', () => {
    const root = newProject(CODE_PHASE)
    writeFileSync(join(root, '.rsct.json'), '{ not valid json')
    for (const file of ['README.md', 'README.md', join('src', 'app.ts')]) {
      expect(guard(root, file).stderr).toContain('.rsct.json rejected')
    }
    const recorded = readFileSync(join(root, '.rsct', 'audit.log'), 'utf8')
      .split('\n')
      .filter((line) => line.includes('"rsct_json.malformed"'))
    expect(recorded).toHaveLength(1)
  })
})

describe('compiled sanitizer, launched as the installed hook', () => {
  it('strips a standing git grant, keeps the others and records one baseline', () => {
    const root = newProject(null)
    const settings = settingsWith(root, [POISON_PILL, 'Read(*)'])
    const r = launch(SANITIZER, root, '')
    expect(r.status).toBe(0)
    expect(r.stderr).toContain('[rsct-sanitize] stripped 1 poison-pill entry')
    const allow = (JSON.parse(readFileSync(settings, 'utf8')) as { permissions: { allow: string[] } }).permissions.allow
    expect(allow).toEqual(['Read(*)'])
    expect(baselineLines(root)).toBe(1)
  })

  it('strips the grant when the project is reached through a link', () => {
    const root = newProject(null)
    const settings = settingsWith(root, [POISON_PILL, 'Read(*)'])
    const link = linkTo(root)
    expect(realpathSync.native(link)).not.toBe(resolve(link))
    const r = launch(SANITIZER, link, '')
    expect(r.status).toBe(0)
    expect(readFileSync(settings, 'utf8')).not.toContain(POISON_PILL)
  })
})

function shellCall(root: string, tool: string, input: Record<string, unknown>): string {
  return JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input, cwd: root })
}

describe('compiled terminal guard, launched as the installed hook', () => {
  it('refuses a git commit from the Bash, PowerShell and Monitor tools and names the RSCT tool', () => {
    const root = newProject(null)
    for (const tool of ['Bash', 'PowerShell', 'Monitor']) {
      const r = launch(TERMINAL, root, shellCall(root, tool, { command: 'git commit -m probe' }))
      expect(r.status).toBe(2)
      expect(r.stderr).toContain('[rsct] Terminal command blocked')
      expect(r.stderr).toContain('rsct_request_commit')
    }
  })

  it('allows an ordinary command, and any tool that is not a terminal', () => {
    const root = newProject(null)
    expect(launch(TERMINAL, root, shellCall(root, 'Bash', { command: 'git status && ls' })).status).toBe(0)
    expect(launch(TERMINAL, root, shellCall(root, 'Read', { file_path: join(root, 'x') })).status).toBe(0)
  })

  it('enforces in a project whose .rsct.json is missing or rejected', () => {
    const root = newProject(null)
    rmSync(join(root, '.rsct.json'))
    expect(launch(TERMINAL, root, shellCall(root, 'Bash', { command: 'git push' })).status).toBe(2)
    writeFileSync(join(root, '.rsct.json'), '{ not json')
    expect(launch(TERMINAL, root, shellCall(root, 'Bash', { command: 'git push' })).status).toBe(2)
  })

  it('refuses when it cannot read the call', () => {
    const root = newProject(null)
    expect(launch(TERMINAL, root, '').status).toBe(2)
    expect(launch(TERMINAL, root, '{ not json').status).toBe(2)
    expect(launch(TERMINAL, root, shellCall(root, 'Bash', {})).status).toBe(2)
  })

  it('does not write anything into the project', () => {
    const root = newProject(null)
    launch(TERMINAL, root, shellCall(root, 'Bash', { command: 'git commit -m x' }))
    expect(existsSync(join(root, '.rsct', 'audit.log'))).toBe(false)
  })

  it('asks git what an alias means, in the project and in the folder -C names', () => {
    const root = newProject(null)
    const other = mkdtempSync(join(tmpdir(), 'rsct-hooks-other-'))
    created.push(other)
    for (const dir of [root, other]) expect(spawnSync('git', ['init', '-q', dir]).status).toBe(0)
    expect(spawnSync('git', ['-C', root, 'config', 'alias.rsctprobeci', 'commit']).status).toBe(0)
    expect(spawnSync('git', ['-C', other, 'config', 'alias.rsctprobepp', '!git push']).status).toBe(0)
    expect(launch(TERMINAL, root, shellCall(root, 'Bash', { command: 'git rsctprobeci -m x' })).status).toBe(2)
    expect(launch(TERMINAL, root, shellCall(root, 'Bash', { command: `git -C "${other.replace(/\\/g, '/')}" rsctprobepp` })).status).toBe(2)
    expect(launch(TERMINAL, root, shellCall(root, 'Bash', { command: 'git rsctprobepp' })).status).toBe(0)
    expect(launch(TERMINAL, root, shellCall(root, 'Bash', { command: 'git lfs version' })).status).toBe(0)
  })
})

const NOTION_ROOT = 'c0ffee00c0ffee00c0ffee00c0ffee01'
const NOTION_CHILD = 'c0ffee00c0ffee00c0ffee00c0ffee02'
const NOTION_OTHER = '11111111111111111111111111111111'

function sandboxHome(): string {
  const home = mkdtempSync(join(tmpdir(), 'rsct-hooks-home-'))
  created.push(home)
  return home
}

function savedList(home: string, ids: string[]): string {
  const dir = join(home, '.rsct', 'keys', 'notion')
  mkdirSync(dir, { recursive: true })
  const entries = Object.fromEntries([NOTION_ROOT, ...ids].map((id) => [id, { kind: 'page', missed: 0 }]))
  const path = join(dir, `${NOTION_ROOT}.ids.json`)
  writeFileSync(path, `${JSON.stringify({ format: 1, root: NOTION_ROOT, ids: entries, last_complete_walk: null, digest: null, updated_at: '2026-12-18T00:00:00.000Z' })}\n`)
  return path
}

function notionCall(root: string, tool: string, input: Record<string, unknown>, source: string | null = 'claudeai'): string {
  return JSON.stringify({
    hook_event_name: 'PreToolUse',
    tool_name: `mcp__claude_ai_Notion__${tool}`,
    tool_input: input,
    cwd: root,
    ...(source !== null ? { mcp_server: { name: 'claude.ai Notion', source } } : {}),
  })
}

describe('compiled governance guard, launched as the installed hook', () => {
  it('passes a connector read and a Notion write when nothing is protected', () => {
    const root = newProject(null)
    const home = sandboxHome()
    expect(launch(GOVERNANCE, root, notionCall(root, 'notion-fetch', { id: NOTION_CHILD }), home).status).toBe(0)
    expect(launch(GOVERNANCE, root, notionCall(root, 'notion-update-page', { page_id: NOTION_CHILD, command: 'update_content' }), home).status).toBe(0)
  })

  it('refuses a write on a listed page, also by its link, and passes a read of it', () => {
    const root = newProject(null)
    const home = sandboxHome()
    savedList(home, [NOTION_CHILD])
    const link = `https://app.notion.com/p/Naming-rules-${NOTION_CHILD}`
    const write = launch(GOVERNANCE, root, notionCall(root, 'notion-update-page', { page_id: link, command: 'update_content' }), home)
    expect(write.status).toBe(2)
    expect(write.stderr).toContain('[rsct] Notion write blocked')
    expect(write.stderr).toContain(NOTION_ROOT)
    expect(launch(GOVERNANCE, root, notionCall(root, 'notion-fetch', { id: link }), home).status).toBe(0)
    expect(launch(GOVERNANCE, root, notionCall(root, 'notion-update-page', { page_id: NOTION_OTHER, command: 'update_content' }), home).status).toBe(0)
  })

  it('counts a connector tool without the claude.ai source as a write', () => {
    const root = newProject(null)
    const home = sandboxHome()
    savedList(home, [NOTION_CHILD])
    const r = launch(GOVERNANCE, root, notionCall(root, 'notion-fetch', { id: NOTION_CHILD }, null), home)
    expect(r.status).toBe(2)
    expect(r.stderr).toContain('update Claude Code')
  })

  it('refuses every targeted write when .rsct.json names a root and no key is saved, without reaching Notion', () => {
    const root = newProject(null)
    const home = sandboxHome()
    writeFileSync(join(root, '.rsct.json'), `{ "rsct_version": "1.0.0", "app": { "name": "hooks-probe", "org": "probe" }, "universe": { "name": "probe", "notion_roots": ["${NOTION_ROOT}"] } }\n`)
    const r = launch(GOVERNANCE, root, notionCall(root, 'notion-update-page', { page_id: NOTION_OTHER, command: 'update_content' }), home)
    expect(r.status).toBe(2)
    expect(r.stderr).toContain('rsct-mcp notion-key')
    expect(launch(GOVERNANCE, root, notionCall(root, 'notion-create-pages', { pages: [{ content: 'draft' }] }), home).status).toBe(0)
  })

  it('refuses when it cannot read the call', () => {
    const root = newProject(null)
    const home = sandboxHome()
    expect(launch(GOVERNANCE, root, '', home).status).toBe(2)
    expect(launch(GOVERNANCE, root, '{ not json', home).status).toBe(2)
  })

  it('writes nothing into the project or the home, and leaves an unreadable list where it is', () => {
    const root = newProject(null)
    const home = sandboxHome()
    const list = savedList(home, [NOTION_CHILD])
    writeFileSync(list, '{ broken')
    const files = (dir: string): string[] => readdirSync(dir, { recursive: true, encoding: 'utf8' }).sort()
    const before = [files(root), files(home)]
    const r = launch(GOVERNANCE, root, notionCall(root, 'notion-update-page', { page_id: NOTION_OTHER, command: 'update_content' }), home)
    expect(r.status).toBe(2)
    expect([files(root), files(home)], 'mutation: the guard writes a log, a marker or a moved list').toEqual(before)
    expect(readFileSync(list, 'utf8')).toBe('{ broken')
  })
})

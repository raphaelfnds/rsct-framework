import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { decideGovernance, type GovernanceGuardDecision, type GovernanceGuardDeps } from '../../src/lib/governance-guard-hook.js'
import type { GovernanceGit } from '../../src/lib/governance-source.js'
import type { RawRequest } from '../../src/lib/notion-api.js'
import { notionIdsPath, notionKeyDir, notionKeyPath, updateStoredIds, writeNotionKey } from '../../src/lib/notion-store.js'
import { KEY, fakeClock, fakeNotion, hyphenated, notionError, type Route } from './notion-fixture.js'

const GOV = 'c0ffee00c0ffee00c0ffee00c0ffee01'
const LISTED = 'c0ffee00c0ffee00c0ffee00c0ffee02'
const UNKNOWN = 'c0ffee00c0ffee00c0ffee00c0ffee03'
const HOLDER = 'c0ffee00c0ffee00c0ffee00c0ffee05'
const ANCHOR = 'c0ffee00c0ffee00c0ffee00c0ffee06'
const HOLDER_SOURCE = 'c0ffee00c0ffee00c0ffee00c0ffee07'
const MACHINE = 'deadbeefdeadbeefdeadbeefdeadbeef'
const MACHINE_LISTED = 'deadbeefdeadbeefdeadbeefdeadbee2'
const KEY2 = `ntn_${'Zz9'.repeat(16)}`
const NOTION_GOVERNANCE = { source: 'notion', notion_url: `https://app.notion.com/p/Governance-${GOV}` }
const SEEN = { status: 200, json: { object: 'block', id: hyphenated(UNKNOWN), type: 'child_page' } }
const NO_OTHER_ROUTE = 'do not reach it another way'
const made: string[] = []

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

function tmp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  made.push(dir)
  return dir
}

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] })
}

function repo(prefix: string, file: string, text: string): string {
  const dir = tmp(prefix)
  git(dir, 'init', '-q', '-b', 'main')
  writeFileSync(join(dir, file), text)
  git(dir, 'add', '-A')
  git(dir, 'commit', '-q', '-m', 'init')
  return dir
}

function universe(governance: unknown = NOTION_GOVERNANCE): string {
  return repo('rsct-gg-u-', '.universe.json', JSON.stringify({ name: 'acme', registered_apps: ['api'], ...(governance !== null ? { governance } : {}) }))
}

function project(universeDir: string | null, extra: Record<string, unknown> = {}): string {
  const block = universeDir !== null || Object.keys(extra).length > 0 ? { universe: { name: 'acme', ...(universeDir !== null ? { local: universeDir } : {}), ...extra } } : {}
  return repo('rsct-gg-p-', '.rsct.json', JSON.stringify({ rsct_version: '1.0.0', app: { name: 'api', org: 'acme' }, ...block }))
}

function saved(home: string, root: string, opts: { ids?: string[]; key?: string | null; parents?: string[] } = {}): void {
  const seen = [root, ...(opts.ids ?? [])].map((id) => ({ id, kind: 'page' as const }))
  expect(updateStoredIds(root, { seen, complete: true, rootParents: opts.parents ?? [] }, home).ok).toBe(true)
  if (opts.key !== null) writeNotionKey(root, opts.key ?? KEY, home)
}

function call(projectDir: string, tool: string, input: Record<string, unknown>, source: string | null = 'claudeai'): string {
  return JSON.stringify({
    hook_event_name: 'PreToolUse',
    tool_name: tool.startsWith('mcp__') ? tool : `mcp__claude_ai_Notion__${tool}`,
    tool_input: input,
    cwd: projectDir,
    ...(source !== null ? { mcp_server: { name: 'claude.ai Notion', source } } : {}),
  })
}

interface World {
  project: string
  home: string
  calls: RawRequest[]
  decide: (raw: string, deps?: GovernanceGuardDeps) => Promise<GovernanceGuardDecision>
}

function world(projectDir: string, routes: Record<string, Route> = {}): World {
  const home = tmp('rsct-gg-home-')
  const net = fakeNotion(routes)
  const clock = fakeClock()
  return {
    project: projectDir,
    home,
    calls: net.calls,
    decide: (raw, deps = {}) => decideGovernance(raw, {}, projectDir, { home, transport: net.transport, now: clock.now, sleep: clock.sleep, ...deps }),
  }
}

const update = (id: string): Record<string, unknown> => ({ page_id: id, command: 'update_content', new_str: 'x' })
const asked = (w: World): string[] => w.calls.map((c) => c.path)
const gitThatFails: GovernanceGit = () => ({ ok: false, stdout: Buffer.alloc(0), stderr: 'fatal: bad object HEAD', exitCode: 128, missingGit: false })

describe('decideGovernance: what passes before anything is read', () => {
  it('a connector read or personal tool passes without git, the key folder or Notion', async () => {
    const w = world(project(universe()))
    saved(w.home, GOV, { ids: [LISTED] })
    const deps = { governanceGit: (() => { throw new Error('mutation: git read before the tool was classified') }) as GovernanceGit }
    expect(await w.decide(call(w.project, 'notion-fetch', { id: LISTED }), deps)).toEqual({ exitCode: 0, message: null })
    expect(await w.decide(call(w.project, 'notion-update-sidebar-tabs', { tabs: [LISTED] }), deps)).toEqual({ exitCode: 0, message: null })
    expect(w.calls).toEqual([])
  })

  it('a write passes when no universe says Notion and this machine keeps no root', async () => {
    const w = world(project(universe(null)))
    expect(await w.decide(call(w.project, 'notion-update-page', update(UNKNOWN)))).toEqual({ exitCode: 0, message: null })
    expect(w.calls).toEqual([])
  })
})

describe('decideGovernance: a project whose universe keeps the governance in Notion', () => {
  it('the root and every listed id are refused without asking Notion, and the message forbids another route', async () => {
    const w = world(project(universe()))
    saved(w.home, GOV, { ids: [LISTED] })
    const root = await w.decide(call(w.project, 'notion-update-page', update(GOV)))
    expect(root.exitCode).toBe(2)
    expect(root.message).toContain(`mcp__claude_ai_Notion__notion-update-page would change the org's governance in Notion (${GOV} is under the governance root ${GOV})`)
    expect(root.message).toContain(NO_OTHER_ROUTE)
    expect((await w.decide(call(w.project, 'notion-delete-pages', { page_ids: [hyphenated(LISTED)] }))).exitCode).toBe(2)
    expect(w.calls).toEqual([])
  })

  it.each([
    ['/blocks 200', { [`GET /blocks/${UNKNOWN}`]: SEEN }, 2, 'the governance key can see'],
    ['/blocks 404, then /data_sources 404', {}, 0, null],
    ['/blocks 404, then /data_sources 400 validation_error', { [`GET /data_sources/${UNKNOWN}`]: notionError(400, 'validation_error') }, 0, null],
    ['/blocks 404, then /data_sources 400 with another code', { [`GET /data_sources/${UNKNOWN}`]: notionError(400, 'invalid_request') }, 2, 'did not answer in time'],
    ['/blocks 404, then /data_sources 200', { [`GET /data_sources/${UNKNOWN}`]: { status: 200, json: { object: 'data_source' } } }, 2, 'the governance key can see'],
    ['/blocks 404, then /data_sources 403', { [`GET /data_sources/${UNKNOWN}`]: notionError(403, 'restricted_resource') }, 2, 'did not answer in time'],
    ['/blocks 400, then /databases 200', { [`GET /blocks/${UNKNOWN}`]: notionError(400, 'validation_error'), [`GET /databases/${UNKNOWN}`]: { status: 200, json: { object: 'database' } } }, 2, 'the governance key can see'],
    ['/blocks 400, then /databases 404', { [`GET /blocks/${UNKNOWN}`]: notionError(400, 'validation_error') }, 2, 'did not answer in time'],
    ['/blocks 401', { [`GET /blocks/${UNKNOWN}`]: notionError(401, 'unauthorized') }, 2, 'did not answer in time'],
    ['/blocks 403', { [`GET /blocks/${UNKNOWN}`]: notionError(403, 'restricted_resource') }, 2, 'did not answer in time'],
    ['/blocks 429 every time', { [`GET /blocks/${UNKNOWN}`]: notionError(429, 'rate_limited') }, 2, 'did not answer in time'],
    ['/blocks 500', { [`GET /blocks/${UNKNOWN}`]: notionError(500, 'internal_server_error') }, 2, 'did not answer in time'],
  ] as const)('an id outside the list: %s', async (_label, routes, code, said) => {
    const w = world(project(universe()), routes as Record<string, Route>)
    saved(w.home, GOV, { ids: [LISTED] })
    const d = await w.decide(call(w.project, 'notion-update-page', update(UNKNOWN)))
    expect(d.exitCode).toBe(code)
    if (said !== null) expect(d.message).toContain(said)
    else expect(asked(w), 'mutation: the order of the lookup').toEqual([`/v1/blocks/${UNKNOWN}`, `/v1/data_sources/${UNKNOWN}`])
  })

  it('a page written first as a data source link is still asked of /blocks', async () => {
    const w = world(project(universe()), { [`GET /blocks/${UNKNOWN}`]: SEEN })
    saved(w.home, GOV)
    const link = `collection://${hyphenated(UNKNOWN)}`
    for (const input of [{ page_or_database_ids: [link, UNKNOWN], new_parent: { type: 'workspace' } }, { page_or_database_ids: [link], new_parent: { type: 'workspace' } }]) {
      const d = await w.decide(call(w.project, 'notion-move-pages', input))
      expect(d.exitCode, 'mutation: a data source link sends the id to /data_sources alone').toBe(2)
    }
    expect(asked(w)).toEqual([`/v1/blocks/${UNKNOWN}`, `/v1/blocks/${UNKNOWN}`])
  })

  it('a page at the top of a teamspace, in the form the connector takes, passes without asking Notion', async () => {
    const pages = [{ properties: { title: 'Note' }, content: 'text' }]
    const w = world(project(universe()))
    saved(w.home, GOV)
    expect((await w.decide(call(w.project, 'notion-create-pages', { parent: { teamspace_id: UNKNOWN }, pages }))).exitCode).toBe(0)
    const named = await w.decide(call(w.project, 'notion-create-pages', { parent: { teamspace_id: UNKNOWN }, pages: [{ content: `<page url="https://app.notion.com/p/${GOV}">R</page>` }] }))
    expect(named.exitCode, 'mutation: a teamspace page passes whatever it names').toBe(2)
    expect(w.calls).toEqual([])
  })

  it('looks up 12 ids, the same id once; refuses 13 without asking', async () => {
    const ids = Array.from({ length: 13 }, (_, i) => `c0ffee00c0ffee00c0ffee00c0ff${(0x1000 + i).toString(16)}`)
    const twelve = world(project(universe()))
    saved(twelve.home, GOV)
    expect((await twelve.decide(call(twelve.project, 'notion-delete-pages', { page_ids: [...ids.slice(0, 12), ids[0]] }))).exitCode).toBe(0)
    expect(twelve.calls).toHaveLength(24)
    const thirteen = world(project(universe()))
    saved(thirteen.home, GOV)
    const d = await thirteen.decide(call(thirteen.project, 'notion-delete-pages', { page_ids: ids }))
    expect(d.exitCode).toBe(2)
    expect(d.message).toContain('it names 13 pages, more than the 12 RSCT checks in one call; split it')
    expect(thirteen.calls).toEqual([])
  })

  it('one id Notion does not answer for refuses the call, whatever it says of the others', async () => {
    const w = world(project(universe()), { [`GET /blocks/${ANCHOR}`]: notionError(403, 'restricted_resource') })
    saved(w.home, GOV)
    const d = await w.decide(call(w.project, 'notion-delete-pages', { page_ids: [UNKNOWN, ANCHOR] }))
    expect(d.exitCode, 'mutation: refused only when no id was answered').toBe(2)
    expect(d.message).toContain('Notion did not answer in time')
  })

  it('each root asks with its own key, and a page either key sees is governance', async () => {
    const seenBySecond: Route = (req) => (req.headers.Authorization === `Bearer ${KEY2}` ? SEEN : notionError(404, 'object_not_found'))
    const w = world(project(universe(), { notion_roots: [ANCHOR] }), { [`GET /blocks/${UNKNOWN}`]: seenBySecond })
    saved(w.home, GOV)
    saved(w.home, ANCHOR, { key: KEY2 })
    const d = await w.decide(call(w.project, 'notion-update-page', update(UNKNOWN)))
    expect(d.exitCode, 'mutation: only the first key asked').toBe(2)
    expect(d.message).toContain('the governance key can see')
  })

  it('a lookup that runs past its deadline is refused', async () => {
    let t = 0
    const slow = async () => {
      t += 6_000
      return { status: 404, headers: {}, body: Buffer.from(JSON.stringify({ object: 'error', status: 404, code: 'object_not_found' })) }
    }
    const w = world(project(universe()))
    saved(w.home, GOV)
    const d = await w.decide(call(w.project, 'notion-update-page', update(UNKNOWN)), { transport: slow, now: () => t })
    expect(d.exitCode).toBe(2)
    expect(d.message).toContain('Notion did not answer in time')
  })

  it('without the key or the list of a root, an id outside it is refused and the message says how to save them', async () => {
    const noKey = world(project(universe()))
    saved(noKey.home, GOV, { ids: [LISTED], key: null })
    const d = await noKey.decide(call(noKey.project, 'notion-update-page', update(UNKNOWN)))
    expect(d.exitCode).toBe(2)
    expect(d.message).toContain(`no Notion key for governance root ${GOV} is saved on this machine; the developer runs \`rsct-mcp notion-key\``)
    expect((await noKey.decide(call(noKey.project, 'notion-update-page', update(LISTED)))).message).toContain('is under the governance root')
    expect((await noKey.decide(call(noKey.project, 'notion-create-pages', { pages: [{ properties: { title: 'Draft' } }] }))).exitCode, 'a page without a parent names no target').toBe(0)
    const noList = world(project(universe()))
    const e = await noList.decide(call(noList.project, 'notion-update-page', update(UNKNOWN)))
    expect(e.exitCode).toBe(2)
    expect(e.message).toContain(`no walk of governance root ${GOV} is saved on this machine`)
    expect(noKey.calls.concat(noList.calls)).toEqual([])
  })

  it('a page or database created without a parent is judged by the governance pages it names', async () => {
    const w = world(project(universe()))
    saved(w.home, GOV, { ids: [LISTED] })
    const draft = await w.decide(call(w.project, 'notion-create-pages', { pages: [{ content: `See <page url="https://app.notion.com/p/${LISTED}">Rules</page>` }] }))
    expect(draft.exitCode, 'mutation: a page without a parent passes whatever it names').toBe(2)
    const relation = await w.decide(call(w.project, 'notion-create-database', { schema: `CREATE TABLE t ("Rules" RELATION('${hyphenated(LISTED)}', DUAL))` }))
    expect(relation.exitCode).toBe(2)
    expect(relation.message).toContain(`${LISTED} is under the governance root ${GOV}`)
    expect((await w.decide(call(w.project, 'notion-create-pages', { pages: [{ content: 'Plain draft' }] }))).exitCode).toBe(0)
    expect((await w.decide(call(w.project, 'notion-create-database', { schema: 'CREATE TABLE ("Name" TITLE)' }))).exitCode, 'mutation: only a page may have no parent').toBe(0)
    expect(w.calls).toEqual([])
  })

  it('a list it cannot read blocks the lookup, and stays where it is', async () => {
    const w = world(project(universe()))
    mkdirSync(notionKeyDir(w.home), { recursive: true })
    writeFileSync(notionIdsPath(GOV, w.home), '{ broken')
    writeNotionKey(GOV, KEY, w.home)
    const d = await w.decide(call(w.project, 'notion-update-page', update(UNKNOWN)))
    expect(d.exitCode).toBe(2)
    expect(d.message).toContain(`the saved list of governance ids for root ${GOV} could not be read`)
    expect(readdirSync(notionKeyDir(w.home)).sort(), 'mutation: the guard moved the list aside').toEqual([GOV, `${GOV}.ids.json`].sort())
  })

  it('the page that holds the root: deleting it is refused, editing its text is looked up like any page', async () => {
    const w = world(project(universe()))
    saved(w.home, GOV, { parents: [HOLDER, HOLDER_SOURCE] })
    const d = await w.decide(call(w.project, 'notion-delete-pages', { page_ids: [HOLDER] }))
    expect(d.exitCode).toBe(2)
    expect(d.message).toContain(`could delete, move or rewrite page ${HOLDER}, which holds the governance root ${GOV}`)
    for (const id of [HOLDER, HOLDER_SOURCE]) {
      const trashed = await w.decide(call(w.project, 'notion-update-data-source', { data_source_id: id, in_trash: true }))
      expect(trashed.exitCode, 'mutation: only one of the ids that hold the root kept').toBe(2)
      expect(trashed.message).toContain(`which holds the governance root ${GOV}`)
    }
    expect((await w.decide(call(w.project, 'notion-update-page', update(HOLDER)))).exitCode).toBe(0)
    expect(asked(w)).toEqual([`/v1/blocks/${HOLDER}`, `/v1/data_sources/${HOLDER}`])
  })

  it('a version of the universe that says Notion with a link RSCT cannot read refuses every write with a target', async () => {
    const w = world(project(universe({ source: 'notion', notion_url: 'https://example.com/governance' })))
    const d = await w.decide(call(w.project, 'notion-update-page', update(UNKNOWN)))
    expect(d.exitCode).toBe(2)
    expect(d.message).toContain('says the governance lives in Notion, but its link is not one RSCT can read')
  })

  it('git that cannot read the universe refuses only when some root is known', async () => {
    const notion = world(project(universe()))
    const d = await notion.decide(call(notion.project, 'notion-update-page', update(UNKNOWN)), { governanceGit: gitThatFails })
    expect(d.exitCode).toBe(2)
    expect(d.message).toContain('git could not read every version of the universe')
    const plain = world(project(universe(null)))
    expect((await plain.decide(call(plain.project, 'notion-update-page', update(UNKNOWN)), { governanceGit: gitThatFails })).exitCode, 'mutation: unread refuses where no root is known').toBe(0)
  })
})

describe('decideGovernance: a root named in universe.notion_roots of .rsct.json (#164)', () => {
  it('is protected like a universe root, even when the universe says nothing of Notion', async () => {
    const w = world(project(null, { notion_roots: [ANCHOR] }))
    expect((await w.decide(call(w.project, 'notion-update-page', update(ANCHOR)))).exitCode).toBe(2)
    const d = await w.decide(call(w.project, 'notion-update-page', update(UNKNOWN)))
    expect(d.exitCode).toBe(2)
    expect(d.message).toContain(`no walk of governance root ${ANCHOR} is saved on this machine`)
    saved(w.home, ANCHOR)
    expect((await w.decide(call(w.project, 'notion-update-page', update(UNKNOWN)))).exitCode).toBe(0)
  })

  it('a value that is not a Notion id refuses every write with a target', async () => {
    const w = world(project(null, { notion_roots: ['governance'] }))
    const d = await w.decide(call(w.project, 'notion-update-page', update(UNKNOWN)))
    expect(d.exitCode).toBe(2)
    expect(d.message).toContain('"universe.notion_roots" in a version of .rsct.json is not a list of Notion ids RSCT can read')
  })

  it('a .rsct.json left unreadable by a merge refuses when it names the field, and only then', async () => {
    const w = world(project(null))
    const conflict = (body: string): void => writeFileSync(join(w.project, '.rsct.json'), `<<<<<<< HEAD\n{}\n=======\n${body}\n>>>>>>> main\n`)
    conflict(JSON.stringify({ universe: { notion_roots: [ANCHOR] } }))
    const d = await w.decide(call(w.project, 'notion-update-page', update(UNKNOWN)))
    expect(d.exitCode, 'mutation: a version that does not parse counted as naming no root').toBe(2)
    expect(d.message).toContain('is not a list of Notion ids RSCT can read')
    conflict('{}')
    expect((await w.decide(call(w.project, 'notion-update-page', update(UNKNOWN)))).exitCode).toBe(0)
  })
})

describe('decideGovernance: roots kept only on this machine', () => {
  it('its root and listed ids are refused; any other id passes without asking Notion', async () => {
    const w = world(project(null))
    saved(w.home, MACHINE, { ids: [MACHINE_LISTED] })
    expect((await w.decide(call(w.project, 'notion-update-page', update(MACHINE)))).exitCode).toBe(2)
    expect((await w.decide(call(w.project, 'notion-update-page', update(MACHINE_LISTED)))).exitCode).toBe(2)
    expect((await w.decide(call(w.project, 'notion-update-page', update(UNKNOWN)))).exitCode).toBe(0)
    expect(w.calls).toEqual([])
  })

  it('a key file alone marks its root; other files do not', async () => {
    const w = world(project(null))
    writeNotionKey(MACHINE, KEY, w.home)
    writeFileSync(join(notionKeyDir(w.home), 'notes.txt'), MACHINE_LISTED)
    writeFileSync(join(notionKeyDir(w.home), `${MACHINE_LISTED}.ids.json.tmp`), '{}')
    expect((await w.decide(call(w.project, 'notion-update-page', update(MACHINE)))).exitCode).toBe(2)
    expect((await w.decide(call(w.project, 'notion-update-page', update(MACHINE_LISTED)))).exitCode, 'mutation: any file name taken as a root').toBe(0)
  })

  it('a list moved aside refuses every write with a target until a new list is saved', async () => {
    const w = world(project(null))
    mkdirSync(notionKeyDir(w.home), { recursive: true })
    writeFileSync(notionIdsPath(MACHINE, w.home), '{ broken')
    const partial = updateStoredIds(MACHINE, { seen: [MACHINE, MACHINE_LISTED].map((id) => ({ id, kind: 'page' as const })), complete: false }, w.home)
    expect(partial.ok).toBe(false)
    expect(existsSync(notionIdsPath(MACHINE, w.home))).toBe(false)
    const d = await w.decide(call(w.project, 'notion-update-page', update(MACHINE_LISTED)))
    expect(d.exitCode, 'mutation: a list moved aside by an incomplete walk counted as an empty one').toBe(2)
    expect(d.message).toContain(`the saved list of governance ids for root ${MACHINE} could not be read`)
    saved(w.home, MACHINE)
    expect((await w.decide(call(w.project, 'notion-update-page', update(UNKNOWN)))).exitCode, 'mutation: an old list moved aside blocks after a new walk').toBe(0)
  })

  it('a write that names only a comment or a view is refused too, in a project without Notion governance', async () => {
    const w = world(project(null))
    saved(w.home, MACHINE)
    const d = await w.decide(call(w.project, 'notion-update-comment', { comment_id: 'c1', markdown: 'x' }))
    expect(d.exitCode, 'mutation: a root kept on this machine ignored when the target cannot be told').toBe(2)
    expect(d.message).toContain('it names a comment')
    expect((await w.decide(call(w.project, 'notion-update-view', { view_id: UNKNOWN }))).exitCode).toBe(2)
  })

  it('a list it cannot read refuses every write with a target, and is not moved', async () => {
    const w = world(project(null))
    mkdirSync(notionKeyDir(w.home), { recursive: true })
    writeFileSync(notionIdsPath(MACHINE, w.home), '{ broken')
    const d = await w.decide(call(w.project, 'notion-update-page', update(UNKNOWN)))
    expect(d.exitCode).toBe(2)
    expect(d.message).toContain(`the saved list of governance ids for root ${MACHINE} could not be read`)
    expect(existsSync(notionIdsPath(MACHINE, w.home))).toBe(true)
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a key folder it cannot list refuses every write with a target', async () => {
    const w = world(project(null))
    const dir = notionKeyDir(w.home)
    mkdirSync(dir, { recursive: true })
    chmodSync(dir, 0o000)
    try {
      const d = await w.decide(call(w.project, 'notion-update-page', update(UNKNOWN)))
      expect(d.exitCode).toBe(2)
      expect(d.message).toContain('RSCT could not list the folder where Notion keys are kept (EACCES)')
    } finally {
      chmodSync(dir, 0o700)
    }
  })
})

describe('decideGovernance: what the guard says', () => {
  it('a call it cannot read is refused, without route advice', async () => {
    const w = world(project(null))
    const unreadable = { exitCode: 2, message: '[rsct] Notion write blocked: the guard could not read the tool call it was given, so nothing ran.' }
    expect(await w.decide('not json')).toEqual(unreadable)
    expect(await w.decide('[]')).toEqual(unreadable)
    expect(await w.decide('{}')).toEqual({ exitCode: 2, message: '[rsct] Notion write blocked: the tool call names no tool, so nothing ran.' })
  })

  it('without the server source every Notion tool is a write, and the message says to update Claude Code', async () => {
    const w = world(project(universe()))
    saved(w.home, GOV)
    const d = await w.decide(call(w.project, 'notion-fetch', { id: GOV }, null))
    expect(d.exitCode).toBe(2)
    expect(d.message).toContain('update Claude Code to 2.1.274 or later')
  })

  it('another Notion server: its reads are writes, and the message points at rsct_get_universe', async () => {
    const w = world(project(universe()))
    saved(w.home, GOV)
    const d = await w.decide(call(w.project, 'mcp__notion__API-retrieve-a-page', { page_id: GOV }, 'stdio'))
    expect(d.exitCode).toBe(2)
    expect(d.message).toContain('read the governance with rsct_get_universe instead')
  })

  it('another Notion server: a governance page in any field is refused, and a field of the connector alone names no target', async () => {
    const w = world(project(universe()), { [`GET /blocks/${ANCHOR}`]: SEEN })
    saved(w.home, GOV, { ids: [LISTED], parents: [HOLDER] })
    const update = (input: Record<string, unknown>): Promise<GovernanceGuardDecision> => w.decide(call(w.project, 'mcp__notion__update_task', input, 'stdio'))
    expect((await update({ database_id: UNKNOWN, task_id: LISTED })).message, 'mutation: the connector\'s ignored fields ignored for every server').toContain(`${LISTED} is under the governance root`)
    expect((await update({ database_id: UNKNOWN, task_id: HOLDER })).message).toContain('which holds the governance root')
    expect((await update({ database_id: UNKNOWN, task_id: ANCHOR })).message).toContain('the governance key can see')
    expect((await update({ database_id: UNKNOWN, task_id: MACHINE })).exitCode).toBe(0)
    expect((await update({ workspace: UNKNOWN })).message, 'mutation: a field the connector ignores counted as the target').toContain('it names no page')
  })

  it('the project is the one Claude Code opened, not the folder the call runs in', async () => {
    const w = world(project(universe()))
    const elsewhere = project(null)
    const raw = call(elsewhere, 'notion-update-page', update(GOV))
    expect((await w.decide(raw)).exitCode).toBe(0)
    const net = fakeNotion({})
    const d = await decideGovernance(raw, { CLAUDE_PROJECT_DIR: w.project }, elsewhere, { home: w.home, transport: net.transport })
    expect(d.exitCode, 'mutation: CLAUDE_PROJECT_DIR ignored').toBe(2)
  })

  it('a hint is a sentence of its own between the reason and the closing advice', async () => {
    const w = world(project(universe()), { [`GET /blocks/${UNKNOWN}`]: SEEN })
    saved(w.home, GOV, { parents: [HOLDER] })
    const other = await w.decide(call(w.project, 'mcp__notion__API-patch-page', {}, 'stdio'))
    expect(other.message).toContain('RSCT can check. This tool does not come from')
    expect(other.message).toContain('rsct_get_universe instead. The developer makes this change')
    const holder = await w.decide(call(w.project, 'mcp__notion__API-patch-page', { page_id: HOLDER }, 'stdio'))
    expect(holder.message).toContain('the governance goes with it. This tool does not come from')
    const seen = await w.decide(call(w.project, 'mcp__notion__API-patch-page', { page_id: UNKNOWN }, 'stdio'))
    expect(seen.message).toContain(`the governance key can see ${UNKNOWN}). This tool does not come from`)
    const old = await w.decide(call(w.project, 'notion-update-page', update(GOV), null))
    expect(old.message).toContain(`under the governance root ${GOV}). This Claude Code does not say`)
    expect(old.message).toContain('2.1.274 or later. The developer makes this change')
  })

  it('a failure inside the guard refuses, says STOP and how to repair the hook', async () => {
    const w = world(project(universe()))
    const d = await w.decide(call(w.project, 'notion-update-page', update(UNKNOWN)), { governanceGit: () => { throw new Error('boom') } })
    expect(d.exitCode).toBe(2)
    expect(d.message).toContain('the governance guard failed (boom), so nothing ran. STOP and tell the developer')
    expect(d.message).toContain('remove the entry that runs governance-guard.js')
  })

  it('reading the universe past its deadline is refused', async () => {
    const w = world(project(universe()))
    saved(w.home, GOV)
    let t = 0
    const d = await w.decide(call(w.project, 'notion-update-page', update(UNKNOWN)), { now: () => (t += 20_000) })
    expect(d.exitCode).toBe(2)
    expect(d.message).toContain('reading the universe took too long')
    expect(w.calls).toEqual([])
  })

  it('nothing it reads leaves the key in the message', async () => {
    const w = world(project(universe()))
    saved(w.home, GOV)
    const d = await w.decide(call(w.project, 'notion-update-page', update(GOV)))
    expect(d.message).not.toContain(KEY)
    expect(d.message).not.toContain(notionKeyPath(GOV, w.home))
  })
})

import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it } from 'vitest'
import { runNotionKey, type NotionKeyIO } from '../../src/cli/notion-key.js'
import { notionIdsPath, notionKeyPath, readStoredIds, writeNotionKey } from '../../src/lib/notion-store.js'
import { CHILD, DS, GRAND, KEY, RESTRICTED, ROOT, TRASHED, fakeClock, fakeNotion, governanceTree, hyphenated, markdown, nid, notionError, page, pageTag, type Route } from './notion-fixture.js'

const OTHER = nid(90)
const homes: string[] = []

afterEach(() => {
  for (const dir of homes.splice(0)) rmSync(dir, { recursive: true, force: true })
})

interface Run {
  code: number
  out: string
  err: string
  modes: boolean[]
  home: string
  calls: number
}

interface Options {
  args?: string[]
  input?: string[]
  tty?: boolean
  env?: NodeJS.ProcessEnv
  routes?: Record<string, Route>
  linked?: string | null
  home?: string
  platform?: NodeJS.Platform
  endAfterPrompt?: boolean
}

function withRoot(routes: Record<string, Route>, root = ROOT): Record<string, Route> {
  return { [`GET /blocks/${root}`]: { status: 200, json: { object: 'block', type: 'child_page', in_trash: false } }, ...routes }
}

async function run(opts: Options = {}): Promise<Run> {
  const home = opts.home ?? mkdtempSync(join(tmpdir(), 'rsct-notion-key-'))
  homes.push(home)
  const stdin = new PassThrough() as PassThrough & { isTTY?: boolean; setRawMode?: (mode: boolean) => void }
  const modes: boolean[] = []
  if (opts.tty !== false) {
    stdin.isTTY = true
    stdin.setRawMode = (mode) => {
      modes.push(mode)
    }
  }
  const queue = [...(opts.input ?? [])]
  const out: string[] = []
  const err: string[] = []
  const fake = fakeNotion(opts.routes ?? withRoot(governanceTree()))
  const clock = fakeClock()
  const io: NotionKeyIO = {
    stdin,
    stdout: { write: (t: string) => out.push(t) },
    stderr: {
      isTTY: false,
      write: (t: string) => {
        err.push(t)
        if (t.endsWith(': ') && queue.length > 0) {
          const next = queue.shift()!
          setImmediate(() => stdin.write(next))
        } else if (t.endsWith(': ') && opts.endAfterPrompt === true) {
          setImmediate(() => stdin.end())
        }
      },
    },
    env: opts.env ?? {},
    platform: opts.platform ?? 'linux',
    cwd: home,
    home,
    universeRoot: () => (opts.linked === undefined ? ROOT : opts.linked),
    transport: fake.transport,
    now: clock.now,
    sleep: clock.sleep,
    random: () => 0,
  }
  const code = await runNotionKey(opts.args ?? [], io)
  return { code, out: out.join(''), err: err.join(''), modes, home, calls: fake.calls.length }
}

describe('rsct-mcp notion-key: who may run it', () => {
  it('refuses without a terminal, before reading anything, and teaches winpty in Git Bash', async () => {
    const r = await run({ tty: false, input: [`${KEY}\r`] })
    expect(r.code).toBe(1)
    expect(r.err).toContain('needs a terminal: run it yourself, in your own terminal, never through the agent')
    expect(r.err).not.toContain('winpty')
    expect(r.calls).toBe(0)
    const git = await run({ tty: false, env: { MSYSTEM: 'MINGW64' } })
    expect(git.err, 'winpty cannot start the sh shim npm writes for Git Bash').toContain('`rsct-mcp.cmd notion-key`, or here as `winpty rsct-mcp.cmd notion-key`')
  })

  it('an unknown option or a second argument is a usage error; --help shows the usage', async () => {
    expect((await run({ args: ['--key', KEY] })).code, 'mutation: a --key option accepted').toBe(2)
    expect((await run({ args: ['a', 'b'] })).code).toBe(2)
    const help = await run({ args: ['--help'] })
    expect(help.code).toBe(0)
    expect(help.out).toContain('--refresh walks the tree again')
  })
})

describe('rsct-mcp notion-key: saving the key', () => {
  it('reads the key hidden, tests it on the root, saves it, walks the tree and saves the ids', async () => {
    const r = await run({ input: [`${KEY}\r`] })
    expect(r.code).toBe(0)
    expect(readFileSync(notionKeyPath(ROOT, r.home), 'utf8')).toBe(`${KEY}\n`)
    expect(r.modes, 'mutation: the terminal left in raw mode').toEqual([true, false])
    expect(r.out + r.err, 'mutation: the key echoed').not.toContain(KEY)
    expect(r.out).toContain(`Saved the key to ${notionKeyPath(ROOT, r.home)}.`)
    expect(r.out).toContain('RSCT does not check whether the key can also write')
    expect(r.out).toContain('Last complete walk:')
    expect(r.out, 'mutation: a count always singular').toMatch(/^Found 8 items in the governance tree, the root included \(pages, databases, data sources, rows and blocks\), with \d+ requests\.$/m)
    expect(r.out, 'mutation: a count always plural').toContain("1 item is not shared with the key's connection (Notion answered 404); its id is kept.")
    expect(r.out).toContain('1 item is in the Notion trash.')
    expect(r.out).toMatch(/^Saved \d+ ids to /m)
    const ids = readStoredIds(ROOT, r.home)
    expect(ids.kind === 'ok' && ids.record.last_complete_walk).not.toBeNull()
  })

  it('the walk summary counts in the plural when more than one item is not shared or is in the trash', async () => {
    const routes = withRoot(governanceTree())
    routes[`GET /pages/${CHILD}/markdown`] = markdown(['Child body.', pageTag(GRAND, 'Grand'), pageTag(RESTRICTED, 'Restricted'), pageTag(nid(89), 'Restricted too'), pageTag(TRASHED, 'Old'), pageTag(nid(88), 'Old too')].join('\n'))
    routes[`GET /pages/${nid(89)}`] = notionError(404, 'object_not_found')
    routes[`GET /pages/${nid(88)}`] = page(nid(88), 'Old too', { trash: true })
    const r = await run({ input: [`${KEY}\r`], routes })
    expect(r.code).toBe(0)
    expect(r.out, 'mutation: a count or its/their always singular').toContain("2 items are not shared with the key's connection (Notion answered 404); their ids are kept.")
    expect(r.out, 'mutation: the trash count always singular').toContain('2 items are in the Notion trash.')
  })

  it('a root under another page is said, with the id RSCT keeps to refuse deleting or moving it (#164)', async () => {
    const top = await run({ input: [`${KEY}\r`] })
    expect(top.out, 'mutation: the warning shown for a root at the top of the workspace').not.toContain('not at the top of the workspace')
    const routes = withRoot(governanceTree())
    routes[`GET /pages/${ROOT}`] = page(ROOT, 'Governance', { parent: { type: 'page_id', page_id: hyphenated(nid(50)) } })
    const r = await run({ input: [`${KEY}\r`], routes })
    expect(r.code).toBe(0)
    expect(r.out).toContain(`it sits under the page with id ${nid(50)}.`)
    expect(r.out).toContain('move the root to the top of the workspace where you can')
    expect(readStoredIds(ROOT, r.home)).toMatchObject({ kind: 'ok', record: { root_parents: [nid(50)] } })
  })

  it('a pasted key with terminal paste marks, and a typo fixed with Backspace, is saved as typed', async () => {
    const r = await run({ input: [`\u001b[200~${KEY}Z\u007f\u001b[201~\r`] })
    expect(r.code).toBe(0)
    expect(readFileSync(notionKeyPath(ROOT, r.home), 'utf8')).toBe(`${KEY}\n`)
  })

  it('Ctrl+C cancels, restores the terminal and saves nothing', async () => {
    const r = await run({ input: ['ntn_abc\u0003'] })
    expect(r.code).toBe(130)
    expect(r.modes).toEqual([true, false])
    expect(existsSync(notionKeyPath(ROOT, r.home))).toBe(false)
  })

  it('what is not a Notion key is not sent nor saved', async () => {
    const r = await run({ input: ['ntn_short\r'] })
    expect(r.code).toBe(1)
    expect(r.err).toContain('That is not a Notion key')
    expect(r.calls).toBe(0)
  })

  it('a key Notion refuses, or a root it does not share, is not saved, and the reason is told', async () => {
    for (const [reply, words] of [
      [notionError(401, 'unauthorized'), 'Notion refused the key (401)'],
      [notionError(403, 'restricted_resource'), '"Read content" capability'],
      [notionError(404, 'object_not_found'), 'Connections, and add the connection'],
      [{ status: 200, json: { object: 'block', in_trash: true } }, 'the root page is in the Notion trash'],
    ] as Array<[Route, string]>) {
      const r = await run({ input: [`${KEY}\r`], routes: { [`GET /blocks/${ROOT}`]: reply } })
      expect(r.code, words).toBe(1)
      expect(r.err).toContain(words)
      expect(existsSync(notionKeyPath(ROOT, r.home)), `mutation: saved after ${words}`).toBe(false)
      expect(r.err).not.toContain(KEY)
    }
  })

  it('a link given that is not the linked universe root is noted, and the key goes under that root', async () => {
    const r = await run({ args: [`https://app.notion.com/p/Other-${OTHER}`], input: [`${KEY}\r`], routes: withRoot({ [`GET /pages/${OTHER}`]: notionError(404, 'object_not_found') }, OTHER) })
    expect(r.out).toContain(`Note: ${OTHER} is not the governance root of the universe linked to this folder (${ROOT}).`)
    expect(existsSync(notionKeyPath(OTHER, r.home))).toBe(true)
  })

  it('with no linked universe and no argument it asks for the link first', async () => {
    const r = await run({ linked: null, input: [`https://www.notion.so/acme/Gov-${ROOT}\n`, `${KEY}\r`] })
    expect(r.err).toContain('Link of the governance root page in Notion: ')
    expect(r.code).toBe(0)
    expect(existsSync(notionKeyPath(ROOT, r.home))).toBe(true)
  })

  it('the input ending at the link question cancels and saves nothing', async () => {
    const r = await run({ linked: null, input: [], endAfterPrompt: true })
    expect(r.code, 'mutation: the end of input left the question hanging').toBe(130)
    expect(r.err).toContain('Cancelled. Nothing was saved.')
  })

  it('on Windows, a HOME that is not the profile folder is said', async () => {
    const r = await run({ input: [`${KEY}\r`], platform: 'win32', env: { HOME: join(tmpdir(), 'elsewhere') } })
    expect(r.out).toContain('but RSCT keeps keys under')
  })
})

describe('rsct-mcp notion-key --refresh: the id walk', () => {
  it('needs a saved key, and then walks without asking for it', async () => {
    const none = await run({ args: ['--refresh'] })
    expect(none.code).toBe(1)
    expect(none.err).toContain('Run `rsct-mcp notion-key` without --refresh first.')
    const home = mkdtempSync(join(tmpdir(), 'rsct-notion-key-'))
    writeNotionKey(ROOT, KEY, home)
    const r = await run({ args: ['--refresh'], home })
    expect(r.code).toBe(0)
    expect(r.modes, 'mutation: the key asked again').toEqual([])
    expect(existsSync(notionIdsPath(ROOT, home))).toBe(true)
  })

  it('a walk that did not finish creates no list, and says the first list needs a complete walk', async () => {
    const routes = withRoot(governanceTree())
    routes[`POST /data_sources/${DS}/query`] = { status: 200, json: { object: 'list', has_more: false, request_status: 'incomplete', results: [] } }
    const r = await run({ input: [`${KEY}\r`], routes })
    expect(r.code).toBe(1)
    expect(existsSync(notionKeyPath(ROOT, r.home))).toBe(true)
    expect(existsSync(notionIdsPath(ROOT, r.home)), 'mutation: a partial walk creates the list').toBe(false)
    expect(r.out, 'mutation: a count always plural').toContain('1 item could not be walked.')
    expect(r.err).toContain('The first list needs a complete walk')
  })
})

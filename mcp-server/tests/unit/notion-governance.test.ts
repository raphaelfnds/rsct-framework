import { describe, expect, it } from 'vitest'
import { NotionClient } from '../../src/lib/notion-api.js'
import {
  NOTION_FILE_PLACEHOLDER,
  idFromNotionUrl,
  notionSections,
  placeUnderRoot,
  propertiesText,
  scanMarkdown,
  seenIds,
  walkDigest,
  walkGovernance,
} from '../../src/lib/notion-governance.js'
import { BLOCK, CHILD, DB, DS, GRAND, RESTRICTED, ROOT, ROW1, ROW2, TRASHED, FAKE_IN_CODE, ESCAPED, INLINE_CODE, BREADCRUMB, LINK_BLOCK, clientOver, databaseTag, governanceTree, hyphenated, markdown, nid, notionError, page, pageTag, titled, unknownTag, type Reply, type Route } from './notion-fixture.js'

describe('walkGovernance: the whole tree under the root', () => {
  it('reads breadth first in tree order, children only from the markdown, and says what was not read', async () => {
    const { client, calls } = clientOver(governanceTree())
    const walk = await walkGovernance(client, ROOT)
    expect(walk.rootFailure).toBeNull()
    expect(walk.nodes.map((n) => n.id), 'mutation: depth first, or children in arrival order').toEqual([ROOT, CHILD, DB, BLOCK, GRAND, DS, ROW1, ROW2])
    expect(walk.notRead.map((r) => [r.id, r.reason])).toEqual([
      [ROOT, 'file'],
      [RESTRICTED, 'no_access'],
      [TRASHED, 'in_trash'],
    ])
    expect(walk.treeComplete, 'mutation: a 404 or the trash counted as an unfinished tree').toBe(true)
    expect(walk.textComplete, 'mutation: a 404 or a hosted file counted as text read').toBe(false)
    const asked = calls.map((c) => c.path).join('\n')
    for (const never of [FAKE_IN_CODE, ESCAPED, INLINE_CODE, BREADCRUMB, LINK_BLOCK]) expect(asked, 'mutation: a tag inside code, an escaped tag, a breadcrumb or a link to a page read as a child').not.toContain(never)
    expect(asked, 'mutation: /blocks/children used to build the tree').not.toContain('/children')
  })

  it('asks the query for every property, since without filter_properties only the title comes back', async () => {
    const { client, calls } = clientOver(governanceTree())
    await walkGovernance(client, ROOT)
    const query = calls.find((c) => c.method === 'POST')!
    const ids = new URL(`https://x${query.path}`).searchParams.getAll('filter_properties[]')
    expect(ids.sort(), 'mutation: filter_properties dropped or the id mangled').toEqual(['JJ%5Ed', 'title'])
    expect(JSON.parse(query.body!)).toEqual({ page_size: 100 })
  })

  it('a row is its properties, in a fixed order, then its body; the hash covers both', async () => {
    const { client } = clientOver(governanceTree())
    const walk = await walkGovernance(client, ROOT)
    const row = walk.nodes.find((n) => n.id === ROW1)!
    expect(row.kind).toBe('row')
    expect(row.path).toEqual(['Governance', 'Services', 'Services', 'srv-alpha'])
    expect(row.text, 'mutation: properties in the order Notion sent them').toBe('Name: srv-alpha\nOwner: team-a\n\nRow body.')
    expect(row.lastEdited).toBe('2026-12-03T10:00:00.000Z')
  })

  it('a link to a file hosted by Notion becomes a placeholder, so a new signature does not change the hash', async () => {
    const one = await walkGovernance(clientOver(governanceTree('first')).client, ROOT)
    const two = await walkGovernance(clientOver(governanceTree('second')).client, ROOT)
    const root = one.nodes[0]!
    expect(root.text).toContain(NOTION_FILE_PLACEHOLDER)
    expect(root.text).not.toContain('X-Amz-Signature')
    expect(two.nodes[0]!.sha256, 'mutation: the hash taken over the signed link').toBe(root.sha256)
    expect(walkDigest(two)).toBe(walkDigest(one))
  })

  it('keeps the ids of pages it could not read, but not the file marker', async () => {
    const walk = await walkGovernance(clientOver(governanceTree()).client, ROOT)
    const ids = seenIds(walk).map((s) => s.id)
    expect(ids).toContain(RESTRICTED)
    expect(ids).toContain(TRASHED)
    expect(ids.filter((id) => id === ROOT), 'mutation: the file marker adds the page twice').toHaveLength(1)
  })

  it('without keepText the text is dropped, and the hash and progress stay', async () => {
    const seen: number[] = []
    const walk = await walkGovernance(clientOver(governanceTree()).client, ROOT, { keepText: false, onProgress: (read) => seen.push(read) })
    expect(walk.nodes.every((n) => n.text === null)).toBe(true)
    expect(walk.nodes.every((n) => typeof n.sha256 === 'string')).toBe(true)
    expect(seen.at(-1)).toBe(10)
  })
})

describe('walkGovernance: what holds the root (#164)', () => {
  const HOLDER = nid(50)

  it('a root at the top of the workspace names no holder, and a child under the root does not count', async () => {
    const walk = await walkGovernance(clientOver(governanceTree()).client, ROOT)
    expect(walk.rootParent, 'mutation: the parent of a child taken for the parent of the root').toBeNull()
  })

  it('a root under a page, a block or a database names it, and says whether it is a page', async () => {
    for (const [parent, isPage, ids] of [
      [{ type: 'page_id', page_id: hyphenated(HOLDER) }, true, [HOLDER]],
      [{ type: 'block_id', block_id: hyphenated(HOLDER) }, false, [HOLDER]],
      [{ type: 'database_id', database_id: hyphenated(HOLDER) }, false, [HOLDER]],
      [{ type: 'data_source_id', data_source_id: hyphenated(nid(51)), database_id: hyphenated(HOLDER) }, false, [HOLDER, nid(51)]],
      [{ type: 'data_source_id', data_source_id: hyphenated(HOLDER) }, false, [HOLDER]],
    ] as const) {
      const routes = governanceTree()
      routes[`GET /pages/${ROOT}`] = page(ROOT, 'Governance', { parent })
      const walk = await walkGovernance(clientOver(routes).client, ROOT)
      expect(walk.rootParent, parent.type).toEqual({ id: HOLDER, ids, page: isPage })
    }
  })

  it('a database as root names the page that holds it', async () => {
    const routes = governanceTree()
    routes[`GET /pages/${DB}`] = notionError(400, 'validation_error')
    const db = routes[`GET /databases/${DB}`] as Reply
    routes[`GET /databases/${DB}`] = { status: 200, json: { ...(db.json as Record<string, unknown>), parent: { type: 'page_id', page_id: hyphenated(HOLDER) } } }
    const walk = await walkGovernance(clientOver(routes).client, DB)
    expect(walk.rootParent).toEqual({ id: HOLDER, ids: [HOLDER], page: true })
  })
})

describe('walkGovernance: the root, the limits and the frontier', () => {
  it('a root Notion does not show is a root failure, not an empty governance', async () => {
    expect((await walkGovernance(clientOver({}).client, ROOT)).rootFailure).toBe('not_found')
    const trashed = { [`GET /pages/${ROOT}`]: page(ROOT, 'Governance', { trash: true }) }
    expect((await walkGovernance(clientOver(trashed).client, ROOT)).rootFailure).toBe('in_trash')
    const refused = { [`GET /pages/${ROOT}`]: notionError(401, 'unauthorized') }
    const walk = await walkGovernance(clientOver(refused).client, ROOT)
    expect(walk.rootFailure).toBe('key')
    expect(walk.nodes).toEqual([])
  })

  it('a database as root is read as a database', async () => {
    const routes = governanceTree()
    routes[`GET /pages/${DB}`] = notionError(400, 'validation_error')
    const walk = await walkGovernance(clientOver(routes).client, DB)
    expect(walk.nodes.map((n) => n.kind)).toEqual(['database', 'data_source', 'row', 'row'])
  })

  it('the request budget stops the walk, and what is left is "cap", never a complete tree', async () => {
    const walk = await walkGovernance(clientOver(governanceTree(), { budget: 5 }).client, ROOT)
    expect(walk.stoppedBy).toBe('budget')
    expect(walk.treeComplete, 'mutation: a stopped walk taken as complete').toBe(false)
    expect(walk.notRead.some((r) => r.reason === 'cap')).toBe(true)
  })

  it('the text limit stops before the next level', async () => {
    const walk = await walkGovernance(clientOver(governanceTree()).client, ROOT, { textLimit: 10 })
    expect(walk.nodes.map((n) => n.id)).toEqual([ROOT])
    expect(walk.notRead.filter((r) => r.reason === 'cap').map((r) => r.id)).toEqual([CHILD, DB, BLOCK])
    expect(walk.treeComplete).toBe(false)
  })

  it('maxDepth 0 reads the page and its own blocks, and lists the pages under it', async () => {
    const child = await walkGovernance(clientOver(governanceTree()).client, CHILD, { maxDepth: 0 })
    expect(child.nodes.map((n) => n.id)).toEqual([CHILD])
    expect(child.frontier.map((f) => f.id)).toEqual([GRAND, RESTRICTED, TRASHED])
    const root = await walkGovernance(clientOver(governanceTree()).client, ROOT, { maxDepth: 0 })
    expect(root.nodes.map((n) => n.id), 'mutation: an unknown block left out of the page').toEqual([ROOT, BLOCK])
    expect(root.frontier.map((f) => f.id)).toEqual([CHILD, DB])
    expect(root.treeComplete).toBe(false)
  })

  it('maxDepth 0 on a database goes through its data sources and lists the rows', async () => {
    const routes = governanceTree()
    routes[`GET /pages/${DB}`] = notionError(400, 'validation_error')
    const walk = await walkGovernance(clientOver(routes).client, DB, { maxDepth: 0 })
    expect(walk.nodes.map((n) => n.id)).toEqual([DB, DS])
    expect(walk.frontier.map((f) => [f.id, f.title])).toEqual([
      [ROW1, 'srv-alpha'],
      [ROW2, 'srv-beta'],
    ])
  })

  it('an unknown block Notion answers 404 for is no_access; one only in unknown_block_ids is read too', async () => {
    const routes = governanceTree()
    delete routes[`GET /pages/${BLOCK}/markdown`]
    const hidden = nid(50)
    routes[`GET /pages/${GRAND}/markdown`] = markdown('Grand body.', { truncated: true, unknown_block_ids: [hyphenated(hidden)] })
    routes[`GET /pages/${hidden}/markdown`] = markdown('Hidden part.')
    const walk = await walkGovernance(clientOver(routes).client, ROOT)
    expect(walk.notRead.find((r) => r.id === BLOCK)?.reason).toBe('no_access')
    expect(walk.nodes.find((n) => n.id === hidden)?.text, 'mutation: unknown_block_ids ignored').toBe('Hidden part.')
  })

  it('an incomplete query is said and the tree is not complete', async () => {
    const routes = governanceTree()
    routes[`POST /data_sources/${DS}/query`] = { status: 200, json: { object: 'list', has_more: false, request_status: 'incomplete', results: [] } }
    const walk = await walkGovernance(clientOver(routes).client, ROOT)
    expect(walk.notRead.find((r) => r.id === DS)?.reason).toBe('incomplete_query')
    expect(walk.treeComplete).toBe(false)
  })

  it('follows next_cursor until has_more is false', async () => {
    const routes = governanceTree()
    const pages = [
      { status: 200, json: { object: 'list', has_more: true, next_cursor: 'c2', results: [{ object: 'page', id: hyphenated(ROW1), properties: titled('a') }] } },
      { status: 200, json: { object: 'list', has_more: false, results: [{ object: 'page', id: hyphenated(ROW2), properties: titled('b') }] } },
    ]
    routes[`POST /data_sources/${DS}/query`] = pages
    const { client, calls } = clientOver(routes)
    const walk = await walkGovernance(client, ROOT)
    expect(walk.nodes.filter((n) => n.kind === 'row').map((n) => n.id)).toEqual([ROW1, ROW2])
    expect(JSON.parse(calls.filter((c) => c.method === 'POST')[1]!.body!)).toEqual({ page_size: 100, start_cursor: 'c2' })
  })
})

describe('walkGovernance: answers that must not pass as a finished tree', () => {
  it('a 400 on a page or a query leaves the tree incomplete; on an unknown block it is unsupported', async () => {
    const page400 = governanceTree()
    page400[`GET /pages/${CHILD}`] = notionError(400, 'validation_error')
    const a = await walkGovernance(clientOver(page400).client, ROOT)
    expect(a.notRead.find((r) => r.id === CHILD)?.reason).toBe('error')
    expect(a.treeComplete, 'mutation: a 400 counted as reached').toBe(false)
    const query400 = governanceTree()
    query400[`POST /data_sources/${DS}/query`] = notionError(400, 'validation_error')
    expect((await walkGovernance(clientOver(query400).client, ROOT)).treeComplete).toBe(false)
    const block400 = governanceTree()
    block400[`GET /pages/${BLOCK}/markdown`] = notionError(400, 'validation_error')
    const c = await walkGovernance(clientOver(block400).client, ROOT)
    expect(c.notRead.find((r) => r.id === BLOCK)?.reason).toBe('unsupported')
    expect(c.treeComplete).toBe(true)
  })

  it('an answer without its markdown is an error, never an empty page', async () => {
    const routes = governanceTree()
    routes[`GET /pages/${ROOT}/markdown`] = { status: 200, json: { object: 'page_markdown' } }
    expect((await walkGovernance(clientOver(routes).client, ROOT)).rootFailure, 'mutation: a missing markdown read as empty').toBe('bad_response')
    const child = governanceTree()
    child[`GET /pages/${GRAND}/markdown`] = { status: 200, json: {} }
    const walk = await walkGovernance(clientOver(child).client, ROOT)
    expect(walk.notRead.find((r) => r.id === GRAND)?.reason).toBe('error')
    expect(walk.treeComplete).toBe(false)
  })

  it('a block or a data source as the start is read as one', async () => {
    const block = await walkGovernance(clientOver(governanceTree()).client, BLOCK, { maxDepth: 0, rootKind: 'block' })
    expect(block.nodes.map((n) => [n.id, n.text])).toEqual([[BLOCK, 'Synced text.']])
    const ds = await walkGovernance(clientOver(governanceTree()).client, DS, { maxDepth: 0, rootKind: 'data_source' })
    expect(ds.nodes.map((n) => n.id), 'mutation: every start read as a page').toEqual([DS])
    expect(ds.frontier.map((f) => f.id)).toEqual([ROW1, ROW2])
  })
})

describe('placeUnderRoot: the way up through parent', () => {
  const up: Record<string, Route> = {
    [`GET /blocks/${GRAND}`]: { status: 200, json: { object: 'block', parent: { type: 'page_id', page_id: hyphenated(CHILD) } } },
    [`GET /blocks/${CHILD}`]: { status: 200, json: { object: 'block', parent: { type: 'page_id', page_id: hyphenated(ROOT) } } },
    [`GET /blocks/${ROW1}`]: { status: 200, json: { object: 'block', parent: { type: 'data_source_id', data_source_id: hyphenated(DS), database_id: hyphenated(DB) } } },
    [`GET /databases/${DB}`]: { status: 200, json: { object: 'database', parent: { type: 'page_id', page_id: hyphenated(ROOT) } } },
    [`GET /blocks/${nid(60)}`]: { status: 200, json: { object: 'block', parent: { type: 'workspace', workspace: true } } },
  }

  it('a page, and a row through its database, are inside; a page under the workspace is outside; a 404 is unknown', async () => {
    expect((await placeUnderRoot(clientOver(up).client, ROOT, GRAND)).where).toBe('inside')
    expect((await placeUnderRoot(clientOver(up).client, ROOT, ROW1)).where, 'mutation: a data_source parent not followed to its database').toBe('inside')
    expect((await placeUnderRoot(clientOver(up).client, ROOT, nid(60))).where).toBe('outside')
    expect((await placeUnderRoot(clientOver(up).client, ROOT, RESTRICTED)).where, 'mutation: a page Notion does not show taken as inside').toBe('unknown')
  })

  it('stops after its hop limit', async () => {
    const loop = { [`GET /blocks/${GRAND}`]: { status: 200, json: { parent: { type: 'page_id', page_id: hyphenated(GRAND) } } } }
    expect((await placeUnderRoot(clientOver(loop).client, ROOT, GRAND, 3)).where).toBe('unknown')
  })

  it('a missing page is told as missing even when the data source try answers 400, and only the first step tries it', async () => {
    const missing = { [`GET /data_sources/${GRAND}`]: notionError(400, 'validation_error') }
    expect((await placeUnderRoot(clientOver(missing).client, ROOT, GRAND)).failure, 'mutation: the 400 of the data source try reported').toBe('not_found')
    const above = { [`GET /blocks/${GRAND}`]: { status: 200, json: { type: 'child_page', parent: { type: 'page_id', page_id: hyphenated(CHILD) } } } }
    const { client, calls } = clientOver(above)
    expect(await placeUnderRoot(client, ROOT, GRAND)).toEqual({ where: 'unknown', kind: 'page', failure: 'not_found' })
    expect(calls.map((c) => c.path.replace(/^\/v1/, '')), 'mutation: every step tries the data source too').toEqual([`/blocks/${GRAND}`, `/blocks/${CHILD}`])
    const rejected = { [`GET /blocks/${GRAND}`]: notionError(400, 'validation_error'), [`GET /databases/${GRAND}`]: notionError(400, 'validation_error') }
    expect((await placeUnderRoot(clientOver(rejected).client, ROOT, GRAND)).failure, 'mutation: a 400 told as a missing page').toBe('invalid')
  })

  it('says what the first step was: a page, a database or another block', async () => {
    const typed = {
      [`GET /blocks/${GRAND}`]: { status: 200, json: { type: 'child_page', parent: { type: 'page_id', page_id: hyphenated(ROOT) } } },
      [`GET /blocks/${BLOCK}`]: { status: 200, json: { type: 'synced_block', parent: { type: 'page_id', page_id: hyphenated(ROOT) } } },
      [`GET /blocks/${DB}`]: { status: 200, json: { type: 'child_database', parent: { type: 'page_id', page_id: hyphenated(ROOT) } } },
    }
    expect(await placeUnderRoot(clientOver(typed).client, ROOT, GRAND)).toEqual({ where: 'inside', kind: 'page', failure: null })
    expect(await placeUnderRoot(clientOver(typed).client, ROOT, BLOCK), 'mutation: every first step taken as a page').toEqual({ where: 'inside', kind: 'block', failure: null })
    expect(await placeUnderRoot(clientOver(typed).client, ROOT, DB)).toEqual({ where: 'inside', kind: 'database', failure: null })
  })
})

describe('the markdown Notion sends', () => {
  it('ids come from Notion links only, the block id from the fragment', () => {
    expect(idFromNotionUrl(`https://app.notion.com/p/${ROOT}`)).toBe(ROOT)
    expect(idFromNotionUrl(`https://www.notion.so/Title-${ROOT}`)).toBe(ROOT)
    expect(idFromNotionUrl(`https://app.notion.com/p/${ROOT}#${hyphenated(BLOCK)}`, true)).toBe(BLOCK)
    expect(idFromNotionUrl(`https://evil.example/p/${ROOT}`), 'mutation: any host accepted').toBeNull()
    expect(idFromNotionUrl(`collection://${hyphenated(DS)}`)).toBe(DS)
  })

  it('code nested the way Notion writes it, in a toggle, in lists or around an inner fence, is still code', () => {
    const fake = (n: number): string => `<page url="https://app.notion.com/p/${nid(90 + n)}">x</page>`
    const measured = [
      '<toggle>', 'Toggle', '', '```html', fake(0), '```', '</toggle>', '',
      '- Item', '  ```html', `  ${fake(1)}`, '  ```', '',
      '1. Step', '   ```html', `   ${fake(2)}`, '   ```', '',
      '- Level one', '  - Level two', '    ```html', `    ${fake(3)}`, '    ```', '',
      '````markdown', 'Example', '```bash', 'echo hi', '```', fake(4), '````', '',
      '- Tabbed', '\t\t~~~', `\t\t<unknown url="https://app.notion.com/p/${ROOT}#${hyphenated(nid(95))}" alt="x"/>`, '\t\t~~~', '',
      pageTag(CHILD, 'After the code'),
    ].join('\n')
    const found = scanMarkdown(measured)
    expect(found.pages.map((p) => p.id), 'mutation: only fences with up to three spaces seen as code').toEqual([CHILD])
    expect(found.unknown).toEqual([])
    expect(scanMarkdown(`- Item\n  ${pageTag(GRAND, 'Nested child')}`).pages.map((p) => p.id), 'a nested child outside code is still a child').toEqual([GRAND])
  })

  it('inline code at the start of a line is not a fence, and a fence closes only at its own indent', () => {
    const inline = ['- a', '  - b', '    ```` ``` ```` opens a fenced block.', pageTag(CHILD, 'Real child')].join('\n')
    expect(scanMarkdown(inline).pages.map((p) => p.id), 'mutation: a backtick fence opened by a line holding more backticks').toEqual([CHILD])
    const docstring = ['```', 'def f():', '    ```', `    <page url="https://app.notion.com/p/${nid(94)}">Fake</page>`, '```', pageTag(CHILD, 'Real child')].join('\n')
    expect(scanMarkdown(docstring).pages.map((p) => p.id), 'mutation: a fence closed by a line indented further than its opening').toEqual([CHILD])
    const tildes = ['```', '~~~', `<page url="https://app.notion.com/p/${nid(93)}">Fake</page>`, '```', pageTag(CHILD, 'Real child')].join('\n')
    expect(scanMarkdown(tildes).pages.map((p) => p.id), 'mutation: a backtick fence closed by tildes').toEqual([CHILD])
    const sections = notionSections('Page', [...docstring.split('\n').slice(0, 5), '# After', 'body'].join('\n'))
    expect(sections.map((x) => x.heading), 'mutation: sections and child pages read fences differently').toEqual(['Page', 'After'])
  })

  it('scanMarkdown finds pages, databases and unknown blocks with their alt', () => {
    const found = scanMarkdown([pageTag(CHILD, 'A'), databaseTag(DB, 'B', DS), unknownTag(ROOT, BLOCK, 'breadcrumb')].join('\n'))
    expect(found.pages).toEqual([{ id: CHILD, title: 'A' }])
    expect(found.databases).toEqual([{ id: DB, title: 'B' }])
    expect(found.unknown).toEqual([{ id: BLOCK, alt: 'breadcrumb' }])
  })

  it('sections split on # to ####, the text before the first heading is headed by the page title, and code is not split', () => {
    const sections = notionSections('Page', ['Before.', '# One', 'a', '```', '# not a heading', '```', '#### Four', 'b', '##### Five', 'c'].join('\n'))
    expect(sections.map((s) => [s.level, s.heading])).toEqual([
      [0, 'Page'],
      [1, 'One'],
      [4, 'Four'],
    ])
    expect(sections[1]!.body).toContain('# not a heading')
    expect(sections[2]!.body).toBe('b\n##### Five\nc')
    expect(notionSections('Page', '# Only\nx').map((s) => s.heading), 'mutation: an empty preamble kept').toEqual(['Only'])
    expect(notionSections('Page', '## Use C#\nx\n## Closed ##\ny').map((s) => s.heading), 'mutation: a # that ends the title taken as a closing mark').toEqual(['Use C#', 'Closed'])
  })

  it('properties become text by type, people by id, files by name, sorted by name', () => {
    const text = propertiesText({
      Z: { type: 'people', people: [{ id: 'u1', name: 'Someone' }] },
      A: { type: 'files', files: [{ name: 'spec.pdf', file: { url: 'https://prod-files-secure.s3/x' } }] },
      M: { type: 'multi_select', multi_select: [{ name: 'x' }, { name: 'y' }] },
      C: { type: 'checkbox', checkbox: true },
      D: { type: 'date', date: { start: '2026-01-01', end: null } },
    })
    expect(text).toBe('A: spec.pdf\nC: yes\nD: 2026-01-01\nM: x, y\nZ: u1')
  })

  it('formulas and rollups keep their value', () => {
    const text = propertiesText({
      F: { type: 'formula', formula: { type: 'string', string: 'kebab-case' } },
      G: { type: 'formula', formula: { type: 'boolean', boolean: false } },
      R: { type: 'rollup', rollup: { type: 'number', number: 3 } },
      S: { type: 'rollup', rollup: { type: 'array', array: [{ type: 'rich_text', rich_text: [{ plain_text: 'a' }] }, { type: 'title', title: [{ plain_text: 'b' }] }] } },
    })
    expect(text, 'mutation: a formula or rollup value lost').toBe('F: kebab-case\nG: no\nR: 3\nS: a, b')
  })
})

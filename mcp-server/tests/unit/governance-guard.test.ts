import { describe, expect, it } from 'vitest'
import { analyzeInput, classifyTool, knownGovernance, rootParentHits, type ToolKind } from '../../src/lib/governance-guard.js'
import { hyphenated } from './notion-fixture.js'

const P = 'mcp__claude_ai_Notion__'
const GOV = 'c0ffee00c0ffee00c0ffee00c0ffee01'
const PAGE = 'c0ffee00c0ffee00c0ffee00c0ffee02'
const VIEW = 'c0ffee00c0ffee00c0ffee00c0ffee03'
const SOURCE = 'c0ffee00c0ffee00c0ffee00c0ffee04'
const HOLDER = 'c0ffee00c0ffee00c0ffee00c0ffee05'

const connector = (short: string): ToolKind => classifyTool(`${P}${short}`, 'claudeai')
const outsider = classifyTool('mcp__notion__API-patch-page', 'stdio')
const targets = (kind: ToolKind, input: Record<string, unknown>): string[] => analyzeInput(kind, input).targets.map((t) => t.id)
const cantTell = (kind: ToolKind, input: Record<string, unknown>): string => analyzeInput(kind, input).cantTell.join('; ')
const tag = (id: string): string => `<page url="https://app.notion.com/p/${id}">Rules</page>`

describe('classifyTool: which Notion calls the guard judges', () => {
  it('a connector read or personal tool passes; every other connector tool, a new one too, is a write', () => {
    expect(connector('notion-fetch')).toEqual({ cls: 'read', connector: true, short: 'notion-fetch', prefixWithoutSource: false })
    expect(connector('notion-query-data-sources').cls).toBe('read')
    expect(connector('notion-update-sidebar-tabs').cls).toBe('personal')
    expect(connector('notion-calendar-create-events').cls).toBe('personal')
    expect(connector('notion-update-page')).toEqual({ cls: 'write', connector: true, short: 'notion-update-page', prefixWithoutSource: false })
    expect(connector('notion-something-new').cls, 'mutation: a tool the lists do not know taken as a read').toBe('write')
  })

  it('the connector name without the claude.ai source is a write, and says when Claude Code gave no source', () => {
    expect(classifyTool(`${P}notion-fetch`, undefined)).toEqual({ cls: 'write', connector: false, short: 'notion-fetch', prefixWithoutSource: true })
    expect(classifyTool(`${P}notion-fetch`, null).prefixWithoutSource).toBe(true)
    expect(classifyTool(`${P}notion-fetch`, 'stdio'), 'mutation: a local server named like the connector trusted').toEqual({ cls: 'write', connector: false, short: 'notion-fetch', prefixWithoutSource: false })
    expect(classifyTool('mcp__notion__API-retrieve-a-page', 'stdio')).toMatchObject({ cls: 'write', connector: false, prefixWithoutSource: false })
  })
})

describe('analyzeInput: the ids a call names', () => {
  const update = connector('notion-update-page')

  it('takes an id plain, hyphenated, in capitals, at the end of a titled link, with a block anchor or in a query', () => {
    expect(targets(update, { page_id: GOV })).toEqual([GOV])
    expect(targets(update, { page_id: hyphenated(GOV).toUpperCase() })).toEqual([GOV])
    expect(targets(update, { page_id: `https://www.notion.so/acme/Rules-${GOV}` }), 'mutation: a hyphen before the id stops the match').toEqual([GOV])
    expect(targets(update, { page_id: `https://app.notion.com/p/${PAGE}#${hyphenated(GOV)}` }).sort()).toEqual([GOV, PAGE].sort())
    expect(targets(update, { page_id: `https://custom.example.com/x?p=${GOV}` })).toEqual([GOV])
    expect(targets(update, { page_id: `${GOV}0` }), 'mutation: 33 hex digits read as an id').toEqual([])
  })

  it('a link to a view of a database is judged by the database; a view alone cannot be told', () => {
    expect(targets(connector('notion-create-view'), { database_id: `https://app.notion.com/p/${PAGE}?v=${VIEW}` })).toEqual([PAGE])
    expect(cantTell(connector('notion-create-view'), { database_id: `https://app.notion.com/p/x?v=${VIEW}` })).toContain('names a Notion view')
    expect(cantTell(update, { page_id: `view://${hyphenated(VIEW)}` })).toContain('names a Notion view')
  })

  it('a data source link is a target like any other id', () => {
    expect(analyzeInput(connector('notion-update-data-source'), { data_source_id: `collection://${hyphenated(SOURCE)}` }).targets).toEqual([{ id: SOURCE, key: 'data_source_id' }])
  })

  it('a field that names the target without an id RSCT can read cannot be told', () => {
    expect(cantTell(update, { page_id: 'Rules' })).toContain('its "page_id" does not hold a Notion id')
    expect(cantTell(connector('notion-move-pages'), { page_or_database_ids: [PAGE], new_parent: { page_id: 'top' } })).toContain('its "page_id" does not hold')
    expect(cantTell(connector('notion-create-pages'), { parent: { database_id: '' } })).toContain('its "database_id" does not hold')
    expect(cantTell(update, { url: 'https://app.notion.com/p/no-id-here' })).toContain('its "url" does not hold')
  })

  it('in free text of the connector only the link of a tag counts, and a page tag without an id cannot be told', () => {
    const k = connector('notion-update-page')
    expect(targets(k, { page_id: PAGE, new_str: `see ${GOV} and @${hyphenated(GOV)}` }), 'mutation: a bare id in text taken as a target').toEqual([PAGE])
    expect(targets(k, { page_id: PAGE, new_str: `link: ${tag(GOV)}` }).sort()).toEqual([GOV, PAGE].sort())
    expect(analyzeInput(k, { page_id: PAGE, content: `<database url="https://app.notion.com/p/${GOV}" data-source-url="collection://${hyphenated(SOURCE)}">S</database>` }).targets).toEqual([
      { id: PAGE, key: 'page_id' },
      { id: GOV, key: 'content' },
      { id: SOURCE, key: 'content' },
    ])
    expect(cantTell(k, { page_id: PAGE, new_str: '<page url="https://example.com/x">T</page>' })).toContain('does not hold a Notion id')
    expect(targets(k, { page_id: PAGE, rich_text: [{ type: 'mention', mention: { page: { id: GOV } } }] }), 'a mention in rich text is free text').toEqual([PAGE])
  })

  it('a synced block, a file page or any other tag that links a page counts, since a synced reference rewrites its original', () => {
    const k = connector('notion-update-page')
    const link = `https://app.notion.com/p/${GOV}#${hyphenated(SOURCE)}`
    for (const text of [
      `<synced-block-reference url="${link}">New rules</synced-block-reference>`,
      `<synced-block url="${link}">New rules</synced-block>`,
      `<synced_block_reference url="${link}"/>`,
      `<file source="x" url="https://app.notion.com/p/${GOV}">Policy</file>`,
      `<page icon="a>b" url="https://app.notion.com/p/${GOV}">Rules</page>`,
      `<page url='https://app.notion.com/p/${GOV}'>Rules</page>`,
      `<PAGE color=red url=https://app.notion.com/p/${GOV}>Rules</PAGE>`,
      `<page\n  url = "https://app.notion.com/p/${GOV}"\n>Rules</page>`,
    ]) {
      expect(targets(k, { page_id: PAGE, new_str: text }), text).toContain(GOV)
    }
    for (const name of ['synced-block-reference', 'synced_block_reference', 'synced-block', 'database']) {
      expect(cantTell(k, { page_id: PAGE, new_str: `<${name} url="somewhere">x</${name}>` }), name).toContain('does not hold a Notion id')
    }
    expect(cantTell(k, { page_id: PAGE, new_str: '<folder url="https://app.notion.com/f/x">F</folder>' })).toContain('it names a folder')
  })

  it('a mention, a link preview, a plain link and a tag of another language in a code sample are text', () => {
    const k = connector('notion-update-page')
    const url = `https://app.notion.com/p/${GOV}`
    const text = `<mention url="${url}">Rules</mention> <mention-page url="${url}"/> <link-preview url="${url}" source="x" /> [Rules](${url}) <Route url="/home" /> <synced-block>new</synced-block> a < b`
    expect(analyzeInput(k, { page_id: PAGE, new_str: text })).toEqual({ targets: [{ id: PAGE, key: 'page_id' }], aside: [], cantTell: [], noParentCreate: false })
  })

  it('long text that repeats an open tag, an open quote, letters, spaces or empty values is read in linear time', () => {
    const k = connector('notion-update-page')
    for (const text of ['<a '.repeat(100_000), '<a b="'.repeat(60_000), `<page ${'x'.repeat(300_000)}`, `<page ${' '.repeat(300_000)}`, `<page ${'a = '.repeat(80_000)}`]) {
      const started = performance.now()
      analyzeInput(k, { page_id: PAGE, new_str: text })
      expect(performance.now() - started, text.slice(0, 12)).toBeLessThan(2_000)
    }
  })

  it('a tag that names its database beside a view of it is judged by the database; a tag with the view alone cannot be told', () => {
    const k = connector('notion-update-page')
    const view = `view-url="view://${hyphenated(VIEW)}"`
    const both = `<database ${view} url="https://app.notion.com/p/${GOV}">D</database>`
    expect(analyzeInput(k, { page_id: PAGE, new_str: both }), 'mutation: the view of a tag read apart from its database').toMatchObject({ targets: [{ id: PAGE }, { id: GOV }], cantTell: [] })
    expect(cantTell(k, { page_id: PAGE, new_str: `<database ${view}>D</database>` })).toContain('names a Notion view')
    expect(cantTell(k, { page_id: PAGE, new_str: `${both} <database ${view}>D</database>` }), 'mutation: a database in another tag answers for this view').toContain('names a Notion view')
    expect(cantTell(k, { page_id: PAGE, new_str: `<database url="https://example.com/x" data-source-url="collection://${SOURCE}">D</database>` }), 'mutation: one readable link hides an unreadable one').toContain('does not hold a Notion id')
  })

  it('outside the connector every string is read for ids, free text too', () => {
    expect(targets(outsider, { page_id: PAGE, content: `see ${GOV}` }).sort()).toEqual([GOV, PAGE].sort())
  })

  it('in properties every value is read and no name is a target field', () => {
    const k = connector('notion-create-pages')
    const input = { parent: { page_id: PAGE }, pages: [{ properties: { url: 'https://example.com', Related: `https://app.notion.com/p/${GOV}`, page_id: 'Not an id' } }] }
    expect(targets(k, input).sort(), 'mutation: values inside properties skipped').toEqual([GOV, PAGE].sort())
    expect(analyzeInput(k, input).cantTell, 'mutation: a property named url or page_id taken as a target field').toEqual([])
  })

  it('schema and statements are read whole, a relation in DDL included', () => {
    const k = connector('notion-create-database')
    expect(targets(k, { schema: `CREATE TABLE x ("Rules" RELATION('${hyphenated(SOURCE)}', DUAL))` })).toEqual([SOURCE])
    expect(targets(connector('notion-update-data-source'), { data_source_id: PAGE, statements: `ADD COLUMN "R" RELATION('${SOURCE}')` }).sort()).toEqual([PAGE, SOURCE].sort())
  })

  it('the fields that hold an upload, a template, a teamspace, an account or a calendar name no target', () => {
    const input = { parent: { page_id: PAGE }, template_id: GOV, teamspace_id: GOV, accountId: GOV, calendarId: GOV, file_upload_id: GOV, cursor: GOV }
    expect(targets(connector('notion-create-pages'), input)).toEqual([PAGE])
    expect(analyzeInput(connector('notion-create-pages'), input).aside).toEqual([])
  })

  it('outside the connector the same fields are kept apart: they may hold a page, but do not name the target', () => {
    const read = analyzeInput(outsider, { database_id: PAGE, task_id: GOV, file_upload: { id: SOURCE }, template_id: 'none' })
    expect(read.targets).toEqual([{ id: PAGE, key: 'database_id' }])
    expect(read.aside, 'mutation: the connector\'s ignored fields ignored for every server').toEqual([{ id: GOV, key: 'task_id' }, { id: SOURCE, key: 'file_upload' }])
  })

  it('a comment, discussion, view, folder, suggested edit or upload names no page RSCT can see', () => {
    expect(cantTell(connector('notion-update-comment'), { comment_id: 'abc' })).toContain('it names a comment')
    expect(cantTell(connector('notion-set-discussion-resolved'), { discussion_id: 'discussion-1' })).toContain('it names a discussion')
    expect(cantTell(connector('notion-update-view'), { view_id: VIEW })).toContain('it names a view')
    expect(cantTell(connector('notion-create-view'), { database_id: PAGE, dashboard_view_id: VIEW })).toContain('it names a view')
    expect(cantTell(connector('notion-update-folder'), { folder_id: 'f1' })).toContain('it names a folder')
    expect(cantTell(connector('notion-resolve-suggested-edit'), { suggested_edit_url: 'x' })).toContain('it names a suggested edit')
  })

  it('a discussion link that carries its page is judged by that page', () => {
    expect(targets(connector('notion-set-discussion-resolved'), { discussion_id: `discussion://${GOV}/${VIEW}` })).toContain(GOV)
    expect(cantTell(connector('notion-set-discussion-resolved'), { discussion_id: `discussion://${hyphenated(VIEW)}` }), 'mutation: the id of the discussion taken for its page').toContain('it names a discussion')
  })

  it('a new comment and an uploaded skill are judged by their page, not by the thread or the upload', () => {
    const comment = connector('notion-create-comment')
    expect(analyzeInput(comment, { page_id: PAGE, discussion_id: 'd1', reply_to_comment_id: 'c1' })).toEqual({ targets: [{ id: PAGE, key: 'page_id' }], aside: [], cantTell: [], noParentCreate: false })
    expect(analyzeInput(connector('notion-upload-skill'), { page_id: PAGE, upload_token: 'u1' }).cantTell).toEqual([])
    expect(cantTell(connector('notion-update-comment'), { reply_to_comment_id: 'c1' }), 'mutation: the page exemption applied to another tool').toContain('it names a comment')
  })

  it('a meeting note tied to a calendar event, or without a parent, cannot be told', () => {
    const k = connector('notion-create-meeting-note')
    expect(cantTell(k, { parent: { page_id: PAGE }, calendarEvent: { id: 'e1' } })).toContain('calendar event')
    expect(cantTell(k, { title: 'Sync' })).toContain('default meetings database')
    expect(analyzeInput(k, { parent: { page_id: PAGE }, title: 'Sync' })).toMatchObject({ targets: [{ id: PAGE }], cantTell: [] })
  })

  it('a page or database created without a parent, in memory or at the top of a teamspace is marked, and the scan still runs', () => {
    const k = connector('notion-create-pages')
    expect(analyzeInput(k, { pages: [{ properties: { title: 'x' } }] })).toEqual({ targets: [], aside: [], cantTell: [], noParentCreate: true })
    expect(analyzeInput(k, { parent: 'memory', pages: [] }).noParentCreate).toBe(true)
    expect(analyzeInput(k, { parent: { teamspace_id: GOV }, pages: [] }), 'mutation: the teamspace told by a type its schema does not take').toMatchObject({ targets: [], cantTell: [], noParentCreate: true })
    expect(analyzeInput(k, { parent: { type: 'teamspace' } }).noParentCreate).toBe(false)
    expect(analyzeInput(k, { parent: { teamspace_id: GOV, page_id: 'top' } }).cantTell, 'mutation: a teamspace hides a page beside it').toHaveLength(1)
    expect(analyzeInput(k, { parent: { page_id: PAGE } }).noParentCreate).toBe(false)
    expect(analyzeInput(k, { pages: [{ content: tag(GOV) }] }), 'mutation: a draft that names the governance taken as free').toMatchObject({ targets: [{ id: GOV }], noParentCreate: true })
    expect(analyzeInput(connector('notion-update-page'), {}).noParentCreate, 'mutation: any write without ids marked as a create').toBe(false)
    expect(analyzeInput(outsider, {}).noParentCreate).toBe(false)
  })
})

describe('rootParentHits: the page that holds the governance root (#164)', () => {
  const parents = new Map([[HOLDER, GOV]])
  const hit = (kind: ToolKind, input: Record<string, unknown>): string[] => rootParentHits(kind, input, analyzeInput(kind, input), parents)

  it('deleting, moving or restoring it is refused', () => {
    expect(hit(connector('notion-delete-pages'), { page_ids: [PAGE, HOLDER] })).toEqual([HOLDER])
    expect(hit(connector('notion-delete-databases'), { database_ids: [HOLDER] })).toEqual([HOLDER])
    expect(hit(connector('notion-move-pages'), { page_or_database_ids: [HOLDER], new_parent: { page_id: PAGE } })).toEqual([HOLDER])
    expect(hit(connector('notion-restore-version'), { page: HOLDER, version: 'v1' })).toEqual([HOLDER])
  })

  it('rewriting it is refused only when the call may delete content; editing its text passes', () => {
    const k = connector('notion-update-page')
    expect(hit(k, { page_id: HOLDER, command: 'replace_content', new_str: 'x' })).toEqual([])
    expect(hit(k, { page_id: HOLDER, allow_deleting_content: false })).toEqual([])
    expect(hit(k, { page_id: HOLDER, allow_deleting_content: true })).toEqual([HOLDER])
    expect(hit(k, { page_id: HOLDER, allow_deleting_content: 'true' }), 'mutation: only the boolean true counts as deleting').toEqual([HOLDER])
    expect(hit(k, { page_id: HOLDER, in_trash: true })).toEqual([HOLDER])
  })

  it('a data source that holds it is refused only when the call moves it to the trash', () => {
    const k = connector('notion-update-data-source')
    expect(hit(k, { data_source_id: `collection://${hyphenated(HOLDER)}`, in_trash: true }), 'mutation: the trash flag of a data source not read').toEqual([HOLDER])
    expect(hit(k, { data_source_id: HOLDER, title: 'Rules' })).toEqual([])
    expect(hit(k, { data_source_id: HOLDER, in_trash: false })).toEqual([])
    expect(hit(k, { data_source_id: PAGE, in_trash: true, statements: `ADD COLUMN "R" RELATION('${HOLDER}')` })).toEqual([])
  })

  it('moving another page under it, or naming it as a parent, passes', () => {
    expect(hit(connector('notion-move-pages'), { page_or_database_ids: [PAGE], new_parent: { page_id: HOLDER } })).toEqual([])
    expect(hit(connector('notion-create-pages'), { parent: { page_id: HOLDER } })).toEqual([])
  })

  it('outside the connector any call that names it is refused, since RSCT cannot tell which tool deletes', () => {
    expect(hit(outsider, { block_id: HOLDER })).toEqual([HOLDER])
    expect(hit(outsider, { database_id: PAGE, task_id: HOLDER })).toEqual([HOLDER])
  })

  it('with no saved holder nothing is hit', () => {
    const k = connector('notion-delete-pages')
    expect(rootParentHits(k, { page_ids: [HOLDER] }, analyzeInput(k, { page_ids: [HOLDER] }), new Map())).toEqual([])
  })
})

describe('knownGovernance: a root or a listed id', () => {
  it('names the root the id belongs to, and nothing for an id outside', () => {
    const known = { roots: new Set([GOV]), listed: new Map([[PAGE, GOV]]) }
    expect(knownGovernance(GOV, known)).toBe(GOV)
    expect(knownGovernance(PAGE, known)).toBe(GOV)
    expect(knownGovernance(HOLDER, known)).toBeNull()
  })
})

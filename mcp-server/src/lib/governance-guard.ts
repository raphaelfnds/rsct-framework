export const NOTION_CONNECTOR_PREFIX = 'mcp__claude_ai_Notion__'
export const NOTION_CONNECTOR_SOURCE = 'claudeai'

const CONNECTOR_READS: ReadonlySet<string> = new Set([
  'notion-calendar-list-calendar-resources',
  'notion-calendar-list-calendars',
  'notion-calendar-list-contacts',
  'notion-calendar-list-coworkers-events',
  'notion-calendar-list-events',
  'notion-download-attachment',
  'notion-download-skill',
  'notion-fetch',
  'notion-get-async-task',
  'notion-get-comments',
  'notion-get-context',
  'notion-get-enabled-skills',
  'notion-get-file-content',
  'notion-get-file-download-urls',
  'notion-get-groups',
  'notion-get-self',
  'notion-get-setup-guide',
  'notion-get-sidebar-tabs',
  'notion-get-suggested-edit',
  'notion-get-teams',
  'notion-get-tool-access',
  'notion-get-users',
  'notion-get-version-changes',
  'notion-list-page-backlinks',
  'notion-list-pages',
  'notion-memory-search',
  'notion-query-data-sources',
  'notion-search',
  'notion-view-version',
])

const CONNECTOR_PERSONAL: ReadonlySet<string> = new Set([
  'notion-calendar-cancel-events',
  'notion-calendar-create-events',
  'notion-calendar-update-events',
  'notion-complete-mcp-setup',
  'notion-create-attachment',
  'notion-create-file-upload',
  'notion-update-page-favorites',
  'notion-update-sidebar-tabs',
  'notion-update-skill-settings',
])

const FREE_TEXT_KEYS: ReadonlySet<string> = new Set([
  'anchor',
  'comment',
  'content',
  'context',
  'customName',
  'description',
  'emoji',
  'eventSummary',
  'filename',
  'icon',
  'intent',
  'label',
  'location',
  'markdown',
  'name',
  'new_str',
  'new_text',
  'old_str',
  'old_text',
  'query',
  'rich_text',
  'selection_with_ellipsis',
  'summary',
  'title',
])

const IGNORED_KEYS: ReadonlySet<string> = new Set([
  'accountId',
  'calendarEvent',
  'calendarId',
  'cursor',
  'eventId',
  'file_upload',
  'file_upload_id',
  'file_upload_ids',
  'source_file_id',
  'task_id',
  'teamspace_id',
  'teamspace_ids',
  'template_id',
  'workspace',
])

const INDIRECT_KEYS: ReadonlyMap<string, string> = new Map([
  ['comment_id', 'a comment'],
  ['reply_to_comment_id', 'a comment'],
  ['discussion_id', 'a discussion'],
  ['view_id', 'a view'],
  ['dashboard_view_id', 'a view'],
  ['viewId', 'a view'],
  ['viewUrl', 'a view'],
  ['folder_id', 'a folder'],
  ['suggested_edit_url', 'a suggested edit'],
  ['upload_token', 'an upload'],
])

const TARGET_KEYS: ReadonlySet<string> = new Set([
  'data_source_id',
  'databaseUrl',
  'database_id',
  'database_ids',
  'meetingNote',
  'page',
  'page_id',
  'page_ids',
  'page_or_database_ids',
  'page_url',
  'parent_page_id',
  'url',
])

const JUDGED_BY_PAGE: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['notion-create-comment', new Set(['discussion_id', 'reply_to_comment_id'])],
  ['notion-upload-skill', new Set(['upload_token'])],
])

const CREATES_WITHOUT_PARENT: ReadonlySet<string> = new Set(['notion-create-pages', 'notion-create-database'])

const ROOT_PARENT_DESTRUCTIVE: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['notion-delete-pages', new Set(['page_ids'])],
  ['notion-delete-databases', new Set(['database_ids'])],
  ['notion-move-pages', new Set(['page_or_database_ids'])],
  ['notion-restore-version', new Set(['page'])],
  ['notion-update-data-source', new Set(['data_source_id'])],
  ['notion-update-page', new Set(['page_id'])],
])

const DELETES_ONLY_WITH_FLAG: ReadonlySet<string> = new Set(['notion-update-data-source', 'notion-update-page'])
const DELETING_FLAGS = ['allow_deleting_content', 'in_trash'] as const

const ID = /(view:\/\/|[?&]v=)?(?<![0-9A-Fa-f])([0-9A-Fa-f]{8}-?[0-9A-Fa-f]{4}-?[0-9A-Fa-f]{4}-?[0-9A-Fa-f]{4}-?[0-9A-Fa-f]{12})(?![0-9A-Fa-f])/g
const TAG_OPEN = /<([a-z][a-z0-9_-]*)/gi
const TAG_ATTRIBUTE = /\s*(?:([a-z][a-z0-9_-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?|[^\s<>a-z])/iy
const LINK_ATTRIBUTES: ReadonlySet<string> = new Set(['url', 'data-source-url', 'view-url'])
const TEXT_TAG = /^(?:mention(?:-.*)?|link-preview)$/
const ENTITY_TAGS: ReadonlySet<string> = new Set(['page', 'database', 'synced-block', 'synced-block-reference'])

export type ToolClass = 'read' | 'personal' | 'write'

export interface ToolKind {
  cls: ToolClass
  connector: boolean
  short: string
  prefixWithoutSource: boolean
}

export function classifyTool(name: string, source: unknown): ToolKind {
  const prefixed = name.startsWith(NOTION_CONNECTOR_PREFIX)
  const connector = prefixed && source === NOTION_CONNECTOR_SOURCE
  const short = prefixed ? name.slice(NOTION_CONNECTOR_PREFIX.length) : name
  if (!connector) return { cls: 'write', connector: false, short, prefixWithoutSource: prefixed && (source === undefined || source === null) }
  if (CONNECTOR_READS.has(short)) return { cls: 'read', connector: true, short, prefixWithoutSource: false }
  if (CONNECTOR_PERSONAL.has(short)) return { cls: 'personal', connector: true, short, prefixWithoutSource: false }
  return { cls: 'write', connector: true, short, prefixWithoutSource: false }
}

export interface Target {
  id: string
  key: string
}

export interface Analysis {
  targets: Target[]
  aside: Target[]
  cantTell: string[]
  noParentCreate: boolean
}

interface Token {
  id: string
  view: boolean
}

function tokens(text: string): Token[] {
  const out: Token[] = []
  for (const m of text.matchAll(ID)) {
    const hex = (m[2] as string).replace(/-/g, '').toLowerCase()
    if (!/^[0-9a-f]{32}$/.test(hex)) continue
    out.push({ id: hex, view: m[1] !== undefined })
  }
  const plain = out.filter((t) => !t.view)
  return plain.length > 0 ? plain : out
}

interface TagLinks {
  tag: string
  urls: string[]
}

function tagLinks(text: string): TagLinks[] {
  const links: TagLinks[] = []
  for (const open of text.matchAll(TAG_OPEN)) {
    const tag = (open[1] as string).toLowerCase().replace(/_/g, '-')
    if (TEXT_TAG.test(tag)) continue
    const urls: string[] = []
    TAG_ATTRIBUTE.lastIndex = open.index + open[0].length
    for (let m = TAG_ATTRIBUTE.exec(text); m !== null; m = TAG_ATTRIBUTE.exec(text)) {
      const value = m[2] ?? m[3] ?? m[4]
      if (m[1] !== undefined && value !== undefined && LINK_ATTRIBUTES.has(m[1].toLowerCase())) urls.push(value)
    }
    if (urls.length > 0) links.push({ tag, urls })
  }
  return links
}

export function analyzeInput(kind: ToolKind, input: Record<string, unknown>): Analysis {
  const analysis: Analysis = { targets: [], aside: [], cantTell: [], noParentCreate: false }
  const judgedByPage = kind.connector ? (JUDGED_BY_PAGE.get(kind.short) ?? new Set<string>()) : new Set<string>()
  const seen = new Set<string>()
  const addTarget = (t: Token, key: string): void => {
    const mark = `${key} ${t.id}`
    if (seen.has(mark)) return
    seen.add(mark)
    analysis.targets.push({ id: t.id, key })
  }
  const cannot = (why: string): void => {
    if (!analysis.cantTell.includes(why)) analysis.cantTell.push(why)
  }
  const fromValue = (text: string, key: string, known: boolean): void => {
    const found = tokens(text)
    if (found.length === 0) {
      if (known) cannot(`its "${key}" does not hold a Notion id or link RSCT can read`)
      return
    }
    if (found.every((t) => t.view)) {
      cannot('it names a Notion view, and RSCT cannot tell which database a view belongs to')
      return
    }
    for (const t of found) addTarget(t, key)
  }
  const fromText = (text: string, key: string): void => {
    for (const link of tagLinks(text)) {
      if (link.tag === 'folder') {
        cannot('it names a folder, and RSCT cannot tell which page a folder belongs to')
        continue
      }
      const read = link.urls.map((url) => ({ url, view: tokens(url)[0]?.view }))
      const named = read.some((r) => r.view === false)
      for (const r of read) if (!named || r.view !== true) fromValue(r.url, key, ENTITY_TAGS.has(link.tag))
    }
  }
  interface Place {
    key: string
    parentKey: string
    inProperties: boolean
    names: boolean
    inText: boolean
  }
  const walk = (value: unknown, at: Place): void => {
    if (typeof value === 'string') {
      if (at.inText) {
        fromText(value, at.key)
        return
      }
      const known = !at.inProperties && (TARGET_KEYS.has(at.key) || ((at.parentKey === 'parent' || at.parentKey === 'new_parent') && /_id$/.test(at.key)))
      fromValue(value, at.key, known)
      return
    }
    if (Array.isArray(value)) {
      for (const item of value) walk(item, { ...at, names: false })
      return
    }
    if (value === null || typeof value !== 'object') return
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (at.names) {
        walk(v, { key: k, parentKey: at.key, inProperties: true, names: false, inText: false })
        continue
      }
      if (IGNORED_KEYS.has(k)) {
        if (!kind.connector) for (const t of tokens(JSON.stringify(v) ?? '')) analysis.aside.push({ id: t.id, key: k })
        continue
      }
      if (!at.inProperties && judgedByPage.has(k)) continue
      const indirect = INDIRECT_KEYS.get(k)
      if (indirect !== undefined) {
        const discussion = typeof v === 'string' && /^discussion:\/\//.test(v) ? tokens(v) : []
        if (k === 'discussion_id' && discussion.length > 1) {
          for (const t of discussion) addTarget(t, k)
          continue
        }
        if (v !== undefined && v !== null) cannot(`it names ${indirect}, and RSCT cannot tell which page ${indirect} belongs to`)
        continue
      }
      const entering = !at.inProperties && k === 'properties'
      const text = !at.inProperties && !entering && kind.connector && (at.inText || FREE_TEXT_KEYS.has(k))
      walk(v, { key: k, parentKey: at.key, inProperties: at.inProperties || entering, names: entering, inText: text })
    }
  }
  walk(input, { key: '', parentKey: '', inProperties: false, names: false, inText: false })
  if (kind.connector && kind.short === 'notion-create-meeting-note') {
    if (input.calendarEvent !== undefined && input.calendarEvent !== null) cannot('a meeting note tied to a calendar event is filed where that event\'s notes go, which RSCT cannot see')
    else if (input.parent === undefined || input.parent === null) cannot('a meeting note without a parent goes to the default meetings database, which RSCT cannot see')
  }
  if (kind.connector && CREATES_WITHOUT_PARENT.has(kind.short)) {
    const parent = input.parent
    const teamspace = parent !== null && typeof parent === 'object' && typeof (parent as Record<string, unknown>).teamspace_id === 'string'
    analysis.noParentCreate = parent === undefined || parent === null || parent === 'memory' || teamspace
  }
  return analysis
}

export function rootParentHits(kind: ToolKind, input: Record<string, unknown>, analysis: Analysis, rootParents: ReadonlyMap<string, string>): string[] {
  if (rootParents.size === 0) return []
  const hits = (keys: ReadonlySet<string> | null): string[] =>
    [...new Set([...analysis.targets, ...analysis.aside].filter((t) => (keys === null || keys.has(t.key)) && rootParents.has(t.id)).map((t) => t.id))]
  if (!kind.connector) return hits(null)
  const keys = ROOT_PARENT_DESTRUCTIVE.get(kind.short)
  if (keys === undefined) return []
  if (DELETES_ONLY_WITH_FLAG.has(kind.short) && DELETING_FLAGS.every((flag) => input[flag] === undefined || input[flag] === false)) return []
  return hits(keys)
}

export interface KnownRoots {
  roots: ReadonlySet<string>
  listed: ReadonlyMap<string, string>
}

export function knownGovernance(id: string, known: KnownRoots): string | null {
  if (known.roots.has(id)) return id
  return known.listed.get(id) ?? null
}

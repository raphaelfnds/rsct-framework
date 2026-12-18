import { createHash } from 'node:crypto'
import type { MarkdownSection } from './markdown.js'
import type { NotionClient, NotionFailure, NotionResult } from './notion-api.js'
import { canonicalNotionId, type NotionKind } from './notion-store.js'

export const NOT_READ_REASONS = ['no_access', 'in_trash', 'unsupported', 'file', 'incomplete_query', 'cap', 'error'] as const
export type NotReadReason = (typeof NOT_READ_REASONS)[number]

export interface WalkNode {
  id: string
  kind: NotionKind
  title: string
  path: string[]
  parent: string | null
  lastEdited: string | null
  text: string | null
  sha256: string | null
}

export interface NotRead {
  id: string
  kind: NotionKind
  title: string | null
  reason: NotReadReason
  failure?: NotionFailure
}

export type RootProblem = NotionFailure | 'in_trash'

export interface Frontier {
  id: string
  kind: NotionKind
  title: string | null
  parent: string | null
}

export interface WalkResult {
  root: string
  rootFailure: RootProblem | null
  rootParent: RootParent | null
  nodes: WalkNode[]
  notRead: NotRead[]
  frontier: Frontier[]
  treeComplete: boolean
  textComplete: boolean
  stoppedBy: NotionFailure | null
  requests: number
}

export interface RootParent {
  id: string
  ids: string[]
  page: boolean
}

export interface WalkOptions {
  textLimit?: number
  maxDepth?: number
  rootKind?: NotionKind
  keepText?: boolean
  onProgress?: (read: number, waiting: number) => void
}

interface Task {
  id: string
  kind: NotionKind
  title: string | null
  path: string[]
  parent: string | null
  props?: string
  edited?: string | null
}

interface Found {
  pages: Array<{ id: string; title: string }>
  databases: Array<{ id: string; title: string }>
  unknown: Array<{ id: string; alt: string | null }>
  files: number
}

const THROUGH: ReadonlySet<NotionKind> = new Set(['data_source', 'block'])
const SKIPPED_UNKNOWN = new Set(['breadcrumb', 'template', 'link_preview', 'link-preview', 'alias'])
const FENCE = /^[ \t]*(`{3,}(?!.*`)|~{3,})/
const NOTION_FILE_URL = /\b(?:https?:\/\/[^\s)"'<>]*(?:X-Amz-Signature|X-Amz-Credential|file\.notion\.so|notion-static\.com|prod-files-secure)[^\s)"'<>]*|notion-file-block:\/\/[^\s)"'<>]+)/gi
export const NOTION_FILE_PLACEHOLDER = 'notion-hosted-file'
const HIDDEN_IN_TEXT = /[\p{Cf}\u2028\u2029]/gu

interface Fence {
  char: string
  len: number
  indent: number
}

function fenceStep(line: string, fence: Fence | null): { inCode: boolean; fence: Fence | null } {
  const m = FENCE.exec(line)
  const indent = m === null ? 0 : m[0].length - m[1]!.length
  if (fence !== null) {
    const closes = m !== null && m[1]![0] === fence.char && m[1]!.length >= fence.len && line.trim() === m[1] && indent <= fence.indent + 3
    return { inCode: true, fence: closes ? null : fence }
  }
  if (m !== null) return { inCode: true, fence: { char: m[1]![0]!, len: m[1]!.length, indent } }
  return { inCode: false, fence: null }
}

function visibleText(markdown: string): string {
  const out: string[] = []
  let fence: Fence | null = null
  for (const line of markdown.split('\n')) {
    const step = fenceStep(line, fence)
    fence = step.fence
    if (step.inCode) {
      out.push('')
      continue
    }
    out.push(line.replace(/(`+)[\s\S]*?\1/g, (s) => ' '.repeat(s.length)))
  }
  return out.join('\n')
}

function attrs(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const m of text.matchAll(/([A-Za-z][\w-]*)="([^"]*)"/g)) out[m[1]!] = m[2]!
  return out
}

export function idFromNotionUrl(url: string | undefined, useFragment = false): string | null {
  if (url === undefined) return null
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  if (parsed.protocol === 'collection:') return canonicalNotionId(url.slice('collection://'.length))
  if (parsed.protocol !== 'https:' || !/(^|\.)notion\.(so|com)$/.test(parsed.hostname)) return null
  if (useFragment) return canonicalNotionId(parsed.hash.replace(/^#/, ''))
  const segment = parsed.pathname.split('/').filter((s) => s.length > 0).pop() ?? ''
  const m = /(?:^|-)([0-9a-fA-F]{32})$/.exec(segment)
  return m === null ? null : m[1]!.toLowerCase()
}

function cleanTitle(raw: string): string {
  return raw.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()
}

export function scanMarkdown(markdown: string): Found {
  const text = visibleText(markdown)
  const found: Found = { pages: [], databases: [], unknown: [], files: 0 }
  for (const m of text.matchAll(/(?<!\\)<page\s([^>]*)>([\s\S]*?)<\/page>/g)) {
    const id = idFromNotionUrl(attrs(m[1]!).url)
    if (id !== null) found.pages.push({ id, title: cleanTitle(m[2]!) })
  }
  for (const m of text.matchAll(/(?<!\\)<database\s([^>]*)>([\s\S]*?)<\/database>/g)) {
    const id = idFromNotionUrl(attrs(m[1]!).url)
    if (id !== null) found.databases.push({ id, title: cleanTitle(m[2]!) })
  }
  for (const m of text.matchAll(/(?<!\\)<unknown\s([^>]*?)\/?>/g)) {
    const a = attrs(m[1]!)
    const id = idFromNotionUrl(a.url, true)
    if (id !== null) found.unknown.push({ id, alt: a.alt ?? null })
  }
  found.files = [...text.matchAll(NOTION_FILE_URL)].length
  return found
}

export function withFilePlaceholders(markdown: string): string {
  return markdown.replace(NOTION_FILE_URL, NOTION_FILE_PLACEHOLDER)
}

export function shownText(text: string): string {
  return text.replace(HIDDEN_IN_TEXT, '')
}

export function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

export function notionSections(title: string, markdown: string): MarkdownSection[] {
  const lines = markdown.split('\n')
  const out: MarkdownSection[] = []
  let current = { level: 0, heading: title, body: [] as string[] }
  let fence: Fence | null = null
  const flush = (): void => {
    const body = current.body.join('\n').trim()
    if (current.level === 0 && body === '') return
    out.push({ level: current.level, heading: current.heading, body, excerpt: body.slice(0, 240) })
  }
  for (const line of lines) {
    const step = fenceStep(line, fence)
    fence = step.fence
    if (step.inCode) {
      current.body.push(line)
      continue
    }
    const h = /^(#{1,4})\s+(.+?)(?:\s+#+)?\s*$/.exec(line)
    if (h !== null) {
      flush()
      current = { level: h[1]!.length, heading: h[2]!.trim(), body: [] }
      continue
    }
    current.body.push(line)
  }
  flush()
  return out
}

function plain(rich: unknown): string {
  return Array.isArray(rich) ? rich.map((r) => (r !== null && typeof r === 'object' && typeof (r as Record<string, unknown>).plain_text === 'string' ? ((r as Record<string, unknown>).plain_text as string) : '')).join('') : ''
}

function idOf(v: unknown): string {
  return v !== null && typeof v === 'object' && typeof (v as Record<string, unknown>).id === 'string' ? ((v as Record<string, unknown>).id as string) : ''
}

function propertyValue(p: Record<string, unknown>): string {
  const type = typeof p.type === 'string' ? p.type : ''
  const v = p[type] as unknown
  const name = (x: unknown): string => (x !== null && typeof x === 'object' && typeof (x as Record<string, unknown>).name === 'string' ? ((x as Record<string, unknown>).name as string) : '')
  switch (type) {
    case 'title':
    case 'rich_text':
      return plain(v)
    case 'select':
    case 'status':
      return name(v)
    case 'multi_select':
      return Array.isArray(v) ? v.map(name).join(', ') : ''
    case 'checkbox':
      return v === true ? 'yes' : 'no'
    case 'boolean':
      return v === true ? 'yes' : v === false ? 'no' : ''
    case 'string':
      return typeof v === 'string' ? v : ''
    case 'number':
      return typeof v === 'number' ? String(v) : ''
    case 'url':
    case 'email':
    case 'phone_number':
    case 'created_time':
    case 'last_edited_time':
      return typeof v === 'string' ? v : ''
    case 'date': {
      const d = v as Record<string, unknown> | null
      if (d === null || typeof d !== 'object') return ''
      return [d.start, d.end].filter((x) => typeof x === 'string').join(' to ')
    }
    case 'people':
    case 'relation':
      return Array.isArray(v) ? v.map((x) => idOf(x)).filter((x) => x !== '').join(', ') : ''
    case 'created_by':
    case 'last_edited_by':
      return idOf(v)
    case 'files':
      return Array.isArray(v) ? v.map(name).join(', ') : ''
    case 'unique_id': {
      const u = v as Record<string, unknown> | null
      return u !== null && typeof u === 'object' ? `${typeof u.prefix === 'string' ? `${u.prefix}-` : ''}${String(u.number ?? '')}` : ''
    }
    case 'formula': {
      const f = v as Record<string, unknown> | null
      return f !== null && typeof f === 'object' ? propertyValue(f) : ''
    }
    case 'rollup': {
      const r = v as Record<string, unknown> | null
      if (r === null || typeof r !== 'object') return ''
      if (r.type !== 'array') return propertyValue(r)
      return Array.isArray(r.array) ? r.array.filter((x) => x !== null && typeof x === 'object').map((x) => propertyValue(x as Record<string, unknown>)).filter((x) => x !== '').join(', ') : ''
    }
    default:
      return ''
  }
}

export function propertiesText(properties: unknown): string {
  if (properties === null || typeof properties !== 'object') return ''
  return Object.entries(properties as Record<string, unknown>)
    .filter(([, p]) => p !== null && typeof p === 'object')
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, p]) => `${key}: ${propertyValue(p as Record<string, unknown>)}`)
    .join('\n')
}

function titleOf(json: Record<string, unknown>): string {
  if (Array.isArray(json.title)) return plain(json.title)
  const props = json.properties
  if (props !== null && typeof props === 'object') {
    for (const p of Object.values(props as Record<string, unknown>)) {
      if (p !== null && typeof p === 'object' && (p as Record<string, unknown>).type === 'title') return plain((p as Record<string, unknown>).title)
    }
  }
  return ''
}

function str(v: unknown): string | null {
  return typeof v === 'string' ? v : null
}

export async function walkGovernance(client: NotionClient, rootId: string, opts: WalkOptions = {}): Promise<WalkResult> {
  const result: WalkResult = { root: rootId, rootFailure: null, rootParent: null, nodes: [], notRead: [], frontier: [], treeComplete: false, textComplete: true, stoppedBy: null, requests: 0 }
  const noteRootParent = (t: Task, parent: unknown): void => {
    if (t.parent !== null) return
    const step = parentStep(parent)
    if (step === null || step === 'workspace') return
    const raw = parent as Record<string, unknown>
    const source = raw.type === 'data_source_id' && typeof raw.data_source_id === 'string' ? canonicalNotionId(raw.data_source_id) : null
    result.rootParent = { id: step.id, ids: [...new Set([step.id, ...(source !== null ? [source] : [])])], page: raw.type === 'page_id' }
  }
  const visited = new Set<string>()
  let textUsed = 0
  let incomplete = false

  const miss = (t: Task, reason: NotReadReason, failure?: NotionFailure): void => {
    result.notRead.push({ id: t.id, kind: t.kind, title: t.title, reason, ...(failure !== undefined ? { failure } : {}) })
    if (reason === 'cap' || reason === 'error' || reason === 'incomplete_query') incomplete = true
    if (reason !== 'in_trash') result.textComplete = false
  }
  const stop = (failure: NotionFailure): boolean => {
    if (failure === 'budget' || failure === 'deadline' || failure === 'rate_key' || failure === 'rate_workspace' || failure === 'blocked' || failure === 'credits' || failure === 'key' || failure === 'proxy' || failure === 'proxy_unsupported' || failure === 'certificate' || failure === 'network') {
      result.stoppedBy ??= failure
      return true
    }
    return false
  }
  const failed = (t: Task, r: Extract<NotionResult, { ok: false }>): void => {
    if (stop(r.failure)) miss(t, 'cap', r.failure)
    else if (r.failure === 'not_found') miss(t, 'no_access')
    else if (r.failure === 'invalid' && t.kind === 'block') miss(t, 'unsupported', r.failure)
    else miss(t, 'error', r.failure)
  }

  const node = (t: Task, title: string, lastEdited: string | null, raw: string | null): WalkNode => {
    const text = raw === null ? null : withFilePlaceholders(raw)
    const n: WalkNode = { id: t.id, kind: t.kind, title, path: title === '' ? [...t.path] : [...t.path, title], parent: t.parent, lastEdited, text, sha256: text === null ? null : sha256(text) }
    if (text !== null) textUsed += text.length
    if (opts.keepText === false) n.text = null
    return n
  }

  const childTasks = (parent: WalkNode, found: Found): Task[] => {
    const out: Task[] = []
    for (const p of found.pages) out.push({ id: p.id, kind: 'page', title: p.title, path: parent.path, parent: parent.id })
    for (const d of found.databases) out.push({ id: d.id, kind: 'database', title: d.title, path: parent.path, parent: parent.id })
    for (const u of found.unknown) {
      if (u.alt !== null && SKIPPED_UNKNOWN.has(u.alt)) continue
      out.push({ id: u.id, kind: 'block', title: null, path: parent.path, parent: parent.id })
    }
    return out
  }

  const readMarkdown = async (t: Task, title: string, lastEdited: string | null, prefix: string | null): Promise<{ node: WalkNode; children: Task[] } | null> => {
    const md = await client.get(`/pages/${t.id}/markdown`)
    if (!md.ok) {
      failed(t, md)
      return null
    }
    const markdown = str(md.json.markdown)
    if (markdown === null) {
      miss(t, 'error', 'bad_response')
      return null
    }
    const found = scanMarkdown(markdown)
    const ids = Array.isArray(md.json.unknown_block_ids) ? md.json.unknown_block_ids : []
    for (const raw of ids) {
      const id = typeof raw === 'string' ? canonicalNotionId(raw) : null
      if (id !== null && !found.unknown.some((u) => u.id === id)) found.unknown.push({ id, alt: null })
    }
    const n = node(t, title, lastEdited, prefix === null ? markdown : markdown === '' ? prefix : `${prefix}\n\n${markdown}`)
    if (found.files > 0) miss({ ...t, title }, 'file')
    return { node: n, children: childTasks(n, found) }
  }

  const readPage = async (t: Task): Promise<{ node: WalkNode | null; children: Task[] }> => {
    const meta = await client.get(`/pages/${t.id}`)
    if (!meta.ok) {
      if (meta.failure === 'invalid' && t.parent === null) return readDatabase({ ...t, kind: 'database' })
      failed(t, meta)
      return { node: null, children: [] }
    }
    const title = titleOf(meta.json) || t.title || ''
    if (meta.json.in_trash === true) {
      miss({ ...t, title }, 'in_trash')
      return { node: null, children: [] }
    }
    const parent = meta.json.parent as Record<string, unknown> | undefined
    noteRootParent(t, parent)
    const row = parent !== null && typeof parent === 'object' && (parent.type === 'data_source_id' || parent.type === 'database_id')
    const read = await readMarkdown({ ...t, kind: row ? 'row' : t.kind, title }, title, str(meta.json.last_edited_time), row ? propertiesText(meta.json.properties) : null)
    return read === null ? { node: null, children: [] } : read
  }

  const readBlock = async (t: Task): Promise<{ node: WalkNode | null; children: Task[] }> => {
    const read = await readMarkdown(t, t.title ?? '', null, null)
    return read === null ? { node: null, children: [] } : read
  }

  const readDatabase = async (t: Task): Promise<{ node: WalkNode | null; children: Task[] }> => {
    const db = await client.get(`/databases/${t.id}`)
    if (!db.ok) {
      failed(t, db)
      return { node: null, children: [] }
    }
    const title = titleOf(db.json) || t.title || ''
    if (db.json.in_trash === true) {
      miss({ ...t, title }, 'in_trash')
      return { node: null, children: [] }
    }
    noteRootParent(t, db.json.parent)
    const n = node({ ...t, kind: 'database' }, title, str(db.json.last_edited_time), plain(db.json.description))
    const sources = Array.isArray(db.json.data_sources) ? db.json.data_sources : []
    const children: Task[] = []
    for (const s of sources) {
      const id = canonicalNotionId(idOf(s))
      if (id !== null) children.push({ id, kind: 'data_source', title: str((s as Record<string, unknown>).name), path: n.path, parent: n.id })
    }
    return { node: n, children }
  }

  const readDataSource = async (t: Task): Promise<{ node: WalkNode | null; children: Task[] }> => {
    const ds = await client.get(`/data_sources/${t.id}`)
    if (!ds.ok) {
      failed(t, ds)
      return { node: null, children: [] }
    }
    const title = titleOf(ds.json) || t.title || ''
    const n = node({ ...t, kind: 'data_source' }, title, str(ds.json.last_edited_time), plain(ds.json.description))
    const props = ds.json.properties !== null && typeof ds.json.properties === 'object' ? Object.values(ds.json.properties as Record<string, unknown>) : []
    const filter = props.map((p) => idOf(p)).filter((id) => id !== '').map((id) => `filter_properties[]=${encodeURIComponent(id)}`).join('&')
    const children: Task[] = []
    let cursor: string | null = null
    for (;;) {
      const q = await client.post(`/data_sources/${t.id}/query${filter === '' ? '' : `?${filter}`}`, { page_size: 100, ...(cursor !== null ? { start_cursor: cursor } : {}) })
      if (!q.ok) {
        failed({ ...t, title }, q)
        break
      }
      for (const r of Array.isArray(q.json.results) ? q.json.results : []) {
        if (r === null || typeof r !== 'object') continue
        const row = r as Record<string, unknown>
        const id = canonicalNotionId(idOf(row))
        if (id === null) continue
        if (row.object === 'data_source') {
          children.push({ id, kind: 'data_source', title: titleOf(row) || null, path: n.path, parent: n.id })
          continue
        }
        const rowTitle = titleOf(row)
        if (row.in_trash === true) {
          miss({ id, kind: 'row', title: rowTitle, path: n.path, parent: n.id }, 'in_trash')
          continue
        }
        children.push({ id, kind: 'row', title: rowTitle, path: n.path, parent: n.id, props: propertiesText(row.properties), edited: str(row.last_edited_time) })
      }
      if (q.json.request_status === 'incomplete') miss({ ...t, title }, 'incomplete_query')
      if (q.json.has_more !== true || typeof q.json.next_cursor !== 'string' || q.json.request_status === 'incomplete') break
      cursor = q.json.next_cursor
    }
    return { node: n, children }
  }

  const readRow = async (t: Task): Promise<{ node: WalkNode | null; children: Task[] }> => {
    const read = await readMarkdown(t, t.title ?? '', t.edited ?? null, t.props ?? '')
    return read === null ? { node: null, children: [] } : read
  }

  const run = async (t: Task): Promise<{ node: WalkNode | null; children: Task[] }> => {
    if (t.kind === 'database') return readDatabase(t)
    if (t.kind === 'data_source') return readDataSource(t)
    if (t.kind === 'row') return readRow(t)
    if (t.kind === 'block') return readBlock(t)
    return readPage(t)
  }

  const rootTask: Task = { id: rootId, kind: opts.rootKind === undefined || opts.rootKind === 'row' ? 'page' : opts.rootKind, title: null, path: [], parent: null }
  visited.add(rootId)
  let level: Task[] = [rootTask]
  let first = true
  let depth = 0
  let done = 0
  let queued = 1
  while (level.length > 0) {
    if (result.stoppedBy !== null || (opts.textLimit !== undefined && textUsed >= opts.textLimit && !first)) {
      for (const t of level) miss(t, 'cap', result.stoppedBy ?? undefined)
      break
    }
    const outcomes = await Promise.all(level.map((t) => run(t).then((o) => {
      done++
      opts.onProgress?.(done, Math.max(0, queued - done))
      return o
    })))
    if (first && outcomes[0]!.node === null) {
      const rootMiss = result.notRead.find((r) => r.id === rootId)
      result.rootFailure = rootMiss?.reason === 'in_trash' ? 'in_trash' : (rootMiss?.failure ?? (rootMiss?.reason === 'no_access' ? 'not_found' : 'bad_response'))
      result.requests = client.requestsUsed
      return result
    }
    first = false
    const next: Task[] = []
    outcomes.forEach((o) => {
      if (o.node !== null) result.nodes.push(o.node)
      for (const c of o.children) {
        if (visited.has(c.id)) continue
        visited.add(c.id)
        next.push(c)
      }
    })
    if (depth === 0 || level.some((t) => !THROUGH.has(t.kind))) depth++
    const cut = opts.maxDepth !== undefined && depth > opts.maxDepth
    for (const c of next) if (cut && !THROUGH.has(c.kind)) result.frontier.push({ id: c.id, kind: c.kind, title: c.title, parent: c.parent })
    level = cut ? next.filter((c) => THROUGH.has(c.kind)) : next
    queued += level.length
  }
  result.treeComplete = !incomplete && result.stoppedBy === null && opts.maxDepth === undefined
  result.requests = client.requestsUsed
  return result
}

export function seenIds(walk: WalkResult): Array<{ id: string; kind: NotionKind }> {
  const out = new Map<string, NotionKind>()
  for (const n of walk.nodes) out.set(n.id, n.kind)
  for (const r of walk.notRead) if (r.reason !== 'file' && !out.has(r.id)) out.set(r.id, r.kind)
  return [...out].map(([id, kind]) => ({ id, kind }))
}

export function walkDigest(walk: WalkResult): string {
  return sha256(walk.nodes.map((n) => `${n.id} ${n.lastEdited ?? ''} ${n.sha256 ?? ''}`).join('\n'))
}

export interface Placement {
  where: 'inside' | 'outside' | 'unknown'
  kind: NotionKind | null
  failure: NotionFailure | null
}

function blockKind(type: unknown): NotionKind {
  if (typeof type !== 'string' || type === 'child_page') return 'page'
  return type === 'child_database' ? 'database' : 'block'
}

function parentStep(parent: unknown): { kind: 'block' | 'database' | 'data_source'; id: string } | 'workspace' | null {
  if (parent === null || typeof parent !== 'object') return null
  const p = parent as Record<string, unknown>
  const id = (v: unknown): string | null => (typeof v === 'string' ? canonicalNotionId(v) : null)
  if (p.type === 'workspace') return 'workspace'
  if (p.type === 'page_id') return id(p.page_id) === null ? null : { kind: 'block', id: id(p.page_id)! }
  if (p.type === 'block_id') return id(p.block_id) === null ? null : { kind: 'block', id: id(p.block_id)! }
  if (p.type === 'database_id') return id(p.database_id) === null ? null : { kind: 'database', id: id(p.database_id)! }
  if (p.type === 'data_source_id') {
    if (id(p.database_id) !== null) return { kind: 'database', id: id(p.database_id)! }
    return id(p.data_source_id) === null ? null : { kind: 'data_source', id: id(p.data_source_id)! }
  }
  return null
}

export async function placeUnderRoot(client: NotionClient, rootId: string, id: string, maxHops = 15): Promise<Placement> {
  let step: { kind: 'block' | 'database' | 'data_source'; id: string } = { kind: 'block', id }
  let kind: NotionKind | null = null
  let asDataSource = false
  for (let hop = 0; hop <= maxHops; hop++) {
    if (step.id === rootId) return { where: 'inside', kind, failure: null }
    const r = await client.get(step.kind === 'block' ? `/blocks/${step.id}` : step.kind === 'database' ? `/databases/${step.id}` : `/data_sources/${step.id}`)
    if (!r.ok) {
      if (r.failure === 'invalid' && step.kind === 'block') {
        step = { kind: 'database', id: step.id }
        continue
      }
      if (r.failure === 'not_found' && kind === null && step.kind === 'block') {
        step = { kind: 'data_source', id: step.id }
        asDataSource = true
        continue
      }
      const missing = asDataSource && kind === null && (r.failure === 'not_found' || r.failure === 'invalid')
      return { where: 'unknown', kind, failure: missing ? 'not_found' : r.failure }
    }
    if (kind === null) kind = step.kind === 'block' ? blockKind(r.json.type) : step.kind
    const next = parentStep(r.json.parent)
    if (next === 'workspace') return { where: 'outside', kind, failure: null }
    if (next === null) return { where: 'unknown', kind, failure: null }
    step = next
  }
  return { where: 'unknown', kind, failure: null }
}

import { NotionClient, type NotionTransport, type RawRequest } from '../../src/lib/notion-api.js'

export interface Reply {
  status: number
  json?: unknown
  headers?: Record<string, string>
  body?: string
}

export type Route = Reply | Reply[] | ((req: RawRequest) => Reply)

export const KEY = `ntn_${'Ab3'.repeat(16)}`

export function nid(n: number): string {
  return `${'4'.repeat(16)}${n.toString(16).padStart(16, '0')}`
}

export function hyphenated(id: string): string {
  return `${id.slice(0, 8)}-${id.slice(8, 12)}-${id.slice(12, 16)}-${id.slice(16, 20)}-${id.slice(20)}`
}

export function pageTag(id: string, title: string): string {
  return `<page url="https://app.notion.com/p/${id}">\n${title}\n</page>`
}

export function databaseTag(id: string, title: string, ds: string): string {
  return `<database url="https://app.notion.com/p/${id}" data-source-url="collection://${hyphenated(ds)}" inline="false">\n${title}\n</database>`
}

export function unknownTag(parent: string, block: string, alt = 'synced_block'): string {
  return `<unknown url="https://app.notion.com/p/${parent}#${hyphenated(block)}" alt="${alt}"/>`
}

export function titled(title: string): Record<string, unknown> {
  return { title: { id: 'title', type: 'title', title: [{ plain_text: title }] } }
}

export function page(id: string, title: string, opts: { edited?: string; trash?: boolean; parent?: Record<string, unknown>; properties?: Record<string, unknown> } = {}): Reply {
  return {
    status: 200,
    json: {
      object: 'page',
      id: hyphenated(id),
      last_edited_time: opts.edited ?? '2026-12-01T10:00:00.000Z',
      in_trash: opts.trash ?? false,
      parent: opts.parent ?? { type: 'workspace', workspace: true },
      properties: opts.properties ?? titled(title),
    },
  }
}

export function markdown(text: string, extra: Record<string, unknown> = {}): Reply {
  return { status: 200, json: { object: 'page_markdown', markdown: text, truncated: false, unknown_block_ids: [], ...extra } }
}

export function notionError(status: number, code: string, extra: Record<string, unknown> = {}): Reply {
  return { status, json: { object: 'error', status, code, message: 'from the fake', ...extra } }
}

export function fakeNotion(routes: Record<string, Route>): { transport: NotionTransport; calls: RawRequest[] } {
  const calls: RawRequest[] = []
  const used = new Map<string, number>()
  const transport: NotionTransport = async (req) => {
    calls.push(req)
    const path = req.path.replace(/^\/v1/, '').replace(/\?.*$/, '')
    const name = `${req.method} ${path}`
    const route = routes[name]
    let reply: Reply
    if (route === undefined) reply = notionError(404, 'object_not_found')
    else if (typeof route === 'function') reply = route(req)
    else if (Array.isArray(route)) {
      const i = used.get(name) ?? 0
      used.set(name, i + 1)
      reply = route[Math.min(i, route.length - 1)]!
    } else reply = route
    return {
      status: reply.status,
      headers: reply.headers ?? {},
      body: Buffer.from(reply.body ?? (reply.json === undefined ? '' : JSON.stringify(reply.json)), 'utf8'),
    }
  }
  return { transport, calls }
}

export function fakeClock(): { now: () => number; sleep: (ms: number) => Promise<void>; slept: number[] } {
  let t = 1_000_000
  const slept: number[] = []
  return {
    now: () => t,
    sleep: async (ms) => {
      slept.push(ms)
      t += ms
    },
    slept,
  }
}

export const ROOT = nid(1)
export const CHILD = nid(2)
export const DB = nid(3)
export const DS = nid(4)
export const BLOCK = nid(5)
export const GRAND = nid(6)
export const RESTRICTED = nid(7)
export const TRASHED = nid(8)
export const ROW1 = nid(10)
export const ROW2 = nid(11)
export const FAKE_IN_CODE = nid(99)
export const ESCAPED = nid(98)
export const INLINE_CODE = nid(97)
export const BREADCRUMB = nid(96)
export const LINK_BLOCK = nid(92)

function signedImage(signature: string): string {
  return `![diagram](https://prod-files-secure.s3.us-west-2.amazonaws.com/x/y/diagram.png?X-Amz-Credential=a&X-Amz-Signature=${signature})`
}

export function governanceTree(signature = 'first'): Record<string, Route> {
  const rootText = [
    'Intro text for everyone.',
    '',
    '## Naming',
    'Use kebab-case.',
    '',
    pageTag(CHILD, 'Child rules'),
    databaseTag(DB, 'Services', DS),
    '```',
    pageTag(FAKE_IN_CODE, 'Inside code'),
    '```',
    `\\${pageTag(ESCAPED, 'Escaped')}`,
    `Inline \`${pageTag(INLINE_CODE, 'inline').replace(/\n/g, ' ')}\` code.`,
    unknownTag(ROOT, BLOCK),
    unknownTag(ROOT, BREADCRUMB, 'breadcrumb'),
    unknownTag(ROOT, LINK_BLOCK, 'alias'),
    signedImage(signature),
  ].join('\n')
  return {
    [`GET /pages/${ROOT}`]: page(ROOT, 'Governance'),
    [`GET /pages/${ROOT}/markdown`]: markdown(rootText, { unknown_block_ids: [hyphenated(LINK_BLOCK), hyphenated(BREADCRUMB)] }),
    [`GET /pages/${CHILD}`]: page(CHILD, 'Child rules', { parent: { type: 'page_id', page_id: hyphenated(ROOT) } }),
    [`GET /pages/${CHILD}/markdown`]: markdown(['Child body.', pageTag(GRAND, 'Grand'), pageTag(RESTRICTED, 'Restricted'), pageTag(TRASHED, 'Old')].join('\n')),
    [`GET /pages/${GRAND}`]: page(GRAND, 'Grand', { parent: { type: 'page_id', page_id: hyphenated(CHILD) } }),
    [`GET /pages/${GRAND}/markdown`]: markdown('# Grand heading\nGrand body.'),
    [`GET /pages/${RESTRICTED}`]: notionError(404, 'object_not_found'),
    [`GET /pages/${TRASHED}`]: page(TRASHED, 'Old', { trash: true }),
    [`GET /pages/${BLOCK}/markdown`]: markdown('Synced text.'),
    [`GET /pages/${LINK_BLOCK}/markdown`]: markdown(unknownTag(LINK_BLOCK, LINK_BLOCK, 'alias')),
    [`GET /databases/${DB}`]: { status: 200, json: { object: 'database', id: hyphenated(DB), title: [{ plain_text: 'Services' }], description: [], last_edited_time: '2026-12-02T10:00:00.000Z', data_sources: [{ id: hyphenated(DS), name: 'Services' }] } },
    [`GET /data_sources/${DS}`]: { status: 200, json: { object: 'data_source', id: hyphenated(DS), title: [{ plain_text: 'Services' }], properties: { Name: { id: 'title', type: 'title' }, Owner: { id: 'JJ%5Ed', type: 'rich_text' } } } },
    [`POST /data_sources/${DS}/query`]: {
      status: 200,
      json: {
        object: 'list',
        has_more: false,
        results: [
          { object: 'page', id: hyphenated(ROW1), last_edited_time: '2026-12-03T10:00:00.000Z', properties: { Owner: { type: 'rich_text', rich_text: [{ plain_text: 'team-a' }] }, Name: { type: 'title', title: [{ plain_text: 'srv-alpha' }] } } },
          { object: 'page', id: hyphenated(ROW2), last_edited_time: '2026-12-03T11:00:00.000Z', properties: { Name: { type: 'title', title: [{ plain_text: 'srv-beta' }] } } },
        ],
      },
    },
    [`GET /pages/${ROW1}/markdown`]: markdown('Row body.'),
    [`GET /pages/${ROW2}/markdown`]: markdown(''),
  }
}

export function clientOver(routes: Record<string, Route>, opts: { budget?: number; concurrency?: number } = {}): { client: NotionClient; calls: ReturnType<typeof fakeNotion>['calls'] } {
  const { transport, calls } = fakeNotion(routes)
  const clock = fakeClock()
  const client = new NotionClient({ key: KEY, budget: opts.budget ?? 60, deadlineMs: 60_000, concurrency: opts.concurrency ?? 6, transport, env: {}, now: clock.now, sleep: clock.sleep, random: () => 0 })
  return { client, calls }
}

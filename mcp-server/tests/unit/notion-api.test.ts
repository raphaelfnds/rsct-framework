import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer, type Server, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer as createTlsServer } from 'node:tls'
import { afterEach, describe, expect, it } from 'vitest'
import {
  NOTION_FAILURES,
  NOTION_VERSION,
  NotionClient,
  bypassesProxy,
  httpsTransport,
  notionFailureMessage,
  proxyPlan,
  retryAfterSeconds,
  supportsProxyEnv,
  transportFailure,
  type NotionTransport,
  type RawRequest,
} from '../../src/lib/notion-api.js'
import { KEY, fakeClock, fakeNotion, notionError, type Route } from './notion-fixture.js'

function client(routes: Record<string, Route>, opts: { budget?: number; concurrency?: number; minIntervalMs?: number; deadlineMs?: number; env?: NodeJS.ProcessEnv; sleep?: (ms: number) => Promise<void>; now?: () => number } = {}) {
  const fake = fakeNotion(routes)
  const clock = fakeClock()
  const c = new NotionClient({
    key: KEY,
    budget: opts.budget ?? 60,
    deadlineMs: opts.deadlineMs ?? 60_000,
    concurrency: opts.concurrency ?? 6,
    transport: fake.transport,
    env: opts.env ?? {},
    nodeVersion: 'v24.11.0',
    now: opts.now ?? clock.now,
    sleep: opts.sleep ?? clock.sleep,
    random: () => 0,
    ...(opts.minIntervalMs !== undefined ? { minIntervalMs: opts.minIntervalMs } : {}),
  })
  return { c, calls: fake.calls, clock }
}

describe('the Node versions that can send a read through a proxy', () => {
  it('22.21 and later on 22, 24.5 and later on 24, and 25 or later', () => {
    expect(supportsProxyEnv('v20.19.5')).toBe(false)
    expect(supportsProxyEnv('v22.20.9')).toBe(false)
    expect(supportsProxyEnv('v22.21.0')).toBe(true)
    expect(supportsProxyEnv('v23.11.0'), 'mutation: any version above 22.21').toBe(false)
    expect(supportsProxyEnv('v24.4.1')).toBe(false)
    expect(supportsProxyEnv('v24.5.0')).toBe(true)
    expect(supportsProxyEnv('v25.0.0')).toBe(true)
    expect(supportsProxyEnv('not a version')).toBe(false)
  })
})

describe('proxyPlan: which proxy, if any, the read goes through', () => {
  it('no proxy is direct; NO_PROXY that covers api.notion.com is direct', () => {
    expect(proxyPlan({}, 'v24.5.0')).toEqual({ kind: 'direct' })
    for (const np of ['*', 'api.notion.com', '.notion.com', '*.notion.com', 'notion.com:443', 'localhost, notion.com']) {
      expect(proxyPlan({ HTTPS_PROXY: 'http://proxy.corp:3128', NO_PROXY: np }, 'v24.5.0'), np).toEqual({ kind: 'direct' })
    }
    expect(bypassesProxy('notion.com:80'), 'mutation: the port ignored').toBe(false)
    expect(bypassesProxy('xnotion.com'), 'mutation: a suffix taken without the dot').toBe(false)
  })

  it('takes https_proxy before HTTPS_PROXY, and ALL_PROXY as a fallback', () => {
    expect(proxyPlan({ https_proxy: 'http://a:1', HTTPS_PROXY: 'http://b:2' }, 'v24.5.0')).toEqual({ kind: 'proxy', url: 'http://a:1' })
    expect(proxyPlan({ ALL_PROXY: 'http://c:3' }, 'v24.5.0')).toEqual({ kind: 'proxy', url: 'http://c:3' })
  })

  it('refuses a proxy without http:// or https://, never echoing it, since Node would silently go direct', () => {
    for (const value of ['proxy.corp:3128', 'socks5://user:hunter2@proxy.corp:1080', 'user:hunter2@proxy.corp']) {
      const plan = proxyPlan({ HTTPS_PROXY: value }, 'v24.5.0')
      expect(plan.kind, value).toBe('refused')
      expect(JSON.stringify(plan), 'mutation: the proxy value, with its password, echoed').not.toContain('hunter2')
    }
  })

  it('an old Node is told, with the versions that work', () => {
    const plan = proxyPlan({ HTTPS_PROXY: 'http://proxy.corp:3128' }, 'v20.19.5')
    expect(plan).toMatchObject({ kind: 'refused', failure: 'proxy_unsupported' })
    expect(JSON.stringify(plan)).toContain('22.21')
  })
})

describe('NotionClient: what one request sends and how answers are told apart', () => {
  it('sends to /v1 with the fixed Notion-Version and the key only in Authorization', async () => {
    const { c, calls } = client({ 'GET /pages/x': { status: 200, json: { ok: 1 } }, 'POST /data_sources/ab/query': { status: 200, json: {} } })
    expect(await c.get('/pages/x')).toEqual({ ok: true, json: { ok: 1 } })
    await c.post('/data_sources/ab/query', { page_size: 100 })
    expect(calls[0]!.path).toBe('/v1/pages/x')
    expect(calls[0]!.headers['Notion-Version']).toBe(NOTION_VERSION)
    expect(calls[0]!.headers.Authorization).toBe(`Bearer ${KEY}`)
    expect(calls[0]!.headers['Accept-Encoding'], 'mutation: compressed answers asked for, which the size cap cannot count').toBeUndefined()
    expect(calls[1]!.headers['Content-Length']).toBe(String(Buffer.byteLength('{"page_size":100}')))
  })

  it('tells each answer apart by status and code, and follows no redirect', async () => {
    const cases: Array<[Route, string]> = [
      [notionError(401, 'unauthorized'), 'key'],
      [notionError(403, 'restricted_resource'), 'capability'],
      [notionError(403, 'workspace_credits_exhausted'), 'credits'],
      [notionError(404, 'object_not_found'), 'not_found'],
      [notionError(400, 'validation_error'), 'invalid'],
      [notionError(502, 'bad_gateway'), 'unavailable'],
      [{ status: 302, headers: { location: 'https://elsewhere.example/' } }, 'bad_response'],
      [{ status: 200, body: 'not json' }, 'bad_response'],
    ]
    for (const [reply, failure] of cases) {
      const { c, calls } = client({ 'GET /x': reply })
      expect(await c.get('/x')).toMatchObject({ ok: false, failure })
      expect(calls, failure).toHaveLength(1)
    }
  })

  it('429 waits Retry-After, shared by every request in flight, then tries again', async () => {
    let t = 0
    let started: Promise<unknown> | null = null
    const starts: Record<string, number> = {}
    const routes: Record<string, Route> = {
      'GET /a': [{ ...notionError(429, 'rate_limited'), headers: { 'retry-after': '2' } }, { status: 200, json: {} }],
      'GET /b': () => {
        starts.b = t
        return { status: 200, json: {} }
      },
    }
    let c!: NotionClient
    const sleep = async (ms: number): Promise<void> => {
      if (started === null) {
        started = c.get('/b')
        await new Promise((r) => setImmediate(r))
      }
      t += ms
    }
    c = client(routes, { now: () => t, sleep }).c
    expect(await c.get('/a')).toMatchObject({ ok: true })
    await started
    expect(starts.b, 'mutation: the pause kept by the request that got the 429 only').toBeGreaterThanOrEqual(2000)
    expect(c.requestsUsed, 'retries count toward the budget').toBe(3)
  })

  it('gives up after two retries, at once when Retry-After is over 10 s, and never retries a blocked key', async () => {
    const limited = { ...notionError(429, 'rate_limited'), headers: { 'retry-after': '1' } }
    const three = client({ 'GET /x': limited })
    expect(await three.c.get('/x')).toMatchObject({ ok: false, failure: 'rate_key' })
    expect(three.calls).toHaveLength(3)
    const long = client({ 'GET /x': { ...limited, headers: { 'retry-after': '11' } } })
    expect(await long.c.get('/x')).toMatchObject({ failure: 'rate_key' })
    expect(long.calls).toHaveLength(1)
    const space = client({ 'GET /x': { ...notionError(429, 'rate_limited', { additional_data: { rate_limit_reason: 'public_api_space_request_rate_limit' } }), headers: { 'retry-after': '11' } } })
    expect(await space.c.get('/x'), 'mutation: the workspace limit told as the key limit').toMatchObject({ failure: 'rate_workspace' })
    const blocked = client({ 'GET /x': notionError(429, 'rate_limited', { additional_data: { rate_limit_reason: 'public_api_request_blocked' } }) })
    expect(await blocked.c.get('/x')).toMatchObject({ failure: 'blocked' })
    expect(blocked.calls, 'mutation: a blocked key retried').toHaveLength(1)
    const overloaded = client({ 'GET /x': [notionError(529, 'service_overload'), { status: 200, json: {} }] })
    expect(await overloaded.c.get('/x')).toMatchObject({ ok: true })
  })

  it('a missing or odd Retry-After waits with backoff', () => {
    expect(retryAfterSeconds('3')).toBe(3)
    expect(retryAfterSeconds('Wed, 21 Oct 2026 07:28:00 GMT')).toBeNull()
    expect(retryAfterSeconds(undefined)).toBeNull()
  })

  it('stops at the request budget and at the deadline without calling Notion', async () => {
    const { c, calls } = client({ 'GET /x': { status: 200, json: {} } }, { budget: 2 })
    await c.get('/x')
    await c.get('/x')
    expect(await c.get('/x')).toMatchObject({ ok: false, failure: 'budget' })
    expect(calls).toHaveLength(2)
    let t = 0
    const late = client({ 'GET /x': { status: 200, json: {} } }, { deadlineMs: 100, now: () => t })
    t = 100
    expect(await late.c.get('/x')).toMatchObject({ ok: false, failure: 'deadline' })
    expect(late.calls).toHaveLength(0)
  })

  it('requests started together never go past the budget', async () => {
    const { c, calls } = client({ 'GET /x': { status: 200, json: {} } }, { budget: 2 })
    const results = await Promise.all([1, 2, 3, 4, 5, 6].map(() => c.get('/x')))
    expect(calls, 'mutation: the budget checked only before waiting for a turn').toHaveLength(2)
    expect(results.filter((r) => !r.ok)).toHaveLength(4)
  })

  it('paces data source queries apart, and every request when asked to', async () => {
    const q = client({ 'POST /data_sources/ab/query': { status: 200, json: {} } })
    await q.c.post('/data_sources/ab/query', {})
    await q.c.post('/data_sources/ab/query', {})
    expect(q.clock.slept, 'mutation: queries not paced').toEqual([350])
    const slow = client({ 'GET /x': { status: 200, json: {} } }, { minIntervalMs: 1000 })
    await slow.c.get('/x')
    await slow.c.get('/x')
    expect(slow.clock.slept).toEqual([1000])
  })

  it('keeps at most the given number of requests in flight', async () => {
    let inFlight = 0
    let most = 0
    const release: Array<() => void> = []
    const transport: NotionTransport = () => {
      inFlight++
      most = Math.max(most, inFlight)
      return new Promise((resolve) => release.push(() => {
        inFlight--
        resolve({ status: 200, headers: {}, body: Buffer.from('{}') })
      }))
    }
    const c = new NotionClient({ key: KEY, budget: 60, deadlineMs: 60_000, concurrency: 2, transport, env: {}, random: () => 0 })
    const all = Promise.all([1, 2, 3, 4, 5].map(() => c.get('/x')))
    for (let i = 0; i < 5; i++) {
      await new Promise((r) => setImmediate(r))
      release.shift()?.()
    }
    await all
    expect(most).toBe(2)
  })

  it('a refused proxy plan fails every request before anything is sent', async () => {
    const { c, calls } = client({}, { env: { HTTPS_PROXY: 'socks5://proxy:1080' } })
    expect(await c.get('/x')).toMatchObject({ ok: false, failure: 'proxy' })
    expect(c.refusedPlan?.detail).toContain('http://')
    expect(calls).toHaveLength(0)
  })

  it('no message ever holds the key', () => {
    for (const f of NOTION_FAILURES) {
      expect(notionFailureMessage(f)).not.toContain(KEY)
      expect(notionFailureMessage(f)).not.toMatch(/ntn_|secret_/)
    }
  })

  it('transport errors are told apart by code', () => {
    const direct = { kind: 'direct' } as const
    const proxied = { kind: 'proxy', url: 'http://p:1' } as const
    expect(transportFailure({ code: 'ERR_RSCT_TOO_LARGE' }, direct, true)).toBe('too_large')
    expect(transportFailure({ code: 'ECONNRESET' }, direct, true)).toBe('deadline')
    expect(transportFailure({ code: 'ERR_RSCT_TIMEOUT' }, direct, false)).toBe('timeout')
    expect(transportFailure({ code: 'ERR_PROXY_TUNNEL' }, proxied, false)).toBe('proxy')
    expect(transportFailure({ code: 'SELF_SIGNED_CERT_IN_CHAIN' }, direct, false)).toBe('certificate')
    expect(transportFailure({ code: 'ECONNREFUSED' }, proxied, false), 'mutation: a dead proxy told as Notion unreachable').toBe('proxy')
    expect(transportFailure({ code: 'ENOTFOUND' }, direct, false)).toBe('network')
  })
})

describe.runIf(supportsProxyEnv(process.version))('httpsTransport through a local CONNECT proxy (127.0.0.1 only, no network)', () => {
  const servers: Server[] = []
  const sockets: Socket[] = []
  afterEach(() => {
    for (const s of sockets.splice(0)) s.destroy()
    for (const s of servers.splice(0)) s.close()
  })

  function proxy(onConnect: (socket: Socket, head: string) => void): Promise<number> {
    const server = createServer((socket) => {
      sockets.push(socket)
      socket.once('data', (buf) => onConnect(socket, buf.toString('latin1')))
    })
    servers.push(server)
    return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as { port: number }).port)))
  }

  function request(timeoutMs: number): RawRequest {
    return { method: 'GET', path: '/v1/pages/x', headers: { Authorization: `Bearer ${KEY}`, 'Notion-Version': NOTION_VERSION }, body: undefined, timeoutMs, maxBytes: 1024, signal: new AbortController().signal }
  }

  async function failure(port: number, timeoutMs: number): Promise<string> {
    const plan = proxyPlan({ HTTPS_PROXY: `http://127.0.0.1:${port}` }, process.version)
    try {
      await httpsTransport(plan)(request(timeoutMs))
      return 'answered'
    } catch (err) {
      return transportFailure(err, plan, false)
    }
  }

  it('a proxy that refuses the tunnel is a proxy failure, and the key never reaches the proxy', async () => {
    const heads: string[] = []
    const port = await proxy((socket, head) => {
      heads.push(head)
      socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n')
    })
    expect(await failure(port, 5_000)).toBe('proxy')
    expect(heads[0]).toMatch(/^CONNECT api\.notion\.com:443 /)
    expect(heads[0], 'mutation: the Authorization header sent in the CONNECT').not.toContain(KEY)
  })

  it('a proxy that never answers hits the total time limit', async () => {
    const port = await proxy(() => {})
    expect(await failure(port, 300), 'mutation: only the idle timeout, which a trickle defeats').toBe('timeout')
  })

  it('a proxy address nobody listens on is a proxy failure', async () => {
    const port = await proxy(() => {})
    servers.pop()!.close()
    await new Promise((r) => setTimeout(r, 50))
    expect(await failure(port, 5_000)).toBe('proxy')
  })
})

function selfSigned(): { key: string; cert: string } | null {
  const dir = mkdtempSync(join(tmpdir(), 'rsct-notion-tls-'))
  try {
    const r = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=api.notion.com', '-addext', 'subjectAltName=DNS:api.notion.com', '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem')], { stdio: 'ignore', timeout: 30_000 })
    if (r.status !== 0) return null
    return { key: readFileSync(join(dir, 'k.pem'), 'utf8'), cert: readFileSync(join(dir, 'c.pem'), 'utf8') }
  } catch {
    return null
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const TLS_PAIR = supportsProxyEnv(process.version) ? selfSigned() : null

describe.runIf(TLS_PAIR !== null)('httpsTransport and a certificate nobody trusts (local proxy and TLS server, no network)', () => {
  it('refuses it even when NODE_TLS_REJECT_UNAUTHORIZED=0 is set, so the key is never sent', async () => {
    const received: string[] = []
    const tlsServer = createTlsServer({ key: TLS_PAIR!.key, cert: TLS_PAIR!.cert }, (s) => s.on('data', (d: Buffer) => received.push(d.toString('latin1'))))
    const proxyServer = createServer((socket) => {
      socket.once('data', () => {
        socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
        tlsServer.emit('connection', socket)
      })
    })
    await new Promise<void>((r) => proxyServer.listen(0, '127.0.0.1', () => r()))
    const port = (proxyServer.address() as { port: number }).port
    const before = process.env.NODE_TLS_REJECT_UNAUTHORIZED
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'
    const plan = proxyPlan({ HTTPS_PROXY: `http://127.0.0.1:${port}` }, process.version)
    try {
      const outcome = await httpsTransport(plan)({ method: 'GET', path: '/v1/pages/x', headers: { Authorization: `Bearer ${KEY}` }, body: undefined, timeoutMs: 5_000, maxBytes: 1024, signal: new AbortController().signal }).then(
        () => 'answered',
        (err: unknown) => transportFailure(err, plan, false),
      )
      expect(outcome, 'mutation: the certificate check left to the environment').toBe('certificate')
      expect(received.join(''), 'the key reached a server with an untrusted certificate').not.toContain(KEY)
    } finally {
      if (before === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED
      else process.env.NODE_TLS_REJECT_UNAUTHORIZED = before
      proxyServer.close()
      tlsServer.close()
    }
  })
})

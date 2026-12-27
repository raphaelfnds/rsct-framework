import http from 'node:http'
import https from 'node:https'
import tls from 'node:tls'

export const NOTION_HOST = 'api.notion.com'
export const NOTION_VERSION = '2026-12-01'

const REQUEST_TIMEOUT_MS = 15_000
export const MAX_RESPONSE_BYTES = 8 * 1024 * 1024
const MAX_RETRY_AFTER_S = 10
const MAX_RETRIES = 2
const QUERY_INTERVAL_MS = 350

export const NOTION_FAILURES = [
  'proxy',
  'proxy_unsupported',
  'certificate',
  'key',
  'capability',
  'credits',
  'not_found',
  'rate_key',
  'rate_workspace',
  'blocked',
  'unavailable',
  'timeout',
  'too_large',
  'network',
  'bad_response',
  'invalid',
  'budget',
  'deadline',
] as const
export type NotionFailure = (typeof NOTION_FAILURES)[number]

export type NotionResult =
  | { ok: true; json: Record<string, unknown> }
  | { ok: false; failure: NotionFailure; status: number | null; code: string | null }

export interface RawRequest {
  method: 'GET' | 'POST'
  path: string
  headers: Record<string, string>
  body: string | undefined
  timeoutMs: number
  maxBytes: number
  signal: AbortSignal
}

export interface RawResponse {
  status: number
  headers: Record<string, string | string[] | undefined>
  body: Buffer
}

export type NotionTransport = (req: RawRequest) => Promise<RawResponse>

export type ProxyPlan =
  | { kind: 'direct' }
  | { kind: 'proxy'; url: string }
  | { kind: 'refused'; failure: 'proxy' | 'proxy_unsupported'; detail: string }

export interface NotionClientOptions {
  key: string
  budget: number
  deadlineMs: number
  concurrency: number
  minIntervalMs?: number
  transport?: NotionTransport
  env?: NodeJS.ProcessEnv
  nodeVersion?: string
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  random?: () => number
}

export function supportsProxyEnv(version: string): boolean {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(version)
  if (m === null) return false
  const [major, minor] = [Number(m[1]), Number(m[2])]
  if (major >= 25) return true
  if (major === 24) return minor >= 5
  if (major === 22) return minor >= 21
  return false
}

function envValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const lower = env[name.toLowerCase()]
  if (lower !== undefined && lower.trim() !== '') return lower.trim()
  const upper = env[name]
  return upper !== undefined && upper.trim() !== '' ? upper.trim() : undefined
}

export function bypassesProxy(noProxy: string | undefined, host: string = NOTION_HOST, targetPort = 443): boolean {
  if (noProxy === undefined) return false
  for (const raw of noProxy.split(/[,\s]+/)) {
    let entry = raw.trim().toLowerCase()
    if (entry === '') continue
    if (entry === '*') return true
    const port = /:(\d+)$/.exec(entry)
    if (port !== null) {
      if (port[1] !== String(targetPort)) continue
      entry = entry.slice(0, -port[0].length)
    }
    entry = entry.replace(/^\*?\./, '')
    if (host === entry || host.endsWith(`.${entry}`)) return true
  }
  return false
}

export function proxyPlan(env: NodeJS.ProcessEnv, nodeVersion: string, host: string = NOTION_HOST, port = 443): ProxyPlan {
  const value = envValue(env, 'HTTPS_PROXY') ?? envValue(env, 'ALL_PROXY')
  if (value === undefined) return { kind: 'direct' }
  if (bypassesProxy(envValue(env, 'NO_PROXY'), host, port)) return { kind: 'direct' }
  let url: URL | null = null
  try {
    url = new URL(value)
  } catch {
    url = null
  }
  if (url === null || (url.protocol !== 'http:' && url.protocol !== 'https:') || url.hostname === '') {
    return { kind: 'refused', failure: 'proxy', detail: 'the proxy set in HTTPS_PROXY (or ALL_PROXY) is not an http:// or https:// address, so it cannot be used' }
  }
  if (!supportsProxyEnv(nodeVersion)) {
    return { kind: 'refused', failure: 'proxy_unsupported', detail: `Node ${nodeVersion} cannot send this read through a proxy; Node 22.21 or later on 22, or 24.5 or later, can` }
  }
  return { kind: 'proxy', url: value }
}

let caMemo: string[] | null | undefined
function caBundle(): string[] | undefined {
  if (caMemo === undefined) {
    const get = (tls as unknown as { getCACertificates?: (kind: string) => string[] }).getCACertificates
    try {
      caMemo = typeof get === 'function' ? [...new Set([...get('default'), ...get('system')])] : null
    } catch {
      caMemo = null
    }
  }
  return caMemo ?? undefined
}

function tagged(code: string): Error {
  return Object.assign(new Error(code), { code })
}

export interface TransportTarget {
  protocol: 'https:' | 'http:'
  host: string
  port: number
}

export function httpsTransport(plan: ProxyPlan): NotionTransport {
  return nodeTransport({ protocol: 'https:', host: NOTION_HOST, port: 443 }, plan)
}

export function nodeTransport(target: TransportTarget, plan: ProxyPlan): NotionTransport {
  if (target.protocol === 'http:' && plan.kind === 'proxy') throw new Error('a plain http target is never sent through a proxy')
  const client = target.protocol === 'http:' ? http : https
  let agent: http.Agent | undefined
  return (req) =>
    new Promise<RawResponse>((resolve, reject) => {
      agent ??=
        target.protocol === 'http:'
          ? new http.Agent({ keepAlive: true })
          : new https.Agent({
              keepAlive: true,
              rejectUnauthorized: true,
              ca: caBundle(),
              ...(plan.kind === 'proxy' ? { proxyEnv: { HTTPS_PROXY: plan.url } } : {}),
            } as https.AgentOptions)
      let settled = false
      const settle = (done: () => void): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        req.signal.removeEventListener('abort', onAbort)
        done()
      }
      const fail = (err: Error): void => {
        r.destroy(err)
        settle(() => reject(err))
      }
      const onAbort = (): void => fail(tagged('ABORT_ERR'))
      const r = client.request(
        { host: target.host, port: target.port, method: req.method, path: req.path, headers: req.headers, agent },
        (res) => {
          const chunks: Buffer[] = []
          let size = 0
          res.on('data', (c: Buffer) => {
            size += c.length
            if (size > req.maxBytes) {
              fail(tagged('ERR_RSCT_TOO_LARGE'))
              return
            }
            chunks.push(c)
          })
          res.on('end', () => settle(() => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) })))
          res.on('error', (err) => settle(() => reject(err)))
        },
      )
      const timer = setTimeout(() => fail(tagged('ERR_RSCT_TIMEOUT')), req.timeoutMs)
      r.on('error', (err) => settle(() => reject(err)))
      if (req.signal.aborted) onAbort()
      else req.signal.addEventListener('abort', onAbort, { once: true })
      if (req.body !== undefined) r.write(req.body)
      r.end()
    })
}

export const CERT_CODES: ReadonlySet<string> = new Set([
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'CERT_UNTRUSTED',
  'CERT_REJECTED',
  'ERR_TLS_CERT_ALTNAME_INVALID',
])
export const CONNECT_CODES: ReadonlySet<string> = new Set(['ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'EPIPE'])

export function transportFailure(err: unknown, plan: ProxyPlan, deadlineHit: boolean): NotionFailure {
  const code = String((err as { code?: unknown } | null)?.code ?? '')
  if (code === 'ERR_RSCT_TOO_LARGE') return 'too_large'
  if (deadlineHit) return 'deadline'
  if (code === 'ERR_RSCT_TIMEOUT' || code === 'ETIMEDOUT' || code === 'ABORT_ERR') return 'timeout'
  if (code.startsWith('ERR_PROXY')) return 'proxy'
  if (CERT_CODES.has(code) || code.startsWith('CERT_') || code.startsWith('ERR_SSL') || code.startsWith('ERR_TLS')) return 'certificate'
  if (plan.kind === 'proxy' && CONNECT_CODES.has(code)) return 'proxy'
  return 'network'
}

export function header(headers: RawResponse['headers'], name: string): string | undefined {
  const v = headers[name]
  return Array.isArray(v) ? v[0] : v
}

export function parseObject(body: Buffer): Record<string, unknown> | null {
  try {
    const v = JSON.parse(body.toString('utf8')) as unknown
    return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
  } catch {
    return null
  }
}

export function retryAfterSeconds(value: string | undefined): number | null {
  if (value === undefined || !/^\s*\d+\s*$/.test(value)) return null
  return Number(value.trim())
}

export class NotionClient {
  private used = 0
  private active = 0
  private readonly waiting: Array<() => void> = []
  private pausedUntil = 0
  private lastQueryAt = 0
  private lastStartAt = 0
  private readonly deadline: number
  private readonly abort = new AbortController()
  private readonly plan: ProxyPlan
  private readonly transport: NotionTransport
  private readonly now: () => number
  private readonly sleep: (ms: number) => Promise<void>
  private readonly random: () => number

  constructor(private readonly opts: NotionClientOptions) {
    this.now = opts.now ?? Date.now
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)))
    this.random = opts.random ?? Math.random
    this.deadline = this.now() + opts.deadlineMs
    this.plan = proxyPlan(opts.env ?? process.env, opts.nodeVersion ?? process.version)
    this.transport = opts.transport ?? httpsTransport(this.plan)
  }

  get requestsUsed(): number {
    return this.used
  }

  get refusedPlan(): Extract<ProxyPlan, { kind: 'refused' }> | null {
    return this.plan.kind === 'refused' ? this.plan : null
  }

  get(path: string): Promise<NotionResult> {
    return this.request('GET', path, undefined)
  }

  post(path: string, body: unknown): Promise<NotionResult> {
    return this.request('POST', path, JSON.stringify(body))
  }

  cancel(): void {
    this.abort.abort()
  }

  private async acquire(): Promise<void> {
    if (this.active < this.opts.concurrency) {
      this.active++
      return
    }
    await new Promise<void>((resolve) => this.waiting.push(resolve))
  }

  private release(): void {
    const next = this.waiting.shift()
    if (next !== undefined) next()
    else this.active--
  }

  private async waitTurn(isQuery: boolean): Promise<void> {
    for (;;) {
      const t = this.now()
      const until = Math.max(
        this.pausedUntil,
        isQuery ? this.lastQueryAt + QUERY_INTERVAL_MS : 0,
        this.opts.minIntervalMs !== undefined ? this.lastStartAt + this.opts.minIntervalMs : 0,
      )
      if (until <= t) break
      await this.sleep(Math.min(until - t, Math.max(0, this.deadline - t)))
      if (this.now() >= this.deadline) return
    }
    const t = this.now()
    if (isQuery) this.lastQueryAt = t
    this.lastStartAt = t
  }

  private async request(method: 'GET' | 'POST', path: string, body: string | undefined): Promise<NotionResult> {
    const fail = (failure: NotionFailure, status: number | null = null, code: string | null = null): NotionResult => ({ ok: false, failure, status, code })
    if (this.plan.kind === 'refused') return fail(this.plan.failure)
    await this.acquire()
    try {
      const isQuery = method === 'POST' && /^\/data_sources\/[0-9a-f-]+\/query/.test(path)
      for (let attempt = 0; ; attempt++) {
        if (this.abort.signal.aborted || this.now() >= this.deadline) return fail('deadline')
        if (this.used >= this.opts.budget) return fail('budget')
        await this.waitTurn(isQuery)
        if (this.now() >= this.deadline) return fail('deadline')
        if (this.used >= this.opts.budget) return fail('budget')
        this.used++
        let res: RawResponse
        try {
          res = await this.transport({
            method,
            path: `/v1${path}`,
            headers: {
              Authorization: `Bearer ${this.opts.key}`,
              'Notion-Version': NOTION_VERSION,
              Accept: 'application/json',
              ...(body !== undefined ? { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(body)) } : {}),
            },
            body,
            timeoutMs: Math.max(1, Math.min(REQUEST_TIMEOUT_MS, this.deadline - this.now())),
            maxBytes: MAX_RESPONSE_BYTES,
            signal: this.abort.signal,
          })
        } catch (err) {
          return fail(transportFailure(err, this.plan, this.now() >= this.deadline || this.abort.signal.aborted))
        }
        const status = res.status
        if (status >= 200 && status < 300) {
          const json = parseObject(res.body)
          return json === null ? fail('bad_response', status) : { ok: true, json }
        }
        const err = parseObject(res.body)
        const code = typeof err?.code === 'string' ? err.code : null
        const extra = err?.additional_data
        const reason = extra !== null && typeof extra === 'object' ? (extra as Record<string, unknown>).rate_limit_reason : undefined
        if (status === 429 || status === 529) {
          if (reason === 'public_api_request_blocked') return fail('blocked', status, code)
          const limited: NotionFailure = status === 529 ? 'unavailable' : reason === 'public_api_space_request_rate_limit' ? 'rate_workspace' : 'rate_key'
          const after = retryAfterSeconds(header(res.headers, 'retry-after'))
          if (attempt >= MAX_RETRIES || (after !== null && after > MAX_RETRY_AFTER_S)) return fail(limited, status, code)
          const wait = (after ?? 2 ** attempt) * 1000 + Math.floor(this.random() * 500)
          this.pausedUntil = Math.max(this.pausedUntil, this.now() + wait)
          continue
        }
        if (status === 401) return fail('key', status, code)
        if (status === 403) return fail(code === 'workspace_credits_exhausted' || code === 'agent_credit_limit_reached' ? 'credits' : 'capability', status, code)
        if (status === 404) return fail('not_found', status, code)
        if (status === 400) return fail('invalid', status, code)
        if (status >= 500) return fail('unavailable', status, code)
        return fail('bad_response', status, code)
      }
    } finally {
      this.release()
    }
  }
}

export function notionFailureMessage(failure: NotionFailure, detail?: string): string {
  switch (failure) {
    case 'proxy':
      return detail ?? 'the proxy in HTTPS_PROXY refused or dropped the connection to api.notion.com; check the proxy address (a system or PAC proxy is not used, only HTTPS_PROXY)'
    case 'proxy_unsupported':
      return detail ?? 'this Node version cannot send the read through a proxy; Node 22.21 or later on 22, or 24.5 or later, can'
    case 'certificate':
      return "the TLS certificate of api.notion.com, or of the proxy in front of it, was not trusted; if a company proxy inspects TLS, point NODE_EXTRA_CA_CERTS at its certificate"
    case 'key':
      return 'Notion refused the key (401): it is wrong, expired or revoked; the developer saves a new one with `rsct-mcp notion-key` in their own terminal'
    case 'capability':
      return 'Notion refused the read (403): the connection lacks the "Read content" capability, or a workspace limit applies'
    case 'credits':
      return "Notion refused the read (403): the workspace's API credits are used up"
    case 'not_found':
      return 'Notion answered 404: the page does not exist or is not shared with the connection the key belongs to'
    case 'rate_key':
      return 'Notion slowed this key down (429): its request limit is shared by every developer using it; try again in a minute'
    case 'rate_workspace':
      return "Notion slowed the whole workspace down (429): the workspace's request limit is shared by all its connections; try again later"
    case 'blocked':
      return "Notion blocked this connection's API access; retrying will not help, the workspace owner contacts Notion support"
    case 'unavailable':
      return 'Notion did not answer normally (5xx or overloaded); try again later'
    case 'timeout':
      return 'Notion took too long to answer'
    case 'too_large':
      return 'a Notion answer was larger than 8 MB and was not read'
    case 'network':
      return 'api.notion.com could not be reached from this machine'
    case 'bad_response':
      return 'Notion sent an answer RSCT could not read'
    case 'invalid':
      return 'Notion rejected the request as invalid (400)'
    case 'budget':
      return 'the read stopped at its request budget'
    case 'deadline':
      return 'the read stopped at its time limit'
  }
}

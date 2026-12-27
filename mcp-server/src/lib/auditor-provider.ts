import { z } from 'zod/v3'
import type { AuditorConfig, BaseUrl, QuotaResult } from './auditor-store.js'
import { MAX_RESPONSE_BYTES, header, nodeTransport, parseObject, proxyPlan, retryAfterSeconds, transportFailure, type NotionTransport, type ProxyPlan, type RawResponse } from './notion-api.js'

export const AUDITOR_ROLES = ['pm', 'qa', 'reviewer', 'acceptance'] as const
export type AuditorRole = (typeof AUDITOR_ROLES)[number]

export const ANTHROPIC_VERSION = '2026-10-21'
export const ANTHROPIC_MAX_TOKENS = 16_000
const MAX_RETRIES = 2
const WAIT_SHARE_PERCENT = 10
const MAX_FINDINGS = 20

export const AUDITOR_FAILURES = [
  'proxy',
  'proxy_unsupported',
  'certificate',
  'network',
  'timeout',
  'deadline',
  'gateway_timeout',
  'too_large',
  'key',
  'not_found',
  'invalid',
  'rate',
  'credits',
  'unavailable',
  'bad_response',
  'incomplete',
  'refused',
  'invalid_answer',
  'quota',
  'quota_store',
] as const
export type AuditorFailure = (typeof AUDITOR_FAILURES)[number]

const CITATION_JSON = {
  type: 'object',
  properties: {
    source: { type: 'string' },
    excerpt: { type: 'string' },
    ref: { type: 'string' },
  },
  required: ['source', 'excerpt', 'ref'],
  additionalProperties: false,
}

export const VERDICT_JSON_SCHEMA = {
  type: 'object',
  properties: {
    role: { type: 'string', enum: [...AUDITOR_ROLES] },
    roadmap_item: { type: 'string' },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          detail: { type: 'string' },
          citation: { anyOf: [CITATION_JSON, { type: 'null' }] },
          severity: { type: 'string', enum: ['block', 'note'] },
        },
        required: ['title', 'detail', 'citation', 'severity'],
        additionalProperties: false,
      },
    },
    decision: { type: 'string', enum: ['approve', 'reject'] },
    previous_blocks: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          resolved: { type: 'boolean' },
        },
        required: ['id', 'resolved'],
        additionalProperties: false,
      },
    },
  },
  required: ['role', 'roadmap_item', 'findings', 'decision', 'previous_blocks'],
  additionalProperties: false,
} as const

export const VerdictSchema = z.strictObject({
  role: z.enum(AUDITOR_ROLES),
  roadmap_item: z.string().min(1).max(64),
  findings: z
    .array(
      z.strictObject({
        title: z.string().min(1).max(300),
        detail: z.string().max(4_000),
        citation: z
          .strictObject({
            source: z.string().min(1).max(500),
            excerpt: z.string().min(1).max(2_000),
            ref: z.string().max(200),
          })
          .nullable(),
        severity: z.enum(['block', 'note']),
      }),
    )
    .max(MAX_FINDINGS),
  decision: z.enum(['approve', 'reject']),
  previous_blocks: z
    .array(z.strictObject({ id: z.string().regex(/^P\d{1,2}$/), resolved: z.boolean() }))
    .max(MAX_FINDINGS)
    .default([]),
})

export type AuditorVerdict = z.infer<typeof VerdictSchema>

export interface AuditorRequest {
  system: string
  user: string
}

export interface Sampling {
  temperature: number | null
}

export type ProviderResult =
  | { ok: true; text: string; sampling: Sampling }
  | { ok: false; failure: AuditorFailure; status: number | null; code: string | null }

export interface AuditorProvider {
  readonly provider: AuditorConfig['provider']
  readonly model: string
  complete(req: AuditorRequest): Promise<ProviderResult>
}

export interface ProviderOptions {
  transport?: NotionTransport
  env?: NodeJS.ProcessEnv
  nodeVersion?: string
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}

function lowered(value: unknown): unknown {
  return typeof value === 'string' ? value.toLowerCase() : value
}

export function parseVerdict(text: string): { ok: true; verdict: AuditorVerdict } | { ok: false; error: string } {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return { ok: false, error: 'the answer is not one JSON object' }
  }
  if (raw !== null && typeof raw === 'object' && !Array.isArray(raw)) {
    const r = raw as Record<string, unknown>
    raw = {
      ...r,
      role: lowered(r.role),
      decision: lowered(r.decision),
      findings: Array.isArray(r.findings)
        ? r.findings.map((f: unknown) => (f !== null && typeof f === 'object' && !Array.isArray(f) ? { ...(f as Record<string, unknown>), severity: lowered((f as Record<string, unknown>).severity) } : f))
        : r.findings,
    }
  }
  const parsed = VerdictSchema.safeParse(raw)
  if (parsed.success) return { ok: true, verdict: parsed.data }
  const issues = parsed.error.issues.slice(0, 5).map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
  return { ok: false, error: issues.join('; ').slice(0, 600) }
}

function errorCodeOf(json: Record<string, unknown> | null, key: string | null): string | null {
  const err = json?.error
  if (err === null || typeof err !== 'object') return null
  const e = err as Record<string, unknown>
  for (const candidate of [e.code, e.type]) {
    if (typeof candidate === 'string' && /^[A-Za-z0-9_.:-]{1,64}$/.test(candidate) && (key === null || !candidate.includes(key))) return candidate
  }
  return null
}

export function statusFailure(status: number): AuditorFailure {
  if (status === 401 || status === 403) return 'key'
  if (status === 404) return 'not_found'
  if (status === 400 || status === 413 || status === 422) return 'invalid'
  if (status === 429) return 'rate'
  if (status === 402) return 'credits'
  if (status === 504 || status === 524) return 'gateway_timeout'
  if (status >= 500) return 'unavailable'
  return 'bad_response'
}

class AuditorHttp {
  private readonly plan: ProxyPlan
  private readonly transport: NotionTransport
  private readonly now: () => number
  private readonly sleep: (ms: number) => Promise<void>

  constructor(
    private readonly target: BaseUrl,
    private readonly timeoutMs: number,
    private readonly key: string | null,
    opts: ProviderOptions = {},
  ) {
    this.now = opts.now ?? Date.now
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)))
    this.plan = target.local ? { kind: 'direct' } : proxyPlan(opts.env ?? process.env, opts.nodeVersion ?? process.version, target.host, target.port)
    this.transport = opts.transport ?? nodeTransport(target, this.plan)
  }

  async post(path: string, headers: Record<string, string>, body: string): Promise<{ ok: true; json: Record<string, unknown>; status: number } | { ok: false; failure: AuditorFailure; status: number | null; code: string | null }> {
    if (this.plan.kind === 'refused') return { ok: false, failure: this.plan.failure, status: null, code: null }
    const deadline = this.now() + this.timeoutMs
    let slowed: { ok: false; failure: AuditorFailure; status: number; code: string | null } | null = null
    for (let attempt = 0; ; attempt++) {
      const left = deadline - this.now()
      if (left <= 0) return slowed ?? { ok: false, failure: 'deadline', status: null, code: null }
      const waitedLong = left * 100 < this.timeoutMs * (100 - WAIT_SHARE_PERCENT)
      let res: RawResponse
      try {
        res = await this.transport({
          method: 'POST',
          path: `${this.target.path}${path}`,
          headers: { ...headers, 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': 'rsct-mcp', 'Content-Length': String(Buffer.byteLength(body)) },
          body,
          timeoutMs: Math.max(1, left),
          maxBytes: MAX_RESPONSE_BYTES,
          signal: new AbortController().signal,
        })
      } catch (err) {
        const failure = auditorTransportFailure(err, this.plan, this.now() >= deadline)
        if (slowed !== null && waitedLong && (failure === 'timeout' || failure === 'deadline')) return slowed
        return { ok: false, failure, status: null, code: null }
      }
      const json = parseObject(res.body)
      if (res.status >= 200 && res.status < 300) {
        return json === null ? { ok: false, failure: 'bad_response', status: res.status, code: null } : { ok: true, json, status: res.status }
      }
      const code = errorCodeOf(json, this.key)
      if (res.status === 429 || res.status === 503 || res.status === 529) {
        const after = retryAfterSeconds(header(res.headers, 'retry-after'))
        const wait = (after ?? 2 ** attempt) * 1000
        if (attempt < MAX_RETRIES && this.now() + wait < deadline) {
          slowed = { ok: false, failure: statusFailure(res.status), status: res.status, code }
          await this.sleep(wait)
          continue
        }
      }
      return { ok: false, failure: statusFailure(res.status), status: res.status, code }
    }
  }
}

function schemaInstruction(): string {
  return `Answer with one JSON object, and nothing else, that matches this JSON Schema:\n${JSON.stringify(VERDICT_JSON_SCHEMA)}`
}

function responseFormat(mode: AuditorConfig['output']): Record<string, unknown> {
  if (mode === 'json_object') return { type: 'json_object' }
  return { type: 'json_schema', json_schema: { name: 'rsct_verdict', ...(mode === 'json_schema_strict' ? { strict: true } : {}), schema: VERDICT_JSON_SCHEMA } }
}

export function openAiCompatibleBody(config: AuditorConfig, req: AuditorRequest): string {
  const system = config.output === 'json_object' ? `${req.system}\n\n${schemaInstruction()}` : req.system
  return JSON.stringify({
    model: config.model,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: req.user },
    ],
    ...(config.temperature !== null ? { temperature: config.temperature } : {}),
    response_format: responseFormat(config.output),
  })
}

export function anthropicBody(config: AuditorConfig, req: AuditorRequest): string {
  return JSON.stringify({
    model: config.model,
    max_tokens: ANTHROPIC_MAX_TOKENS,
    system: req.system,
    messages: [{ role: 'user', content: req.user }],
    output_config: { format: { type: 'json_schema', schema: VERDICT_JSON_SCHEMA } },
  })
}

export function auditorTransportFailure(err: unknown, plan: ProxyPlan, deadlineHit: boolean): AuditorFailure {
  const failure = transportFailure(err, plan, deadlineHit)
  return (AUDITOR_FAILURES as readonly string[]).includes(failure) ? (failure as AuditorFailure) : 'network'
}

function openAiText(json: Record<string, unknown>): { ok: true; text: string } | { ok: false; failure: AuditorFailure } {
  const choices = json.choices
  if (!Array.isArray(choices) || choices.length === 0) return { ok: false, failure: 'bad_response' }
  const choice = choices[0] as Record<string, unknown> | null
  const message = choice?.message as Record<string, unknown> | null | undefined
  if (message === null || message === undefined || typeof message !== 'object') return { ok: false, failure: 'bad_response' }
  if (typeof message.refusal === 'string' && message.refusal !== '') return { ok: false, failure: 'refused' }
  if (choice?.finish_reason === 'content_filter') return { ok: false, failure: 'refused' }
  if (choice?.finish_reason === 'length') return { ok: false, failure: 'incomplete' }
  return typeof message.content === 'string' ? { ok: true, text: message.content } : { ok: false, failure: 'bad_response' }
}

function anthropicText(json: Record<string, unknown>): { ok: true; text: string } | { ok: false; failure: AuditorFailure } {
  const stop = json.stop_reason
  if (stop === 'refusal') return { ok: false, failure: 'refused' }
  if (stop === 'max_tokens' || stop === 'model_context_window_exceeded') return { ok: false, failure: 'incomplete' }
  if (stop === 'schema_enforcement_failed') return { ok: false, failure: 'invalid_answer' }
  if (stop !== 'end_turn') return { ok: false, failure: 'bad_response' }
  const content = json.content
  if (!Array.isArray(content)) return { ok: false, failure: 'bad_response' }
  const texts = content.filter((b): b is { type: 'text'; text: string } => b !== null && typeof b === 'object' && (b as Record<string, unknown>).type === 'text' && typeof (b as Record<string, unknown>).text === 'string')
  const last = texts.at(-1)
  return last === undefined ? { ok: false, failure: 'bad_response' } : { ok: true, text: last.text }
}

export function answerText(provider: AuditorConfig['provider'], status: number, json: Record<string, unknown>): { ok: true; text: string } | { ok: false; failure: AuditorFailure; status: number | null; code: null } {
  const text = provider === 'anthropic' ? anthropicText(json) : openAiText(json)
  return text.ok ? text : { ok: false, failure: text.failure, status: text.failure === 'bad_response' ? status : null, code: null }
}

export function providerCall(config: AuditorConfig, key: string | null, req: AuditorRequest): { path: string; headers: Record<string, string>; body: string } {
  if (config.provider === 'anthropic') return { path: '/v1/messages', headers: { ...(key !== null ? { 'x-api-key': key } : {}), 'anthropic-version': ANTHROPIC_VERSION }, body: anthropicBody(config, req) }
  return { path: '/chat/completions', headers: key !== null ? { Authorization: `Bearer ${key}` } : {}, body: openAiCompatibleBody(config, req) }
}

export function createAuditorProvider(config: AuditorConfig, target: BaseUrl, key: string | null, opts: ProviderOptions = {}): AuditorProvider {
  const http = new AuditorHttp(target, config.timeout_s * 1000, key, opts)
  if (config.provider === 'anthropic') {
    return {
      provider: 'anthropic',
      model: config.model,
      async complete(req) {
        const call = providerCall(config, key, req)
        const r = await http.post(call.path, call.headers, call.body)
        if (!r.ok) return r
        const text = answerText('anthropic', r.status, r.json)
        return text.ok ? { ok: true, text: text.text, sampling: { temperature: null } } : text
      },
    }
  }
  return {
    provider: 'openai-compatible',
    model: config.model,
    async complete(req) {
      const call = providerCall(config, key, req)
      const r = await http.post(call.path, call.headers, call.body)
      if (!r.ok) return r
      const text = answerText('openai-compatible', r.status, r.json)
      return text.ok ? { ok: true, text: text.text, sampling: { temperature: config.temperature } } : text
    },
  }
}

export type VerdictResult =
  | { ok: true; verdict: AuditorVerdict; sampling: Sampling; calls: number }
  | { ok: false; failure: AuditorFailure; status: number | null; code: string | null; calls: number }

export type VerdictCheck = (verdict: AuditorVerdict) => { ok: true; verdict: AuditorVerdict } | { ok: false; error: string }

const ACCEPT: VerdictCheck = (verdict) => ({ ok: true, verdict })

export function correctionNote(error: string): string {
  return `Your previous answer was not valid (${error}). Answer again with only the JSON object the schema describes.`
}

export async function requestVerdict(provider: AuditorProvider, req: AuditorRequest, takeCall: () => QuotaResult, check: VerdictCheck = ACCEPT): Promise<VerdictResult> {
  let current = req
  let calls = 0
  for (let attempt = 0; attempt < 2; attempt++) {
    const quota = takeCall()
    if (!quota.ok) return { ok: false, failure: quota.failure, status: null, code: null, calls }
    calls++
    const r = await provider.complete(current)
    if (!r.ok) {
      if (r.failure === 'invalid_answer' && attempt === 0) {
        current = { system: req.system, user: `${req.user}\n\n${correctionNote('the output did not match the schema')}` }
        continue
      }
      return { ...r, calls }
    }
    const parsed = parseVerdict(r.text)
    const checked = parsed.ok ? check(parsed.verdict) : parsed
    if (checked.ok) return { ok: true, verdict: checked.verdict, sampling: r.sampling, calls }
    current = { system: req.system, user: `${req.user}\n\n${correctionNote(checked.error)}` }
  }
  return { ok: false, failure: 'invalid_answer', status: null, code: null, calls }
}

export const TEST_REQUEST: AuditorRequest = {
  system:
    'You review a code change against the project rules you are given. Reply only with the JSON object the schema describes. Set role to "reviewer" and roadmap_item to "outside". A finding with severity "block" quotes, in citation.excerpt, the exact words of the rule it breaks, and names the rule file in citation.source.',
  user: 'Project rule (file CONVENTIONS.md, section Time): Store every timestamp in UTC.\n\nChange (file src/clock.ts):\n+ export const stamp = (): string => new Date().toLocaleString()\n',
}

export function auditorFailureMessage(failure: AuditorFailure): string {
  switch (failure) {
    case 'proxy':
      return 'the proxy in HTTPS_PROXY refused or dropped the connection, or is not an http:// or https:// address'
    case 'proxy_unsupported':
      return 'this Node version cannot send the call through a proxy; Node 22.21 or later on 22, or 24.5 or later, can'
    case 'certificate':
      return 'the TLS certificate of the server, or of a proxy in front of it, was not trusted; if a company proxy inspects TLS, point NODE_EXTRA_CA_CERTS at its certificate'
    case 'network':
      return 'the server could not be reached from this machine'
    case 'timeout':
    case 'deadline':
      return 'the server took longer than the time limit in the configuration'
    case 'gateway_timeout':
      return 'a gateway in front of the server gave up waiting for it (504 or 524); its own time limit may be shorter than the one in the configuration'
    case 'too_large':
      return 'the answer was larger than 8 MB and was not read'
    case 'key':
      return 'the server refused the key (401 or 403): it is wrong, expired, revoked, or lacks access to this model'
    case 'not_found':
      return 'the server answered 404: check the address (an OpenAI-compatible address usually ends in /v1) and the model name'
    case 'invalid':
      return 'the server rejected the request as invalid (400, 413 or 422): the model may not support this output mode or temperature, or the request is too large'
    case 'rate':
      return 'the server slowed this key down (429); try again later'
    case 'credits':
      return 'the server refused the call for payment (402): the account of this key has no credit left'
    case 'unavailable':
      return 'the server did not answer normally (5xx or overloaded); try again later'
    case 'bad_response':
      return 'the server sent an answer RSCT could not read'
    case 'incomplete':
      return 'the model stopped before finishing its answer (token limit or context window)'
    case 'refused':
      return 'the model refused to answer'
    case 'invalid_answer':
      return 'the model answered twice with JSON that does not match the verdict schema'
    case 'quota':
      return 'the daily call limit in the configuration is used up'
    case 'quota_store':
      return 'the daily call count could not be read or updated'
  }
}

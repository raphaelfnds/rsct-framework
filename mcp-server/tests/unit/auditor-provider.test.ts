import { createServer, type IncomingHttpHeaders } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import {
  ANTHROPIC_MAX_TOKENS,
  ANTHROPIC_VERSION,
  VERDICT_JSON_SCHEMA,
  anthropicBody,
  createAuditorProvider,
  openAiCompatibleBody,
  parseVerdict,
  requestVerdict,
  type ProviderResult,
} from '../../src/lib/auditor-provider.js'
import { parseBaseUrl, type AuditorConfig, type BaseUrl, type QuotaResult } from '../../src/lib/auditor-store.js'
import { bypassesProxy, nodeTransport, proxyPlan } from '../../src/lib/notion-api.js'
import { ANTHROPIC_CONFIG, API_KEY, LOCAL_CONFIG, OPENAI_CONFIG, VALID_VERDICT, anthropicReply, fakeProvider, fakeTransport, openAiReply, type Reply } from './auditor-fixture.js'
import { fakeClock } from './notion-fixture.js'

const REQ = { system: 'SYS', user: 'USER' }

function target(config: AuditorConfig): BaseUrl {
  const r = parseBaseUrl(config.base_url, config.local_hosts)
  if (!r.ok) throw new Error(r.reason)
  return r.value
}

function provider(config: AuditorConfig, replies: Reply[], key: string | null = API_KEY, env: NodeJS.ProcessEnv = {}) {
  const fake = fakeTransport(replies)
  const clock = fakeClock()
  const p = createAuditorProvider(config, target(config), key, { transport: fake.transport, env, nodeVersion: 'v24.5.0', now: clock.now, sleep: clock.sleep })
  return { p, calls: fake.calls, clock }
}

describe('parseVerdict', () => {
  it('accepts a verdict, with or without a citation, and lowercases the enum values', () => {
    expect(parseVerdict(JSON.stringify(VALID_VERDICT))).toEqual({ ok: true, verdict: VALID_VERDICT })
    const upper = { ...VALID_VERDICT, decision: 'Reject', role: 'REVIEWER', findings: [{ ...VALID_VERDICT.findings[0], severity: 'Block' }] }
    expect(parseVerdict(JSON.stringify(upper)), 'mutation: an enum in another case refused').toEqual({ ok: true, verdict: VALID_VERDICT })
    const note = { ...VALID_VERDICT, decision: 'approve', findings: [{ title: 't', detail: '', citation: null, severity: 'note' }] }
    expect(parseVerdict(JSON.stringify(note)).ok).toBe(true)
  })

  it('refuses extra keys, missing keys, more than 20 findings and text that is not JSON', () => {
    expect(parseVerdict(JSON.stringify({ ...VALID_VERDICT, extra: 1 })).ok, 'mutation: unknown keys allowed').toBe(false)
    const { decision: _drop, ...missing } = VALID_VERDICT
    expect(parseVerdict(JSON.stringify(missing)).ok).toBe(false)
    expect(parseVerdict(JSON.stringify({ ...VALID_VERDICT, findings: Array.from({ length: 21 }, () => VALID_VERDICT.findings[0]) })).ok, 'mutation: the 20-finding cap removed').toBe(false)
    expect(parseVerdict(JSON.stringify({ ...VALID_VERDICT, role: 'boss' })).ok).toBe(false)
    expect(parseVerdict('Sure! {"role":"reviewer"}')).toEqual({ ok: false, error: 'the answer is not one JSON object' })
    const r = parseVerdict(JSON.stringify({ ...VALID_VERDICT, decision: 'maybe' }))
    expect(r.ok === false && r.error).toContain('decision')
  })
})

describe('what each provider sends', () => {
  it('openai-compatible: the exact body, strict schema, temperature 0', () => {
    expect(openAiCompatibleBody(OPENAI_CONFIG, REQ)).toBe(
      JSON.stringify({
        model: 'model-a',
        messages: [
          { role: 'system', content: 'SYS' },
          { role: 'user', content: 'USER' },
        ],
        temperature: 0,
        response_format: { type: 'json_schema', json_schema: { name: 'rsct_verdict', strict: true, schema: VERDICT_JSON_SCHEMA } },
      }),
    )
  })

  it('openai-compatible: no temperature when it is off, no strict for json_schema, the schema in the prompt for json_object', () => {
    const plain = JSON.parse(openAiCompatibleBody({ ...OPENAI_CONFIG, temperature: null, output: 'json_schema' }, REQ)) as Record<string, unknown>
    expect('temperature' in plain, 'mutation: temperature sent when the developer turned it off').toBe(false)
    expect(plain.response_format).toEqual({ type: 'json_schema', json_schema: { name: 'rsct_verdict', schema: VERDICT_JSON_SCHEMA } })
    const object = JSON.parse(openAiCompatibleBody({ ...OPENAI_CONFIG, output: 'json_object' }, REQ)) as { response_format: unknown; messages: Array<{ content: string }> }
    expect(object.response_format).toEqual({ type: 'json_object' })
    expect(object.messages[0]!.content, 'mutation: json_object without the schema in the prompt').toContain(JSON.stringify(VERDICT_JSON_SCHEMA))
  })

  it('anthropic: the exact body, never a temperature', () => {
    expect(anthropicBody(ANTHROPIC_CONFIG, REQ)).toBe(
      JSON.stringify({
        model: 'claude-model',
        max_tokens: ANTHROPIC_MAX_TOKENS,
        system: 'SYS',
        messages: [{ role: 'user', content: 'USER' }],
        output_config: { format: { type: 'json_schema', schema: VERDICT_JSON_SCHEMA } },
      }),
    )
  })

  it('openai-compatible: the path, and the Authorization header only when there is a key', async () => {
    const withKey = provider(OPENAI_CONFIG, [openAiReply(VALID_VERDICT)])
    expect(await withKey.p.complete(REQ)).toEqual({ ok: true, text: JSON.stringify(VALID_VERDICT), sampling: { temperature: 0 } })
    expect(withKey.calls[0]).toMatchObject({ method: 'POST', path: '/v1/chat/completions' })
    expect(withKey.calls[0]!.headers.Authorization).toBe(`Bearer ${API_KEY}`)
    expect(withKey.calls[0]!.body).toBe(openAiCompatibleBody(OPENAI_CONFIG, REQ))
    const local = provider(LOCAL_CONFIG, [openAiReply(VALID_VERDICT)], null)
    await local.p.complete(REQ)
    expect(Object.keys(local.calls[0]!.headers), 'mutation: Bearer sent with an empty key').not.toContain('Authorization')
  })

  it('anthropic: the path, x-api-key and the API version', async () => {
    const r = provider(ANTHROPIC_CONFIG, [anthropicReply(VALID_VERDICT)])
    expect(await r.p.complete(REQ)).toEqual({ ok: true, text: JSON.stringify(VALID_VERDICT), sampling: { temperature: null } })
    expect(r.calls[0]).toMatchObject({ path: '/v1/messages', headers: { 'x-api-key': API_KEY, 'anthropic-version': ANTHROPIC_VERSION, 'Content-Type': 'application/json' } })
    expect(Object.keys(r.calls[0]!.headers)).not.toContain('Authorization')
  })

  it('sends exactly the headers the fingerprint of the evaluation set holds, plus the fixed ones of the transport', async () => {
    for (const [config, reply, own] of [
      [OPENAI_CONFIG, openAiReply(VALID_VERDICT), (key: string | null): Record<string, string> => (key === null ? {} : { Authorization: `Bearer ${key}` })],
      [ANTHROPIC_CONFIG, anthropicReply(VALID_VERDICT), (key: string | null): Record<string, string> => ({ ...(key === null ? {} : { 'x-api-key': key }), 'anthropic-version': ANTHROPIC_VERSION })],
    ] as const) {
      for (const key of [API_KEY, null]) {
        const r = provider(config, [reply], key)
        await r.p.complete(REQ)
        const body = r.calls[0]!.body
        expect(r.calls[0]!.headers, `mutation: a header added to every call of ${config.provider} left out of ADR-065 item 3 and of this test`).toEqual({ ...own(key), 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': 'rsct-mcp', 'Content-Length': String(Buffer.byteLength(body ?? '')) })
      }
    }
  })
})

describe('how answers are told apart', () => {
  it('openai-compatible: a cut answer, a refusal and a filtered answer are failures', async () => {
    expect(await provider(OPENAI_CONFIG, [openAiReply('{"role"', 'length')]).p.complete(REQ)).toMatchObject({ ok: false, failure: 'incomplete' })
    expect(await provider(OPENAI_CONFIG, [openAiReply('x', 'content_filter')]).p.complete(REQ)).toMatchObject({ ok: false, failure: 'refused' })
    const refusal = { status: 200, json: { choices: [{ message: { content: null, refusal: 'no' }, finish_reason: 'stop' }] } }
    expect(await provider(OPENAI_CONFIG, [refusal]).p.complete(REQ)).toMatchObject({ ok: false, failure: 'refused' })
    expect(await provider(OPENAI_CONFIG, [{ status: 200, json: { choices: [] } }]).p.complete(REQ)).toMatchObject({ ok: false, failure: 'bad_response' })
  })

  it('an answer with no verdict in it carries its HTTP status, and a refusal or a cut answer does not', async () => {
    expect(await provider(OPENAI_CONFIG, [{ status: 200, json: { error: { message: 'gateway' } } }]).p.complete(REQ), 'mutation: the status of an empty answer dropped').toMatchObject({ ok: false, failure: 'bad_response', status: 200 })
    expect(await provider(OPENAI_CONFIG, [{ status: 200, json: { choices: [] } }]).p.complete(REQ)).toMatchObject({ ok: false, failure: 'bad_response', status: 200 })
    expect(await provider(OPENAI_CONFIG, [{ status: 200, json: { choices: [{ message: { content: null }, finish_reason: 'stop' }] } }]).p.complete(REQ)).toMatchObject({ ok: false, failure: 'bad_response', status: 200 })
    expect(await provider(ANTHROPIC_CONFIG, [{ status: 200, json: { content: [] } }]).p.complete(REQ)).toMatchObject({ ok: false, failure: 'bad_response', status: 200 })
    expect(await provider(OPENAI_CONFIG, [openAiReply('x', 'content_filter')]).p.complete(REQ), 'mutation: the status carried by every failure of the answer').toMatchObject({ ok: false, failure: 'refused', status: null })
    expect(await provider(OPENAI_CONFIG, [openAiReply('{"role"', 'length')]).p.complete(REQ)).toMatchObject({ ok: false, failure: 'incomplete', status: null })
    expect(await provider(ANTHROPIC_CONFIG, [anthropicReply('x', 'refusal')]).p.complete(REQ)).toMatchObject({ ok: false, failure: 'refused', status: null })
  })

  it('anthropic: the stop reasons, and the last text block', async () => {
    expect(await provider(ANTHROPIC_CONFIG, [anthropicReply('x', 'schema_enforcement_failed')]).p.complete(REQ), 'mutation: schema enforcement failure taken as text').toMatchObject({ ok: false, failure: 'invalid_answer' })
    expect(await provider(ANTHROPIC_CONFIG, [anthropicReply('x', 'max_tokens')]).p.complete(REQ)).toMatchObject({ ok: false, failure: 'incomplete' })
    expect(await provider(ANTHROPIC_CONFIG, [anthropicReply('x', 'refusal')]).p.complete(REQ)).toMatchObject({ ok: false, failure: 'refused' })
    const two = { status: 200, json: { content: [{ type: 'text', text: 'first' }, { type: 'thinking', thinking: 'z' }, { type: 'text', text: 'last' }], stop_reason: 'end_turn' } }
    expect(await provider(ANTHROPIC_CONFIG, [two]).p.complete(REQ)).toMatchObject({ ok: true, text: 'last' })
  })
})

describe('HTTP failures never carry the key or the body', () => {
  it('names the failure, the status and a short code only', async () => {
    const echo = { status: 401, json: { error: { type: 'authentication_error', message: `invalid x-api-key ${API_KEY}` } } }
    const r = await provider(ANTHROPIC_CONFIG, [echo]).p.complete(REQ)
    expect(r).toEqual({ ok: false, failure: 'key', status: 401, code: 'authentication_error' })
    expect(JSON.stringify(r), 'mutation: the error body echoed').not.toContain(API_KEY)
    expect(await provider(OPENAI_CONFIG, [{ status: 404, json: { error: { code: 'model_not_found' } } }]).p.complete(REQ)).toEqual({ ok: false, failure: 'not_found', status: 404, code: 'model_not_found' })
    expect(await provider(OPENAI_CONFIG, [{ status: 400, json: { error: { code: `bad ${API_KEY}` } } }]).p.complete(REQ), 'mutation: any code string passed on').toEqual({ ok: false, failure: 'invalid', status: 400, code: null })
    expect(await provider(OPENAI_CONFIG, [{ status: 401, json: { error: { code: API_KEY } } }]).p.complete(REQ), 'mutation: a code that is the key passed on').toEqual({ ok: false, failure: 'key', status: 401, code: null })
    expect(await provider(OPENAI_CONFIG, [{ status: 401, json: { error: { code: API_KEY } } }], null).p.complete(REQ)).toMatchObject({ code: API_KEY })
    expect(await provider(OPENAI_CONFIG, [{ status: 500, body: 'oops' }]).p.complete(REQ)).toEqual({ ok: false, failure: 'unavailable', status: 500, code: null })
    for (const status of [504, 524]) expect(await provider(OPENAI_CONFIG, [{ status, body: 'gateway' }]).p.complete(REQ), `mutation: a ${status} of a gateway read as the server down`).toEqual({ ok: false, failure: 'gateway_timeout', status, code: null })
    expect(await provider(OPENAI_CONFIG, [{ status: 502, body: 'bad gateway' }]).p.complete(REQ)).toMatchObject({ failure: 'unavailable', status: 502 })
    expect(await provider(OPENAI_CONFIG, [{ status: 200, body: 'not json' }]).p.complete(REQ)).toMatchObject({ ok: false, failure: 'bad_response' })
  })

  it('waits for Retry-After when it fits the time limit, and gives up when it does not', async () => {
    const ok = provider(OPENAI_CONFIG, [{ status: 429, headers: { 'retry-after': '3' } }, openAiReply(VALID_VERDICT)])
    expect((await ok.p.complete(REQ)).ok).toBe(true)
    expect(ok.clock.slept, 'mutation: Retry-After ignored').toEqual([3_000])
    const long = provider(OPENAI_CONFIG, [{ status: 429, headers: { 'retry-after': '500' } }, openAiReply(VALID_VERDICT)])
    expect(await long.p.complete(REQ), 'mutation: a wait past the time limit').toMatchObject({ ok: false, failure: 'rate', status: 429 })
    expect(long.clock.slept).toEqual([])
    const busy = provider(OPENAI_CONFIG, [{ status: 529 }, { status: 529 }, { status: 529 }, openAiReply(VALID_VERDICT)])
    expect(await busy.p.complete(REQ), 'mutation: endless retries').toMatchObject({ ok: false, failure: 'unavailable' })
    expect(busy.calls).toHaveLength(3)
  })

  it('stops with deadline when an error comes after the time limit, and with the answer that asked to wait when the time ran out after the wait', async () => {
    const clock = fakeClock()
    const late = createAuditorProvider(OPENAI_CONFIG, target(OPENAI_CONFIG), API_KEY, {
      transport: fakeTransport([{ status: 503, headers: { 'retry-after': '1' } }, openAiReply(VALID_VERDICT)]).transport,
      env: {},
      nodeVersion: 'v24.5.0',
      now: clock.now,
      sleep: async (ms) => {
        await clock.sleep(ms + 200_000)
      },
    })
    expect(await late.complete(REQ), 'mutation: a call sent after the time limit, or the time spent waiting for the server told as a time out').toEqual({ ok: false, failure: 'unavailable', status: 503, code: null })
    const waitClock = fakeClock()
    let sent = 0
    const waited = createAuditorProvider(OPENAI_CONFIG, target(OPENAI_CONFIG), API_KEY, {
      transport: async () => {
        sent++
        if (sent === 1) return { status: 429, headers: { 'retry-after': '100' }, body: Buffer.from('{"error":{"code":"rate_limit_exceeded"}}', 'utf8') }
        await waitClock.sleep(30_000)
        throw Object.assign(new Error('late'), { code: 'ERR_RSCT_TIMEOUT' })
      },
      env: {},
      nodeVersion: 'v24.5.0',
      now: waitClock.now,
      sleep: waitClock.sleep,
    })
    expect(await waited.complete(REQ), 'mutation: the time spent waiting for a rate limit told as a time out of the model').toEqual({ ok: false, failure: 'rate', status: 429, code: 'rate_limit_exceeded' })
    expect(sent).toBe(2)
    const refusedClock = fakeClock()
    let first = true
    const afterWait = createAuditorProvider(OPENAI_CONFIG, target(OPENAI_CONFIG), API_KEY, {
      transport: async () => {
        if (first) {
          first = false
          return { status: 429, headers: { 'retry-after': '1' }, body: Buffer.from('{}', 'utf8') }
        }
        throw Object.assign(new Error('refused'), { code: 'ECONNREFUSED' })
      },
      env: {},
      nodeVersion: 'v24.5.0',
      now: refusedClock.now,
      sleep: refusedClock.sleep,
    })
    expect(await afterWait.complete(REQ), 'mutation: a failure other than the time running out, after a wait, told as the rate limit').toEqual({ ok: false, failure: 'network', status: null, code: null })
    const slow = fakeClock()
    const dropped = createAuditorProvider(OPENAI_CONFIG, target(OPENAI_CONFIG), API_KEY, {
      transport: async () => {
        await slow.sleep(130_000)
        throw Object.assign(new Error('reset'), { code: 'ECONNRESET' })
      },
      env: {},
      nodeVersion: 'v24.5.0',
      now: slow.now,
    })
    expect(await dropped.complete(REQ), 'mutation: a reset after the time limit told as a network failure').toMatchObject({ failure: 'deadline' })
  })

  it('keeps the answer of the server after a time out only when the waits and the tries before them took more than a tenth of the time limit', async () => {
    const afterWait = async (status: number, retryAfter: number) => {
      const clock = fakeClock()
      let sent = 0
      const provider = createAuditorProvider(OPENAI_CONFIG, target(OPENAI_CONFIG), API_KEY, {
        transport: async () => {
          sent++
          if (sent === 1) return { status, headers: { 'retry-after': String(retryAfter) }, body: Buffer.from('{"error":{"code":"busy"}}', 'utf8') }
          await clock.sleep(200_000)
          throw Object.assign(new Error('late'), { code: 'ERR_RSCT_TIMEOUT' })
        },
        env: {},
        nodeVersion: 'v24.5.0',
        now: clock.now,
        sleep: clock.sleep,
      })
      const r = await provider.complete(REQ)
      expect(sent).toBe(2)
      return r
    }
    expect(await afterWait(429, 1), 'mutation: a time out after a wait of 1 s of the 120 s told as the rate limit').toEqual({ ok: false, failure: 'deadline', status: null, code: null })
    expect(await afterWait(429, 12), 'mutation: a wait of exactly a tenth of the time limit counted as a long one').toEqual({ ok: false, failure: 'deadline', status: null, code: null })
    expect(await afterWait(429, 13), 'mutation: a time out after a wait of more than a tenth of the time limit told as a time out of the model').toEqual({ ok: false, failure: 'rate', status: 429, code: 'busy' })
    expect(await afterWait(503, 1), 'mutation: a time out after a short wait on a 503 told as the server unavailable').toEqual({ ok: false, failure: 'deadline', status: null, code: null })
    expect(await afterWait(503, 13), 'mutation: a time out after a long wait on a 503 told as a time out of the model').toEqual({ ok: false, failure: 'unavailable', status: 503, code: 'busy' })
    const steps = async (tries: Array<{ took: number; retryAfter: number }>) => {
      const clock = fakeClock()
      let sent = 0
      const provider = createAuditorProvider(OPENAI_CONFIG, target(OPENAI_CONFIG), API_KEY, {
        transport: async () => {
          const step = tries[sent++]
          if (step === undefined) {
            await clock.sleep(200_000)
            throw Object.assign(new Error('late'), { code: 'ERR_RSCT_TIMEOUT' })
          }
          await clock.sleep(step.took)
          return { status: 429, headers: { 'retry-after': String(step.retryAfter) }, body: Buffer.from('{"error":{"code":"busy"}}', 'utf8') }
        },
        env: {},
        nodeVersion: 'v24.5.0',
        now: clock.now,
        sleep: clock.sleep,
      })
      const r = await provider.complete(REQ)
      expect(sent).toBe(tries.length + 1)
      return r
    }
    expect(await steps([{ took: 14_000, retryAfter: 1 }]), 'mutation: only the waits counted, not the time the try before them took').toEqual({ ok: false, failure: 'rate', status: 429, code: 'busy' })
    expect(await steps([{ took: 11_000, retryAfter: 1 }]), 'mutation: a try and a wait of exactly a tenth of the time limit counted as long').toEqual({ ok: false, failure: 'deadline', status: null, code: null })
    expect(await steps([{ took: 0, retryAfter: 7 }, { took: 0, retryAfter: 7 }]), 'mutation: only the longest wait counted, not the waits together').toEqual({ ok: false, failure: 'rate', status: 429, code: 'busy' })
  })

  it('maps a transport error to its failure', async () => {
    const config = OPENAI_CONFIG
    const failing = (code: string) =>
      createAuditorProvider(config, target(config), API_KEY, {
        transport: () => Promise.reject(Object.assign(new Error(`boom ${API_KEY}`), { code })),
        env: {},
        nodeVersion: 'v24.5.0',
      }).complete(REQ)
    expect(await failing('ECONNREFUSED')).toEqual({ ok: false, failure: 'network', status: null, code: null })
    expect(await failing('ERR_RSCT_TIMEOUT')).toMatchObject({ failure: 'timeout' })
    expect(await failing('SELF_SIGNED_CERT_IN_CHAIN')).toMatchObject({ failure: 'certificate' })
  })
})

describe('proxy: which calls go through it', () => {
  it('NO_PROXY with a port matches only that port', () => {
    expect(bypassesProxy('api.example.test:8443', 'api.example.test', 8443)).toBe(true)
    expect(bypassesProxy('api.example.test:8443', 'api.example.test', 443), 'mutation: the port ignored').toBe(false)
    expect(bypassesProxy('notion.com:443')).toBe(true)
    expect(proxyPlan({ HTTPS_PROXY: 'http://p:3128', NO_PROXY: '.example.test:8443' }, 'v24.5.0', 'api.example.test', 8443)).toEqual({ kind: 'direct' })
    expect(proxyPlan({ HTTPS_PROXY: 'http://p:3128' }, 'v24.5.0', 'api.example.test', 8443)).toEqual({ kind: 'proxy', url: 'http://p:3128' })
  })

  it('a remote call that needs a proxy this Node cannot use fails without sending', async () => {
    const fake = fakeTransport([openAiReply(VALID_VERDICT)])
    const p = createAuditorProvider(OPENAI_CONFIG, target(OPENAI_CONFIG), API_KEY, { transport: fake.transport, env: { HTTPS_PROXY: 'http://p:3128' }, nodeVersion: 'v20.19.0' })
    expect(await p.complete(REQ)).toMatchObject({ ok: false, failure: 'proxy_unsupported' })
    expect(fake.calls).toHaveLength(0)
  })

  it('a plain http target is never given a proxy', () => {
    expect(() => nodeTransport({ protocol: 'http:', host: 'localhost', port: 1 }, { kind: 'proxy', url: 'http://p:1' })).toThrow(/never sent through a proxy/)
  })
})

describe('a real call to a server on 127.0.0.1 (no network)', () => {
  let close: (() => Promise<void>) | null = null
  afterEach(async () => {
    await close?.()
    close = null
  })

  it('goes straight to the local server even with HTTPS_PROXY set, and sends no Authorization without a key', async () => {
    const seen: Array<{ url: string | undefined; headers: IncomingHttpHeaders; body: string }> = []
    const server = createServer((req, res) => {
      let body = ''
      req.on('data', (c: Buffer) => (body += c.toString('utf8')))
      req.on('end', () => {
        seen.push({ url: req.url, headers: req.headers, body })
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(openAiReply(VALID_VERDICT).json))
      })
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    close = () => new Promise<void>((r) => server.close(() => r()))
    const port = (server.address() as AddressInfo).port
    const config: AuditorConfig = { ...LOCAL_CONFIG, base_url: `http://127.0.0.1:${port}/v1`, timeout_s: 10 }
    const p = createAuditorProvider(config, target(config), null, { env: { HTTPS_PROXY: 'http://127.0.0.1:9', ALL_PROXY: 'http://127.0.0.1:9' }, nodeVersion: 'v20.0.0' })
    const r = await p.complete(REQ)
    expect(r, 'mutation: a local server sent through the proxy').toMatchObject({ ok: true })
    expect(seen).toHaveLength(1)
    expect(seen[0]!.url).toBe('/v1/chat/completions')
    expect(seen[0]!.headers.authorization).toBeUndefined()
    expect(seen[0]!.body).toBe(openAiCompatibleBody(config, REQ))
  })
})

describe('requestVerdict', () => {
  const ok = (text: string): ProviderResult => ({ ok: true, text, sampling: { temperature: 0 } })
  const counter = (limit: number) => {
    let used = 0
    return { take: (): QuotaResult => (used >= limit ? { ok: false, failure: 'quota', used, limit } : { ok: true, used: ++used, limit }), used: () => used }
  }

  it('one valid answer is one call', async () => {
    const p = fakeProvider([ok(JSON.stringify(VALID_VERDICT))])
    const q = counter(5)
    expect(await requestVerdict(p, REQ, q.take)).toEqual({ ok: true, verdict: VALID_VERDICT, sampling: { temperature: 0 }, calls: 1 })
    expect(q.used()).toBe(1)
  })

  it('an invalid answer gets one more try carrying the error, then fails', async () => {
    const p = fakeProvider([ok('{"role":"reviewer"}'), ok(JSON.stringify(VALID_VERDICT))])
    const r = await requestVerdict(p, REQ, counter(5).take)
    expect(r).toMatchObject({ ok: true, calls: 2 })
    expect(p.requests[1]!.system).toBe('SYS')
    expect(p.requests[1]!.user, 'mutation: the retry sends the same request').toMatch(/^USER\n\nYour previous answer was not valid \(.*decision.*\)\. Answer again with only the JSON object the schema describes\.$/s)
    const twice = fakeProvider([ok('nope'), ok('nope again')])
    expect(await requestVerdict(twice, REQ, counter(5).take), 'mutation: a third try').toEqual({ ok: false, failure: 'invalid_answer', status: null, code: null, calls: 2 })
    expect(twice.requests).toHaveLength(2)
  })

  it('a schema enforcement failure is retried like an invalid answer; other failures are not', async () => {
    const enforced = fakeProvider([{ ok: false, failure: 'invalid_answer', status: null, code: null }, ok(JSON.stringify(VALID_VERDICT))])
    expect(await requestVerdict(enforced, REQ, counter(5).take)).toMatchObject({ ok: true, calls: 2 })
    const key = fakeProvider([{ ok: false, failure: 'key', status: 401, code: null }, ok(JSON.stringify(VALID_VERDICT))])
    expect(await requestVerdict(key, REQ, counter(5).take), 'mutation: a refused key retried').toEqual({ ok: false, failure: 'key', status: 401, code: null, calls: 1 })
  })

  it('every call takes from the daily limit, and a used-up limit sends nothing', async () => {
    const p = fakeProvider([ok('nope'), ok(JSON.stringify(VALID_VERDICT))])
    const q = counter(1)
    expect(await requestVerdict(p, REQ, q.take), 'mutation: the retry not counted').toMatchObject({ ok: false, failure: 'quota', calls: 1 })
    const none = fakeProvider([ok(JSON.stringify(VALID_VERDICT))])
    expect(await requestVerdict(none, REQ, counter(0).take)).toMatchObject({ ok: false, failure: 'quota', calls: 0 })
    expect(none.requests, 'mutation: a call made past the limit').toHaveLength(0)
  })
})

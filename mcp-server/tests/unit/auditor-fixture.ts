import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AuditorProvider, ProviderResult } from '../../src/lib/auditor-provider.js'
import type { AuditorConfig } from '../../src/lib/auditor-store.js'
import type { NotionTransport, RawRequest } from '../../src/lib/notion-api.js'

export const API_KEY = 'fake-key.Abc_123-xyz'

export const OPENAI_CONFIG: AuditorConfig = {
  format: 1,
  provider: 'openai-compatible',
  base_url: 'https://api.example.test/v1',
  model: 'model-a',
  context_tokens: 128_000,
  timeout_s: 120,
  daily_limit: 50,
  local_hosts: [],
  output: 'json_schema_strict',
  temperature: 0,
}

export const LOCAL_CONFIG: AuditorConfig = {
  ...OPENAI_CONFIG,
  base_url: 'http://localhost:11434/v1',
  model: 'llama3.1:8b',
  timeout_s: 600,
}

export const ANTHROPIC_CONFIG: AuditorConfig = {
  ...OPENAI_CONFIG,
  provider: 'anthropic',
  base_url: 'https://api.anthropic.com',
  model: 'claude-model',
  output: null,
  temperature: null,
}

export const VALID_VERDICT = {
  role: 'reviewer',
  roadmap_item: 'outside',
  findings: [{ title: 'Local time stored', detail: 'stamp uses local time', citation: { source: 'CONVENTIONS.md', excerpt: 'Store every timestamp in UTC.', ref: 'Time' }, severity: 'block' }],
  decision: 'reject',
  previous_blocks: [] as Array<{ id: string; resolved: boolean }>,
}

export interface Reply {
  status: number
  json?: unknown
  body?: string
  headers?: Record<string, string>
}

export function openAiReply(content: unknown, finish = 'stop'): Reply {
  return { status: 200, json: { choices: [{ index: 0, message: { role: 'assistant', content: typeof content === 'string' ? content : JSON.stringify(content) }, finish_reason: finish }] } }
}

export function anthropicReply(content: unknown, stop = 'end_turn'): Reply {
  return { status: 200, json: { type: 'message', role: 'assistant', content: [{ type: 'text', text: typeof content === 'string' ? content : JSON.stringify(content) }], stop_reason: stop } }
}

export function fakeTransport(replies: Reply[]): { transport: NotionTransport; calls: RawRequest[] } {
  const calls: RawRequest[] = []
  let i = 0
  const transport: NotionTransport = async (req) => {
    calls.push(req)
    const reply = replies[Math.min(i++, replies.length - 1)]!
    return { status: reply.status, headers: reply.headers ?? {}, body: Buffer.from(reply.body ?? (reply.json === undefined ? '' : JSON.stringify(reply.json)), 'utf8') }
  }
  return { transport, calls }
}

export function fakeProvider(results: ProviderResult[]): AuditorProvider & { requests: Array<{ system: string; user: string }> } {
  const requests: Array<{ system: string; user: string }> = []
  let i = 0
  return {
    provider: 'openai-compatible',
    model: 'fake',
    requests,
    async complete(req) {
      requests.push(req)
      return results[Math.min(i++, results.length - 1)]!
    },
  }
}

const homes: string[] = []

export function tempHome(): string {
  const dir = mkdtempSync(join(tmpdir(), 'rsct-auditor-'))
  homes.push(dir)
  return dir
}

export function cleanHomes(): void {
  for (const dir of homes.splice(0)) rmSync(dir, { recursive: true, force: true })
}

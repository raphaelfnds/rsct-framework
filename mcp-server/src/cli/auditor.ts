import {
  ANTHROPIC_DEFAULT_URL,
  AUDITOR_KEY_CHAR,
  AUDITOR_KEY_SHAPE,
  AUDITOR_OUTPUT_MODES,
  AUDITOR_PROVIDERS,
  DEFAULT_DAILY_LIMIT,
  DEFAULT_TIMEOUT_LOCAL_S,
  DEFAULT_TIMEOUT_REMOTE_S,
  HOST_SHAPE,
  MODEL_SHAPE,
  SUBAGENT_DEFAULT_CONTEXT,
  SUBAGENT_MAX_CONTEXT,
  SUBAGENT_MIN_CONTEXT,
  auditorApprovalHash,
  auditorHome,
  checkAuditorConfig,
  isAuditorConfigApproved,
  isSubagentContextApproved,
  parseBaseUrl,
  readAuditorConfig,
  readAuditorKey,
  readAuditorRemoval,
  readDailyUsage,
  readSubagentContext,
  removeAuditorConfig,
  removeSubagentContext,
  takeDailyCall,
  writeAuditorConfig,
  writeSubagentContext,
  type AuditorConfig,
  type AuditorOutputMode,
  type AuditorProviderName,
  type BaseUrl,
} from '../lib/auditor-store.js'
import { keyLine } from '../lib/auditor-approval.js'
import { TEST_REQUEST, auditorFailureMessage, createAuditorProvider, requestVerdict, type VerdictResult } from '../lib/auditor-provider.js'
import type { NotionTransport } from '../lib/notion-api.js'
import { askLine, readHidden, type KeyInput, type TextOutput } from './notion-key.js'

export interface AuditorIO {
  stdin: KeyInput & NodeJS.ReadableStream
  stdout: TextOutput
  stderr: TextOutput
  env: NodeJS.ProcessEnv
  home: string
  transport?: NotionTransport
  nodeVersion?: string
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  date?: () => Date
}

const USAGE = [
  'Usage: rsct-mcp auditor set    configure the model that audits the agent on this machine (the key is typed hidden)',
  '       rsct-mcp auditor show   show the configuration, never the key',
  '       rsct-mcp auditor test   send a fixed test request, with no project data, to the configured model',
  '       rsct-mcp auditor off    remove the configuration and the key from this machine',
  `       rsct-mcp auditor subagent --context <n>   set the context window, in tokens, of the model behind the Claude Code subagent auditor (${SUBAGENT_MIN_CONTEXT} to ${SUBAGENT_MAX_CONTEXT})`,
  `       rsct-mcp auditor subagent --reset         go back to the default of ${SUBAGENT_DEFAULT_CONTEXT} tokens`,
  '',
  'The configuration lives in ~/.rsct/keys/auditor/. The first time RSCT uses a new configuration or a new subagent context window, a window asks you to approve it.',
  '',
].join('\n')

class Stop extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message)
  }
}

async function ask(io: AuditorIO, label: string, fallback: string): Promise<string> {
  const answer = await askLine(io, `${label}${fallback !== '' ? ` [${fallback}]` : ''}: `)
  if (answer === null) throw new Stop(130, 'Cancelled. Nothing was saved.')
  const value = answer.trim()
  return value === '' ? fallback : value
}

async function askNumber(io: AuditorIO, label: string, fallback: number | null, min: number, max: number): Promise<number> {
  const text = await ask(io, label, fallback === null ? '' : String(fallback))
  if (!/^\d+$/.test(text) || Number(text) < min || Number(text) > max) throw new Stop(2, `${label}: give a whole number from ${min} to ${max}. Nothing was saved.`)
  return Number(text)
}

function parseHosts(text: string): string[] {
  if (text.toLowerCase() === 'none') return []
  const hosts = [...new Set(text.split(/[,\s]+/).map((h) => h.trim().toLowerCase().replace(/^\[(.*)\]$/, '$1')).filter((h) => h !== ''))]
  const bad = hosts.find((h) => !HOST_SHAPE.test(h))
  if (bad !== undefined) throw new Stop(2, `${bad} is not a host name or address. Nothing was saved.`)
  if (hosts.length > 16) throw new Stop(2, 'Mark at most 16 hosts as local. Nothing was saved.')
  return hosts
}

function sameOrigin(a: string, b: string): boolean {
  try {
    return new URL(a).origin === new URL(b).origin
  } catch {
    return false
  }
}

function needsTerminal(io: AuditorIO, sub: string): boolean {
  if (io.stdin.isTTY === true && typeof io.stdin.setRawMode === 'function') return false
  const gitBash = typeof io.env.MSYSTEM === 'string' && io.env.MSYSTEM !== ''
  io.stderr.write(
    `rsct-mcp auditor ${sub} needs a terminal: run it yourself, in your own terminal, never through the agent.\n` +
      (gitBash ? `In Git Bash, run it from PowerShell or cmd as \`rsct-mcp.cmd auditor ${sub}\`, or here as \`winpty rsct-mcp.cmd auditor ${sub}\`.\n` : ''),
  )
  return true
}

function testCall(io: AuditorIO, config: AuditorConfig, target: BaseUrl, key: string | null): Promise<VerdictResult> {
  const provider = createAuditorProvider(config, target, key, {
    env: io.env,
    ...(io.transport !== undefined ? { transport: io.transport } : {}),
    ...(io.nodeVersion !== undefined ? { nodeVersion: io.nodeVersion } : {}),
    ...(io.now !== undefined ? { now: io.now } : {}),
    ...(io.sleep !== undefined ? { sleep: io.sleep } : {}),
  })
  return requestVerdict(provider, TEST_REQUEST, () => takeDailyCall(config.daily_limit, io.home, io.date?.() ?? new Date()))
}

function failureLine(r: Extract<VerdictResult, { ok: false }>): string {
  const http = r.status !== null ? ` (HTTP ${r.status}${r.code !== null ? `, ${r.code}` : ''})` : ''
  return `${auditorFailureMessage(r.failure)}${http}`
}

async function set(io: AuditorIO): Promise<number> {
  const current = readAuditorConfig(io.home)
  const prev = current.kind === 'config' ? current.config : null
  if (current.kind === 'invalid') io.stdout.write(`The saved configuration is invalid (${current.reason}); a new one replaces it.\n`)
  io.stdout.write('Configure the model that audits the agent on this machine. Enter keeps the value in [brackets].\n')

  const provider = await ask(io, `Provider, ${AUDITOR_PROVIDERS.join(' or ')}`, prev?.provider ?? 'openai-compatible')
  if (!(AUDITOR_PROVIDERS as readonly string[]).includes(provider)) throw new Stop(2, `The provider must be ${AUDITOR_PROVIDERS.join(' or ')}. Nothing was saved.`)
  const name = provider as AuditorProviderName
  const urlDefault = prev !== null && prev.provider === name ? prev.base_url : name === 'anthropic' ? ANTHROPIC_DEFAULT_URL : ''
  const urlText = await ask(io, 'Address of the API, for example https://api.openai.com/v1 or http://localhost:11434/v1', urlDefault)
  if (urlText === '') throw new Stop(2, 'The address is required. Nothing was saved.')
  const hosts = parseHosts(await ask(io, 'Hosts to treat as local besides localhost, comma-separated ("none" for none)', prev !== null && prev.local_hosts.length > 0 ? prev.local_hosts.join(',') : 'none'))
  const target = parseBaseUrl(urlText, hosts)
  if (!target.ok) throw new Stop(2, `${urlText}: ${target.reason}. Nothing was saved.`)
  const model = await ask(io, 'Model name', prev?.model ?? '')
  if (!MODEL_SHAPE.test(model)) throw new Stop(2, 'The model name is required, without spaces. Nothing was saved.')
  const context = await askNumber(io, 'Context window of the model, in tokens', prev?.context_tokens ?? null, 1_000, 10_000_000)
  const sameKind = current.kind === 'config' && current.target.local === target.value.local
  const timeout = await askNumber(io, 'Time limit per call, in seconds', prev !== null && sameKind ? prev.timeout_s : target.value.local ? DEFAULT_TIMEOUT_LOCAL_S : DEFAULT_TIMEOUT_REMOTE_S, 5, 3_600)
  const limit = await askNumber(io, 'Calls allowed per day', prev?.daily_limit ?? DEFAULT_DAILY_LIMIT, 1, 10_000)

  let output: AuditorOutputMode | null = null
  let temperature: 0 | null = null
  if (name === 'openai-compatible') {
    const mode = await ask(io, `Output mode, ${AUDITOR_OUTPUT_MODES.join(', ')} (DeepSeek needs json_object)`, prev?.output ?? 'json_schema_strict')
    if (!(AUDITOR_OUTPUT_MODES as readonly string[]).includes(mode)) throw new Stop(2, `The output mode must be ${AUDITOR_OUTPUT_MODES.join(', ')}. Nothing was saved.`)
    output = mode as AuditorOutputMode
    const send = (await ask(io, 'Send temperature 0 (steadier answers; some hosted models refuse it), yes or no', prev === null || prev.temperature === 0 ? 'yes' : 'no')).toLowerCase()
    if (send !== 'yes' && send !== 'no') throw new Stop(2, 'Answer yes or no for the temperature. Nothing was saved.')
    temperature = send === 'yes' ? 0 : null
  }

  const saved = readAuditorKey(io.home)
  const keepable = saved.kind === 'key' && prev !== null && sameOrigin(prev.base_url, target.value.url)
  const typed = await readHidden(
    io.stdin,
    io.stderr,
    keepable
      ? 'Paste the API key (it is not shown). Enter alone keeps the saved key; a single dot removes it: '
      : 'Paste the API key (it is not shown), or press Enter for none (a server on this machine usually needs none): ',
    AUDITOR_KEY_CHAR,
  )
  if (typed === null) throw new Stop(130, 'Cancelled. Nothing was saved.')
  const key = typed === '' ? (keepable && saved.kind === 'key' ? saved.key : null) : typed === '.' ? null : typed
  if (key !== null && !AUDITOR_KEY_SHAPE.test(key)) throw new Stop(1, 'That does not look like an API key (16 to 512 letters, digits, dots, dashes or underscores). Nothing was saved.')

  const checked = checkAuditorConfig({ format: 1, provider: name, base_url: target.value.url, model, context_tokens: context, timeout_s: timeout, daily_limit: limit, local_hosts: hosts, output, temperature })
  if (!checked.ok) throw new Stop(2, `The configuration is invalid (${checked.reason}). Nothing was saved.`)

  io.stdout.write(`Testing ${model} at ${target.value.url} with a fixed request that carries no project data...\n`)
  const result = await testCall(io, checked.config, checked.target, key)
  if (!result.ok) throw new Stop(1, `The configuration was not saved: ${failureLine(result)}.`)
  let path: string
  try {
    path = writeAuditorConfig(checked.config, key, io.home)
  } catch (err) {
    throw new Stop(1, `Saving failed: ${err instanceof Error ? err.message : String(err)}.`)
  }
  io.stdout.write(`The model answered with a valid verdict. Saved the configuration to ${path}${key !== null ? ', with the key next to it' : ''}.\n`)
  io.stdout.write('The first time RSCT uses this configuration, a window asks you to approve it.\n')
  return 0
}

function noAuditor(io: AuditorIO): string {
  const removal = readAuditorRemoval(io.home)
  const when = removal === null ? '' : `: its configuration was removed (at ${removal.at})`
  return `No auditor is configured on this machine${when}. \`rsct-mcp auditor set\` configures one.`
}

function subagentLine(io: AuditorIO): string {
  const read = readSubagentContext(io.home)
  const label = 'Subagent context window'
  if (read.kind === 'absent') return `${label}: not set: ${SUBAGENT_DEFAULT_CONTEXT} is used`
  if (read.kind === 'bad') return `${label}: the file at ${read.path} is not used (${read.reason}): ${SUBAGENT_DEFAULT_CONTEXT} is used`
  const approved = isSubagentContextApproved(read.canonical, io.home)
  return `${label}: ${read.tokens} tokens, ${approved ? 'approved on this machine' : `not approved yet (a window asks the first time RSCT uses it; until then ${SUBAGENT_DEFAULT_CONTEXT} is used)`}`
}

function show(io: AuditorIO): number {
  const read = readAuditorConfig(io.home)
  if (read.kind === 'absent') {
    io.stdout.write(`${noAuditor(io)}\n${subagentLine(io)}\n`)
    return 0
  }
  if (read.kind === 'invalid') {
    io.stderr.write(`The auditor configuration at ${read.path} is invalid (${read.reason}). \`rsct-mcp auditor set\` replaces it.\n`)
    io.stdout.write(`${subagentLine(io)}\n`)
    return 1
  }
  const c = read.config
  const key = readAuditorKey(io.home)
  const used = readDailyUsage(io.home, io.date?.() ?? new Date())
  const lines = [
    `Configuration: ${read.path}`,
    `Provider: ${c.provider}`,
    `Address: ${c.base_url} (${read.target.local ? 'local' : 'remote'})`,
    `Model: ${c.model}`,
    `Key: ${key.kind === 'key' ? keyLine(key.key) : key.kind === 'absent' ? 'none' : 'saved but unreadable'}`,
    `Output mode: ${c.output ?? 'json_schema (native)'}`,
    `Temperature: ${c.temperature === null ? 'not sent' : String(c.temperature)}`,
    `Context window: ${c.context_tokens} tokens`,
    `Time limit: ${c.timeout_s} s per call`,
    `Calls today: ${used === null ? 'unreadable' : used} of ${c.daily_limit}`,
    `Hosts marked as local: ${c.local_hosts.length === 0 ? 'none' : c.local_hosts.join(', ')}`,
    `Approved on this machine: ${(key.kind === 'key' || key.kind === 'absent') && isAuditorConfigApproved(auditorApprovalHash(c, key.kind === 'key' ? key.key : null), io.home) ? 'yes' : 'not yet (a window asks the first time RSCT uses it)'}`,
    subagentLine(io),
  ]
  io.stdout.write(`${lines.join('\n')}\n`)
  return 0
}

async function test(io: AuditorIO): Promise<number> {
  const read = readAuditorConfig(io.home)
  if (read.kind === 'absent') throw new Stop(1, noAuditor(io))
  if (read.kind === 'invalid') throw new Stop(1, `The auditor configuration at ${read.path} is invalid (${read.reason}).`)
  const key = readAuditorKey(io.home)
  if (key.kind === 'invalid' || key.kind === 'unreadable') throw new Stop(1, 'The saved auditor key could not be read. `rsct-mcp auditor set` saves it again.')
  io.stdout.write(`Testing ${read.config.model} at ${read.config.base_url} with a fixed request that carries no project data...\n`)
  const result = await testCall(io, read.config, read.target, key.kind === 'key' ? key.key : null)
  if (!result.ok) throw new Stop(1, `The test failed: ${failureLine(result)}.`)
  const findings = result.verdict.findings.length
  io.stdout.write(`The model answered with a valid verdict: ${result.verdict.decision}, ${findings} ${findings === 1 ? 'finding' : 'findings'}, in ${result.calls} ${result.calls === 1 ? 'call' : 'calls'}.\n`)
  return 0
}

function off(io: AuditorIO): number {
  const { removed, kept, mark } = removeAuditorConfig(io.home)
  for (const k of kept) io.stderr.write(`Not removed: ${k.path} (${k.reason}).\n`)
  if (removed.length === 0 && kept.length === 0) {
    io.stdout.write('No auditor configuration to remove.\n')
    return 0
  }
  for (const path of removed) io.stdout.write(`Removed ${path}.\n`)
  io.stdout.write('The machine secret and the call counts stay: they hold no key.\n')
  if (mark === 'written') io.stdout.write('RSCT keeps a mark that the configuration was removed, and says so where it would have used the auditor.\n')
  if (typeof mark === 'object') io.stderr.write(`The mark that the configuration was removed could not be written (${mark.failed}).\n`)
  return kept.length > 0 || typeof mark === 'object' ? 1 : 0
}

function subagent(io: AuditorIO, rest: readonly string[]): number {
  if (rest[0] === '--reset') return resetSubagent(io)
  const text = rest[1] ?? ''
  const tokens = Number(text)
  if (!/^\d+$/.test(text) || tokens < SUBAGENT_MIN_CONTEXT || tokens > SUBAGENT_MAX_CONTEXT) {
    throw new Stop(1, `The context window must be a whole number of tokens from ${SUBAGENT_MIN_CONTEXT} to ${SUBAGENT_MAX_CONTEXT}. Nothing was saved.`)
  }
  let path: string
  try {
    path = writeSubagentContext(tokens, io.home)
  } catch (err) {
    throw new Stop(1, `Saving failed: ${err instanceof Error ? err.message : String(err)}.`)
  }
  io.stdout.write(`Saved the subagent context window, ${tokens} tokens, to ${path}.\n`)
  io.stdout.write(`The first time RSCT uses it, a window asks you to approve it. Until you approve it, RSCT uses ${SUBAGENT_DEFAULT_CONTEXT} tokens.\n`)
  return 0
}

function resetSubagent(io: AuditorIO): number {
  const { removed, kept } = removeSubagentContext(io.home)
  for (const k of kept) io.stderr.write(`Not removed: ${k.path} (${k.reason}).\n`)
  if (removed.length === 0 && kept.length === 0) {
    io.stdout.write(`No subagent context window to remove. RSCT uses ${SUBAGENT_DEFAULT_CONTEXT} tokens.\n`)
    return 0
  }
  for (const path of removed) io.stdout.write(`Removed ${path}.\n`)
  if (kept.length > 0) return 1
  io.stdout.write(`RSCT is back to ${SUBAGENT_DEFAULT_CONTEXT} tokens for the subagent.\n`)
  return 0
}

function usageError(sub: string, rest: readonly string[]): string | null {
  if (!['set', 'show', 'test', 'off', 'subagent'].includes(sub)) return `Unknown subcommand ${sub}.`
  if (sub !== 'subagent') return rest.length > 0 ? 'Too many arguments.' : null
  const [option, ...values] = rest
  if (option === undefined) return 'Missing option: subagent takes --context <n> or --reset.'
  if (option === '--reset') return values.length > 0 ? 'Too many arguments.' : null
  if (option !== '--context') return `Unknown option ${option}.`
  if (values.length === 0) return 'Missing value for --context.'
  return values.length > 1 ? 'Too many arguments.' : null
}

export async function runAuditor(args: readonly string[], io: AuditorIO): Promise<number> {
  const [sub, ...rest] = args
  if (sub === '--help' || sub === '-h' || sub === 'help') {
    io.stdout.write(USAGE)
    return 0
  }
  const usage = sub === undefined ? 'Missing subcommand.' : usageError(sub, rest)
  if (sub === undefined || usage !== null) {
    io.stderr.write(`${usage}\n${USAGE}`)
    return 2
  }
  if (sub === 'show') return show(io)
  if (needsTerminal(io, sub)) return 1
  try {
    if (sub === 'set') return await set(io)
    if (sub === 'test') return await test(io)
    if (sub === 'subagent') return subagent(io, rest)
    return off(io)
  } catch (err) {
    if (!(err instanceof Stop)) throw err
    io.stderr.write(`${err.message}\n`)
    return err.code
  }
}

export function processAuditorIO(): AuditorIO {
  return {
    stdin: process.stdin,
    stdout: process.stdout,
    stderr: process.stderr,
    env: process.env,
    home: auditorHome(),
  }
}

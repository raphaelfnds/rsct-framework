import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it } from 'vitest'
import { runAuditor, type AuditorIO } from '../../src/cli/auditor.js'
import { TEST_REQUEST, openAiCompatibleBody } from '../../src/lib/auditor-provider.js'
import { auditorApprovalHash, auditorDir, ensureMachineSecret, readAuditorConfig, readAuditorKey, readDailyUsage, recordAuditorApproval, writeAuditorConfig, type AuditorConfig } from '../../src/lib/auditor-store.js'
import type { RawRequest } from '../../src/lib/notion-api.js'
import { ANTHROPIC_CONFIG, API_KEY, LOCAL_CONFIG, OPENAI_CONFIG, VALID_VERDICT, anthropicReply, cleanHomes, fakeTransport, openAiReply, tempHome, type Reply } from './auditor-fixture.js'
import { fakeClock } from './notion-fixture.js'

afterEach(cleanHomes)

const DAY = new Date(2026, 11, 22, 10)

interface Run {
  code: number
  out: string
  err: string
  modes: boolean[]
  home: string
  calls: RawRequest[]
}

async function run(args: string[], opts: { input?: string[]; tty?: boolean; replies?: Reply[]; home?: string; env?: NodeJS.ProcessEnv } = {}): Promise<Run> {
  const home = opts.home ?? tempHome()
  const stdin = new PassThrough() as PassThrough & { isTTY?: boolean; setRawMode?: (mode: boolean) => void }
  const modes: boolean[] = []
  if (opts.tty !== false) {
    stdin.isTTY = true
    stdin.setRawMode = (mode) => {
      modes.push(mode)
    }
  }
  const queue = [...(opts.input ?? [])]
  const out: string[] = []
  const err: string[] = []
  const fake = fakeTransport(opts.replies ?? [openAiReply(VALID_VERDICT)])
  const clock = fakeClock()
  const io: AuditorIO = {
    stdin,
    stdout: { write: (t: string) => out.push(t) },
    stderr: {
      write: (t: string) => {
        err.push(t)
        if (t.endsWith(': ') && queue.length > 0) {
          const next = queue.shift()!
          setImmediate(() => stdin.write(next))
        }
      },
    },
    env: opts.env ?? {},
    home,
    transport: fake.transport,
    nodeVersion: 'v24.5.0',
    now: clock.now,
    sleep: clock.sleep,
    date: () => DAY,
  }
  const code = await runAuditor(args, io)
  return { code, out: out.join(''), err: err.join(''), modes, home, calls: fake.calls }
}

const REMOTE_ANSWERS = ['openai-compatible\n', 'https://api.example.test/v1\n', '\n', 'model-a\n', '128000\n', '\n', '\n', '\n', '\n']

describe('rsct-mcp auditor: who may run it', () => {
  it('set, test and off refuse without a terminal and send nothing; show does not need one', async () => {
    for (const sub of ['set', 'test', 'off']) {
      const r = await run([sub], { tty: false, input: [...REMOTE_ANSWERS, `${API_KEY}\r`] })
      expect(r.code, sub).toBe(1)
      expect(r.err).toContain(`rsct-mcp auditor ${sub} needs a terminal: run it yourself, in your own terminal, never through the agent`)
      expect(r.calls, 'mutation: a call made without a terminal').toHaveLength(0)
    }
    expect((await run(['show'], { tty: false })).code).toBe(0)
    expect((await run(['set'], { tty: false, env: { MSYSTEM: 'MINGW64' } })).err).toContain('winpty rsct-mcp.cmd auditor set')
  })

  it('usage errors and help', async () => {
    expect((await run([])).code).toBe(2)
    expect((await run(['on'])).code).toBe(2)
    expect((await run(['set', 'now'])).code, 'mutation: extra arguments ignored').toBe(2)
    const help = await run(['--help'])
    expect(help.code).toBe(0)
    expect(help.out).toContain('rsct-mcp auditor set')
  })
})

describe('rsct-mcp auditor set', () => {
  it('asks each setting, reads the key hidden, tests it, then saves', async () => {
    const r = await run(['set'], { input: [...REMOTE_ANSWERS, `${API_KEY}\r`] })
    expect(r.code, r.err).toBe(0)
    const read = readAuditorConfig(r.home)
    expect(read).toMatchObject({ kind: 'config', config: OPENAI_CONFIG })
    expect(readAuditorKey(r.home)).toMatchObject({ kind: 'key', key: API_KEY })
    expect(r.modes, 'mutation: the terminal left in raw mode').toEqual([true, false])
    expect(r.out + r.err, 'mutation: the key echoed').not.toContain(API_KEY)
    expect(r.calls).toHaveLength(1)
    expect(r.calls[0]!.body, 'mutation: project data or another request sent by the test').toBe(openAiCompatibleBody(OPENAI_CONFIG, TEST_REQUEST))
    expect(r.out).toContain('Saved the configuration to')
    expect(r.out).toContain('a window asks you to approve it')
    expect(readDailyUsage(r.home, DAY), 'mutation: the test call not counted').toBe(1)
  })

  it('a failed test saves nothing and never shows the key', async () => {
    const r = await run(['set'], { input: [...REMOTE_ANSWERS, `${API_KEY}\r`], replies: [{ status: 401, json: { error: { code: 'invalid_api_key', message: `bad ${API_KEY}` } } }] })
    expect(r.code).toBe(1)
    expect(r.err).toContain('The configuration was not saved: the server refused the key (401 or 403)')
    expect(r.err).toContain('(HTTP 401, invalid_api_key)')
    expect(r.out + r.err).not.toContain(API_KEY)
    expect(existsSync(join(auditorDir(r.home), 'config.json')), 'mutation: saved before the test passed').toBe(false)
    expect(existsSync(join(auditorDir(r.home), 'key'))).toBe(false)
  })

  it('refuses plain http to another machine before any call', async () => {
    const answers = ['openai-compatible\n', 'http://10.1.2.3:11434/v1\n', '\n']
    const r = await run(['set'], { input: answers })
    expect(r.code).toBe(2)
    expect(r.err).toContain('plain http:// is accepted only for this machine')
    expect(r.calls).toHaveLength(0)
    const marked = await run(['set'], { input: ['openai-compatible\n', 'http://10.1.2.3:11434/v1\n', '10.1.2.3\n', 'llama\n', '8000\n', '\n', '\n', '\n', 'no\n', '\r'] })
    expect(marked.code, marked.err).toBe(0)
    expect(readAuditorConfig(marked.home), 'mutation: a host marked as local refused, or the answers not saved').toMatchObject({ config: { local_hosts: ['10.1.2.3'], timeout_s: 600, temperature: null } })
    expect(readAuditorKey(marked.home).kind).toBe('absent')
  })

  it('anthropic asks no output mode and no temperature, and takes the default address', async () => {
    const r = await run(['set'], { input: ['anthropic\n', '\n', '\n', 'claude-model\n', '128000\n', '\n', '\n', `${API_KEY}\r`], replies: [anthropicReply(VALID_VERDICT)] })
    expect(r.code, r.err).toBe(0)
    expect(readAuditorConfig(r.home)).toMatchObject({ config: ANTHROPIC_CONFIG })
    expect(r.err, 'mutation: the openai-compatible questions asked for anthropic').not.toContain('Output mode')
    expect(r.calls[0]!.path).toBe('/v1/messages')
  })

  it('Enter keeps the saved key only for the same address; a dot removes it', async () => {
    const home = tempHome()
    writeAuditorConfig(OPENAI_CONFIG, API_KEY, home)
    const same = await run(['set'], { home, input: ['\n', '\n', '\n', '\n', '\n', '\n', '\n', '\n', '\n', '\r'] })
    expect(same.code, same.err).toBe(0)
    expect(same.err).toContain('Enter alone keeps the saved key')
    expect(same.calls[0]!.headers.Authorization).toBe(`Bearer ${API_KEY}`)
    expect(readAuditorKey(home)).toMatchObject({ kind: 'key', key: API_KEY })
    const moved = await run(['set'], { home, input: ['\n', 'https://other.example.test/v1\n', '\n', '\n', '\n', '\n', '\n', '\n', '\n', '\r'] })
    expect(moved.code, moved.err).toBe(0)
    expect(moved.calls[0]!.headers.Authorization, 'mutation: the old key sent to a new address').toBeUndefined()
    expect(readAuditorKey(home).kind).toBe('absent')
    writeAuditorConfig(OPENAI_CONFIG, API_KEY, home)
    const dot = await run(['set'], { home, input: ['\n', '\n', '\n', '\n', '\n', '\n', '\n', '\n', '\n', '.\r'] })
    expect(dot.code, dot.err).toBe(0)
    expect(readAuditorKey(home).kind).toBe('absent')
  })

  it('the time limit offered follows the address: a server on this machine gets more time', async () => {
    const home = tempHome()
    writeAuditorConfig(OPENAI_CONFIG, API_KEY, home)
    const r = await run(['set'], { home, input: ['\n', 'http://localhost:11434/v1\n', '\n', 'llama\n', '\n', '\n', '\n', '\n', '\n', '\r'] })
    expect(r.code, r.err).toBe(0)
    expect(r.err).toContain('Time limit per call, in seconds [600]')
    expect(readAuditorConfig(home), 'mutation: the remote time limit kept for a local server').toMatchObject({ config: { timeout_s: 600 } })
  })

  it('Ctrl+C at the key, a bad number or a bad key saves nothing', async () => {
    const cancel = await run(['set'], { input: [...REMOTE_ANSWERS, '\u0003'] })
    expect(cancel.code, 'mutation: Ctrl+C taken as an empty key').toBe(130)
    expect(cancel.modes).toEqual([true, false])
    const number = await run(['set'], { input: ['openai-compatible\n', 'https://api.example.test/v1\n', '\n', 'm\n', 'lots\n'] })
    expect(number.code).toBe(2)
    const short = await run(['set'], { input: [...REMOTE_ANSWERS, 'abc\r'] })
    expect(short.code).toBe(1)
    for (const r of [cancel, number, short]) {
      expect(r.calls).toHaveLength(0)
      expect(existsSync(join(auditorDir(r.home), 'config.json'))).toBe(false)
    }
  })
})

describe('rsct-mcp auditor show, test and off', () => {
  it('show lists the configuration without the key', async () => {
    expect((await run(['show'])).out).toContain('No auditor is configured on this machine.')
    const home = tempHome()
    writeAuditorConfig(OPENAI_CONFIG, API_KEY, home)
    const before = await run(['show'], { home, tty: false })
    expect(before.out).toContain('Approved on this machine: not yet')
    expect(before.out).toContain('Key: saved')
    expect(before.out).toContain('Calls today: 0 of 50')
    expect(before.out + before.err, 'mutation: show prints the key').not.toContain(API_KEY)
    expect(before.out).toMatch(/Key: saved \(fingerprint [0-9a-f]{12}\)/)
    recordAuditorApproval(auditorApprovalHash(OPENAI_CONFIG, API_KEY), home)
    expect((await run(['show'], { home })).out).toContain('Approved on this machine: yes')
  })

  it('test sends the fixed request with the saved configuration', async () => {
    const home = tempHome()
    writeAuditorConfig(LOCAL_CONFIG, null, home)
    const r = await run(['test'], { home })
    expect(r.code, r.err).toBe(0)
    expect(r.out).toContain('The model answered with a valid verdict: reject, 1 finding, in 1 call.')
    expect(r.calls[0]!.body, 'mutation: test sends something other than the fixed request').toBe(openAiCompatibleBody(LOCAL_CONFIG, TEST_REQUEST))
    const none = await run(['test'])
    expect(none.code).toBe(1)
    expect(none.calls).toHaveLength(0)
  })

  it('off removes the configuration and the key, and keeps the secret', async () => {
    const home = tempHome()
    const config: AuditorConfig = OPENAI_CONFIG
    writeAuditorConfig(config, API_KEY, home)
    ensureMachineSecret(home)
    const r = await run(['off'], { home })
    expect(r.code).toBe(0)
    expect(r.out).toContain(`Removed ${join(auditorDir(home), 'config.json')}.`)
    expect(r.out).toContain('RSCT keeps a mark that the configuration was removed')
    expect(readAuditorConfig(home).kind).toBe('absent')
    expect(readAuditorKey(home).kind).toBe('absent')
    expect(readFileSync(join(auditorDir(home), 'secret'), 'utf8')).toContain('"id"')
    expect((await run(['off'], { home })).out).toContain('No auditor configuration to remove.')
    writeAuditorConfig(LOCAL_CONFIG, null, home)
    mkdirSync(join(auditorDir(home), 'key'))
    const folder = await run(['off'], { home })
    expect(folder.code, 'mutation: a file left behind reported as success').toBe(1)
    expect(folder.err).toContain(`Not removed: ${join(auditorDir(home), 'key')} (it is a folder, not a file).`)
  })

  it('show and test say when the configuration was removed, and off says when the mark could not be written', async () => {
    const home = tempHome()
    writeAuditorConfig(LOCAL_CONFIG, null, home)
    expect((await run(['off'], { home })).code).toBe(0)
    expect((await run(['show'], { home, tty: false })).out, 'mutation: show hides the removal').toMatch(/^No auditor is configured on this machine: its configuration was removed \(at \d{4}-/)
    expect((await run(['test'], { home })).err).toContain('its configuration was removed (at ')
    expect((await run(['show'])).out).toBe('No auditor is configured on this machine. `rsct-mcp auditor set` configures one.\n')
    const again = tempHome()
    writeAuditorConfig(LOCAL_CONFIG, null, again)
    mkdirSync(join(auditorDir(again), 'removed.json'))
    const r = await run(['off'], { home: again })
    expect(r.code, 'mutation: a mark that failed reported as success').toBe(1)
    expect(r.err).toContain('The mark that the configuration was removed could not be written (')
    expect(r.err, 'mutation: the mark reported as a file not removed').not.toContain('Not removed')
    expect(r.out).not.toContain('RSCT keeps a mark')
  })
})

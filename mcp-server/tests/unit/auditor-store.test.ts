import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  SUBAGENT_DEFAULT_CONTEXT,
  auditorApprovalHash,
  auditorDir,
  checkAuditorConfig,
  ensureMachineSecret,
  isAuditorConfigApproved,
  isLocalHost,
  isSubagentContextApproved,
  parseBaseUrl,
  readAuditorConfig,
  readAuditorKey,
  readAuditorRemoval,
  readDailyUsage,
  readSubagentContext,
  recordAuditorApproval,
  recordSubagentApproval,
  removeAuditorConfig,
  removeSubagentContext,
  subagentApprovalHash,
  takeDailyCall,
  writeAuditorConfig,
  writeSubagentContext,
} from '../../src/lib/auditor-store.js'
import type { AuditorConfig } from '../../src/lib/auditor-store.js'
import { ANTHROPIC_CONFIG, API_KEY, LOCAL_CONFIG, OPENAI_CONFIG, cleanHomes, tempHome } from './auditor-fixture.js'

const POSIX = process.platform !== 'win32'

const broken = vi.hoisted(() => ({ configWrite: false, keyWrite: false, markWrite: false, approvalsLock: false, subagentLock: false }))

vi.mock('../../src/lib/notion-store.js', async (original) => {
  const real = await original<typeof import('../../src/lib/notion-store.js')>()
  return {
    ...real,
    writePrivateFile: (dir: string, name: string, text: string) => {
      if (broken.configWrite && name === 'config.json') throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' })
      if (broken.keyWrite && name === 'key') throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
      if (broken.markWrite && name === 'removed.json') throw Object.assign(new Error('EROFS'), { code: 'EROFS' })
      return real.writePrivateFile(dir, name, text)
    },
    takeLock: (lock: string) => ((broken.approvalsLock && lock.endsWith('approved.json.lock')) || (broken.subagentLock && lock.endsWith('subagent.lock')) ? false : real.takeLock(lock)),
  }
})

afterEach(() => {
  broken.configWrite = false
  broken.keyWrite = false
  broken.markWrite = false
  broken.approvalsLock = false
  broken.subagentLock = false
  cleanHomes()
})

describe('parseBaseUrl: where the auditor may send the package', () => {
  it('takes https anywhere and keeps the path without a trailing slash', () => {
    const r = parseBaseUrl(' https://API.example.test:8443/v1/ ', [])
    expect(r).toEqual({ ok: true, value: { url: 'https://api.example.test:8443/v1', protocol: 'https:', host: 'api.example.test', port: 8443, path: '/v1', local: false } })
    expect(parseBaseUrl('https://api.anthropic.com', [])).toMatchObject({ ok: true, value: { port: 443, path: '' } })
  })

  it('takes plain http only for this machine or a host the developer marked as local', () => {
    expect(parseBaseUrl('http://localhost:11434/v1', [])).toMatchObject({ ok: true, value: { local: true, port: 11434 } })
    expect(parseBaseUrl('http://127.0.0.1:1234/v1', [])).toMatchObject({ ok: true, value: { local: true } })
    expect(parseBaseUrl('http://[::1]:1234/v1', [])).toMatchObject({ ok: true, value: { host: '::1', local: true } })
    expect(parseBaseUrl('http://172.20.0.1:11434/v1', []).ok, 'mutation: plain http to another machine accepted').toBe(false)
    expect(parseBaseUrl('http://172.20.0.1:11434/v1', ['172.20.0.1'])).toMatchObject({ ok: true, value: { local: true } })
    expect(parseBaseUrl('http://localhost.evil.test/v1', []).ok, 'mutation: a host that only starts with localhost taken as local').toBe(false)
    expect(isLocalHost('128.0.0.1', [])).toBe(false)
  })

  it('refuses other schemes, credentials in the address, queries and fragments', () => {
    expect(parseBaseUrl('ftp://localhost/v1', []).ok).toBe(false)
    expect(parseBaseUrl('https://user:pass@api.example.test/v1', []).ok, 'mutation: credentials in the address kept').toBe(false)
    expect(parseBaseUrl('https://api.example.test/v1?key=1', []).ok).toBe(false)
    expect(parseBaseUrl('https://api.example.test/v1#x', []).ok).toBe(false)
    expect(parseBaseUrl('not an address', []).ok).toBe(false)
  })
})

describe('checkAuditorConfig', () => {
  it('accepts the three shapes and refuses mixed or unknown fields', () => {
    for (const c of [OPENAI_CONFIG, LOCAL_CONFIG, ANTHROPIC_CONFIG]) expect(checkAuditorConfig(c).ok, c.provider).toBe(true)
    expect(checkAuditorConfig({ ...ANTHROPIC_CONFIG, temperature: 0 }).ok, 'mutation: temperature sent to anthropic').toBe(false)
    expect(checkAuditorConfig({ ...ANTHROPIC_CONFIG, output: 'json_object' }).ok).toBe(false)
    expect(checkAuditorConfig({ ...OPENAI_CONFIG, output: null }).ok).toBe(false)
    expect(checkAuditorConfig({ ...OPENAI_CONFIG, extra: true }).ok, 'mutation: unknown fields allowed').toBe(false)
    expect(checkAuditorConfig({ ...OPENAI_CONFIG, temperature: 0.7 }).ok).toBe(false)
    expect(checkAuditorConfig({ ...OPENAI_CONFIG, base_url: 'https://api.example.test/v1/' }).ok, 'mutation: an address not in normal form saved').toBe(false)
    expect(checkAuditorConfig({ ...OPENAI_CONFIG, base_url: 'http://10.0.0.5/v1' }).ok).toBe(false)
    expect(checkAuditorConfig({ ...OPENAI_CONFIG, model: 'has space' }).ok).toBe(false)
  })

  it('the approval hash covers every field, the address and the provider included', () => {
    const base = auditorApprovalHash(OPENAI_CONFIG, null)
    expect(auditorApprovalHash({ ...OPENAI_CONFIG }, null)).toBe(base)
    const changes: Array<Partial<AuditorConfig>> = [
      { base_url: 'https://api.other.test/v1' },
      { provider: 'anthropic', output: null, temperature: null },
      { temperature: null },
      { output: 'json_object' },
      { model: 'model-b' },
      { daily_limit: 51 },
      { local_hosts: ['h'] },
      { timeout_s: 121 },
      { context_tokens: 1_001 },
    ]
    for (const changed of changes) {
      expect(auditorApprovalHash({ ...OPENAI_CONFIG, ...changed }, null), `mutation: ${Object.keys(changed)[0]} left out of the hash`).not.toBe(base)
    }
  })
})

describe('the configuration and the key on disk', () => {
  it('writes both privately, reads them back, and the hash matches the file', () => {
    const h = tempHome()
    const path = writeAuditorConfig(OPENAI_CONFIG, API_KEY, h)
    expect(path).toBe(join(auditorDir(h), 'config.json'))
    const read = readAuditorConfig(h)
    expect(read).toMatchObject({ kind: 'config', config: OPENAI_CONFIG })
    expect(readAuditorKey(h)).toMatchObject({ kind: 'key', key: API_KEY })
    expect(readFileSync(path, 'utf8'), 'mutation: the key written into the configuration').not.toContain(API_KEY)
    if (POSIX) {
      expect(statSync(join(auditorDir(h), 'key')).mode & 0o777, 'mutation: the key readable by others').toBe(0o600)
      expect(statSync(path).mode & 0o777).toBe(0o600)
      expect(statSync(auditorDir(h)).mode & 0o777).toBe(0o700)
      expect(statSync(join(h, '.rsct', 'keys')).mode & 0o777).toBe(0o700)
    }
  })

  it('a configuration without a key removes the old key', () => {
    const h = tempHome()
    writeAuditorConfig(OPENAI_CONFIG, API_KEY, h)
    writeAuditorConfig(LOCAL_CONFIG, null, h)
    expect(readAuditorKey(h).kind, 'mutation: an old key left behind for a new address').toBe('absent')
  })

  it('a configuration that fails to save leaves no key behind for the old address', () => {
    const h = tempHome()
    writeAuditorConfig(LOCAL_CONFIG, null, h)
    broken.configWrite = true
    expect(() => writeAuditorConfig(OPENAI_CONFIG, API_KEY, h)).toThrow(/ENOSPC/)
    expect(readAuditorConfig(h)).toMatchObject({ kind: 'config', config: LOCAL_CONFIG })
    expect(readAuditorKey(h).kind, 'mutation: the new key written before the configuration').toBe('absent')
  })

  it('a key that fails to save leaves the configuration without a key, and says so', () => {
    const h = tempHome()
    broken.keyWrite = true
    expect(() => writeAuditorConfig(OPENAI_CONFIG, API_KEY, h)).toThrow('the configuration was saved without its key, which could not be written (EACCES)')
    expect(readAuditorConfig(h).kind).toBe('config')
    expect(readAuditorKey(h).kind).toBe('absent')
  })

  it('saving a configuration clears the approvals and the mark of a removal', () => {
    const h = tempHome()
    writeAuditorConfig(OPENAI_CONFIG, API_KEY, h)
    recordAuditorApproval(auditorApprovalHash(OPENAI_CONFIG, API_KEY), h)
    removeAuditorConfig(h)
    expect(readAuditorRemoval(h)).not.toBeNull()
    recordAuditorApproval(auditorApprovalHash(LOCAL_CONFIG, null), h)
    writeAuditorConfig(LOCAL_CONFIG, null, h)
    expect(isAuditorConfigApproved(auditorApprovalHash(LOCAL_CONFIG, null), h), 'mutation: an old approval survives a new set').toBe(false)
    expect(readAuditorRemoval(h), 'mutation: the removal mark outlives a new configuration').toBeNull()
  })

  it('saving or removing waits for the approvals lock, so an approval being recorded cannot bring old ones back', () => {
    const h = tempHome()
    writeAuditorConfig(OPENAI_CONFIG, API_KEY, h)
    recordAuditorApproval(auditorApprovalHash(OPENAI_CONFIG, API_KEY), h)
    broken.approvalsLock = true
    expect(() => writeAuditorConfig(LOCAL_CONFIG, null, h), 'mutation: set clears the approvals without their lock').toThrow('another RSCT process is updating the approvals, so nothing was saved')
    expect(readAuditorConfig(h)).toMatchObject({ kind: 'config', config: OPENAI_CONFIG })
    expect(readAuditorKey(h).kind).toBe('key')
    const r = removeAuditorConfig(h)
    expect(r.kept, 'mutation: off clears the approvals without their lock').toEqual([{ path: join(auditorDir(h), 'approved.json'), reason: 'another RSCT process is updating the approvals' }])
    expect(r.removed.map((p) => p.slice(auditorDir(h).length + 1))).toEqual(['config.json', 'key'])
    expect(r.mark).toBe('written')
  })

  it('the approval hash covers the key as well as every field', () => {
    const base = auditorApprovalHash(OPENAI_CONFIG, API_KEY)
    expect(auditorApprovalHash(OPENAI_CONFIG, `${API_KEY}x`), 'mutation: a new key reuses the approval').not.toBe(base)
    expect(auditorApprovalHash(OPENAI_CONFIG, null)).not.toBe(base)
    expect(auditorApprovalHash({ ...OPENAI_CONFIG, temperature: null }, API_KEY)).not.toBe(base)
    expect(auditorApprovalHash(OPENAI_CONFIG, API_KEY)).toBe(base)
  })

  it('refuses to write a bad key or a bad configuration', () => {
    const h = tempHome()
    expect(() => writeAuditorConfig(OPENAI_CONFIG, 'short', h)).toThrow()
    expect(() => writeAuditorConfig(OPENAI_CONFIG, 'a'.repeat(15), h), 'mutation: a key short enough to guess from its fingerprint').toThrow()
    expect(() => writeAuditorConfig({ ...OPENAI_CONFIG, output: null }, null, h)).toThrow()
    expect(existsSync(join(auditorDir(h), 'config.json'))).toBe(false)
  })

  it('reads a broken configuration or key as invalid, never as absent', () => {
    const h = tempHome()
    mkdirSync(auditorDir(h), { recursive: true })
    writeFileSync(join(auditorDir(h), 'config.json'), '{"format":1}')
    writeFileSync(join(auditorDir(h), 'key'), 'not a key with spaces')
    expect(readAuditorConfig(h).kind).toBe('invalid')
    expect(readAuditorKey(h).kind).toBe('invalid')
    writeFileSync(join(auditorDir(h), 'config.json'), 'nope')
    expect(readAuditorConfig(h)).toMatchObject({ kind: 'invalid', reason: 'not JSON' })
  })

  it.runIf(POSIX)('refuses a key folder that is a symbolic link', () => {
    const h = tempHome()
    const elsewhere = join(h, 'elsewhere')
    mkdirSync(elsewhere)
    mkdirSync(join(h, '.rsct', 'keys'), { recursive: true })
    symlinkSync(elsewhere, auditorDir(h))
    expect(() => writeAuditorConfig(OPENAI_CONFIG, API_KEY, h), 'mutation: the key written through a link').toThrow(/not a plain folder/)
    expect(readdirSync(elsewhere)).toEqual([])
  })

  it('off removes the configuration, the key and the approvals, and keeps the secret', () => {
    const h = tempHome()
    writeAuditorConfig(OPENAI_CONFIG, API_KEY, h)
    recordAuditorApproval(auditorApprovalHash(OPENAI_CONFIG, null), h)
    expect(ensureMachineSecret(h).ok).toBe(true)
    const first = removeAuditorConfig(h)
    expect(first.removed.map((p) => p.slice(auditorDir(h).length + 1))).toEqual(['config.json', 'key', 'approved.json'])
    expect(first.kept).toEqual([])
    expect(first.mark).toBe('written')
    expect(readAuditorRemoval(h), 'mutation: off leaves no mark').toMatchObject({ at: expect.stringMatching(/^\d{4}-/) })
    expect(readAuditorConfig(h).kind).toBe('absent')
    expect(isAuditorConfigApproved(auditorApprovalHash(OPENAI_CONFIG, null), h), 'mutation: an approval survives off').toBe(false)
    expect(existsSync(join(auditorDir(h), 'secret'))).toBe(true)
    expect(removeAuditorConfig(h)).toEqual({ removed: [], kept: [], mark: 'none' })
    expect(readAuditorRemoval(tempHome())).toBeNull()
  })

  it('off leaves a folder in the place of a file and says so', () => {
    const h = tempHome()
    writeAuditorConfig(LOCAL_CONFIG, null, h)
    mkdirSync(join(auditorDir(h), 'key'))
    writeFileSync(join(auditorDir(h), 'key', 'inside'), 'x')
    const r = removeAuditorConfig(h)
    expect(r.kept, 'mutation: a folder removed or an exception thrown').toEqual([{ path: join(auditorDir(h), 'key'), reason: 'it is a folder, not a file' }])
    expect(r.removed).toEqual([join(auditorDir(h), 'config.json')])
    expect(existsSync(join(auditorDir(h), 'key', 'inside'))).toBe(true)
  })

  it('off reports a mark it could not write apart from the files', () => {
    const h = tempHome()
    writeAuditorConfig(LOCAL_CONFIG, null, h)
    broken.markWrite = true
    const r = removeAuditorConfig(h)
    expect(r.mark, 'mutation: a failed mark reported as written').toEqual({ failed: 'EROFS' })
    expect(r.kept, 'mutation: the mark reported as a file not removed').toEqual([])
    expect(r.removed).toEqual([join(auditorDir(h), 'config.json')])
  })
})

describe('approvals of a configuration', () => {
  it('records a hash once and keeps only the last 50', () => {
    const h = tempHome()
    const hash = auditorApprovalHash(OPENAI_CONFIG, null)
    expect(isAuditorConfigApproved(hash, h)).toBe(false)
    expect(recordAuditorApproval(hash, h)).toEqual({ ok: true })
    expect(recordAuditorApproval(hash, h)).toEqual({ ok: true })
    expect(isAuditorConfigApproved(hash, h)).toBe(true)
    expect((JSON.parse(readFileSync(join(auditorDir(h), 'approved.json'), 'utf8')) as { approved: unknown[] }).approved, 'mutation: the same hash listed twice').toHaveLength(1)
    expect(isAuditorConfigApproved(auditorApprovalHash(LOCAL_CONFIG, null), h), 'mutation: any hash taken as approved').toBe(false)
    for (let i = 0; i < 55; i++) recordAuditorApproval(i.toString(16).padStart(64, '0'), h)
    const saved = JSON.parse(readFileSync(join(auditorDir(h), 'approved.json'), 'utf8')) as { approved: unknown[] }
    expect(saved.approved).toHaveLength(50)
    expect(isAuditorConfigApproved(hash, h)).toBe(false)
    expect(recordAuditorApproval('nothex', h).ok).toBe(false)
  })

  it('a corrupt approvals file approves nothing and is moved aside on the next approval', () => {
    const h = tempHome()
    const hash = auditorApprovalHash(OPENAI_CONFIG, null)
    mkdirSync(auditorDir(h), { recursive: true })
    writeFileSync(join(auditorDir(h), 'approved.json'), `{"format":1,"approved":[{"hash":"${hash}"}]}`)
    expect(isAuditorConfigApproved(hash, h), 'mutation: an entry without a date accepted').toBe(false)
    expect(recordAuditorApproval(hash, h).ok).toBe(true)
    expect(readdirSync(auditorDir(h)).some((n) => n.startsWith('approved.json.corrupt-'))).toBe(true)
  })
})

describe('a file that cannot be read now is not a corrupt file', () => {
  it('a secret, an approvals file or a count that cannot be read is never moved aside or replaced', () => {
    const h = tempHome()
    const day = new Date(2026, 11, 22, 10)
    for (const name of ['secret', 'approved.json', 'usage-20261222.json']) mkdirSync(join(auditorDir(h), name), { recursive: true })
    const at = (name: string) => expect.stringContaining(`${join(auditorDir(h), name)} could not be read`)
    expect(ensureMachineSecret(h), 'mutation: an unreadable secret replaced').toMatchObject({ ok: false, reason: at('secret') })
    expect(recordAuditorApproval(auditorApprovalHash(OPENAI_CONFIG, null), h), 'mutation: unreadable approvals dropped').toMatchObject({ ok: false, reason: at('approved.json') })
    expect(takeDailyCall(5, h, day), 'mutation: an unreadable count reset').toMatchObject({ ok: false, failure: 'quota_store', reason: at('usage-20261222.json') })
    expect(readdirSync(auditorDir(h)).filter((n) => n.includes('.corrupt-'))).toEqual([])
    expect(readdirSync(auditorDir(h)).filter((n) => n.endsWith('.lock')), 'mutation: a lock left behind').toEqual([])
  })

  it('a count held by another process fails instead of counting twice', () => {
    const h = tempHome()
    mkdirSync(auditorDir(h), { recursive: true })
    writeFileSync(join(auditorDir(h), 'usage.lock'), '1')
    expect(takeDailyCall(5, h, new Date(2026, 11, 22, 10)), 'mutation: the lock ignored').toEqual({ ok: false, failure: 'quota_store', reason: 'another RSCT process is counting calls' })
  })
})

describe('the machine secret', () => {
  it('is created once, with an id, and read back the same', () => {
    const h = tempHome()
    const first = ensureMachineSecret(h)
    const second = ensureMachineSecret(h)
    if (!first.ok || !second.ok) throw new Error('secret not created')
    expect(first.created).toBe(true)
    expect(second.created, 'mutation: a new secret on every call').toBe(false)
    expect(second.id).toBe(first.id)
    expect(second.secret.equals(first.secret)).toBe(true)
    expect(first.secret).toHaveLength(32)
    expect(first.id).toMatch(/^[0-9a-f]{16}$/)
    if (POSIX) expect(statSync(join(auditorDir(h), 'secret')).mode & 0o777).toBe(0o600)
  })

  it('a corrupt secret is moved aside and replaced, and the result says so', () => {
    const h = tempHome()
    mkdirSync(auditorDir(h), { recursive: true })
    writeFileSync(join(auditorDir(h), 'secret'), 'garbage')
    const r = ensureMachineSecret(h)
    if (!r.ok) throw new Error('secret not created')
    expect(r.created).toBe(true)
    expect(r.replaced, 'mutation: a replaced secret reported as new').toMatch(/secret\.corrupt-/)
    expect(readFileSync(r.replaced!, 'utf8')).toBe('garbage')
  })
})

describe('the daily call limit', () => {
  const day = new Date(2026, 11, 22, 10, 0, 0)

  it('counts each call and refuses past the limit', () => {
    const h = tempHome()
    expect(readDailyUsage(h, day)).toBe(0)
    expect(takeDailyCall(2, h, day)).toEqual({ ok: true, used: 1, limit: 2 })
    expect(takeDailyCall(2, h, day)).toEqual({ ok: true, used: 2, limit: 2 })
    expect(takeDailyCall(2, h, day), 'mutation: the limit not enforced').toEqual({ ok: false, failure: 'quota', used: 2, limit: 2 })
    expect(readDailyUsage(h, day)).toBe(2)
  })

  it('starts again the next day and drops counts older than yesterday', () => {
    const h = tempHome()
    takeDailyCall(1, h, new Date(2026, 11, 20, 10))
    takeDailyCall(1, h, day)
    expect(takeDailyCall(1, h, new Date(2026, 11, 23, 9)).ok, 'mutation: the count never resets').toBe(true)
    expect(readdirSync(auditorDir(h)).filter((n) => n.startsWith('usage-')).sort()).toEqual(['usage-20261222.json', 'usage-20261223.json'])
  })

  it('a count that cannot be read is moved aside and that call fails', () => {
    const h = tempHome()
    mkdirSync(auditorDir(h), { recursive: true })
    writeFileSync(join(auditorDir(h), 'usage-20261222.json'), '{"format":1,"day":"2026-12-22","calls":-4}')
    expect(takeDailyCall(5, h, day), 'mutation: a negative count accepted').toMatchObject({ ok: false, failure: 'quota_store' })
    expect(readDailyUsage(h, day)).toBe(0)
  })
})

describe('the subagent context window on disk', () => {
  const file = (h: string) => join(auditorDir(h), 'subagent.json')
  const approval = (h: string) => join(auditorDir(h), 'subagent-approved.json')
  const written = (h: string, tokens: number): string => {
    writeSubagentContext(tokens, h)
    const read = readSubagentContext(h)
    if (read.kind !== 'present') throw new Error('not written')
    return read.canonical
  }

  it('a value never set is absent, and reading it creates nothing', () => {
    const h = tempHome()
    expect(SUBAGENT_DEFAULT_CONTEXT).toBe(200_000)
    expect(readSubagentContext(h)).toEqual({ kind: 'absent', path: file(h) })
    expect(existsSync(join(h, '.rsct')), 'mutation: the reader creates the key folder').toBe(false)
  })

  it('writes the canonical form privately and reads it back', () => {
    const h = tempHome()
    expect(writeSubagentContext(150_000, h)).toBe(file(h))
    expect(readFileSync(file(h), 'utf8'), 'mutation: the file not in its canonical form').toBe('{"format":1,"context_tokens":150000}\n')
    expect(readSubagentContext(h)).toEqual({ kind: 'present', path: file(h), tokens: 150_000, canonical: '{"format":1,"context_tokens":150000}' })
    if (POSIX) {
      expect(statSync(file(h)).mode & 0o777, 'mutation: the file readable by others').toBe(0o600)
      expect(statSync(auditorDir(h)).mode & 0o777).toBe(0o700)
    }
    expect(readdirSync(auditorDir(h)).filter((n) => n.endsWith('.lock')), 'mutation: a lock left behind').toEqual([])
  })

  it('the writer takes only whole numbers from 32000 to 2000000', () => {
    const h = tempHome()
    for (const bad of [31_999, 2_000_001, 150_000.5, Number.NaN]) {
      expect(() => writeSubagentContext(bad, h), `mutation: ${bad} saved`).toThrow('a whole number of tokens from 32000 to 2000000')
    }
    expect(existsSync(join(h, '.rsct'))).toBe(false)
    writeSubagentContext(32_000, h)
    expect(readSubagentContext(h), 'mutation: the lowest value refused').toMatchObject({ kind: 'present', tokens: 32_000 })
    writeSubagentContext(2_000_000, h)
    expect(readSubagentContext(h), 'mutation: the highest value refused').toMatchObject({ kind: 'present', tokens: 2_000_000 })
  })

  it('reads a bad file as bad, with the reason, and never moves or replaces it', () => {
    const h = tempHome()
    mkdirSync(auditorDir(h), { recursive: true })
    const cases: Array<[string, string, string]> = [
      ['nope', 'not JSON', 'a corrupt file read as present'],
      ['{"format":1,"context_tokens":15999}', 'field context_tokens', 'a value below the range read as present'],
      ['{"format":1,"context_tokens":2000001}', 'field context_tokens', 'a value above the range read as present'],
      ['{"format":1,"context_tokens":150000.5}', 'field context_tokens', 'a fraction read as present'],
      ['{"format":2,"context_tokens":150000}', 'field format', 'another format read as present'],
      ['{"format":1,"context_tokens":150000,"extra":true}', 'extra', 'unknown fields allowed'],
      [`{"format":1,"context_tokens":150000}${' '.repeat(5000)}`, 'larger than 4 KB', 'a file of any size read'],
    ]
    for (const [text, reason, mutation] of cases) {
      writeFileSync(file(h), text)
      expect(readSubagentContext(h), `mutation: ${mutation}`).toMatchObject({ kind: 'bad', path: file(h), reason: expect.stringContaining(reason) })
      expect(readFileSync(file(h), 'utf8')).toBe(text)
      expect(readdirSync(auditorDir(h)), 'mutation: a bad file moved aside or replaced').toEqual(['subagent.json'])
    }
    const folder = tempHome()
    mkdirSync(file(folder), { recursive: true })
    expect(readSubagentContext(folder)).toMatchObject({ kind: 'bad', reason: 'unreadable (not a regular file)' })
  })

  it.runIf(POSIX)('a link is bad when read and refused when written, and its target is never touched', () => {
    const h = tempHome()
    mkdirSync(auditorDir(h), { recursive: true })
    const target = join(h, 'target.json')
    writeFileSync(target, '{"format":1,"context_tokens":150000}')
    symlinkSync(target, file(h))
    expect(readSubagentContext(h), 'mutation: a link followed by the reader').toMatchObject({ kind: 'bad', reason: 'unreadable (not a regular file)' })
    expect(() => writeSubagentContext(300_000, h), 'mutation: a link replaced by the writer').toThrow(`${file(h)} was left as it is (it is a link), so nothing was saved`)
    expect(lstatSync(file(h)).isSymbolicLink()).toBe(true)
    expect(readFileSync(target, 'utf8')).toBe('{"format":1,"context_tokens":150000}')
  })

  it('an approval matches only the value it was given, and any rewrite clears it', () => {
    const h = tempHome()
    const canonical = written(h, 150_000)
    expect(isSubagentContextApproved(canonical, h)).toBe(false)
    expect(recordSubagentApproval(canonical, h, new Date('2026-12-25T10:00:00Z'))).toEqual({ ok: true })
    expect(isSubagentContextApproved(canonical, h)).toBe(true)
    const hash = createHash('sha256').update(`rsct-auditor-subagent/v1\n${canonical}`).digest('hex')
    expect(JSON.parse(readFileSync(approval(h), 'utf8')), 'mutation: the approval hash without its domain or over another text').toEqual({ format: 1, hash, at: '2026-12-25T10:00:00.000Z' })
    expect(subagentApprovalHash(canonical)).toBe(hash)
    expect(isSubagentContextApproved('{"format":1,"context_tokens":160000}', h), 'mutation: any value taken as approved').toBe(false)
    if (POSIX) expect(statSync(approval(h)).mode & 0o777).toBe(0o600)
    const other = written(h, 160_000)
    expect(isSubagentContextApproved(other, h), 'mutation: a new value reuses the old approval').toBe(false)
    recordSubagentApproval(other, h)
    expect(written(h, 160_000)).toBe(other)
    expect(isSubagentContextApproved(other, h), 'mutation: an old approval survives a rewrite of the same value').toBe(false)
    expect(existsSync(approval(h))).toBe(false)
  })

  it('a corrupt approval approves nothing', () => {
    const h = tempHome()
    const canonical = written(h, 150_000)
    writeFileSync(approval(h), '{"format":1}')
    expect(isSubagentContextApproved(canonical, h)).toBe(false)
    writeFileSync(approval(h), JSON.stringify({ format: 2, hash: subagentApprovalHash(canonical) }))
    expect(isSubagentContextApproved(canonical, h), 'mutation: the format of the approval not checked').toBe(false)
  })

  it('an approval for a value no longer on disk, or with nothing on disk, is refused', () => {
    const h = tempHome()
    const stale = '{"format":1,"context_tokens":150000}'
    expect(recordSubagentApproval(stale, h), 'mutation: an approval recorded with no value set').toEqual({ ok: false, reason: 'the subagent context window on disk is no longer the one shown' })
    written(h, 160_000)
    expect(recordSubagentApproval(stale, h), 'mutation: an approval recorded for a value no longer on disk').toEqual({ ok: false, reason: 'the subagent context window on disk is no longer the one shown' })
    expect(existsSync(approval(h))).toBe(false)
  })

  it.runIf(POSIX)('an approval is never written over a link', () => {
    const h = tempHome()
    const canonical = written(h, 150_000)
    const target = join(h, 'approval-target.json')
    writeFileSync(target, 'x')
    symlinkSync(target, approval(h))
    expect(recordSubagentApproval(canonical, h), 'mutation: an approval written over a link').toEqual({ ok: false, reason: `${approval(h)} was left as it is (it is a link)` })
    expect(lstatSync(approval(h)).isSymbolicLink()).toBe(true)
    expect(readFileSync(target, 'utf8')).toBe('x')
  })

  it('writing, approving and reset wait for the subagent lock', () => {
    const h = tempHome()
    const canonical = written(h, 150_000)
    recordSubagentApproval(canonical, h)
    broken.subagentLock = true
    expect(() => writeSubagentContext(150_000, h), 'mutation: the writer clears the approval without the lock').toThrow('another RSCT process is updating the subagent approval, so nothing was saved')
    expect(isSubagentContextApproved(canonical, h)).toBe(true)
    expect(recordSubagentApproval(canonical, h), 'mutation: an approval recorded without the lock').toEqual({ ok: false, reason: 'another RSCT process is updating the subagent approval' })
    const r = removeSubagentContext(h)
    expect(r.kept, 'mutation: reset clears the approval without the lock').toEqual([{ path: approval(h), reason: 'another RSCT process is updating the subagent approval' }])
    expect(r.removed).toEqual([file(h)])
  })

  it('reset removes the value and its approval, and says when nothing was there', () => {
    const h = tempHome()
    expect(removeSubagentContext(h)).toEqual({ removed: [], kept: [] })
    expect(existsSync(join(h, '.rsct')), 'mutation: reset creates the key folder').toBe(false)
    recordSubagentApproval(written(h, 150_000), h)
    expect(removeSubagentContext(h), 'mutation: the approval left behind by reset').toEqual({ removed: [file(h), approval(h)], kept: [] })
    expect(readSubagentContext(h).kind).toBe('absent')
    expect(existsSync(approval(h))).toBe(false)
    mkdirSync(file(h))
    expect(removeSubagentContext(h).kept, 'mutation: a folder removed or an exception thrown').toEqual([{ path: file(h), reason: 'it is a folder, not a file' }])
  })

  it('set and off of the configured model leave the subagent files alone', () => {
    const h = tempHome()
    const canonical = written(h, 150_000)
    recordSubagentApproval(canonical, h)
    const before = [readFileSync(file(h), 'utf8'), readFileSync(approval(h), 'utf8')]
    writeAuditorConfig(OPENAI_CONFIG, API_KEY, h)
    expect([readFileSync(file(h), 'utf8'), readFileSync(approval(h), 'utf8')], 'mutation: set touches the subagent files').toEqual(before)
    removeAuditorConfig(h)
    expect([readFileSync(file(h), 'utf8'), readFileSync(approval(h), 'utf8')], 'mutation: off touches the subagent files').toEqual(before)
    expect(isSubagentContextApproved(canonical, h)).toBe(true)
  })
})

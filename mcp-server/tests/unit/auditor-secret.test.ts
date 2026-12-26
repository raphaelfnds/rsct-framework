import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseMachineSecret, readMachineSecret } from '../../src/lib/auditor-secret.js'
import { ensureMachineSecret } from '../../src/lib/auditor-store.js'

const POSIX = process.platform !== 'win32'
const NOW = new Date('2026-12-25T10:00:00.000Z')
const ID = '0123456789abcdef'
const HEX = 'ab'.repeat(32)
const VALID = { format: 1, id: ID, secret: HEX }

let base: string
let home: string

const secretPath = () => join(home, '.rsct', 'keys', 'auditor', 'secret')

function put(path: string, text: string): string {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text, 'utf8')
  return path
}

function listAll(dir: string, prefix = ''): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const rel = `${prefix}${e.name}`
    return e.isDirectory() ? [`${rel}/`, ...listAll(join(dir, e.name), `${rel}/`)] : [rel]
  })
}

beforeEach(() => {
  base = realpathSync.native(mkdtempSync(join(tmpdir(), 'rsct-auditor-secret-')))
  home = join(base, 'home')
  mkdirSync(home, { recursive: true })
  vi.stubEnv('HOME', home)
  vi.stubEnv('USERPROFILE', home)
})

afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(base, { recursive: true, force: true })
})

describe('parseMachineSecret', () => {
  it('takes format 1 with a 16 hex id and a 64 hex secret, and gives the secret as bytes', () => {
    const out = parseMachineSecret(VALID)
    expect(out).not.toBeNull()
    expect(out!.id).toBe(ID)
    expect(Buffer.isBuffer(out!.secret)).toBe(true)
    expect(out!.secret.equals(Buffer.from(HEX, 'hex')), 'mutation: the secret kept as text or decoded another way').toBe(true)
    expect(out!.secret).toHaveLength(32)
  })

  it('takes nothing else', () => {
    const broken: Array<[string, unknown]> = [
      ['null', null],
      ['a string', JSON.stringify(VALID)],
      ['an array', [VALID]],
      ['format as text', { ...VALID, format: '1' }],
      ['format 2', { ...VALID, format: 2 }],
      ['no format', { id: ID, secret: HEX }],
      ['an uppercase id', { ...VALID, id: ID.toUpperCase() }],
      ['a shorter id', { ...VALID, id: ID.slice(1) }],
      ['a longer id', { ...VALID, id: `${ID}0` }],
      ['an id with a line break', { ...VALID, id: `${ID}\n` }],
      ['an id that is a number', { ...VALID, id: 1234567890123456 }],
      ['an uppercase secret', { ...VALID, secret: HEX.toUpperCase() }],
      ['a shorter secret', { ...VALID, secret: HEX.slice(2) }],
      ['a longer secret', { ...VALID, secret: `${HEX}00` }],
      ['a secret that is not hex', { ...VALID, secret: `${'g'.repeat(2)}${HEX.slice(2)}` }],
      ['no secret', { format: 1, id: ID }],
    ]
    for (const [label, value] of broken) expect(parseMachineSecret(value), `mutation: ${label} taken as a machine secret`).toBeNull()
  })
})

describe('readMachineSecret', () => {
  it('reads the secret file under the home it is given', () => {
    put(secretPath(), `${JSON.stringify(VALID)}\n`)
    const out = readMachineSecret(home)
    expect(out.ok, 'mutation: the file read from another place').toBe(true)
    if (!out.ok) return
    expect(out.secret.id).toBe(ID)
    expect(out.secret.secret.equals(Buffer.from(HEX, 'hex'))).toBe(true)
  })

  it('reads the home of the user when no home is given', () => {
    expect(homedir(), 'the test home must be in place before the default is read').toBe(home)
    put(secretPath(), `${JSON.stringify(VALID)}\n`)
    const out = readMachineSecret()
    expect(out.ok ? out.secret.id : out.reason, 'mutation: the default home not the home of the user').toBe(ID)
  })

  it('reads the very file ensureMachineSecret writes, with the same id and secret', () => {
    const made = ensureMachineSecret(home, NOW)
    if (!made.ok) throw new Error(made.reason)
    const out = readMachineSecret(home)
    expect(out.ok, 'mutation: the file of the store not readable by the reader').toBe(true)
    if (!out.ok) return
    expect(out.secret.id).toBe(made.id)
    expect(out.secret.secret.equals(made.secret), 'mutation: another secret read than the one written').toBe(true)
  })

  it('says there is none, and creates neither the folder nor the file', () => {
    const out = readMachineSecret(home)
    expect(out.ok).toBe(false)
    expect(out.ok ? '' : out.reason, 'mutation: a missing secret reported as another failure').toContain('no machine secret')
    expect(listAll(home), 'mutation: the reader creates the key folder or the secret').toEqual([])
    mkdirSync(join(home, '.rsct', 'keys', 'auditor'), { recursive: true })
    expect(readMachineSecret(home).ok).toBe(false)
    expect(listAll(home), 'mutation: the reader creates the secret in an existing folder').toEqual(['.rsct/', '.rsct/keys/', '.rsct/keys/auditor/'])
  })

  it.skipIf(!POSIX)('refuses a secret that is a link, even to a valid secret', () => {
    const real = put(join(base, 'real-secret'), `${JSON.stringify(VALID)}\n`)
    mkdirSync(dirname(secretPath()), { recursive: true })
    symlinkSync(real, secretPath())
    const out = readMachineSecret(home)
    expect(out.ok, 'mutation: the link followed').toBe(false)
    expect(out.ok ? '' : out.reason).toContain('not a regular file')
  })

  it('refuses a secret path that is not a regular file', () => {
    mkdirSync(secretPath(), { recursive: true })
    const out = readMachineSecret(home)
    expect(out.ok).toBe(false)
    expect(out.ok ? '' : out.reason, 'mutation: a folder reported as missing').toContain('not a regular file')
  })

  it('reads a file of 4096 bytes and refuses one larger', () => {
    const text = JSON.stringify(VALID)
    put(secretPath(), text.padEnd(4096, ' '))
    expect(readMachineSecret(home).ok, 'mutation: the limit below 4096 bytes').toBe(true)
    put(secretPath(), text.padEnd(4097, ' '))
    const out = readMachineSecret(home)
    expect(out.ok, 'mutation: the size not checked').toBe(false)
    expect(out.ok ? '' : out.reason).toContain('too large')
  })

  it('refuses text that is not JSON, and JSON of the wrong shape', () => {
    put(secretPath(), '{"format":1,')
    const notJson = readMachineSecret(home)
    expect(notJson.ok, 'mutation: broken JSON taken').toBe(false)
    expect(notJson.ok ? '' : notJson.reason).toContain('not valid')
    put(secretPath(), JSON.stringify({ ...VALID, secret: HEX.slice(2) }))
    const shape = readMachineSecret(home)
    expect(shape.ok, 'mutation: the shape not checked').toBe(false)
    expect(shape.ok ? '' : shape.reason).toContain('not valid')
  })

  it('gives a different reason for a missing, a too large, a not regular and an invalid secret', () => {
    const reasons: string[] = []
    const take = () => {
      const out = readMachineSecret(home)
      reasons.push(out.ok ? 'ok' : out.reason)
    }
    take()
    put(secretPath(), 'x'.repeat(5000))
    take()
    rmSync(secretPath())
    mkdirSync(secretPath())
    take()
    rmSync(secretPath(), { recursive: true })
    put(secretPath(), 'not json')
    take()
    expect(new Set(reasons).size, 'mutation: two failures reported with the same reason').toBe(4)
    expect(reasons).not.toContain('ok')
  })
})

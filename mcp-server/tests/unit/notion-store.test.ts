import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  canonicalNotionId,
  notionAnchors,
  notionIdsPath,
  notionKeyDir,
  notionKeyPath,
  readNotionKey,
  readStoredIds,
  takeLock,
  updateStoredIds,
  writeNotionKey,
} from '../../src/lib/notion-store.js'
import { KEY, hyphenated, nid } from './notion-fixture.js'

const ROOT = nid(1)
const A = nid(2)
const B = nid(3)
const POSIX = process.platform !== 'win32'
const homes: string[] = []

function home(): string {
  const dir = mkdtempSync(join(tmpdir(), 'rsct-notion-home-'))
  homes.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of homes.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('Notion ids and where RSCT keeps keys', () => {
  it('takes 32 hex digits or a hyphenated id, as lowercase 32 hex, and nothing else', () => {
    expect(canonicalNotionId(ROOT.toUpperCase())).toBe(ROOT)
    expect(canonicalNotionId(hyphenated(ROOT))).toBe(ROOT)
    for (const bad of ['', `${ROOT}0`, '../../etc/passwd', `${ROOT.slice(0, 31)}g`, ` ${hyphenated(ROOT)}x`]) expect(canonicalNotionId(bad), bad).toBeNull()
  })

  it('a path is only ever built from a 32 hex id', () => {
    const h = home()
    expect(notionKeyPath(ROOT, h)).toBe(join(h, '.rsct', 'keys', 'notion', ROOT))
    expect(notionIdsPath(ROOT, h)).toBe(join(h, '.rsct', 'keys', 'notion', `${ROOT}.ids.json`))
    expect(() => notionKeyPath('../x', h), 'mutation: any text taken as a file name').toThrow()
    expect(() => notionKeyPath('AB'.repeat(16), h), 'mutation: an uppercase id makes a second file').toThrow()
  })
})

describe('the key file', () => {
  it('writes the key through a temporary file, in private folders, and reads it back', () => {
    const h = home()
    const path = writeNotionKey(ROOT, KEY, h)
    expect(readFileSync(path, 'utf8')).toBe(`${KEY}\n`)
    expect(readNotionKey(ROOT, h)).toEqual({ kind: 'key', key: KEY, path })
    expect(readdirSync(notionKeyDir(h)), 'mutation: the temporary file left behind').toEqual([ROOT])
    if (POSIX) {
      expect(statSync(path).mode & 0o777, 'mutation: the key readable by others').toBe(0o600)
      expect(statSync(notionKeyDir(h)).mode & 0o777).toBe(0o700)
      expect(statSync(join(h, '.rsct', 'keys')).mode & 0o777).toBe(0o700)
    }
  })

  it('tightens folders that already exist with looser modes', () => {
    if (!POSIX) return
    const h = home()
    mkdirSync(notionKeyDir(h), { recursive: true, mode: 0o755 })
    chmodSync(join(h, '.rsct', 'keys'), 0o755)
    writeNotionKey(ROOT, KEY, h)
    expect(statSync(join(h, '.rsct', 'keys')).mode & 0o777, 'mutation: an existing folder left as it was').toBe(0o700)
  })

  it('refuses a key folder that is a link', () => {
    if (!POSIX) return
    const h = home()
    const elsewhere = join(h, 'elsewhere')
    mkdirSync(elsewhere)
    mkdirSync(join(h, '.rsct', 'keys'), { recursive: true })
    symlinkSync(elsewhere, notionKeyDir(h))
    expect(() => writeNotionKey(ROOT, KEY, h), 'mutation: the link followed').toThrow(/not a plain folder/)
    expect(readdirSync(elsewhere)).toEqual([])
  })

  it('tells a missing key from one it cannot read and from a file that holds no key', () => {
    const h = home()
    expect(readNotionKey(ROOT, h).kind).toBe('absent')
    mkdirSync(notionKeyDir(h), { recursive: true })
    writeFileSync(notionKeyPath(ROOT, h), `﻿  ${KEY}\r\n`)
    expect(readNotionKey(ROOT, h), 'a BOM, spaces and CRLF around the key are fine').toMatchObject({ kind: 'key', key: KEY })
    writeFileSync(notionKeyPath(ROOT, h), 'not a key\n')
    expect(readNotionKey(ROOT, h).kind).toBe('invalid')
    writeFileSync(notionKeyPath(ROOT, h), `${KEY}${'x'.repeat(2000)}`)
    expect(readNotionKey(ROOT, h).kind, 'mutation: a file of any size read').toBe('invalid')
    rmSync(notionKeyPath(ROOT, h))
    mkdirSync(notionKeyPath(ROOT, h))
    expect(readNotionKey(ROOT, h)).toMatchObject({ kind: 'unreadable', reason: 'not a regular file' })
  })

  it('refuses a key file that is a link', () => {
    if (!POSIX) return
    const h = home()
    mkdirSync(notionKeyDir(h), { recursive: true })
    const real = join(h, 'real-key')
    writeFileSync(real, KEY)
    symlinkSync(real, notionKeyPath(ROOT, h))
    expect(readNotionKey(ROOT, h).kind, 'mutation: the link followed').toBe('unreadable')
  })

  it('writes nothing for a key without the shape of a Notion key', () => {
    const h = home()
    expect(() => writeNotionKey(ROOT, 'ntn_short', h)).toThrow()
    expect(existsSync(notionKeyPath(ROOT, h))).toBe(false)
  })
})

describe('what the governance guard reads from the list and from .rsct.json (#164)', () => {
  const seen = (...ids: string[]) => ids.map((id) => ({ id, kind: 'page' as const }))
  const legacy = (extra: Record<string, unknown> = {}): string =>
    JSON.stringify({ format: 1, root: ROOT, ids: { [ROOT]: { kind: 'page', missed: 0 } }, last_complete_walk: null, digest: null, updated_at: '2026-12-16T10:00:00.000Z', ...extra })

  it('keeps the page that holds the root, from the last walk that said, and reads a list written before the field as having none', () => {
    const h = home()
    updateStoredIds(ROOT, { seen: seen(ROOT), complete: true, rootParents: [B, A] }, h)
    expect(readStoredIds(ROOT, h)).toMatchObject({ kind: 'ok', record: { root_parents: [B, A] } })
    updateStoredIds(ROOT, { seen: seen(ROOT, A), complete: false }, h)
    expect(readStoredIds(ROOT, h), 'mutation: an update that does not say drops the parent').toMatchObject({ kind: 'ok', record: { root_parents: [B, A] } })
    updateStoredIds(ROOT, { seen: seen(ROOT), complete: true, rootParents: [] }, h)
    expect(readStoredIds(ROOT, h)).toMatchObject({ kind: 'ok', record: { root_parents: [] } })
    writeFileSync(notionIdsPath(ROOT, h), legacy())
    expect(readStoredIds(ROOT, h)).toMatchObject({ kind: 'ok', record: { root_parents: [] } })
  })

  it('a parent that is not a Notion id in canonical form makes the list corrupt', () => {
    const h = home()
    mkdirSync(notionKeyDir(h), { recursive: true })
    for (const bad of [null, B, ['x'], [hyphenated(B)], ['A'.repeat(32)], [B, 7]]) {
      writeFileSync(notionIdsPath(ROOT, h), legacy({ root_parents: bad }))
      expect(readStoredIds(ROOT, h, false).kind, JSON.stringify(bad)).toBe('corrupt')
    }
  })

  it('the guard reads a corrupt list without moving it aside', () => {
    const h = home()
    mkdirSync(notionKeyDir(h), { recursive: true })
    writeFileSync(notionIdsPath(ROOT, h), '{ broken')
    expect(readStoredIds(ROOT, h, false)).toEqual({ kind: 'corrupt', path: notionIdsPath(ROOT, h), movedTo: null })
    expect(readdirSync(notionKeyDir(h)), 'mutation: the read moves the list, and the next call no longer sees the root').toEqual([`${ROOT}.ids.json`])
  })

  it('notionAnchors takes the roots in universe.notion_roots, and says when one is not a Notion id', () => {
    expect(notionAnchors({ name: 'u', notion_roots: [ROOT, hyphenated(A).toUpperCase(), ROOT] })).toEqual({ roots: [ROOT, A], broken: false })
    expect(notionAnchors({ name: 'u' })).toEqual({ roots: [], broken: false })
    expect(notionAnchors(undefined)).toEqual({ roots: [], broken: false })
    expect(notionAnchors({ notion_roots: [] })).toEqual({ roots: [], broken: false })
    expect(notionAnchors({ notion_roots: [ROOT, 'governance'] })).toEqual({ roots: [ROOT], broken: true })
    expect(notionAnchors({ notion_roots: [ROOT, 7] })).toEqual({ roots: [ROOT], broken: true })
    expect(notionAnchors({ notion_roots: ROOT })).toEqual({ roots: [], broken: true })
    expect(notionAnchors({ notion_roots: null })).toEqual({ roots: [], broken: true })
  })
})

describe('the list of governance page ids', () => {
  const seen = (...ids: string[]) => ids.map((id) => ({ id, kind: 'page' as const }))

  it('a partial walk never creates the list; a complete one does', () => {
    const h = home()
    const partial = updateStoredIds(ROOT, { seen: seen(ROOT, A), complete: false }, h)
    expect(partial, 'mutation: a partial walk taken as the whole tree').toMatchObject({ ok: false, reason: 'no complete walk of this root yet' })
    expect(existsSync(notionIdsPath(ROOT, h))).toBe(false)
    const full = updateStoredIds(ROOT, { seen: seen(ROOT, A), complete: true }, h, new Date('2026-12-16T10:00:00.000Z'))
    expect(full).toMatchObject({ ok: true })
    expect(readStoredIds(ROOT, h)).toMatchObject({ kind: 'ok', record: { last_complete_walk: '2026-12-16T10:00:00.000Z', ids: { [ROOT]: { missed: 0 }, [A]: { missed: 0 } } } })
    if (POSIX) expect(statSync(notionIdsPath(ROOT, h)).mode & 0o777).toBe(0o600)
  })

  it('a partial walk only adds, and keeps the last complete walk', () => {
    const h = home()
    updateStoredIds(ROOT, { seen: seen(ROOT, A), complete: true }, h, new Date('2026-12-16T10:00:00.000Z'))
    updateStoredIds(ROOT, { seen: seen(ROOT, B), complete: false }, h, new Date('2026-12-16T11:00:00.000Z'))
    const read = readStoredIds(ROOT, h)
    expect(read.kind === 'ok' && Object.keys(read.record.ids).sort()).toEqual([ROOT, A, B].sort())
    expect(read.kind === 'ok' && read.record.last_complete_walk).toBe('2026-12-16T10:00:00.000Z')
  })

  it('an id leaves only after two complete walks in a row miss it', () => {
    const h = home()
    updateStoredIds(ROOT, { seen: seen(ROOT, A, B), complete: true }, h)
    updateStoredIds(ROOT, { seen: seen(ROOT, A), complete: true }, h)
    expect(readStoredIds(ROOT, h)).toMatchObject({ record: { ids: { [B]: { missed: 1 } } } })
    updateStoredIds(ROOT, { seen: seen(ROOT, A, B), complete: true }, h)
    expect(readStoredIds(ROOT, h), 'seen again: the count starts over').toMatchObject({ record: { ids: { [B]: { missed: 0 } } } })
    updateStoredIds(ROOT, { seen: seen(ROOT, A), complete: true }, h)
    updateStoredIds(ROOT, { seen: seen(ROOT, A), complete: true }, h)
    const read = readStoredIds(ROOT, h)
    expect(read.kind === 'ok' && B in read.record.ids, 'mutation: dropped after one miss, or never').toBe(false)
  })

  it('a walk that did not read the root writes nothing', () => {
    const h = home()
    expect(updateStoredIds(ROOT, { seen: seen(A), complete: true }, h)).toMatchObject({ ok: false, reason: 'the root itself was not read' })
  })

  it('a corrupt list is moved aside, said, and not trusted', () => {
    const h = home()
    mkdirSync(notionKeyDir(h), { recursive: true })
    for (const junk of ['{ broken', JSON.stringify({ format: 1, root: ROOT, ids: { [A]: { kind: 'page', missed: 0 } }, last_complete_walk: null, digest: null, updated_at: '2026-12-16T10:00:00.000Z' })]) {
      writeFileSync(notionIdsPath(ROOT, h), junk)
      const read = readStoredIds(ROOT, h)
      expect(read.kind, junk).toBe('corrupt')
      expect(read.kind === 'corrupt' && read.movedTo !== null && existsSync(read.movedTo)).toBe(true)
      expect(existsSync(notionIdsPath(ROOT, h))).toBe(false)
    }
    expect(updateStoredIds(ROOT, { seen: seen(ROOT), complete: false }, h)).toMatchObject({ ok: false })
  })

  it('something at the lock path that is not a lock file makes the update give up, never spin', () => {
    const h = home()
    mkdirSync(notionKeyDir(h), { recursive: true })
    const lock = `${notionIdsPath(ROOT, h)}.lock`
    mkdirSync(lock)
    const old = new Date(Date.now() - 60_000)
    utimesSync(lock, old, old)
    const started = Date.now()
    expect(updateStoredIds(ROOT, { seen: seen(ROOT), complete: true }, h), 'mutation: a lock that cannot be removed retried forever').toMatchObject({ ok: false })
    expect(Date.now() - started).toBeLessThan(15_000)
    if (POSIX) {
      rmSync(lock, { recursive: true })
      symlinkSync(join(h, 'nowhere'), lock)
      expect(updateStoredIds(ROOT, { seen: seen(ROOT), complete: true }, h)).toMatchObject({ ok: false })
    }
  }, 30_000)

  it('a lock left by a process that died is taken over after it goes stale', () => {
    const h = home()
    mkdirSync(notionKeyDir(h), { recursive: true })
    const lock = `${notionIdsPath(ROOT, h)}.lock`
    writeFileSync(lock, '99999')
    const old = new Date(Date.now() - 60_000)
    utimesSync(lock, old, old)
    expect(updateStoredIds(ROOT, { seen: seen(ROOT), complete: true }, h)).toMatchObject({ ok: true })
    expect(existsSync(lock), 'mutation: the lock left behind').toBe(false)
  })
})

describe('takeLock — the age comes from the stamp its holder wrote (#166)', () => {
  const HOUR = 60 * 60_000
  const lockIn = (): string => join(home(), 'x.lock')
  const stamped = (lock: string, at: number, mtime: number): void => {
    writeFileSync(lock, JSON.stringify({ pid: 99999, at }))
    utimesSync(lock, new Date(mtime), new Date(mtime))
  }

  it('writes its own stamp into the lock', () => {
    const lock = lockIn()
    expect(takeLock(lock)).toBe(true)
    const held = JSON.parse(readFileSync(lock, 'utf8')) as { pid: unknown; at: unknown }
    expect(held.pid, 'mutation: the holder not written').toBe(process.pid)
    expect(Math.abs(Number(held.at) - Date.now()), 'mutation: the lock written without a stamp').toBeLessThan(5_000)
  })

  it('takes a lock whose stamp is old even when its file time is in the future', () => {
    const lock = lockIn()
    stamped(lock, Date.now() - 60_000, Date.now() + HOUR)
    expect(takeLock(lock), 'mutation: the age still read from the file time').toBe(true)
  })

  it('takes a lock whose stamp is far in the future', () => {
    const lock = lockIn()
    stamped(lock, Date.now() + HOUR, Date.now())
    expect(takeLock(lock), 'mutation: a stamp ahead of the clock never goes stale').toBe(true)
  })

  it('leaves a lock whose stamp is fresh even when its file time is old', () => {
    const lock = lockIn()
    stamped(lock, Date.now(), Date.now() - HOUR)
    expect(takeLock(lock), 'mutation: the file time consulted despite a valid stamp').toBe(false)
    expect(JSON.parse(readFileSync(lock, 'utf8')), 'mutation: the live lock replaced').toMatchObject({ pid: 99999 })
  }, 15_000)

  it('reads a bare number as no stamp, and falls back to the file time', () => {
    const lock = lockIn()
    writeFileSync(lock, '12345')
    expect(takeLock(lock), 'mutation: a bare number taken for a stamp from 1970, or an unreadable lock counted as stale').toBe(false)
    expect(readFileSync(lock, 'utf8')).toBe('12345')
  }, 15_000)

  it.skipIf(!POSIX || spawnSync('mkfifo', ['--help']).error !== undefined)('gives up on a pipe at the lock path without blocking on it', () => {
    const lock = lockIn()
    expect(spawnSync('mkfifo', [lock]).status).toBe(0)
    const started = Date.now()
    expect(takeLock(lock), 'mutation: a pipe at the lock path taken for a lock').toBe(false)
    expect(Date.now() - started, 'mutation: the pipe opened as a lock').toBeLessThan(10_000)
    expect(statSync(lock).isFIFO(), 'mutation: the pipe removed').toBe(true)
  }, 15_000)
})

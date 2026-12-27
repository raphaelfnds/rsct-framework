import { chmodSync, closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const NOTION_KEY_SHAPE = /^(?:ntn|secret)_[A-Za-z0-9]{40,}$/
export const NOTION_KINDS = ['page', 'database', 'data_source', 'row', 'block'] as const
export type NotionKind = (typeof NOTION_KINDS)[number]

const MAX_KEY_BYTES = 1024
const MAX_IDS_BYTES = 8 * 1024 * 1024
const LOCK_STALE_MS = 30_000
const LOCK_WAIT_MS = 5_000
const RENAME_TRIES = 6
const DROP_AFTER_MISSES = 2

export interface StoredId {
  kind: NotionKind
  missed: number
}

export interface StoredIds {
  format: 1
  root: string
  ids: Record<string, StoredId>
  last_complete_walk: string | null
  digest: string | null
  root_parents: string[]
  updated_at: string
}

export type KeyRead =
  | { kind: 'key'; key: string; path: string }
  | { kind: 'absent'; path: string }
  | { kind: 'unreadable'; path: string; reason: string }
  | { kind: 'invalid'; path: string }

export type IdsRead =
  | { kind: 'none'; path: string }
  | { kind: 'ok'; path: string; record: StoredIds }
  | { kind: 'corrupt'; path: string; movedTo: string | null }

export interface IdsUpdate {
  seen: ReadonlyArray<{ id: string; kind: NotionKind }>
  complete: boolean
  digest?: string | null
  rootParents?: readonly string[]
}

export type IdsWrite =
  | { ok: true; path: string; record: StoredIds; corruptMovedTo: string | null }
  | { ok: false; path: string; reason: string }

export function notionHome(): string {
  return homedir()
}

export function canonicalNotionId(value: string): string | null {
  const v = value.trim()
  if (/^[0-9a-fA-F]{32}$/.test(v)) return v.toLowerCase()
  if (/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(v)) return v.replace(/-/g, '').toLowerCase()
  return null
}

export function notionAnchors(universe: unknown): { roots: string[]; broken: boolean } {
  if (universe === null || typeof universe !== 'object' || Array.isArray(universe)) return { roots: [], broken: false }
  const u = universe as Record<string, unknown>
  if (!Object.prototype.hasOwnProperty.call(u, 'notion_roots')) return { roots: [], broken: false }
  if (!Array.isArray(u.notion_roots)) return { roots: [], broken: true }
  const roots = u.notion_roots.map((v) => (typeof v === 'string' ? canonicalNotionId(v) : null))
  return { roots: [...new Set(roots.filter((r): r is string => r !== null))], broken: roots.some((r) => r === null) }
}

export function notionKeyDir(home: string = notionHome()): string {
  return join(home, '.rsct', 'keys', 'notion')
}

export function notionKeyPath(rootId: string, home: string = notionHome()): string {
  return join(notionKeyDir(home), checkedId(rootId))
}

export function notionIdsPath(rootId: string, home: string = notionHome()): string {
  return join(notionKeyDir(home), `${checkedId(rootId)}.ids.json`)
}

function checkedId(rootId: string): string {
  if (!/^[0-9a-f]{32}$/.test(rootId)) throw new Error('a Notion id must be 32 lowercase hex digits')
  return rootId
}

export function errorCode(err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code
  return typeof code === 'string' ? code : 'unknown error'
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

export function readRegular(path: string, max: number): { kind: 'text'; text: string } | { kind: 'absent' } | { kind: 'unreadable'; reason: string } | { kind: 'too_large' } {
  let info
  try {
    info = lstatSync(path)
  } catch (err) {
    return errorCode(err) === 'ENOENT' ? { kind: 'absent' } : { kind: 'unreadable', reason: errorCode(err) }
  }
  if (!info.isFile()) return { kind: 'unreadable', reason: 'not a regular file' }
  if (info.size > max) return { kind: 'too_large' }
  let fd: number
  try {
    fd = openSync(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0))
  } catch (err) {
    return { kind: 'unreadable', reason: errorCode(err) }
  }
  try {
    const opened = fstatSync(fd)
    if (!opened.isFile()) return { kind: 'unreadable', reason: 'not a regular file' }
    if (opened.size > max) return { kind: 'too_large' }
    const buf = Buffer.alloc(opened.size)
    let read = 0
    while (read < buf.length) {
      const n = readSync(fd, buf, read, buf.length - read, read)
      if (n === 0) break
      read += n
    }
    return { kind: 'text', text: buf.subarray(0, read).toString('utf8') }
  } catch (err) {
    return { kind: 'unreadable', reason: errorCode(err) }
  } finally {
    closeSync(fd)
  }
}

export function readNotionKey(rootId: string, home: string = notionHome()): KeyRead {
  const path = notionKeyPath(rootId, home)
  const read = readRegular(path, MAX_KEY_BYTES)
  if (read.kind === 'absent') return { kind: 'absent', path }
  if (read.kind === 'unreadable') return { kind: 'unreadable', path, reason: read.reason }
  if (read.kind === 'too_large') return { kind: 'invalid', path }
  const key = read.text.replace(/^\uFEFF/, '').trim()
  return NOTION_KEY_SHAPE.test(key) ? { kind: 'key', key, path } : { kind: 'invalid', path }
}

function ensurePrivateDir(path: string, tighten: boolean): void {
  let info
  try {
    info = lstatSync(path)
  } catch (err) {
    if (errorCode(err) !== 'ENOENT') throw err
    mkdirSync(path, { mode: tighten ? 0o700 : 0o755 })
    info = lstatSync(path)
  }
  if (info.isSymbolicLink() || !info.isDirectory()) throw new Error(`${path} is not a plain folder`)
  if (tighten && process.platform !== 'win32') chmodSync(path, 0o700)
}

export function ensureNotionKeyDir(home: string = notionHome()): string {
  return ensureKeyFolder('notion', home)
}

export function ensureKeyFolder(name: string, home: string = notionHome()): string {
  const rsct = join(home, '.rsct')
  try {
    if (!statSync(rsct).isDirectory()) throw new Error(`${rsct} is not a folder`)
  } catch (err) {
    if (errorCode(err) !== 'ENOENT') throw err
    mkdirSync(rsct, { recursive: true })
  }
  const keys = join(rsct, 'keys')
  ensurePrivateDir(keys, true)
  const dir = join(keys, name)
  ensurePrivateDir(dir, true)
  return dir
}

export function renameWithRetry(from: string, to: string): void {
  for (let attempt = 1; ; attempt++) {
    try {
      renameSync(from, to)
      return
    } catch (err) {
      const code = errorCode(err)
      if (attempt >= RENAME_TRIES || !(code === 'EPERM' || code === 'EBUSY' || code === 'EACCES')) throw err
      sleepSync(25 * attempt)
    }
  }
}

export function writePrivateFile(dir: string, name: string, text: string): string {
  const final = join(dir, name)
  const temp = join(dir, `.${name}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`)
  writeFileSync(temp, text, { mode: 0o600, flag: 'wx' })
  try {
    renameWithRetry(temp, final)
  } catch (err) {
    rmSync(temp, { force: true })
    throw err
  }
  return final
}

export function writeNotionKey(rootId: string, key: string, home: string = notionHome()): string {
  checkedId(rootId)
  if (!NOTION_KEY_SHAPE.test(key)) throw new Error('the key does not have the shape of a Notion key')
  const dir = ensureNotionKeyDir(home)
  return writePrivateFile(dir, rootId, `${key}\n`)
}

function parseStoredIds(text: string, rootId: string): StoredIds | null {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  if (r.format !== 1 || r.root !== rootId) return null
  if (r.ids === null || typeof r.ids !== 'object' || Array.isArray(r.ids)) return null
  const ids: Record<string, StoredId> = {}
  for (const [id, value] of Object.entries(r.ids as Record<string, unknown>)) {
    if (!/^[0-9a-f]{32}$/.test(id) || value === null || typeof value !== 'object') return null
    const v = value as Record<string, unknown>
    if (!NOTION_KINDS.includes(v.kind as NotionKind) || !Number.isInteger(v.missed) || (v.missed as number) < 0) return null
    ids[id] = { kind: v.kind as NotionKind, missed: v.missed as number }
  }
  if (!(rootId in ids)) return null
  const stamp = (v: unknown): string | null | undefined => (v === null ? null : typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? v : undefined)
  const last = stamp(r.last_complete_walk)
  const updated = stamp(r.updated_at)
  if (last === undefined || updated === undefined || updated === null) return null
  if (!(r.digest === null || (typeof r.digest === 'string' && /^[0-9a-f]{64}$/.test(r.digest)))) return null
  const parents = r.root_parents === undefined ? [] : r.root_parents
  if (!Array.isArray(parents) || !parents.every((p) => typeof p === 'string' && /^[0-9a-f]{32}$/.test(p))) return null
  return { format: 1, root: rootId, ids, last_complete_walk: last, digest: r.digest as string | null, root_parents: parents as string[], updated_at: updated }
}

export function moveAside(path: string): string | null {
  const aside = `${path}.corrupt-${Date.now()}-${randomBytes(3).toString('hex')}`
  try {
    renameWithRetry(path, aside)
    return aside
  } catch {
    return null
  }
}

export function readStoredIds(rootId: string, home: string = notionHome(), moveCorrupt = true): IdsRead {
  const path = notionIdsPath(rootId, home)
  const read = readRegular(path, MAX_IDS_BYTES)
  if (read.kind === 'absent') return { kind: 'none', path }
  if (read.kind === 'text') {
    const record = parseStoredIds(read.text, rootId)
    if (record !== null) return { kind: 'ok', path, record }
  }
  if (read.kind === 'unreadable' || !moveCorrupt) return { kind: 'corrupt', path, movedTo: null }
  return { kind: 'corrupt', path, movedTo: moveAside(path) }
}

function lockStamp(lock: string): number | null {
  const read = readRegular(lock, 256)
  if (read.kind !== 'text') return null
  try {
    const value = JSON.parse(read.text) as unknown
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
    const at = (value as { at?: unknown }).at
    return typeof at === 'number' && Number.isFinite(at) ? at : null
  } catch {
    return null
  }
}

function lockAge(lock: string): number {
  const stamp = lockStamp(lock)
  if (stamp !== null) return Math.abs(Date.now() - stamp)
  const info = lstatSync(lock)
  return info.isFile() ? Date.now() - info.mtimeMs : 0
}

function isDeadLock(path: string): boolean {
  try {
    return lstatSync(path).isFile() && lockAge(path) > LOCK_STALE_MS
  } catch {
    return false
  }
}

function createLock(path: string): void {
  writeFileSync(path, JSON.stringify({ pid: process.pid, at: Date.now() }), { flag: 'wx', mode: 0o600 })
}

function removeQuietly(path: string): boolean {
  try {
    rmSync(path)
    return true
  } catch {
    return false
  }
}

function takeGuard(guard: string): boolean {
  try {
    createLock(guard)
    return true
  } catch (err) {
    if (errorCode(err) === 'EEXIST' && isDeadLock(guard)) removeQuietly(guard)
    return false
  }
}

function breakDeadLock(lock: string): boolean {
  const guard = `${lock}.break`
  if (!takeGuard(guard)) return false
  try {
    return isDeadLock(lock) && removeQuietly(lock)
  } finally {
    removeQuietly(guard)
  }
}

export function takeLock(lock: string): boolean {
  const until = Date.now() + LOCK_WAIT_MS
  for (;;) {
    try {
      createLock(lock)
      return true
    } catch (err) {
      if (errorCode(err) !== 'EEXIST') return false
    }
    const removed = isDeadLock(lock) && breakDeadLock(lock)
    if (Date.now() > until) return false
    if (!removed) sleepSync(50)
  }
}

export function updateStoredIds(rootId: string, update: IdsUpdate, home: string = notionHome(), now: Date = new Date()): IdsWrite {
  const path = notionIdsPath(rootId, home)
  if (!update.seen.some((s) => s.id === rootId)) return { ok: false, path, reason: 'the root itself was not read' }
  let dir: string
  try {
    dir = ensureNotionKeyDir(home)
  } catch (err) {
    return { ok: false, path, reason: err instanceof Error ? err.message : String(err) }
  }
  const lock = `${path}.lock`
  if (!takeLock(lock)) return { ok: false, path, reason: 'another RSCT process is updating the list' }
  try {
    const current = readStoredIds(rootId, home)
    if (current.kind !== 'ok' && !update.complete) {
      return { ok: false, path, reason: current.kind === 'none' ? 'no complete walk of this root yet' : 'the stored list could not be read' }
    }
    const ids: Record<string, StoredId> = current.kind === 'ok' ? { ...current.record.ids } : {}
    const seen = new Set<string>()
    for (const s of update.seen) {
      const id = canonicalNotionId(s.id)
      if (id === null) continue
      seen.add(id)
      ids[id] = { kind: s.kind, missed: 0 }
    }
    if (update.complete) {
      for (const [id, entry] of Object.entries(ids)) {
        if (seen.has(id)) continue
        const missed = entry.missed + 1
        if (missed >= DROP_AFTER_MISSES) delete ids[id]
        else ids[id] = { ...entry, missed }
      }
    }
    const stamp = now.toISOString()
    const record: StoredIds = {
      format: 1,
      root: rootId,
      ids,
      last_complete_walk: update.complete ? stamp : current.kind === 'ok' ? current.record.last_complete_walk : null,
      digest: update.digest === undefined ? (current.kind === 'ok' ? current.record.digest : null) : update.digest,
      root_parents: update.rootParents === undefined ? (current.kind === 'ok' ? current.record.root_parents : []) : [...update.rootParents],
      updated_at: stamp,
    }
    writePrivateFile(dir, `${rootId}.ids.json`, `${JSON.stringify(record)}\n`)
    return { ok: true, path, record, corruptMovedTo: current.kind === 'corrupt' ? current.movedTo : null }
  } catch (err) {
    return { ok: false, path, reason: errorCode(err) }
  } finally {
    rmSync(lock, { force: true })
  }
}

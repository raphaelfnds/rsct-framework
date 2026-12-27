import type { Stats } from 'node:fs'
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const earlier = vi.hoisted(() => ({ path: '', left: 0 }))
const rival = vi.hoisted(() => ({ path: '', armed: false, fd: -1 }))
const swap = vi.hoisted(() => ({ path: '', fds: new Set<number>(), reads: 0, at: 0 }))

vi.mock('node:fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs')>()
  const lstatSync = ((path: string, options?: never): Stats => {
    const info = real.lstatSync(path, options) as Stats
    if (String(path) !== earlier.path || earlier.left === 0) return info
    earlier.left -= 1
    return Object.assign(Object.create(Object.getPrototypeOf(info) as object) as Stats, info, { mtimeMs: Date.now() - 60_000 })
  }) as typeof real.lstatSync
  const openSync = ((path: string, ...rest: never[]): number => {
    const fd = (real.openSync as (...args: unknown[]) => number)(path, ...rest)
    if (rival.armed && String(path) === rival.path) rival.fd = fd
    if (swap.at > 0 && String(path) === swap.path) swap.fds.add(fd)
    return fd
  }) as typeof real.openSync
  const closeSync = ((fd: number): void => {
    real.closeSync(fd)
    if (swap.fds.delete(fd)) {
      swap.reads += 1
      if (swap.reads === swap.at) {
        real.rmSync(swap.path)
        real.writeFileSync(swap.path, '', { flag: 'wx' })
      }
    }
    if (!rival.armed || fd !== rival.fd) return
    rival.armed = false
    real.rmSync(rival.path)
    real.writeFileSync(rival.path, JSON.stringify({ pid: 99999, at: Date.now() }), { flag: 'wx' })
  }) as typeof real.closeSync
  return { ...real, default: { ...real, lstatSync, openSync, closeSync }, lstatSync, openSync, closeSync }
})

const { takeLock } = await import('../../src/lib/notion-store.js')

const dirs: string[] = []

afterEach(() => {
  earlier.path = ''
  earlier.left = 0
  rival.path = ''
  rival.armed = false
  rival.fd = -1
  swap.path = ''
  swap.fds.clear()
  swap.reads = 0
  swap.at = 0
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function lockIn(): string {
  const dir = mkdtempSync(join(tmpdir(), 'rsct-lock-race-'))
  dirs.push(dir)
  return join(dir, 'x.lock')
}

function stamp(pid: number, ageMs: number): string {
  return JSON.stringify({ pid, at: Date.now() - ageMs })
}

const holder = (lock: string): unknown => (JSON.parse(readFileSync(lock, 'utf8')) as { pid: unknown }).pid

describe('takeLock — a lock replaced while it was being judged (#166)', () => {
  it('keeps an unstamped lock that looked old at the first look and is new by its own file time', () => {
    const lock = lockIn()
    writeFileSync(lock, '')
    earlier.path = lock
    earlier.left = 1
    expect(takeLock(lock), 'mutation: an unstamped lock counted as old whatever its file time').toBe(false)
    expect(existsSync(lock), 'mutation: the live lock removed').toBe(true)
  }, 15_000)

  it('judges a lock by the file time read after its content, so a lock replaced during the read under the guard stays', () => {
    const lock = lockIn()
    writeFileSync(lock, '')
    utimesSync(lock, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000))
    swap.path = lock
    swap.at = 2
    expect(takeLock(lock), 'mutation: the file time read before the content, so the new lock is judged by the old file time').toBe(false)
    expect(existsSync(lock), 'mutation: the new lock removed').toBe(true)
    expect(swap.reads).toBeGreaterThanOrEqual(2)
  }, 15_000)

  it('leaves a lock another process made right after this one judged the dead lock before it', () => {
    const lock = lockIn()
    writeFileSync(lock, stamp(1, 60_000))
    rival.path = lock
    rival.armed = true
    expect(takeLock(lock), 'mutation: the dead lock removed by name without judging it again under the guard').toBe(false)
    expect(holder(lock), 'mutation: the other process lost its lock').toBe(99999)
    expect(existsSync(`${lock}.break`), 'mutation: the guard not released').toBe(false)
  }, 15_000)

  it('does not take over a dead lock while another process holds the guard', () => {
    const lock = lockIn()
    writeFileSync(lock, stamp(1, 60_000))
    writeFileSync(`${lock}.break`, stamp(2, 0))
    expect(takeLock(lock), 'mutation: the guard of another process ignored').toBe(false)
    expect(holder(lock)).toBe(1)
    expect(holder(`${lock}.break`), 'mutation: a live guard removed').toBe(2)
  }, 15_000)

  it('removes a dead guard, then takes the dead lock', () => {
    const lock = lockIn()
    writeFileSync(lock, stamp(1, 60_000))
    writeFileSync(`${lock}.break`, stamp(2, 60_000))
    expect(takeLock(lock), 'mutation: a dead guard keeps a dead lock for good').toBe(true)
    expect(holder(lock)).toBe(process.pid)
    expect(existsSync(`${lock}.break`), 'mutation: the guard not released').toBe(false)
  }, 15_000)

  it('takes a plain dead lock and leaves no guard behind', () => {
    const lock = lockIn()
    writeFileSync(lock, stamp(1, 60_000))
    expect(takeLock(lock)).toBe(true)
    expect(holder(lock)).toBe(process.pid)
    expect(existsSync(`${lock}.break`), 'mutation: the guard not released').toBe(false)
  })
})

import { lstatSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path'
import { sameDirectory } from './canonical-path.js'
import type { GitFailure } from './git.js'

export function hasGitEntry(dir: string): boolean {
  try {
    return lstatSync(join(dir, '.git'), { throwIfNoEntry: false }) !== undefined
  } catch {
    return true
  }
}

export type DiscoveryCheck =
  | { ok: true }
  | { ok: false; failure: GitFailure }

const CONFIRMED: DiscoveryCheck = { ok: true }

function unused(dir: string): DiscoveryCheck {
  return { ok: false, failure: { cause: 'unused_git', said: null, at: dir.replace(/\\/g, '/') } }
}

function gitfileTarget(file: string, base: string): string | null {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    return null
  }
  const line = text.replace(/[\r\n]+$/, '')
  if (!line.startsWith('gitdir: ')) return null
  const named = line.slice('gitdir: '.length)
  if (named.length === 0) return null
  return isAbsolute(named) ? named : resolve(base, named)
}

function designated(dir: string): string | null {
  const entry = join(dir, '.git')
  try {
    const seen = lstatSync(entry)
    if (seen.isDirectory()) return entry
    if (seen.isFile()) return gitfileTarget(entry, dir)
    const real = (realpathSync.native ?? realpathSync)(entry)
    const target = statSync(real)
    if (target.isDirectory()) return real
    return target.isFile() ? gitfileTarget(real, dir) : null
  } catch {
    return null
  }
}

function sameNode(a: string, b: string): boolean {
  try {
    const x = statSync(a, { bigint: true })
    const y = statSync(b, { bigint: true })
    return x.ino !== 0n && x.dev === y.dev && x.ino === y.ino
  } catch {
    return false
  }
}

function sameFolder(a: string, b: string): boolean {
  return sameDirectory(a, b) || sameNode(a, b)
}

export function designates(dir: string, gitDir: string): boolean {
  const target = designated(dir)
  return target !== null && sameFolder(target, gitDir)
}

export function checkRepoAnswer(real: string, toplevel: string, gitDir: string): DiscoveryCheck {
  for (let dir = real; ; ) {
    if (hasGitEntry(dir)) return designates(dir, gitDir) ? CONFIRMED : unused(dir)
    if (sameFolder(dir, toplevel)) return CONFIRMED
    const up = dirname(dir)
    if (up === dir) return { ok: false, failure: { cause: 'unexpected_answer', said: null } }
    dir = up
  }
}

export type Probe =
  | { kind: 'answered'; gitDir: string }
  | { kind: 'skipped' }
  | { kind: 'stopped' }
  | { kind: 'failed'; failure: GitFailure }

const MOUNT_POINT = 'parent up to mount point '

export function mountPointOf(stderr: string): string | null {
  const line = stderr.split('\n').find((text) => text.startsWith('fatal: not a git repository (or any ') && text.includes(MOUNT_POINT))
  if (line === undefined) return null
  const start = line.indexOf(MOUNT_POINT) + MOUNT_POINT.length
  const end = line.lastIndexOf(')')
  return end > start ? line.slice(start, end) : null
}

function ceilingEntry(entry: string): string | null {
  if (entry.length === 0 || !isAbsolute(entry)) return null
  const trimmed = entry.replace(/[\\/]+$/, '')
  return trimmed.length === 0 || /^[A-Za-z]:$/.test(trimmed) ? entry : trimmed
}

function spelledAlike(a: string, b: string): boolean {
  const norm = (p: string): string => {
    const abs = resolve(p).replace(/\\/g, '/').replace(/\/+$/, '')
    return process.platform === 'win32' ? abs.toLowerCase() : abs
  }
  return norm(a) === norm(b)
}

export function ceilingStopsBefore(real: string, dir: string, ceilings: string | undefined): boolean {
  if (ceilings === undefined || ceilings.length === 0) return false
  const between: string[] = []
  for (let d = dirname(real); ; d = dirname(d)) {
    between.push(d)
    if (d === dir || dirname(d) === d) break
  }
  return ceilings
    .split(delimiter)
    .map(ceilingEntry)
    .some((ceiling) => ceiling !== null && between.some((d) => spelledAlike(d, ceiling) || sameDirectory(d, ceiling)))
}

export function checkNotARepoAnswer(real: string, stderr: string, probe: (dir: string) => Probe, ceilings: string | undefined): DiscoveryCheck {
  if (hasGitEntry(real)) return unused(real)
  const mount = mountPointOf(stderr)
  for (let dir = dirname(real); dir !== real; ) {
    if (mount !== null && (spelledAlike(dir, mount) || sameDirectory(dir, mount))) return CONFIRMED
    if (hasGitEntry(dir)) {
      const seen = probe(dir)
      if (seen.kind === 'failed') return { ok: false, failure: seen.failure }
      if (seen.kind === 'stopped') return CONFIRMED
      if (seen.kind === 'answered' && designates(dir, seen.gitDir)) return CONFIRMED
      return ceilingStopsBefore(real, dir, ceilings) ? CONFIRMED : unused(dir)
    }
    const up = dirname(dir)
    if (up === dir) return CONFIRMED
    dir = up
  }
  return CONFIRMED
}

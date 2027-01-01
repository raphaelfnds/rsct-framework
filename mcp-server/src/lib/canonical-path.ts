import { resolve, dirname, basename, join } from 'node:path'
import { realpathSync } from 'node:fs'

export function canonicalPath(p: string): string {
  let current = resolve(p)
  const tail: string[] = []
  for (;;) {
    try {
      const real = (realpathSync.native ?? realpathSync)(current)
      return tail.length > 0 ? join(real, ...tail.reverse()) : real
    } catch {
      const parent = dirname(current)
      if (parent === current) return resolve(p)
      tail.push(basename(current))
      current = parent
    }
  }
}

function comparable(p: string): string {
  const abs = canonicalPath(p).replace(/\\/g, '/').replace(/\/+$/, '')
  return process.platform === 'win32' ? abs.toLowerCase() : abs
}

export function sameDirectory(a: string, b: string): boolean {
  return comparable(a) === comparable(b)
}

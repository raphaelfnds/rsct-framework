import { lstatSync } from 'node:fs'
import { join } from 'node:path'

export function hasGitEntry(dir: string): boolean {
  try {
    return lstatSync(join(dir, '.git'), { throwIfNoEntry: false }) !== undefined
  } catch {
    return true
  }
}

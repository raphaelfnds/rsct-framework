import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'

export interface CountingGit {
  path: string
  layoutCalls(): number
}

export function countingGit(dir: string): CountingGit {
  const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim()
  const bin = join(dir, 'counting-git')
  mkdirSync(bin, { recursive: true })
  const log = join(dir, 'layout-calls.log')
  writeFileSync(join(bin, 'git'), `#!/bin/sh\ncase "$*" in *--git-common-dir*--show-toplevel*) echo layout >> '${log}' ;; esac\nexec '${real}' "$@"\n`)
  chmodSync(join(bin, 'git'), 0o755)
  return {
    path: `${bin}${delimiter}${process.env.PATH ?? ''}`,
    layoutCalls: () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter((line) => line.length > 0).length : 0),
  }
}

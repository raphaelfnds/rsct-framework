import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { hasGitEntry } from '../../src/lib/git-discovery.js'
import { canonicalPath } from '../../src/lib/canonical-path.js'

let box: string

beforeEach(() => {
  box = canonicalPath(mkdtempSync(join(tmpdir(), 'rsct-discovery-')))
})
afterEach(() => {
  if (existsSync(box)) rmSync(box, { recursive: true, force: true })
})

const POSIX = process.platform !== 'win32'
const ROOT = process.getuid?.() === 0

describe('hasGitEntry — any entry named .git counts, whatever it is', () => {
  it('a folder without .git has none', () => {
    expect(hasGitEntry(box), 'mutation: the answer fixed at true').toBe(false)
  })

  it('a .git folder and a .git file both count', () => {
    mkdirSync(join(box, 'dir', '.git'), { recursive: true })
    mkdirSync(join(box, 'file'))
    writeFileSync(join(box, 'file', '.git'), 'gitdir: elsewhere\n')
    expect(hasGitEntry(join(box, 'dir'))).toBe(true)
    expect(hasGitEntry(join(box, 'file')), 'mutation: only a folder counted').toBe(true)
  })

  it.runIf(POSIX)('a .git link that leads nowhere counts', () => {
    symlinkSync(join(box, 'nowhere'), join(box, '.git'))
    expect(hasGitEntry(box), 'mutation: the link followed, so a broken one is missed').toBe(true)
  })

  it.runIf(POSIX)('a .git that is a FIFO counts', () => {
    execFileSync('mkfifo', [join(box, '.git')])
    expect(hasGitEntry(box), 'mutation: only folders, files and links counted').toBe(true)
  })

  it.runIf(POSIX && !ROOT)('a .git that cannot be looked at counts', () => {
    mkdirSync(join(box, 'locked', 'inner'), { recursive: true })
    chmodSync(join(box, 'locked'), 0o000)
    try {
      expect(hasGitEntry(join(box, 'locked', 'inner')), 'mutation: an error of lstat read as no entry').toBe(true)
    } finally {
      chmodSync(join(box, 'locked'), 0o755)
    }
  })
})

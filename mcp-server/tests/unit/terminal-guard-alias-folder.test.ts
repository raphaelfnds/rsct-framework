import { describe, it, expect, afterAll } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { judgeCommand, defaultAliasResolver, type AliasResolver, type ShellDialect } from '../../src/lib/terminal-guard.js'

const START = resolve('/virtual/alias/a')
const OTHER = resolve('/virtual/alias/b')

type Lookup = [name: string, gitDir: string | null, cwd: string | undefined]

function resolver(byFolder: Record<string, Record<string, string>>, seen: Lookup[] = []): AliasResolver {
  return (name, gitDir, cwd) => {
    seen.push([name, gitDir, cwd])
    const value = byFolder[cwd ?? '']?.[name]
    return value === undefined ? { found: false } : { found: true, value }
  }
}

const judge = (command: string, resolveAlias: AliasResolver, dialect: ShellDialect = 'bash', more: { aliasBudgetMs?: number; now?: () => number } = {}) =>
  judgeCommand(command, { dialect, cwd: START, resolveAlias, ...more })
const reason = (command: string, resolveAlias: AliasResolver, dialect: ShellDialect = 'bash'): string | false => {
  const v = judge(command, resolveAlias, dialect)
  return v.verdict === 'deny' && v.reason
}

const PUSH = /`git push` from the terminal is refused/
const PUSH_IN_OTHER = resolver({ [OTHER]: { p: 'push' } })

describe('terminal guard — a git alias in the folder the command reaches', () => {
  it.each<[string, ShellDialect]>([
    ['cd ../b && git p', 'bash'],
    ['cd ../b; git p origin main', 'bash'],
    ['pushd ../b && git p', 'bash'],
    ['Set-Location ../b; git p', 'powershell'],
    ['cd ../b; git p', 'powershell'],
  ])('refuses %s when the alias there runs a refused verb (%s)', (command, dialect) => {
    expect(reason(command, PUSH_IN_OTHER, dialect)).toMatch(PUSH)
  })

  it('refuses a shell alias defined in the folder reached', () => {
    expect(reason('cd ../b && git p', resolver({ [OTHER]: { p: '!git push' } }))).toMatch(PUSH)
  })

  it('refuses when the alias differs between the start folder and the folder reached', () => {
    expect(reason('cd ../b && git p', resolver({ [START]: { p: 'status' }, [OTHER]: { p: 'push' } }))).toMatch(PUSH)
  })

  it('allows the alias when it runs a permitted verb in the folder reached', () => {
    expect(judge('cd ../b && git p', resolver({ [OTHER]: { p: 'status' } })).verdict).toBe('allow')
    expect(judge('git p', PUSH_IN_OTHER).verdict).toBe('allow')
  })

  it('looks the alias up in the start folder first, then in the folder reached, with the -C folder of the call', () => {
    const seen: Lookup[] = []
    judge('cd ../b && git -C sub p', resolver({}, seen))
    expect(seen).toEqual([
      ['p', 'sub', START],
      ['p', 'sub', OTHER],
    ])
  })

  it('looks only in the start folder when the command stays there or the folder reached is unknown', () => {
    for (const command of ['git p', 'cd . && git p', 'cd "$X" && git p']) {
      const seen: Lookup[] = []
      judge(command, resolver({}, seen))
      expect(seen.map((s) => s[2])).toEqual([START])
    }
  })

  it('does not look an inline alias up anywhere', () => {
    const seen: Lookup[] = []
    expect(judge('cd ../b && git -c alias.p=status p', resolver({ [OTHER]: { p: 'push' } }, seen)).verdict).toBe('allow')
    expect(seen).toEqual([])
  })

  it('refuses when the alias cannot be resolved in a folder reached that exists', () => {
    const root = mkdtempSync(join(tmpdir(), 'rsct-alias-fail-'))
    try {
      const a = join(root, 'a')
      const b = join(root, 'b')
      mkdirSync(a)
      mkdirSync(b)
      const failing: AliasResolver = (_name, _gitDir, cwd) => (cwd === b ? { error: 'spawn git EACCES' } : { found: false })
      const v = judgeCommand('cd ../b && git p', { dialect: 'bash', cwd: a, resolveAlias: failing })
      expect(v.verdict === 'deny' && v.reason).toMatch(/could not be resolved in .*the folder this command reaches \(spawn git EACCES\)/)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('does not refuse a failed lookup in a folder reached that does not exist yet', () => {
    const failing: AliasResolver = (_name, _gitDir, cwd) => (cwd === OTHER ? { error: 'spawn git ENOENT' } : { found: false })
    expect(judge('cd ../b && git p', failing).verdict).toBe('allow')
    expect(judge('cd ../b && git p', PUSH_IN_OTHER).verdict).toBe('deny')
  })

  it('refuses when the alias budget is spent before the folder reached is looked up', () => {
    let clock = 0
    const slow: AliasResolver = () => {
      clock += 5000
      return { found: false }
    }
    const v = judge('cd ../b && git p', slow, 'bash', { aliasBudgetMs: 3000, now: () => clock })
    expect(v.verdict === 'deny' && v.reason).toMatch(/could not be resolved in time in .*the folder this command reaches/)
  })

  it('keeps the reason of a refusal the guard already made', () => {
    expect(reason('cd ../b && git p; git commit -m x', PUSH_IN_OTHER)).toMatch(/`git commit` from the terminal is refused/)
    expect(reason('git p && cd ../b && git p', resolver({ [START]: { p: 'merge' }, [OTHER]: { p: 'push' } }))).toMatch(/`git merge` from the terminal is refused/)
  })
})

describe('terminal guard — a git alias in the folder reached, with real git', () => {
  const root = mkdtempSync(join(tmpdir(), 'rsct-alias-folder-'))
  afterAll(() => rmSync(root, { recursive: true, force: true }))
  const a = join(root, 'a')
  const b = join(root, 'b')
  for (const dir of [a, b]) {
    mkdirSync(dir)
    execFileSync('git', ['init', '-q'], { cwd: dir })
  }
  execFileSync('git', ['config', 'alias.rsctzz', 'push'], { cwd: b })

  it('reads the alias from the folder the command changes into', () => {
    const v = judgeCommand('cd ../b && git rsctzz', { cwd: a, resolveAlias: defaultAliasResolver })
    expect(v.verdict === 'deny' && v.reason).toMatch(PUSH)
    expect(judgeCommand('git rsctzz', { cwd: a, resolveAlias: defaultAliasResolver }).verdict).toBe('allow')
  })

  it('looks nothing up in a folder the command creates', () => {
    expect(judgeCommand('mkdir -p fresh && cd fresh && git rsctzz', { cwd: a, resolveAlias: defaultAliasResolver }).verdict).toBe('allow')
    expect(judgeCommand('git clone https://example.invalid/r.git r && cd r && git rsctzz', { cwd: a, resolveAlias: defaultAliasResolver }).verdict).toBe('allow')
  })
})

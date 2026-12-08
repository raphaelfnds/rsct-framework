import { describe, it, expect, afterAll } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { judgeCommand, type AliasResolver, type JudgeOptions, type TerminalVerdict } from '../../src/lib/terminal-guard.js'
import type { PackageLister, PackageReader } from '../../src/lib/package-scripts.js'
import { CMD_ROWS, type CmdRow } from './terminal-guard-cmd-rows.data.js'

const NO_ALIASES: AliasResolver = () => ({ found: false })
const roots: string[] = []

function dir(files: Record<string, string> = {}): string {
  const d = mkdtempSync(join(tmpdir(), 'rsct-cmd-rows-'))
  roots.push(d)
  for (const [rel, content] of Object.entries(files)) {
    const full = join(d, rel)
    mkdirSync(join(full, '..'), { recursive: true })
    writeFileSync(full, content)
  }
  return d
}

afterAll(() => {
  for (const d of roots) rmSync(d, { recursive: true, force: true })
})

const LARAVEL_COMPOSER = JSON.stringify({ require: { 'laravel/framework': '^11.0' } })
const PHPUNIT = (env: string): string => `<?xml version="1.0"?>\n<phpunit>\n  <php>\n${env}\n  </php>\n</phpunit>\n`
const laravel = (env: string): string => dir({ 'composer.json': LARAVEL_COMPOSER, artisan: '#!/usr/bin/env php\n', 'phpunit.xml': PHPUNIT(env), 'vendor/bin/phpunit': '' })

const PLAIN = dir()
const REAL = laravel('    <env name="DB_CONNECTION" value="mysql"/>')
const THROW = laravel('    <env name="DB_CONNECTION" value="sqlite" force="true"/>\n    <env name="DB_DATABASE" value=":memory:" force="true"/>')
const PKG = resolve('/virtual/sec')

const slash = (p: string): string => p.replace(/\\/g, '/')
const PLACES: Array<[string, string]> = [['{REAL}', REAL], ['{THROW}', THROW], ['{PLAIN}', PLAIN]]

const fill = (text: string): string => PLACES.reduce((t, [mark, path]) => t.split(mark).join(slash(path)), text)

function normalize(reason: string): string {
  let out = reason
  for (const [mark, path] of [...PLACES, ['{PKG}', PKG] as [string, string]]) out = out.split(path).join(mark).split(slash(path)).join(mark)
  return out.replace(/\\/g, '/')
}

function judgeRow(row: CmdRow): TerminalVerdict {
  const [, , dialect, cwd, command, packageJson, files] = row
  const options: JudgeOptions = { dialect, cwd: cwd === 'real' ? REAL : cwd === 'throw' ? THROW : PLAIN, resolveAlias: NO_ALIASES, database: true, workBudgetMs: 60_000 }
  if (cwd.startsWith('pkg')) {
    const on = cwd.split('@')[1]
    const root = on === 'real' ? REAL : on === 'throw' ? THROW : PKG
    const map = new Map<string, string | null>([[resolve(root, '.git'), null], [resolve(root, 'package.json'), fill(packageJson ?? '{}')]])
    for (const [rel, text] of Object.entries(JSON.parse(files ?? '{}') as Record<string, string>)) map.set(resolve(root, rel), fill(text))
    const readPackage: PackageReader = (p) => {
      const key = resolve(p)
      if (!map.has(key)) {
        if (on !== undefined && existsSync(key)) return statSync(key).isDirectory() ? { kind: 'unreadable', reason: `${key} is a folder` } : { kind: 'text', text: readFileSync(key, 'utf8') }
        return { kind: 'missing' }
      }
      const text = map.get(key)
      return text === null || text === undefined ? { kind: 'unreadable', reason: `${key} is not a regular file` } : { kind: 'text', text }
    }
    const listPackages: PackageLister = (_root, file) => ({ files: [...map.keys()].filter((k) => basename(k) === file && map.get(k) !== null), complete: true })
    options.cwd = root
    options.readPackage = readPackage
    options.listPackages = listPackages
  }
  return judgeCommand(fill(command), options)
}

function title(row: CmdRow): string {
  const [group, mutation, dialect, cwd, command, , , before, expected] = row
  const outcome = expected === 'allow' ? 'allowed' : expected === 'allow on Windows' ? 'allowed on Windows and refused elsewhere' : before === 'deny' ? 'still refused' : 'refused'
  const how = expected === 'deny' ? ', the reason depends on the OS' : ''
  const reddens = mutation === '' ? 'pinned: no single mutation reddens it' : `reddens if ${mutation}`
  return `${group} [${dialect}, ${cwd}] ${JSON.stringify(command)} is ${outcome}${how} (${reddens})`
}

const CASES = CMD_ROWS.map((row) => ({ name: title(row), row }))

describe('terminal guard — cmd reading rows', () => {
  it.each(CASES)('$name', ({ row }) => {
    const v = judgeRow(row)
    const expected = row[8]
    if (expected === 'allow' || (expected === 'allow on Windows' && process.platform === 'win32')) {
      expect(v).toEqual({ verdict: 'allow' })
      return
    }
    expect(v.verdict).toBe('deny')
    const reason = v.verdict === 'deny' ? normalize(v.reason) : ''
    expect(reason).not.toContain('$RSCT_CMD_VALUE')
    if (expected !== 'deny' && expected !== 'allow on Windows') expect(reason).toBe(expected)
  })
})

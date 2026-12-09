import { describe, it, expect, afterAll } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { judgeCommand, type AliasResolver } from '../../src/lib/terminal-guard.js'
import type { PackageLister, PackageReader } from '../../src/lib/package-scripts.js'

const NO_ALIASES: AliasResolver = () => ({ found: false })
const ROOT = resolve('/virtual/shop')

function memoryFs(tree: Record<string, string | null>): { readPackage: PackageReader; listPackages: PackageLister } {
  const entries = new Map<string, string | null>()
  for (const [rel, text] of Object.entries(tree)) entries.set(resolve(ROOT, rel), text)
  return {
    readPackage: (p) => {
      const key = resolve(p)
      if (!entries.has(key)) return { kind: 'missing' }
      const text = entries.get(key)
      return text === null || text === undefined ? { kind: 'unreadable', reason: `${key} is not a regular file` } : { kind: 'text', text }
    },
    listPackages: (root, file) => ({
      files: [...entries.keys()].filter((k) => basename(k) === file && entries.get(k) !== null && k.startsWith(resolve(root))),
      complete: true,
    }),
  }
}

const pkg = (scripts: Record<string, string>): string => JSON.stringify({ name: 'shop', scripts })
const SHOP = memoryFs({ '.git': null, 'package.json': pkg({ x: 'git push', build: 'tsc -p .' }), 'sub/package.json': pkg({ y: 'git push' }) })
const inShop = (command: string) => judgeCommand(command, { dialect: 'powershell', cwd: ROOT, resolveAlias: NO_ALIASES, ...SHOP })
const withDb = (command: string) => judgeCommand(command, { dialect: 'powershell', resolveAlias: NO_ALIASES, database: true })

const roots: string[] = []
afterAll(() => {
  for (const d of roots) rmSync(d, { recursive: true, force: true })
})

function laravel(): string {
  const dir = mkdtempSync(join(tmpdir(), 'rsct-ps-prefix-'))
  roots.push(dir)
  const files: Record<string, string> = {
    'composer.json': JSON.stringify({ require: { 'laravel/framework': '^11.0' } }),
    artisan: '#!/usr/bin/env php\n',
    'phpunit.xml': '<?xml version="1.0"?>\n<phpunit>\n  <php>\n    <env name="DB_CONNECTION" value="mysql"/>\n  </php>\n</phpunit>\n',
  }
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(join(dir, rel, '..'), { recursive: true })
    writeFileSync(join(dir, rel), content)
  }
  return dir
}

const PREFIXES: Array<[string, (c: string) => string]> = [
  ['a spaced assignment', (c) => `$out = ${c}`],
  ['a glued assignment', (c) => `$r=${c}`],
  ['a glued compound assignment', (c) => `$r+=${c}`],
  ['an operator glued to its target', (c) => `$r= ${c}`],
  ['an operator glued to the program', (c) => `$r =${c}`],
  ['a compound operator glued to the program', (c) => `$r +=${c}`],
  ['a null-coalescing assignment', (c) => `$x ??= ${c}`],
  ['a property target', (c) => `$h.k = ${c}`],
  ['a glued property target', (c) => `$h.k=${c}`],
  ['an index target', (c) => `$a[0] = ${c}`],
  ['a glued index target', (c) => `$a[0]=${c}`],
  ['a quoted key target', (c) => `$h['k'] = ${c}`],
  ['a braced variable target', (c) => `\${r} = ${c}`],
  ['two targets', (c) => `$r, $s = ${c}`],
  ['a cast target', (c) => `[int]$x = ${c}`],
  ['a glued stacked cast target', (c) => `[int][string]$x=${c}`],
  ['a scoped target', (c) => `$global:x = ${c}`],
  ['a chain of assignments', (c) => `$a = $b = ${c}`],
  ['return', (c) => `return ${c}`],
  ['exit', (c) => `exit ${c}`],
  ['throw', (c) => `throw ${c}`],
  ['return inside a block', (c) => `if ($c) { return ${c} }`],
  ['an assignment inside a block', (c) => `if ($c) { $o = ${c} }`],
  ['a glued hashtable key', (c) => `@{a=${c}}`],
  ['a spaced hashtable key', (c) => `@{a = ${c}}`],
  ['a hashtable assigned to a variable', (c) => `$h = @{a=${c}}`],
  ['a quoted hashtable key', (c) => `$h = @{ 'a' = ${c} }`],
  ['the list of a foreach', (c) => `foreach ($x in ${c}) {}`],
  ['an assignment followed by a status check', (c) => `$out = ${c} 2>&1; if ($LASTEXITCODE) { echo f }`],
]

describe('terminal guard — a PowerShell assignment or return before a command', () => {
  it.each(PREFIXES)('reads the package script after %s', (_name, form) => {
    const v = inShop(form('npm run x'))
    expect(v.verdict).toBe('deny')
    expect(v.verdict === 'deny' && v.reason).toMatch(/the package\.json script 'x' that this command runs is refused/)
  })

  it.each(PREFIXES)('reads the database statement after %s', (_name, form) => {
    const v = withDb(form('psql -c "DELETE FROM users"'))
    expect(v.verdict).toBe('deny')
    expect(v.verdict === 'deny' && v.reason).toMatch(/cannot confirm the statement only reads/)
  })

  it.each(PREFIXES)('reads a find -execdir run in every package folder after %s', (_name, form) => {
    const mono = memoryFs({ '.git': null, 'package.json': pkg({ build: 'tsc -p .' }), 'packages/a/package.json': pkg({ x: 'git push' }) })
    const v = judgeCommand(form("find packages -execdir npm run x ';'"), { dialect: 'powershell', cwd: ROOT, resolveAlias: NO_ALIASES, ...mono })
    expect(v.verdict).toBe('deny')
    expect(v.verdict === 'deny' && v.reason).toMatch(/the package\.json script 'x' that this command runs is refused/)
  })

  it.each(['$out = php artisan test', '$o = ./vendor/bin/phpunit', '$o=php artisan test', 'return php artisan test'])('reads the Laravel test run in %s', (command) => {
    const v = judgeCommand(command, { dialect: 'powershell', cwd: laravel(), resolveAlias: NO_ALIASES, database: true })
    expect(v.verdict).toBe('deny')
    expect(v.verdict === 'deny' && v.reason).toMatch(/throwaway test database/)
  })

  it('reads the stripped command in the folder its own reading reached', () => {
    const v = inShop('Set-Location sub; $o = npm run y')
    expect(v.verdict === 'deny' && v.reason).toMatch(/the package\.json script 'y' that this command runs is refused/)
    const up = judgeCommand('Set-Location ..; $o = npm run x', { dialect: 'powershell', cwd: resolve(ROOT, 'sub'), resolveAlias: NO_ALIASES, ...SHOP })
    expect(up.verdict === 'deny' && up.reason).toMatch(/the package\.json script 'x' that this command runs is refused/)
  })

  it.each([
    '$out = npm run build',
    '$x = Get-Content package.json | ConvertFrom-Json',
    "$x = 'npm run x'",
    '$x = "npm run x"',
    '$msg = "run"',
    '$x = 1',
    '$x = $y',
    '$x = (Get-Date)',
    '$x = @(1,2)',
    '$x = 7z l a.zip',
    '$x = -not $y',
    '$env:PATH = "C:\\bin;$env:PATH"',
    '$env:NODE_ENV="test"; npm run build',
    'exit 1',
    'return $x',
    'throw "build failed"',
    'foreach ($f in Get-ChildItem) { $f.Name }',
    "$h = @{ Name = 'x'; Count = 2 }",
    'npm run build',
    'Write-Output in npm run x',
  ])('allows %s', (command) => {
    expect(inShop(command).verdict).toBe('allow')
  })

  it.each(['$out = psql -c "SELECT 1"', '$out = 7z l a.zip', '$n = 7', '$a = "psql", "-c", "DELETE FROM users"'])('allows %s with database rules on', (command) => {
    expect(withDb(command).verdict).toBe('allow')
  })

  it('leaves a bash word that sets a variable for the program alone', () => {
    expect(judgeCommand('x=npm run x', { dialect: 'bash', cwd: ROOT, resolveAlias: NO_ALIASES, ...SHOP }).verdict).toBe('allow')
  })
})

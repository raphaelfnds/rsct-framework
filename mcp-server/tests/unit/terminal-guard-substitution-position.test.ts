import { describe, it, expect } from 'vitest'
import { basename, resolve } from 'node:path'
import { judgeCommand, type AliasResolver, type ShellDialect } from '../../src/lib/terminal-guard.js'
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
const SHOP = memoryFs({ '.git': null, 'package.json': pkg({ build: 'tsc -p .' }), 'bad/package.json': pkg({ x: 'git push', build: 'tsc -p .' }) })
const judge = (command: string, dialect: ShellDialect = 'bash', cwd = ROOT) => judgeCommand(command, { dialect, cwd, resolveAlias: NO_ALIASES, ...SHOP })
const withDb = (command: string) => judgeCommand(command, { resolveAlias: NO_ALIASES, database: true })
const SCRIPT_X = /the package\.json script 'x' that this command runs is refused/

describe('terminal guard — a substitution is also read in the folder current at its command', () => {
  it.each<[string, ShellDialect]>([
    ['cd bad && out=$(npm run x 2>&1)', 'bash'],
    ['cd bad && echo "$(npm run x)"', 'bash'],
    ['cd bad && result=$(npm run x) || echo failed', 'bash'],
    ['cd bad; x=`npm run x`', 'bash'],
    ['cd bad && cat <(npm run x)', 'bash'],
    ['cd bad\nout=$(npm run x)', 'bash'],
    ['pushd bad && out=$(npm run x)', 'bash'],
    ['cd bad && cat <<EOF\n$(npm run x)\nEOF', 'bash'],
    ['Set-Location bad; $out = $(npm run x)', 'powershell'],
    ['Set-Location bad; Write-Output (npm run x)', 'powershell'],
    ['cd bad; echo "$(npm run x)"', 'powershell'],
    ['$null = Set-Location bad; $x = $(npm run x)', 'powershell'],
  ])('refuses %s', (command, dialect) => {
    const v = judge(command, dialect)
    expect(v.verdict).toBe('deny')
    expect(v.verdict === 'deny' && v.reason).toMatch(SCRIPT_X)
  })

  it('reads a here-document substitution where its << command runs, not at the last command of the line', () => {
    expect(judge('cd bad; cat <<EOF; cd ..; true\n$(npm run x)\nEOF').verdict).toBe('deny')
  })

  it('still reads every substitution in the folder the text starts in', () => {
    const v = judge('cd .. && echo $(npm run x)', 'bash', resolve(ROOT, 'bad'))
    expect(v.verdict === 'deny' && v.reason).toMatch(SCRIPT_X)
  })

  it.each([
    'out=$(npm run build)',
    'cd bad && cd .. && out=$(npm run build)',
    'cd bad && out=$(npm run build)',
    'v=$(node --version); cd bad',
  ])('allows %s', (command) => {
    expect(judge(command).verdict).toBe('allow')
  })
})

describe('terminal guard — a here-document body goes with its << command and, as before, with the last command of the line', () => {
  it.each([
    ["sh <<'EOF' && echo ok\ngit push origin main\nEOF", /`git push` from the terminal is refused/],
    ['bash <<EOF; true\ngit push\nEOF', /`git push` from the terminal is refused/],
    ['cat <<A; true\ngit push\nA', /`git push` from the terminal is refused/],
    ['cat <<A | true\ngit push\nA', /`git push` from the terminal is refused/],
  ])('refuses %s', (command, reason) => {
    const v = judge(command)
    expect(v.verdict === 'deny' && v.reason).toMatch(reason)
  })

  it.each(['psql <<SQL; echo done\nDELETE FROM users;\nSQL', 'cat <<A; psql\nDELETE FROM users\nA', 'psql <<A | cat\nDELETE FROM users\nA'])('refuses %s with database rules on', (command) => {
    const v = withDb(command)
    expect(v.verdict === 'deny' && v.reason).toMatch(/cannot confirm the statement only reads/)
  })

  it.each(['bash <<EOF; true\necho hi\nEOF', 'cat <<EOF > notes.txt\nhello\nEOF', 'cat <<EOF | grep x; echo done\nx\nEOF', 'cat <<EOF\nhello\nEOF', 'cat <<A\ngit push\nA'])('allows %s', (command) => {
    expect(judge(command).verdict).toBe('allow')
  })

  it.each(['psql <<SQL; echo done\nSELECT 1;\nSQL', 'psql <<SQL\nSELECT 1;\nSQL'])('allows %s with database rules on', (command) => {
    expect(withDb(command).verdict).toBe('allow')
  })
})

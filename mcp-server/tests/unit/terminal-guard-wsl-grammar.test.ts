import { describe, it, expect } from 'vitest'
import { basename, resolve } from 'node:path'
import { judgeCommand, type AliasResolver, type ShellDialect } from '../../src/lib/terminal-guard.js'
import type { PackageLister, PackageReader } from '../../src/lib/package-scripts.js'

const NO_ALIASES: AliasResolver = () => ({ found: false })
const ROOT = resolve('/virtual/shop')
const GUID = '{12345678-1234-1234-1234-123456789abc}'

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

const SHOP = memoryFs({ '.git': null, 'package.json': JSON.stringify({ name: 'shop', scripts: { reset: 'psql -c "DELETE FROM users"' } }) })
const withDb = (command: string, dialect: ShellDialect = 'bash') => judgeCommand(command, { dialect, resolveAlias: NO_ALIASES, database: true })
const DELETE = 'psql -c "DELETE FROM users"'
const UNREAD = /cannot confirm the statement only reads/

describe('terminal guard — wsl reads its home folder, a distribution GUID and every value option before the command', () => {
  it.each<[string, ShellDialect]>([
    [`wsl ~ ${DELETE}`, 'bash'],
    [`wsl ~ -e ${DELETE}`, 'bash'],
    [`wsl ${GUID} ${DELETE}`, 'bash'],
    [`wsl ${GUID.slice(1, -1)} ${DELETE}`, 'bash'],
    [`wsl --parent-console 1234 ${DELETE}`, 'bash'],
    [`wsl -u root ~ ${DELETE}`, 'bash'],
    [`wsl -d Ubuntu ~ ${DELETE}`, 'bash'],
    [`bash ~ -c '${DELETE}'`, 'powershell'],
    [`bash.exe ~ -c '${DELETE}'`, 'powershell'],
  ])('refuses %s with database rules on', (command, dialect) => {
    const v = withDb(command, dialect)
    expect(v.verdict === 'deny' && v.reason).toMatch(UNREAD)
  })

  it('reads a package script after a distribution GUID in the folder the line runs in', () => {
    const v = judgeCommand(`wsl ${GUID} npm run reset`, { cwd: ROOT, resolveAlias: NO_ALIASES, database: true, ...SHOP })
    expect(v.verdict === 'deny' && v.reason).toMatch(/the package\.json script 'reset' that this command runs is refused/)
  })

  it.each<[string, ShellDialect]>([
    ['wsl ~ npm run reset', 'bash'],
    ["bash ~ -c 'npm run reset'", 'powershell'],
  ])('reads %s in the WSL home folder, not in the folder of the line', (command, dialect) => {
    expect(judgeCommand(command, { dialect, cwd: ROOT, resolveAlias: NO_ALIASES, database: true, ...SHOP }).verdict).toBe('allow')
  })

  it.each<[string, ShellDialect]>([
    ['wsl ~', 'bash'],
    ['wsl ~ ls -la', 'bash'],
    ['wsl --cd ~ ls', 'bash'],
    [`wsl ${GUID} uname -a`, 'bash'],
    ['wsl -d Ubuntu -- psql -c "SELECT 1"', 'bash'],
    ['wsl --list --verbose', 'bash'],
    ['wsl --parent-console 1234 uname -a', 'bash'],
    ['bash ~', 'powershell'],
    ["bash ~ -c 'ls'", 'powershell'],
    [`bash ~ -c '${DELETE}'`, 'bash'],
    ['bash ~/x.sh', 'bash'],
  ])('allows %s with database rules on', (command, dialect) => {
    expect(withDb(command, dialect).verdict).toBe('allow')
  })
})

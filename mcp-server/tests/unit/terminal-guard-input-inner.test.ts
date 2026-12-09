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

const SHOP = memoryFs({ '.git': null, 'package.json': JSON.stringify({ name: 'shop', scripts: { db: 'psql app', build: 'tsc -p .' } }) })
const withDb = (command: string, dialect: ShellDialect = 'bash') => judgeCommand(command, { dialect, resolveAlias: NO_ALIASES, database: true })
const inShop = (command: string) => judgeCommand(command, { cwd: ROOT, resolveAlias: NO_ALIASES, database: true, ...SHOP })
const UNREAD = /reads its statements from a pipe, which the guard cannot read|cannot confirm the statement only reads/

describe('terminal guard — input given to a runner reaches the command it hands on', () => {
  it.each<[string, ShellDialect]>([
    ["ssh prod psql app <<'SQL'\nDELETE FROM sessions WHERE expired;\nSQL", 'bash'],
    ['ssh prod "psql app" < cleanup.sql', 'bash'],
    ['cat cleanup.sql | ssh prod psql app', 'bash'],
    ["ssh prod 'cd /srv && psql app' <<SQL\nDELETE FROM users;\nSQL", 'bash'],
    ["bash -c 'psql app' < wipe.sql", 'bash'],
    ["echo 'DELETE FROM users' | bash -c 'psql app'", 'bash'],
    ["sh -c 'mysql app' <<SQL\nDROP TABLE users;\nSQL", 'bash'],
    ["sudo bash -c 'psql app' < wipe.sql", 'bash'],
    ["su - postgres -c 'psql app' < wipe.sql", 'bash'],
    ["script -qc 'psql app' /dev/null < wipe.sql", 'bash'],
    ['wsl psql app < wipe.sql', 'bash'],
    ['wsl -e psql app <<SQL\nDELETE FROM users;\nSQL', 'bash'],
    ['ubuntu run psql app < wipe.sql', 'bash'],
    ["eval 'psql app' < wipe.sql", 'bash'],
    ["env -S 'psql app' < wipe.sql", 'bash'],
    ['cat wipe.sql | cmd /c psql app', 'bash'],
    ["Get-Content wipe.sql | pwsh -Command 'psql app'", 'powershell'],
    ['echo "SELECT 1" | ssh prod psql app', 'bash'],
  ])('refuses %s with database rules on', (command, dialect) => {
    const v = withDb(command, dialect)
    expect(v.verdict).toBe('deny')
    expect(v.verdict === 'deny' && v.reason).toMatch(UNREAD)
  })

  it.each([
    "ssh prod psql app <<'SQL'\nSELECT 1;\nSQL",
    "ssh prod psql app -c 'SELECT 1'",
    'ssh prod uptime < /dev/null',
    'ssh h < script.sh',
    'bash -c bash < x.sh',
    'bash < x.sh',
    'echo hi | ssh prod cat',
    'bash <<EOF\npsql -c "SELECT 1"\nEOF',
    'bash <<EOF\necho hi\nnpm test\nEOF',
    "ssh prod 'tail -f /var/log/app.log' | grep ERROR",
    "cat x.json | ssh prod 'jq .'",
    "tar cz . | ssh prod 'tar xz -C /srv/app'",
  ])('allows %s with database rules on', (command) => {
    expect(withDb(command).verdict).toBe('allow')
  })

  it('reads a package script fed a pipe as its commands fed that pipe', () => {
    expect(inShop('npm run db').verdict).toBe('allow')
    const v = inShop('cat wipe.sql | npm run db')
    expect(v.verdict === 'deny' && v.reason).toMatch(/the package\.json script 'db' that this command runs is refused/)
  })

  it('does not reuse a package script verdict judged without input for the same script fed input', () => {
    expect(inShop('npm run db; cat wipe.sql | npm run db').verdict).toBe('deny')
  })

  it('does not reuse a package script verdict judged with other here-document text', () => {
    expect(inShop('npm run db <<A\nSELECT 1;\nA').verdict).toBe('allow')
    expect(inShop('npm run db <<A\nSELECT 1;\nA\nnpm run db <<B\nDELETE FROM users;\nB').verdict).toBe('deny')
  })

  it('does not reuse a cmd reading judged without input for the same text fed input', () => {
    expect(withDb('cmd /c "call psql app"').verdict).toBe('allow')
    expect(withDb('cmd /c "call psql app"; cat wipe.sql | cmd /c "call psql app"').verdict).toBe('deny')
  })
})

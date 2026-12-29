import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { DialogOptions } from '../../src/lib/os-dialog.js'
import { universeSyncHandler, type UniverseSyncInternal, type UniverseSyncOutput } from '../../src/tools/universe-sync.js'

export const NOW = new Date('2026-12-14T12:00:00.000Z')
export const ORDERS = { id: 'orders-api', producer: 'api', surface: ['api/**'], consumers: ['web'] }
export const BILLING = { id: 'billing-api', producer: 'api', surface: ['billing/**'], consumers: ['erp'] }

export interface Lab {
  base: string
  remote: string
  mate: string
  universe: string
  project: string
  marks: string
  shown: string[]
}

export function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

export function put(dir: string, rel: string, text: string): void {
  mkdirSync(dirname(join(dir, rel)), { recursive: true })
  writeFileSync(join(dir, rel), text)
}

export function contracts(dir: string, list: unknown[]): void {
  put(dir, 'contracts.json', JSON.stringify({ contract_version: '1.0.0', contracts: list }))
}

export function commitAll(dir: string, message: string): string {
  git(dir, 'add', '-A')
  git(dir, 'commit', '-q', '--allow-empty', '-m', message)
  return git(dir, 'rev-parse', 'HEAD')
}

export function mateSends(lab: Lab, list: unknown[], message = 'contracts'): string {
  contracts(lab.mate, list)
  const sha = commitAll(lab.mate, message)
  git(lab.mate, 'push', '-q', 'origin', 'HEAD:main')
  return sha
}

export function makeLab(list: unknown[] = []): Lab {
  const base = mkdtempSync(join(tmpdir(), 'rsct-usync-'))
  const lab: Lab = { base, remote: join(base, 'remote.git'), mate: join(base, 'mate'), universe: join(base, 'universe'), project: join(base, 'project'), marks: join(base, 'marks'), shown: [] }
  for (const dir of [lab.remote, lab.mate, lab.project, lab.marks]) mkdirSync(dir)
  git(lab.remote, 'init', '-q', '--bare', '-b', 'main')
  git(lab.mate, 'init', '-q', '-b', 'main')
  git(lab.mate, 'remote', 'add', 'origin', lab.remote)
  put(lab.mate, '.universe.json', JSON.stringify({ name: 'acme', registered_apps: ['api', 'web'] }))
  put(lab.mate, 'applications/api/README.md', 'api\n')
  mateSends(lab, list, 'universe')
  git(base, 'clone', '-q', lab.remote, lab.universe)
  git(lab.project, 'init', '-q', '-b', 'main')
  projectConfig(lab)
  put(lab.project, '.gitignore', '.rsct/\nplan_*.md\n')
  commitAll(lab.project, 'project')
  return lab
}

export function projectConfig(lab: Lab, extra: Record<string, unknown> = {}): void {
  put(lab.project, '.rsct.json', JSON.stringify({ rsct_version: '1.0.0', app: { name: 'api', org: 'acme' }, topology: { mode: 'multi-repo' }, universe: { local: lab.universe }, ...extra }))
}

export function dropLab(lab: Lab): void {
  rmSync(lab.base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
}

let stamp = 0

export function approval(scope: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  stamp += 1
  return { timestamp: new Date(NOW.getTime() - stamp * 1000).toISOString(), action_scope: `${scope}:test`, reason: 'approval for the universe tests', ...extra }
}

export function answering(lab: Lab, response: 'yes' | 'no' = 'yes') {
  return async (options: DialogOptions) => {
    lab.shown.push(options.message)
    return { response, channel: 'linux-zenity' } as const
  }
}

export async function sync(lab: Lab, approve = false, internal: UniverseSyncInternal = {}): Promise<UniverseSyncOutput> {
  return universeSyncHandler(
    { project_root: lab.project, ...(approve && { dev_approval: approval('universe_sync') }) },
    { now: NOW, promptFn: answering(lab), ...internal },
  )
}

export function events(lab: Lab, name: string): Array<Record<string, unknown>> {
  const log = join(lab.project, '.rsct', 'audit.log')
  if (!existsSync(log)) return []
  return readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>).filter((e) => e.event === name)
}

export function marker(lab: Lab, name: string, then = 'exit 0'): string {
  const path = join(lab.base, `program-${name}`)
  writeFileSync(path, `#!/bin/sh\necho ran >> "${join(lab.marks, name).replace(/\\/g, '/')}"\n${then}\n`)
  chmodSync(path, 0o755)
  return path.replace(/\\/g, '/')
}

export function ran(lab: Lab): string[] {
  return readdirSync(lab.marks).sort()
}

import { execFileSync } from 'node:child_process'
import { cpSync, lstatSync, mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

export const FIXTURES = fileURLToPath(new URL('./fixtures', import.meta.url))
export const CHECKOUT = fileURLToPath(new URL('../..', import.meta.url)).replace(/[\\/]$/, '')

export const RUNTIME_STATE = [
  'phase-state.json',
  'phase-state.lock',
  'audit.log',
  'approvals-seen.json',
  'approvals-seen.json.tmp',
  '.gitignore',
  'reports',
  'auditor',
  'memory/sessions',
] as const

const SCRUBBED_ENV = new Set([
  'RSCT_PROJECT_ROOT',
  'CLAUDE_PROJECT_DIR',
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_COMMON_DIR',
])

const SHOWN_CHANGES = 20

export function scrubEnv(env: NodeJS.ProcessEnv): void {
  for (const key of Object.keys(env)) {
    if (SCRUBBED_ENV.has(key.toUpperCase())) delete env[key]
  }
}

export function ceilingFor(folder: string, prior: string | undefined): string {
  return prior ? `${folder}${delimiter}${prior}` : folder
}

export function enterFileFolder(env: NodeJS.ProcessEnv, platform: NodeJS.Platform, systemTemp: string): string {
  const run = env.RSCT_TEST_RUN
  const base = run ?? systemTemp
  const fileRoot = mkdtempSync(join(base, 't'))
  env.TMPDIR = fileRoot
  const nodeTemp = platform === 'win32' ? base : fileRoot
  for (const name of ['TEMP', 'TMP']) env[name] = nodeTemp
  if (run === undefined) env.GIT_CEILING_DIRECTORIES = ceilingFor(dirname(nodeTemp), env.GIT_CEILING_DIRECTORIES)
  return fileRoot
}

export function visibleRepository(folder: string, env: NodeJS.ProcessEnv = process.env): string | null {
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: folder, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    return null
  }
}

export function isRuntimeState(relativePath: string): boolean {
  const parts = relativePath.split(/[\\/]/)
  const at = parts.indexOf('.rsct')
  if (at < 0) return false
  const inside = parts.slice(at + 1).join('/')
  return RUNTIME_STATE.some((entry) => inside === entry || inside.startsWith(`${entry}/`))
}

export function copyWithoutRuntimeState(from: string, to: string): void {
  cpSync(from, to, { recursive: true, filter: (source) => !isRuntimeState(relative(from, source)) })
}

export function fixtureCopy(): string {
  const copy = join(mkdtempSync(join(tmpdir(), 'fx-')), 'fixtures')
  copyWithoutRuntimeState(FIXTURES, copy)
  return copy
}

export function guardedRoots(anchorRoot: string): string[] {
  const roots = [FIXTURES, join(CHECKOUT, '.rsct'), join(CHECKOUT, 'mcp-server', '.rsct'), join(anchorRoot, '.rsct'), join(anchorRoot, 'mcp-server', '.rsct')]
  return [...new Set(roots)]
}

export type Snapshot = Map<string, string>

export function snapshot(roots: readonly string[]): Snapshot {
  const seen: Snapshot = new Map()
  const walk = (path: string): void => {
    let stat
    try {
      stat = lstatSync(path)
    } catch {
      return
    }
    if (!stat.isDirectory()) {
      seen.set(path, `${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}:${stat.mode}`)
      return
    }
    seen.set(`${path}/`, `dir:${stat.mtimeMs}`)
    let names: string[] = []
    try {
      names = readdirSync(path)
    } catch {
      return
    }
    for (const name of names) walk(join(path, name))
  }
  for (const root of roots) walk(root)
  return seen
}

export function describeChanges(before: Snapshot, after: Snapshot, base: string = CHECKOUT): string[] {
  const shown = (path: string): string => (relative(base, path).replace(/\\/g, '/') || '.') + (path.endsWith('/') ? '/' : '')
  const changes: string[] = []
  for (const [path, value] of after) {
    const previous = before.get(path)
    if (previous === undefined) changes.push(`A ${shown(path)}`)
    else if (previous !== value) changes.push(`M ${shown(path)}`)
  }
  for (const path of before.keys()) {
    if (!after.has(path)) changes.push(`D ${shown(path)}`)
  }
  return changes.sort()
}

function listed(changes: readonly string[]): string[] {
  const lines = changes.slice(0, SHOWN_CHANGES).map((change) => `  ${change}`)
  if (changes.length > SHOWN_CHANGES) lines.push(`  … and ${changes.length - SHOWN_CHANGES} more`)
  return lines
}

const HOW_TO_FIX =
  'A test that writes framework state copies the fixtures with fixtureCopy() or works in a temporary folder, never in tests/fixtures or the repository.'

export function guardMessage(changes: readonly string[], scope: string): string {
  return [
    `${changes.length} path(s) in the repository changed while ${scope} ran:`,
    ...listed(changes),
    'Test files run in parallel, so the writer may be this file or another file that ran at the same time.',
    'Confirm by running one file alone: npx vitest run <file>.',
    HOW_TO_FIX,
  ].join('\n')
}

export function runGuardMessage(changes: readonly string[]): string {
  return [
    `${changes.length} path(s) in the repository changed during the test run:`,
    ...listed(changes),
    'A test file that also failed with these paths is the place to start. If none did, the write came from a file whose own check never ran (skipped, failed to import, or an afterAll of its own threw) or from a process that outlived its file.',
    HOW_TO_FIX,
  ].join('\n')
}

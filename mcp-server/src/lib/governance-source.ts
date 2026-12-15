import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { UNIVERSE_DEFAULT_REF } from './contract-facts.js'
import { runGitBuffer } from './git-launch.js'
import type { RsctConfig } from './project-root.js'
import { probeEnv } from './push-probe.js'
import { MAX_UNIVERSE_JSON_BYTES, getUniverse, type UniverseOptions, type UniverseResult } from './universe.js'
import { EMPTY_GOVERNANCE_INDEX, type GovernanceSourceName } from './universe-content.js'

type Where = 'default branch' | 'HEAD' | 'working tree'

interface Setting {
  source: GovernanceSourceName
  url: string | null
  root: string | null
  problem: string | null
  saysNotion: boolean
  fileLevel: boolean
}

interface Version {
  where: Where
  setting: Setting
}

export interface GovernanceGitResult {
  ok: boolean
  stdout: Buffer
  stderr: string
  exitCode: number
  missingGit: boolean
}

export type GovernanceGit = (cwd: string, args: readonly string[], input?: string) => GovernanceGitResult

export interface GovernanceSource {
  source: GovernanceSourceName
  notionUrl: string | null
  rootId: string | null
  anyNotion: boolean
  diverges: boolean
  unread: boolean
  shown: boolean
  lead: string | null
  notes: string[]
}

export interface GovernedUniverse extends UniverseResult {
  governance: GovernanceSource | null
  governanceHint: string | null
}

const MAX_URL = 2_000
const NOTION_HOSTS = new Set(['app.notion.com', 'notion.so', 'www.notion.so'])
const CANONICAL_BEGIN = '<!-- RSCT-CANONICAL-SOURCE-BEGIN'
const CANONICAL_END = '<!-- RSCT-CANONICAL-SOURCE-END'
const MAX_CLAUDE_MD_BYTES = 2_000_000
const GOVERNANCE_GIT_TIMEOUT_MS = 10_000
const GOVERNANCE_GIT_MAX_BUFFER = 8 * 1024 * 1024
const GOVERNANCE_GIT_OPTIONS = ['-c', 'core.askPass=', '-c', 'credential.helper=', '-c', 'credential.interactive=never']
const SAID_MAX = 200
const FILE = '.universe.json'
const REPOSITORY_ENV = new Set(['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_INDEX_FILE', 'GIT_NAMESPACE'])

const UNIVERSE_SETTING: Setting = { source: 'universe', url: null, root: null, problem: null, saysNotion: false, fileLevel: false }

export function governanceGitEnv(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...probeEnv(base), GIT_NO_LAZY_FETCH: '1', LC_ALL: 'C' }
  for (const name of Object.keys(env)) if (REPOSITORY_ENV.has(name.toUpperCase())) delete env[name]
  return env
}

export const defaultGovernanceGit: GovernanceGit = (cwd, args, input) => {
  try {
    const stdout = runGitBuffer([...GOVERNANCE_GIT_OPTIONS, ...args], {
      cwd,
      input: input ?? '',
      env: governanceGitEnv(process.env),
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: GOVERNANCE_GIT_TIMEOUT_MS,
      maxBuffer: GOVERNANCE_GIT_MAX_BUFFER,
      windowsHide: true,
    })
    return { ok: true, stdout, stderr: '', exitCode: 0, missingGit: false }
  } catch (error) {
    const e = error as { status?: number | null; stderr?: Buffer | string; code?: string }
    const stderr = e.stderr === undefined ? '' : String(e.stderr)
    return {
      ok: false,
      stdout: Buffer.alloc(0),
      stderr: e.code === 'ENOBUFS' ? 'its answer was larger than RSCT reads' : stderr.length > 0 ? stderr : e.code !== undefined ? `git was stopped (${e.code})` : '',
      exitCode: typeof e.status === 'number' ? e.status : -1,
      missingGit: e.code === 'ENOENT',
    }
  }
}

export function notionPage(value: unknown): { url: string; id: string } | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_URL) return null
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '' || url.port !== '') return null
  if (!NOTION_HOSTS.has(url.hostname) || url.searchParams.has('p')) return null
  const segment = url.pathname.split('/').filter((s) => s.length > 0).pop() ?? ''
  const id = /(?:^|-)([0-9a-f]{32})$/i.exec(segment)?.[1]
  if (id === undefined) return null
  return { url: `https://${url.hostname}${url.pathname}`, id: id.toLowerCase() }
}

function invalidSetting(problem: string, opts: { saysNotion?: boolean; fileLevel?: boolean } = {}): Setting {
  return { source: 'invalid', url: null, root: null, problem, saysNotion: opts.saysNotion ?? false, fileLevel: opts.fileLevel ?? false }
}

export function parseGovernanceSetting(text: string): Setting {
  if (text.length > MAX_UNIVERSE_JSON_BYTES) return invalidSetting('the file is larger than RSCT reads', { fileLevel: true })
  let parsed: unknown
  try {
    parsed = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    return invalidSetting('the file is not valid JSON', { fileLevel: true })
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return invalidSetting('the file is not a JSON object', { fileLevel: true })
  if (!Object.prototype.hasOwnProperty.call(parsed, 'governance')) return UNIVERSE_SETTING
  const governance = (parsed as Record<string, unknown>).governance
  if (!governance || typeof governance !== 'object' || Array.isArray(governance)) return invalidSetting('"governance" is not an object')
  const o = governance as Record<string, unknown>
  if (o.source === 'universe') return UNIVERSE_SETTING
  if (o.source !== 'notion') return invalidSetting('"governance.source" is neither "universe" nor "notion"')
  const page = notionPage(o.notion_url)
  if (page === null) {
    return invalidSetting(
      '"governance.notion_url" is not the link of a Notion page (https://app.notion.com/p/… or https://www.notion.so/…, the page\'s own link, not one opened in a side peek)',
      { saysNotion: true },
    )
  }
  return { source: 'notion', url: page.url, root: page.id, problem: null, saysNotion: true, fileLevel: false }
}

function readWorkingTree(universeRoot: string): Setting | null {
  const path = join(universeRoot, FILE)
  if (!existsSync(path)) return null
  try {
    if (statSync(path).size > MAX_UNIVERSE_JSON_BYTES) return invalidSetting('the file is larger than RSCT reads', { fileLevel: true })
    return parseGovernanceSetting(readFileSync(path, 'utf8'))
  } catch {
    return invalidSetting('the file could not be read', { fileLevel: true })
  }
}

interface BatchItem {
  oid: string
  type: string
  body: Buffer
}

function parseBatch(out: Buffer, count: number): Array<BatchItem | null> | null {
  const items: Array<BatchItem | null> = []
  let pos = 0
  for (let i = 0; i < count; i++) {
    const end = out.indexOf(0x0a, pos)
    if (end < 0) return null
    const header = out.subarray(pos, end).toString('utf8')
    pos = end + 1
    const link = /^(symlink|dangling|loop|notdir) (\d+)$/.exec(header)
    if (link !== null) {
      const size = Number(link[2])
      if (pos + size + 1 > out.length) return null
      items.push({ oid: '', type: link[1] as string, body: Buffer.alloc(0) })
      pos += size + 1
      continue
    }
    const found = /^([0-9a-f]{40,64}) ([a-z]+) (\d+)$/.exec(header)
    if (found === null) {
      if (/ (missing|ambiguous)$/.test(header)) {
        items.push(null)
        continue
      }
      return null
    }
    const size = Number(found[3])
    if (pos + size + 1 > out.length) return null
    items.push({ oid: found[1] as string, type: found[2] as string, body: out.subarray(pos, pos + size) })
    pos += size + 1
  }
  return items
}

function said(stderr: string): string {
  const lines = stderr.split('\n').map((part) => part.trim()).filter((part) => part.length > 0)
  const line = (lines.find((part) => /^(fatal|error):/i.test(part)) ?? lines[0] ?? 'no message')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/"/g, "'")
  return line.length > SAID_MAX ? `${line.slice(0, SAID_MAX)}…` : line
}

function insideGitTree(start: string): boolean {
  let dir = resolve(start)
  for (;;) {
    if (existsSync(join(dir, '.git'))) return true
    const up = dirname(dir)
    if (up === dir) return false
    dir = up
  }
}

function notARepository(result: GovernanceGitResult, universeRoot: string): boolean {
  const saysSo = result.missingGit || (result.exitCode === 128 && /not a git repository/i.test(result.stderr))
  return saysSo && !insideGitTree(universeRoot)
}

function versionLabel(where: Where): string {
  if (where === 'default branch') return "the default branch of the universe's remote, as last fetched"
  return where === 'HEAD' ? 'HEAD' : 'the working tree'
}

function describeSetting(setting: Setting): string {
  if (setting.source === 'notion') return `"notion" (root page ${setting.root})`
  return setting.source === 'universe' ? '"universe"' : 'an invalid setting'
}

function settingKey(setting: Setting): string {
  return `${setting.source}:${setting.root ?? ''}`
}

function baseKey(run: GovernanceGit, cwd: string, head: string, main: string): string | null {
  const base = run(cwd, ['merge-base', head, main])
  const oid = base.ok ? base.stdout.toString('utf8').trim() : ''
  if (!/^[0-9a-f]{40,64}$/.test(oid)) return null
  const read = run(cwd, ['cat-file', '--batch', '--follow-symlinks'], `${oid}:./${FILE}\n`)
  const item = read.ok ? parseBatch(read.stdout, 1)?.[0] : undefined
  if (item === null) return 'absent'
  if (item === undefined || item.type !== 'blob') return null
  const setting = parseGovernanceSetting(item.body.toString('utf8'))
  return setting.fileLevel ? null : settingKey(setting)
}

function brokenRef(run: GovernanceGit, cwd: string, ref: string): boolean {
  return run(cwd, ['rev-parse', '--verify', '-q', ref]).exitCode !== 1
}

export function readGovernanceSource(universeRoot: string, run: GovernanceGit = defaultGovernanceGit): GovernanceSource {
  const versions: Version[] = []
  const skipped: string[] = []
  const unread: string[] = []
  let head: string | null = null
  let main: string | null = null
  const batch = run(universeRoot, ['cat-file', '--batch', '--follow-symlinks'], `${UNIVERSE_DEFAULT_REF}\nHEAD\n${UNIVERSE_DEFAULT_REF}:./${FILE}\nHEAD:./${FILE}\n`)
  if (!batch.ok) {
    if (!notARepository(batch, universeRoot)) unread.push(`git could not read the universe (${said(batch.stderr)}), so RSCT read only its working tree.`)
  } else {
    const items = parseBatch(batch.stdout, 4)
    if (items === null) {
      unread.push('git answered in a form RSCT could not read, so RSCT read only the working tree of the universe.')
    } else {
      main = items[0]?.type === 'commit' ? items[0].oid : null
      head = items[1]?.type === 'commit' ? items[1].oid : null
      if (head === null && brokenRef(run, universeRoot, 'HEAD')) unread.push('HEAD points at a commit git cannot read, so RSCT cannot tell what it says there.')
      if (head === null && main === null && brokenRef(run, universeRoot, UNIVERSE_DEFAULT_REF)) {
        unread.push("The default branch of the universe's remote, as last fetched, points at a commit git cannot read, so RSCT cannot tell what it says there.")
      }
      for (const [where, rev, item] of [['default branch', main, items[2]], ['HEAD', head, items[3]]] as const) {
        if (rev === null) continue
        if (item !== null && item !== undefined) {
          const setting = item.type === 'blob' ? parseGovernanceSetting(item.body.toString('utf8')) : invalidSetting(`${FILE} is not a file`, { fileLevel: true })
          if (setting.fileLevel) {
            unread.push(`${FILE} could not be read as JSON from ${versionLabel(where)} (${setting.problem}; a Git LFS pointer or an encrypted file looks like this), so RSCT cannot tell what it says there.`)
          } else {
            versions.push({ where, setting })
          }
          continue
        }
        const listed = run(universeRoot, ['ls-tree', '-z', rev, '--', FILE])
        if (listed.ok && listed.stdout.length === 0) {
          if (versions.length === 0) skipped.push(`${FILE} is not committed in ${versionLabel(where)}.`)
        } else {
          unread.push(`${FILE} could not be read from ${versionLabel(where)}, so RSCT cannot tell what it says there.`)
        }
      }
    }
  }
  const working = readWorkingTree(universeRoot)
  if (working !== null && !working.fileLevel) versions.push({ where: 'working tree', setting: working })

  const effective = versions[0]
  const result: GovernanceSource = {
    source: 'universe',
    notionUrl: null,
    rootId: null,
    anyNotion: versions.some((v) => v.setting.saysNotion),
    diverges: new Set(versions.map((v) => settingKey(v.setting))).size > 1,
    unread: unread.length > 0,
    shown: false,
    lead: null,
    notes: [],
  }
  if (effective === undefined) {
    if (!result.unread) return result
    result.source = 'invalid'
    result.shown = true
    result.lead = `RSCT could not read the universe's ${FILE} in any version, so it cannot tell where governance lives.`
    result.notes.push(...unread)
    return result
  }
  const setting = effective.setting
  result.source = setting.source
  result.notionUrl = setting.url
  result.rootId = setting.root
  result.shown = setting.source !== 'universe' || result.diverges || result.unread
  if (!result.shown) return result

  if (setting.source === 'notion') {
    result.lead = `Governance lives in Notion (root page ${setting.root}); rsct_get_universe returns it and how to read it.`
    if (existsSync(join(universeRoot, 'docs', 'governance'))) result.notes.push("The universe's docs/governance/ is not read.")
  } else if (setting.source === 'invalid') {
    result.lead = `The governance setting in the universe's ${FILE} (${versionLabel(effective.where)}) is invalid: ${setting.problem}. RSCT reads no governance until it is fixed there.`
  }
  result.notes.push(...skipped.map((s) => `${s} RSCT reads ${versionLabel(effective.where)}.`), ...unread)

  if (result.diverges) {
    const seen = versions.map((v) => `${describeSetting(v.setting)} in ${versionLabel(v.where)}`).join('; ')
    result.notes.push(`The universe's ${FILE} does not say the same in every version: ${seen}. RSCT follows ${versionLabel(effective.where)}.`)
    const headVersion = versions.find((v) => v.where === 'HEAD')
    if (effective.where === 'default branch' && headVersion !== undefined && head !== null && main !== null && settingKey(headVersion.setting) !== settingKey(setting)) {
      const base = baseKey(run, universeRoot, head, main)
      if (base === settingKey(headVersion.setting)) {
        result.notes.push("This copy of the universe does not have the change made in the default branch of its remote, and RSCT already follows that branch.")
      } else if (base === settingKey(setting)) {
        const sent = run(universeRoot, ['for-each-ref', '--contains', head, '--format=%(refname)', 'refs/remotes'])
        if (sent.ok && sent.stdout.toString('utf8').trim().length === 0) {
          result.notes.push("HEAD has a change that was not sent to the universe's remote: it takes effect once it is merged into the default branch and rsct_universe_sync fetches it.")
        } else {
          result.notes.push('If the change in HEAD is already merged into the default branch of the remote, run rsct_universe_sync to fetch it; if not, it takes effect once it is merged.')
        }
      } else {
        result.notes.push('HEAD and the default branch of the remote both changed it, or their common version could not be read: once HEAD is merged into the default branch and rsct_universe_sync fetches it, the merged version decides.')
      }
    }
    const committed = headVersion ?? versions.find((v) => v.where === 'default branch')
    const workingVersion = versions.find((v) => v.where === 'working tree')
    if (
      committed !== undefined &&
      workingVersion !== undefined &&
      settingKey(committed.setting) !== settingKey(workingVersion.setting) &&
      settingKey(workingVersion.setting) !== settingKey(setting)
    ) {
      result.notes.push(
        effective.where === 'default branch'
          ? "The working tree has a change that is not committed: it takes effect once it is committed and merged into the default branch of the universe's remote."
          : 'The working tree has a change that is not committed: RSCT follows the committed version.',
      )
    }
  }
  return result
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

export function getGovernedUniverse(
  config: RsctConfig | null,
  projectRoot: string,
  opts: UniverseOptions & { git?: GovernanceGit } = {},
): GovernedUniverse {
  const universe = getUniverse(config, projectRoot, opts)
  const root = universe.block.local_path
  if (root === null || !isDirectory(root)) return { ...universe, governance: null, governanceHint: null }
  const governance = readGovernanceSource(root, opts.git)
  if (!governance.shown) return { ...universe, governance, governanceHint: null }
  const note = [governance.lead, ...governance.notes].filter((n): n is string => n !== null).join(' ')
  const index = governance.source === 'universe' ? universe.block.governance : EMPTY_GOVERNANCE_INDEX
  return {
    block: { ...universe.block, governance: { ...index, source: governance.source, notion_url: governance.notionUrl, note } },
    hint: universe.hint,
    governance,
    governanceHint: governance.source === 'invalid' || governance.diverges || governance.unread ? note : null,
  }
}

export function sectionZeroCitesGovernanceDir(projectRoot: string): boolean {
  try {
    const path = join(projectRoot, 'CLAUDE.md')
    if (statSync(path).size > MAX_CLAUDE_MD_BYTES) return false
    const text = readFileSync(path, 'utf8')
    const begin = text.indexOf(CANONICAL_BEGIN)
    if (begin < 0) return false
    const end = text.indexOf(CANONICAL_END, begin)
    return text.slice(begin, end < 0 ? text.length : end).includes('docs/governance/')
  } catch {
    return false
  }
}

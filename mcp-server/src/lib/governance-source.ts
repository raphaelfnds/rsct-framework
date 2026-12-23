import type { SpawnSyncReturns } from 'node:child_process'
import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { dirname, join, posix, resolve, win32 } from 'node:path'
import { UNIVERSE_DEFAULT_REF } from './contract-facts.js'
import { spawnGitSyncBuffer } from './git-launch.js'
import type { RsctConfig } from './project-root.js'
import { canonicalNotionId, notionAnchors } from './notion-store.js'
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

export type GovernanceGit = (cwd: string, args: readonly string[], input: string, ceiling: string | null) => GovernanceGitResult

export type GovernanceCopy = 'same' | 'behind' | 'differs' | 'unreadable' | 'absent'

export interface GovernanceSource {
  source: GovernanceSourceName
  notionUrl: string | null
  rootId: string | null
  anyNotion: boolean
  notionRoots: string[]
  notionWithoutRoot: boolean
  diverges: boolean
  unread: boolean
  shown: boolean
  lead: string | null
  notes: string[]
  found: boolean
  workingTree: Setting | null
  copy: GovernanceCopy
  fromDefaultBranch: boolean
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
const NOT_JSON = 'the file is not valid JSON'
const SCRUBBED_ENV = new Set([
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_IMPLICIT_WORK_TREE',
  'GIT_COMMON_DIR',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_INDEX_FILE',
  'GIT_NAMESPACE',
  'GIT_GRAFT_FILE',
  'GIT_SHALLOW_FILE',
  'GIT_REPLACE_REF_BASE',
  'GIT_NO_REPLACE_OBJECTS',
  'GIT_PREFIX',
  'GIT_CONFIG',
  'GIT_ASKPASS',
  'SSH_ASKPASS',
])
const HIDDEN_IN_MESSAGE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu

const UNIVERSE_SETTING: Setting = { source: 'universe', url: null, root: null, problem: null, saysNotion: false, fileLevel: false }

export function governanceGitEnv(base: NodeJS.ProcessEnv, ceiling: string | null, platform: NodeJS.Platform = process.platform): NodeJS.ProcessEnv {
  const windows = platform === 'win32'
  const userCeiling = windows ? Object.entries(base).find(([name]) => name.toUpperCase() === 'GIT_CEILING_DIRECTORIES')?.[1] : base.GIT_CEILING_DIRECTORIES
  const delimiter = (windows ? win32 : posix).delimiter
  const pinned: NodeJS.ProcessEnv = {
    GIT_TERMINAL_PROMPT: '0',
    GCM_INTERACTIVE: 'never',
    SSH_ASKPASS_REQUIRE: 'never',
    GIT_NO_LAZY_FETCH: '1',
    LC_ALL: 'C',
    ...(ceiling === null ? {} : { GIT_CEILING_DIRECTORIES: userCeiling ? `${ceiling}${delimiter}${userCeiling}` : ceiling }),
  }
  const env: NodeJS.ProcessEnv = { ...base }
  for (const name of Object.keys(env)) {
    const upper = name.toUpperCase()
    if (SCRUBBED_ENV.has(upper) || (upper !== name && upper in pinned)) delete env[name]
  }
  return { ...env, ...pinned }
}

export function runGovernanceGit(cwd: string, args: readonly string[], input: string, ceiling: string | null, maxBuffer = GOVERNANCE_GIT_MAX_BUFFER): GovernanceGitResult {
  const r = spawnGitSyncBuffer([...GOVERNANCE_GIT_OPTIONS, ...args], {
    cwd,
    input,
    env: governanceGitEnv(process.env, ceiling),
    stdio: ['pipe', 'pipe', 'pipe'],
    timeout: GOVERNANCE_GIT_TIMEOUT_MS,
    maxBuffer,
    windowsHide: true,
  })
  return governanceGitResult(r)
}

export function governanceGitResult(r: SpawnSyncReturns<Buffer>): GovernanceGitResult {
  const stderr = r.stderr === null || r.stderr === undefined ? '' : r.stderr.toString('utf8')
  const code = (r.error as NodeJS.ErrnoException | undefined)?.code
  if (r.error !== undefined && !((code === 'EPIPE' || code === 'EOF') && typeof r.status === 'number')) {
    return {
      ok: false,
      stdout: Buffer.alloc(0),
      stderr: code === 'ENOBUFS' ? 'its answer was larger than RSCT reads' : code === 'ENOENT' ? 'git was not found' : `git was stopped (${code ?? r.error.message})`,
      exitCode: typeof r.status === 'number' ? r.status : -1,
      missingGit: code === 'ENOENT',
    }
  }
  const exitCode = typeof r.status === 'number' ? r.status : -1
  return { ok: exitCode === 0, stdout: r.stdout, stderr, exitCode, missingGit: false }
}

export const defaultGovernanceGit: GovernanceGit = (cwd, args, input, ceiling) => runGovernanceGit(cwd, args, input, ceiling)

function hasGitEntry(dir: string): boolean {
  try {
    return lstatSync(join(dir, '.git'), { throwIfNoEntry: false }) !== undefined
  } catch {
    return true
  }
}

export function governanceCeiling(top: string | null): string | null {
  if (top === null) return null
  const up = dirname(top)
  return up === top ? null : up
}

export function nearestGitDir(start: string): string | null {
  let dir: string
  try {
    dir = realpathSync(start)
  } catch {
    dir = resolve(start)
  }
  for (;;) {
    if (hasGitEntry(dir)) return dir
    const up = dirname(dir)
    if (up === dir) return null
    dir = up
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

export function notionPageId(text: string): string | null {
  return canonicalNotionId(text) ?? notionPage(text.trim())?.id ?? null
}

export function projectUniverseLink(projectRoot: string): { remote: string; roots: string[]; broken: boolean } {
  try {
    const path = join(projectRoot, '.rsct.json')
    if (statSync(path).size > MAX_UNIVERSE_JSON_BYTES) return { remote: '', roots: [], broken: false }
    const universe = (JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, '')) as { universe?: unknown } | null)?.universe
    const remote = (universe as { remote?: unknown } | null | undefined)?.remote
    return { remote: typeof remote === 'string' ? remote.trim() : '', ...notionAnchors(universe) }
  } catch {
    return { remote: '', roots: [], broken: false }
  }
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
    return invalidSetting(NOT_JSON, { fileLevel: true })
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

export interface BatchItem {
  oid: string
  type: string
  body: Buffer
}

export function parseBatch(out: Buffer, count: number): Array<BatchItem | null> | null {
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
  const line = (lines.find((part) => /^(fatal|error):/i.test(part)) ?? lines[0] ?? 'no message').replace(HIDDEN_IN_MESSAGE, ' ').replace(/"/g, "'")
  const chars = Array.from(line)
  return chars.length > SAID_MAX ? `${chars.slice(0, SAID_MAX).join('')}…` : line
}

function notARepository(result: GovernanceGitResult): boolean {
  return result.missingGit || (result.exitCode === 128 && /not a git repository/i.test(result.stderr))
}

type BoundGit = (args: readonly string[], input?: string) => GovernanceGitResult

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

function baseKey(git: BoundGit, head: string, main: string): string | null {
  const base = git(['merge-base', head, main])
  const oid = base.ok ? base.stdout.toString('utf8').trim() : ''
  if (!/^[0-9a-f]{40,64}$/.test(oid)) return null
  const read = git(['cat-file', '--batch', '--follow-symlinks'], `${oid}:./${FILE}\n`)
  const item = read.ok ? parseBatch(read.stdout, 1)?.[0] : undefined
  if (item === null) return 'absent'
  if (item === undefined || item.type !== 'blob') return null
  const setting = parseGovernanceSetting(item.body.toString('utf8'))
  return setting.fileLevel ? null : settingKey(setting)
}

function refProblems(stderr: string, ref: string): string[] {
  return stderr.split('\n').filter((line) => /^(warning|error|fatal):/i.test(line.trim()) && line.includes(ref))
}

function headWithoutCommit(git: BoundGit): string | null {
  if (git(['rev-parse', '--verify', '-q', 'HEAD']).exitCode !== 1) return 'HEAD points at a commit git cannot read, so RSCT cannot tell what it says there.'
  const refs = git(['for-each-ref', '--format=%(objecttype)'])
  const reported = refProblems(refs.stderr, 'refs/')
  if (refs.ok && reported.length === 0) return null
  return `git reports a ref of the universe it cannot read (${said(reported.length > 0 ? reported.join('\n') : refs.stderr)}), so RSCT cannot tell what HEAD or the default branch of its remote say there.`
}

function readItem(item: BatchItem, label: string): Setting | string {
  if (item.type === 'blob') {
    const setting = parseGovernanceSetting(item.body.toString('utf8'))
    if (!setting.fileLevel) return setting
    const hint = setting.problem === NOT_JSON ? '; a Git LFS pointer or an encrypted file looks like this' : ''
    return `${FILE} could not be read as JSON from ${label} (${setting.problem}${hint}), so RSCT cannot tell what it says there.`
  }
  const why =
    item.type === 'symlink'
      ? 'it is a link that leads outside the repository'
      : item.type === 'loop'
        ? 'it is a link that loops'
        : item.type === 'dangling'
          ? 'it is a link to a path that does not exist there'
          : item.type === 'notdir'
            ? 'a folder on its path is not a folder there'
            : 'it is not a file'
  return `${FILE} could not be read from ${label} (${why}), so RSCT cannot tell what it says there.`
}

export function readGovernanceSource(universeRoot: string, run: GovernanceGit = defaultGovernanceGit): GovernanceSource {
  const versions: Version[] = []
  const skipped: string[] = []
  const unread: string[] = []
  let head: string | null = null
  let main: string | null = null
  const top = nearestGitDir(universeRoot)
  const ceiling = governanceCeiling(top)
  const git: BoundGit = (args, input = '') => run(universeRoot, args, input, ceiling)
  const batch = git(['cat-file', '--batch', '--follow-symlinks'], `${UNIVERSE_DEFAULT_REF}^{commit}\nHEAD\n${UNIVERSE_DEFAULT_REF}:./${FILE}\nHEAD:./${FILE}\n`)
  if (!batch.ok) {
    if (top !== null || !notARepository(batch)) unread.push(`git could not read the universe (${said(batch.stderr)}), so RSCT read only its working tree.`)
  } else {
    const items = parseBatch(batch.stdout, 4)
    if (items === null) {
      unread.push('git answered in a form RSCT could not read, so RSCT read only the working tree of the universe.')
    } else {
      main = items[0]?.type === 'commit' ? items[0].oid : null
      head = items[1]?.type === 'commit' ? items[1].oid : null
      const headProblem = head === null ? headWithoutCommit(git) : null
      if (headProblem !== null) unread.push(headProblem)
      const defaultRef = main === null ? git(['rev-parse', '--verify', '-q', UNIVERSE_DEFAULT_REF]) : null
      if (defaultRef !== null && (defaultRef.exitCode !== 1 || refProblems(defaultRef.stderr, UNIVERSE_DEFAULT_REF).length > 0)) {
        unread.push("The default branch of the universe's remote, as last fetched, points at something git cannot read as a commit, so RSCT cannot tell what it says there.")
      }
      for (const [where, rev, item] of [['default branch', main, items[2]], ['HEAD', head, items[3]]] as const) {
        if (rev === null) continue
        if (item !== null && item !== undefined) {
          const read = readItem(item, versionLabel(where))
          if (typeof read === 'string') unread.push(read)
          else versions.push({ where, setting: read })
          continue
        }
        const listed = git(['ls-tree', '-z', rev, '--', FILE])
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
    notionRoots: [...new Set(versions.map((v) => v.setting.root).filter((r): r is string => r !== null))],
    notionWithoutRoot: versions.some((v) => v.setting.saysNotion && v.setting.root === null),
    diverges: new Set(versions.map((v) => settingKey(v.setting))).size > 1,
    unread: unread.length > 0,
    shown: false,
    lead: null,
    notes: [],
    found: versions.length > 0 || unread.length > 0 || working !== null,
    workingTree: working,
    copy: working === null ? 'absent' : working.fileLevel ? 'unreadable' : effective !== undefined && settingKey(working) === settingKey(effective.setting) ? 'same' : 'differs',
    fromDefaultBranch: effective?.where === 'default branch',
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
      const base = baseKey(git, head, main)
      if (base === settingKey(headVersion.setting)) {
        if (result.copy === 'differs' && working !== null && settingKey(working) === base) result.copy = 'behind'
        result.notes.push("This copy of the universe does not have the change made in the default branch of its remote, and RSCT already follows that branch.")
      } else if (base === settingKey(setting)) {
        const sent = git(['for-each-ref', '--contains', head, '--format=%(refname)', 'refs/remotes'])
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

export function choiceOnlyInThisCopy(universeRoot: string, source: GovernanceSource, run: GovernanceGit = defaultGovernanceGit): boolean {
  if (source.copy !== 'differs' || !source.fromDefaultBranch || source.unread) return false
  if (lstatSync(join(universeRoot, FILE), { throwIfNoEntry: false })?.isSymbolicLink() !== false) return false
  const ceiling = governanceCeiling(nearestGitDir(universeRoot))
  const changed = run(universeRoot, ['rev-list', '--full-history', '--remotes', '--not', UNIVERSE_DEFAULT_REF, '--', FILE], '', ceiling)
  if (!changed.ok || /^(warning|error|fatal):/im.test(changed.stderr)) return false
  const commits = changed.stdout.toString('utf8').split(/\s+/).filter((oid) => oid.length > 0)
  if (commits.length === 0) return true
  const read = run(universeRoot, ['cat-file', '--batch', '--follow-symlinks'], commits.map((oid) => `${oid}:./${FILE}\n`).join(''), ceiling)
  const items = read.ok ? parseBatch(read.stdout, commits.length) : null
  const followed = `${source.source}:${source.rootId ?? ''}`
  return items !== null && items.every((item) => item?.type === 'blob' && settingKey(parseGovernanceSetting(item.body.toString('utf8'))) === followed)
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

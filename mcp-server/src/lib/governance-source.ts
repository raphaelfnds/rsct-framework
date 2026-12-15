import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { UNIVERSE_DEFAULT_REF, blobAt, commitOf, isAncestor } from './contract-facts.js'
import { defaultGitExecutor, type GitExecutor } from './git.js'
import type { RsctConfig } from './project-root.js'
import { MAX_UNIVERSE_JSON_BYTES, getUniverse, type UniverseOptions, type UniverseResult } from './universe.js'
import { EMPTY_GOVERNANCE_INDEX, type GovernanceSourceName } from './universe-content.js'

type Where = 'default branch' | 'HEAD' | 'working tree'

interface Setting {
  source: GovernanceSourceName
  url: string | null
  root: string | null
  problem: string | null
  saysNotion: boolean
}

interface Version {
  where: Where
  setting: Setting
}

export interface GovernanceSource {
  source: GovernanceSourceName
  notionUrl: string | null
  rootId: string | null
  anyNotion: boolean
  diverges: boolean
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

const UNIVERSE_SETTING: Setting = { source: 'universe', url: null, root: null, problem: null, saysNotion: false }

export function notionPage(value: unknown): { url: string; id: string } | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_URL) return null
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '' || url.port !== '') return null
  if (!NOTION_HOSTS.has(url.hostname)) return null
  const segment = url.pathname.split('/').filter((s) => s.length > 0).pop() ?? ''
  const id = /(?:^|-)([0-9a-f]{32})$/i.exec(segment)?.[1]
  if (id === undefined) return null
  return { url: `https://${url.hostname}${url.pathname}`, id: id.toLowerCase() }
}

function invalidSetting(problem: string, saysNotion = false): Setting {
  return { source: 'invalid', url: null, root: null, problem, saysNotion }
}

export function parseGovernanceSetting(text: string): Setting {
  if (text.length > MAX_UNIVERSE_JSON_BYTES) return invalidSetting('the file is larger than RSCT reads')
  let parsed: unknown
  try {
    parsed = JSON.parse(text.replace(/^﻿/, ''))
  } catch {
    return invalidSetting('the file is not valid JSON')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return invalidSetting('the file is not a JSON object')
  if (!Object.prototype.hasOwnProperty.call(parsed, 'governance')) return UNIVERSE_SETTING
  const governance = (parsed as Record<string, unknown>).governance
  if (!governance || typeof governance !== 'object' || Array.isArray(governance)) return invalidSetting('"governance" is not an object')
  const o = governance as Record<string, unknown>
  if (o.source === 'universe') return UNIVERSE_SETTING
  if (o.source !== 'notion') return invalidSetting('"governance.source" is neither "universe" nor "notion"')
  const page = notionPage(o.notion_url)
  if (page === null) {
    return invalidSetting('"governance.notion_url" is not a link to a Notion page (https://app.notion.com/p/… or https://www.notion.so/…)', true)
  }
  return { source: 'notion', url: page.url, root: page.id, problem: null, saysNotion: true }
}

function readWorkingTree(universeRoot: string): Setting {
  try {
    const path = join(universeRoot, '.universe.json')
    if (statSync(path).size > MAX_UNIVERSE_JSON_BYTES) return invalidSetting('the file is larger than RSCT reads')
    return parseGovernanceSetting(readFileSync(path, 'utf8'))
  } catch {
    return invalidSetting('the file could not be read')
  }
}

function versionLabel(where: Where): string {
  if (where === 'default branch') return "the default branch of the universe's remote, as last fetched"
  return where === 'HEAD' ? 'HEAD' : 'the working tree'
}

function describeSetting(setting: Setting): string {
  if (setting.source === 'notion') return `"notion" (${setting.url})`
  return setting.source === 'universe' ? '"universe"' : 'an invalid setting'
}

function settingKey(setting: Setting): string {
  return `${setting.source}:${setting.root ?? ''}`
}

export function readGovernanceSource(universeRoot: string, executor: GitExecutor = defaultGitExecutor): GovernanceSource {
  const versions: Version[] = []
  const skipped: string[] = []
  let gitTop = universeRoot
  let head: string | null = null
  let main: string | null = null
  const locate = executor(universeRoot, ['rev-parse', '--show-toplevel', '--show-prefix'])
  if (locate.ok) {
    const [top, prefix = ''] = locate.stdout.split(/\r?\n/)
    gitTop = top && top.length > 0 ? top : universeRoot
    const file = `${prefix}.universe.json`
    main = commitOf(executor, universeRoot, UNIVERSE_DEFAULT_REF)
    head = commitOf(executor, universeRoot, 'HEAD')
    for (const [where, rev] of [['default branch', main], ['HEAD', head]] as const) {
      if (rev === null) continue
      const blob = blobAt(executor, gitTop, rev, file)
      if (blob.state === 'present') versions.push({ where, setting: parseGovernanceSetting(blob.text) })
      else if (versions.length === 0) skipped.push(`.universe.json ${blob.state === 'missing' ? 'is not committed in' : 'could not be read from'} ${versionLabel(where)}.`)
    }
  }
  versions.push({ where: 'working tree', setting: readWorkingTree(universeRoot) })

  const effective = versions[0] as Version
  const setting = effective.setting
  const diverges = new Set(versions.map((v) => settingKey(v.setting))).size > 1
  const result: GovernanceSource = {
    source: setting.source,
    notionUrl: setting.url,
    rootId: setting.root,
    anyNotion: versions.some((v) => v.setting.saysNotion),
    diverges,
    shown: setting.source !== 'universe' || diverges,
    lead: null,
    notes: [],
  }
  if (!result.shown) return result

  if (setting.source === 'notion') {
    result.lead = `Governance lives in Notion: ${setting.url}; rsct_get_universe returns its root page and how to read it.`
    if (existsSync(join(universeRoot, 'docs', 'governance'))) result.notes.push("The universe's docs/governance/ is not read.")
  } else if (setting.source === 'invalid') {
    result.lead = `The governance setting in the universe's .universe.json (${versionLabel(effective.where)}) is invalid: ${setting.problem}. RSCT reads no governance until it is fixed there.`
  }
  result.notes.push(...skipped.map((s) => `${s} RSCT reads ${versionLabel(effective.where)}.`))

  if (diverges) {
    const seen = versions.map((v) => `${describeSetting(v.setting)} in ${versionLabel(v.where)}`).join('; ')
    result.notes.push(`The universe's .universe.json does not say the same in every version: ${seen}. RSCT follows ${versionLabel(effective.where)}.`)
    const headVersion = versions.find((v) => v.where === 'HEAD')
    if (effective.where === 'default branch' && headVersion !== undefined && head !== null && main !== null && settingKey(headVersion.setting) !== settingKey(setting)) {
      if (isAncestor(executor, gitTop, head, main) === 'yes') {
        result.notes.push('This copy of the universe is behind the default branch of its remote, and RSCT already follows the newer version.')
      } else {
        const sent = executor(gitTop, ['for-each-ref', '--contains', head, '--format=%(refname)', 'refs/remotes'])
        if (sent.ok && sent.stdout.trim().length === 0) {
          result.notes.push("HEAD has a change that was not sent to the universe's remote: it takes effect once it is merged into the default branch and rsct_universe_sync fetches it.")
        } else {
          result.notes.push('If the change in HEAD is already merged into the default branch of the remote, run rsct_universe_sync to fetch it; if not, it takes effect once it is merged.')
        }
      }
    }
    const committed = headVersion ?? versions.find((v) => v.where === 'default branch')
    const working = versions[versions.length - 1] as Version
    if (committed !== undefined && settingKey(committed.setting) !== settingKey(working.setting)) {
      result.notes.push(
        effective.where === 'default branch'
          ? "The working tree has a change that is not committed: it takes effect once it is committed and merged into the default branch of the universe's remote."
          : 'The working tree has a change that is not committed: RSCT follows the committed version.',
      )
    }
  }
  return result
}

export function getGovernedUniverse(
  config: RsctConfig | null,
  projectRoot: string,
  opts: UniverseOptions & { executor?: GitExecutor } = {},
): GovernedUniverse {
  const universe = getUniverse(config, projectRoot, opts)
  if (!universe.block.available || universe.block.local_path === null) return { ...universe, governance: null, governanceHint: null }
  const governance = readGovernanceSource(universe.block.local_path, opts.executor)
  if (!governance.shown) return { ...universe, governance, governanceHint: null }
  const note = [governance.lead, ...governance.notes].filter((n): n is string => n !== null).join(' ')
  const index = governance.source === 'universe' ? universe.block.governance : EMPTY_GOVERNANCE_INDEX
  return {
    block: { ...universe.block, governance: { ...index, source: governance.source, notion_url: governance.notionUrl, note } },
    hint: universe.hint,
    governance,
    governanceHint: governance.source === 'invalid' || governance.diverges ? note : null,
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

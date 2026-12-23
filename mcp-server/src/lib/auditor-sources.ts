import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { PlanPart } from './auditor-hash.js'
import { readHeadFile, readRangeDiff, readWorkingDiff, type SweepRepo } from './comment-sweep/git-reads.js'
import { UNIVERSE_DEFAULT_REF } from './contract-facts.js'
import { defaultGovernanceGit, getGovernedUniverse, governanceCeiling, nearestGitDir, parseBatch, type GovernanceGit } from './governance-source.js'
import { ALWAYS_WHOLE } from './memory-search.js'
import { readNotionGovernance, type NotionReadDeps } from './notion-read.js'
import type { RsctConfig } from './project-root.js'

export type SourceKind = 'body' | 'governance' | 'contracts' | 'plan'

export interface RuleSource {
  name: string
  kind: SourceKind
  text: string
  sha256: string
  commit: string | null
  last_edited: string | null
}

export interface SourcesRead {
  rules: RuleSource[]
  uncommitted: string
  missing: string | null
  notes: string[]
}

export interface SourceDeps {
  config: RsctConfig | null
  governanceGit?: GovernanceGit
  notion?: NotionReadDeps
  universeHome?: string
}

const GOVERNANCE_DOC = /^docs\/governance\/([^/]+)\.md$/i

export function sha256Of(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

export function lf(text: string): string {
  return (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text).replace(/\r\n?/g, '\n')
}

function rule(name: string, kind: SourceKind, raw: string, commit: string | null, lastEdited: string | null = null): RuleSource {
  const text = lf(raw)
  return { name, kind, text, sha256: sha256Of(text), commit, last_edited: lastEdited }
}

type UniverseRead = { ok: true; label: string; commit: string; docs: Array<{ name: string; text: string }>; contracts: string | null } | { ok: false; reason: string }

export function readUniverseAtRef(universeRoot: string, run: GovernanceGit = defaultGovernanceGit): UniverseRead {
  const ceiling = governanceCeiling(nearestGitDir(universeRoot))
  const git = (args: readonly string[], input = '') => run(universeRoot, args, input, ceiling)
  const oid = (rev: string): string | null => {
    const r = git(['rev-parse', '-q', '--verify', `${rev}^{commit}`])
    const out = r.ok ? r.stdout.toString('utf8').trim() : ''
    return /^[0-9a-f]{40,64}$/.test(out) ? out : null
  }
  const fetched = oid(UNIVERSE_DEFAULT_REF)
  const commit = fetched ?? oid('HEAD')
  if (commit === null) return { ok: false, reason: 'git could not read a commit of the universe' }
  const label = fetched !== null ? "the universe's default branch, as last fetched" : "the universe's HEAD (its default branch was never fetched)"
  const listed = git(['ls-tree', '-z', commit, '--', 'docs/governance/'])
  if (!listed.ok) return { ok: false, reason: 'git could not list docs/governance/ in the universe' }
  const docs: Array<{ name: string; oid: string }> = []
  for (const record of listed.stdout.toString('utf8').split('\0')) {
    const tab = record.indexOf('\t')
    if (tab < 0) continue
    const [, type, blob] = record.slice(0, tab).split(' ')
    const path = record.slice(tab + 1)
    const doc = GOVERNANCE_DOC.exec(path)
    if (type !== 'blob' || blob === undefined || doc === null || /^readme$/i.test(doc[1]!)) continue
    docs.push({ name: path, oid: blob })
  }
  const asked = [...docs.map((d) => d.oid), `${commit}:./contracts.json`]
  const batch = git(['cat-file', '--batch'], `${asked.join('\n')}\n`)
  const items = batch.ok ? parseBatch(batch.stdout, asked.length) : null
  if (items === null) return { ok: false, reason: 'git could not read the governance files of the universe' }
  const read: Array<{ name: string; text: string }> = []
  for (const [i, d] of docs.entries()) {
    const item = items[i]
    if (item === null || item === undefined || item.type !== 'blob') return { ok: false, reason: `git could not read ${d.name} in the universe` }
    read.push({ name: d.name, text: item.body.toString('utf8') })
  }
  const contracts = items[docs.length]
  return { ok: true, label, commit, docs: read, contracts: contracts !== null && contracts !== undefined && contracts.type === 'blob' ? contracts.body.toString('utf8') : null }
}

function notionText(sections: ReadonlyArray<{ level: number; heading: string; body: string }>): string {
  return sections.map((s) => `${'#'.repeat(Math.min(6, Math.max(1, s.level)))} ${s.heading}\n\n${s.body}`).join('\n\n')
}

async function readGovernance(projectRoot: string, deps: SourceDeps, rules: RuleSource[], notes: string[]): Promise<string | null> {
  const universe = getGovernedUniverse(deps.config, projectRoot, {
    ...(deps.governanceGit !== undefined && { git: deps.governanceGit }),
    ...(deps.universeHome !== undefined && { home: deps.universeHome }),
  })
  const root = universe.block.local_path
  if (root === null) return null
  if (universe.governance === null || !universe.block.available) return `the universe this project links to could not be read (${universe.block.note ?? 'not found'})`
  const governance = universe.governance
  if (governance.source === 'invalid') return `the governance setting of the universe is invalid: ${governance.lead ?? 'see rsct_get_universe'}`
  const atRef = readUniverseAtRef(root, deps.governanceGit)
  if (!atRef.ok) return atRef.reason
  notes.push(`Governance files and contracts were read from ${atRef.label}.`)
  if (atRef.contracts !== null) rules.push(rule('contracts.json', 'contracts', atRef.contracts, atRef.commit))
  if (governance.source !== 'notion') {
    for (const doc of atRef.docs) rules.push(rule(doc.name, 'governance', doc.text, atRef.commit))
    return null
  }
  if (governance.rootId === null) return 'the universe says governance lives in Notion but names no root page'
  const read = await readNotionGovernance({ rootId: governance.rootId, scope: 'governance', wholeText: true }, deps.notion ?? {})
  if (read.view.key !== 'saved') return 'governance lives in Notion and no Notion key is saved on this machine'
  if (read.view.read !== 'complete' || !read.view.text_complete) return 'governance lives in Notion and RSCT could not read all of it'
  for (const doc of read.view.documents ?? []) {
    const text = notionText(doc.sections)
    rules.push({ name: `notion:${doc.title} (${doc.id})`, kind: 'governance', text, sha256: doc.version.sha256 ?? sha256Of(text), commit: null, last_edited: doc.version.last_edited_time })
  }
  return null
}

export interface RuleRange {
  base: string | null
  tip: string
}

export async function readRuleSources(projectRoot: string, repo: SweepRepo, plan: { plan: PlanPart | null; spec: PlanPart | null }, deps: SourceDeps, range: RuleRange | null = null): Promise<SourcesRead> {
  const rules: RuleSource[] = []
  const notes: string[] = []
  const done = (missing: string | null, uncommitted = ''): SourcesRead => ({ rules, uncommitted, missing, notes })
  const at: SweepRepo = range === null ? repo : { ...repo, headCommit: range.tip }
  const where = range === null ? 'HEAD' : 'the commit being integrated'
  const bodyPaths: string[] = []
  for (const rel of ALWAYS_WHOLE) {
    const path = `${repo.prefix}${rel}`
    const head = readHeadFile(at, path)
    if (head.state === 'failed') return done(`git could not read ${rel} at ${where}`)
    if (head.state === 'present') rules.push(rule(rel, 'body', head.text, at.headCommit))
    if (range !== null || head.state === 'present' || existsSync(join(repo.toplevel, path))) bodyPaths.push(path)
  }
  const working = range === null ? readWorkingDiff(repo, bodyPaths) : null
  const changes = range === null ? (working === null || working.failed.length > 0 ? null : working) : readRangeDiff(repo, range.base, range.tip, bodyPaths)
  if (changes === null) return done(`git could not compare the rule files with ${range === null ? 'HEAD' : 'where the work left the default branch'}`)
  for (const part of [plan.plan, plan.spec]) if (part !== null) rules.push(rule(part.name, 'plan', part.text, null))
  const missing = await readGovernance(projectRoot, deps, rules, notes)
  return done(missing, lf(changes.diff))
}

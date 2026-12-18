import { readdirSync } from 'node:fs'
import { contractUniverses } from './contract-facts.js'
import { defaultGitExecutor, type GitExecutor } from './git.js'
import { analyzeInput, classifyTool, knownGovernance, rootParentHits, type Analysis, type Target, type ToolKind } from './governance-guard.js'
import { defaultGovernanceGit, readGovernanceSource, type GovernanceGit } from './governance-source.js'
import { resolveProjectRootFromArgs } from './hook-project-root.js'
import { NotionClient, type NotionTransport } from './notion-api.js'
import { notionHome, notionKeyDir, readNotionKey, readStoredIds } from './notion-store.js'
import { resolveProjectRoot } from './project-root.js'

export interface GovernanceGuardDecision {
  exitCode: 0 | 2
  message: string | null
}

export interface GovernanceGuardDeps {
  home?: string
  executor?: GitExecutor
  governanceGit?: GovernanceGit
  transport?: NotionTransport
  nodeVersion?: string
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}

const PREFIX = '[rsct] Notion write blocked'
const LOOKUP_LIMIT = 12
const LOOKUP_BUDGET = 2 * LOOKUP_LIMIT
const LOOKUP_DEADLINE_MS = 5_000
const LOOKUP_CONCURRENCY = 6
const GATHER_DEADLINE_MS = 10_000
const NO_OTHER_ROUTE =
  'The developer makes this change in Notion themselves; do not reach it another way (the browser, Claude in Chrome, computer use, the Notion API, a terminal command or an artifact).'

const PASS: GovernanceGuardDecision = { exitCode: 0, message: null }

interface Protection {
  projectRoots: string[]
  roots: Set<string>
  listed: Map<string, string>
  rootParents: Map<string, string>
  cantTell: string[]
  lookupBlocked: string[]
  keys: Map<string, string>
}

function refuse(reason: string, tail = NO_OTHER_ROUTE): GovernanceGuardDecision {
  return { exitCode: 2, message: tail.length > 0 ? `${PREFIX}: ${reason}. ${tail}` : `${PREFIX}: ${reason}.` }
}

function machineRoots(home: string): { roots: string[]; movedAside: ReadonlySet<string>; problem: string | null } {
  let names: string[]
  try {
    names = readdirSync(notionKeyDir(home))
  } catch (err) {
    const code = (err as { code?: unknown } | null)?.code
    if (code === 'ENOENT' || code === 'ENOTDIR') return { roots: [], movedAside: new Set(), problem: null }
    return { roots: [], movedAside: new Set(), problem: `RSCT could not list the folder where Notion keys are kept (${typeof code === 'string' ? code : 'unknown error'})` }
  }
  const roots = new Set<string>()
  const movedAside = new Set<string>()
  for (const name of names) {
    const m = /^([0-9a-f]{32})(?:$|\.ids\.json$|(\.ids\.json\.corrupt-))/.exec(name)
    if (m === null) continue
    roots.add(m[1] as string)
    if (m[2] !== undefined) movedAside.add(m[1] as string)
  }
  return { roots: [...roots], movedAside, problem: null }
}

function gather(projectDir: string, home: string, deps: GovernanceGuardDeps): Protection {
  const resolution = resolveProjectRoot(projectDir)
  const found = contractUniverses({ projectRoot: resolution.root, config: resolution.config, executor: deps.executor ?? defaultGitExecutor, ...(deps.home !== undefined ? { home: deps.home } : {}) })
  const universeRoots = new Set<string>()
  let unread = false
  let withoutRoot = false
  for (const path of found.roots) {
    const source = readGovernanceSource(path, deps.governanceGit ?? defaultGovernanceGit)
    for (const r of source.notionRoots) universeRoots.add(r)
    unread ||= source.unread
    withoutRoot ||= source.notionWithoutRoot
  }
  const projectRoots = [...new Set([...universeRoots, ...found.notionRoots])]
  const protection: Protection = { projectRoots, roots: new Set(projectRoots), listed: new Map(), rootParents: new Map(), cantTell: [], lookupBlocked: [], keys: new Map() }
  if (withoutRoot) protection.cantTell.push("a version of the universe's .universe.json says the governance lives in Notion, but its link is not one RSCT can read")
  if (found.notionRootsBroken) protection.cantTell.push('"universe.notion_roots" in a version of .rsct.json is not a list of Notion ids RSCT can read')
  if (unread && projectRoots.length > 0) protection.cantTell.push('git could not read every version of the universe (rsct_status says why)')

  const machine = machineRoots(home)
  if (machine.problem !== null) protection.cantTell.push(machine.problem)
  for (const root of machine.roots) protection.roots.add(root)

  for (const root of protection.roots) {
    const full = projectRoots.includes(root)
    const ids = readStoredIds(root, home, false)
    if (ids.kind === 'ok') {
      for (const id of Object.keys(ids.record.ids)) protection.listed.set(id, root)
      for (const id of ids.record.root_parents) protection.rootParents.set(id, root)
    } else if (ids.kind === 'corrupt' || (!full && machine.movedAside.has(root))) {
      const why = `the saved list of governance ids for root ${root} could not be read; the developer runs \`rsct-mcp notion-key --refresh\` in their own terminal`
      if (full) protection.lookupBlocked.push(why)
      else protection.cantTell.push(why)
    } else if (full) {
      protection.lookupBlocked.push(`no walk of governance root ${root} is saved on this machine; the developer runs \`rsct-mcp notion-key\` in their own terminal (RSCT must be installed there)`)
    }
    if (!full) continue
    const key = readNotionKey(root, home)
    if (key.kind === 'key') protection.keys.set(root, key.key)
    else protection.lookupBlocked.push(`no Notion key for governance root ${root} is saved on this machine; the developer runs \`rsct-mcp notion-key\` in their own terminal (RSCT must be installed there)`)
  }
  return protection
}

type Verdict = 'governance' | 'not' | 'cant'

async function lookup(client: NotionClient, target: Target): Promise<Verdict> {
  const block = await client.get(`/blocks/${target.id}`)
  if (block.ok) return 'governance'
  if (block.failure === 'not_found') {
    const ds = await client.get(`/data_sources/${target.id}`)
    if (ds.ok) return 'governance'
    return ds.failure === 'not_found' || (ds.failure === 'invalid' && ds.code === 'validation_error') ? 'not' : 'cant'
  }
  if (block.failure === 'invalid') {
    const db = await client.get(`/databases/${target.id}`)
    return db.ok ? 'governance' : 'cant'
  }
  return 'cant'
}

async function lookupAll(targets: Target[], protection: Protection, env: NodeJS.ProcessEnv, deps: GovernanceGuardDeps): Promise<{ governance: string | null; cant: boolean }> {
  for (const [, key] of protection.keys) {
    const client = new NotionClient({
      key,
      budget: LOOKUP_BUDGET,
      deadlineMs: LOOKUP_DEADLINE_MS,
      concurrency: LOOKUP_CONCURRENCY,
      env,
      ...(deps.transport !== undefined ? { transport: deps.transport } : {}),
      ...(deps.nodeVersion !== undefined ? { nodeVersion: deps.nodeVersion } : {}),
      ...(deps.now !== undefined ? { now: deps.now } : {}),
      ...(deps.sleep !== undefined ? { sleep: deps.sleep } : {}),
    })
    const verdicts = await Promise.all(targets.map((t) => lookup(client, t)))
    const hit = verdicts.findIndex((v) => v === 'governance')
    if (hit >= 0) return { governance: targets[hit]!.id, cant: false }
    if (verdicts.includes('cant')) return { governance: null, cant: true }
  }
  return { governance: null, cant: false }
}

function routeHint(kind: ToolKind): string {
  if (kind.prefixWithoutSource) return '. This Claude Code does not say which server a tool comes from, so RSCT counts every Notion tool as a write: update Claude Code to 2.1.274 or later'
  if (!kind.connector) return '. This tool does not come from the claude.ai Notion connector, so RSCT counts it as a write; read the governance with rsct_get_universe instead'
  return ''
}

async function judge(toolName: string, kind: ToolKind, input: Record<string, unknown>, protection: Protection, env: NodeJS.ProcessEnv, deps: GovernanceGuardDeps): Promise<GovernanceGuardDecision> {
  const analysis: Analysis = analyzeInput(kind, input)
  const hint = routeHint(kind)
  const cannot = (why: string): GovernanceGuardDecision => refuse(`RSCT cannot tell whether ${toolName} would change the org's governance in Notion: ${why}${hint}`)
  if (analysis.cantTell.length > 0) return cannot(analysis.cantTell.join('; '))
  if (analysis.targets.length === 0) {
    if (analysis.noParentCreate) return PASS
    return cannot('it names no page, database or data source RSCT can check')
  }
  if (protection.cantTell.length > 0) return cannot(protection.cantTell.join('; '))
  const parents = rootParentHits(kind, input, analysis, protection.rootParents)
  if (parents.length > 0) {
    return refuse(`${toolName} could delete, move or rewrite page ${parents[0]}, which holds the governance root ${protection.rootParents.get(parents[0]!)}, and the governance goes with it${hint}`)
  }
  const known = { roots: protection.roots, listed: protection.listed }
  const unknown: Target[] = []
  for (const t of [...analysis.targets, ...analysis.aside]) {
    const root = knownGovernance(t.id, known)
    if (root !== null) return refuse(`${toolName} would change the org's governance in Notion (${t.id} is under the governance root ${root})${hint}`)
    if (!unknown.some((u) => u.id === t.id)) unknown.push(t)
  }
  if (protection.projectRoots.length === 0 || unknown.length === 0) return PASS
  if (protection.lookupBlocked.length > 0) return cannot(protection.lookupBlocked.join('; '))
  if (unknown.length > LOOKUP_LIMIT) return cannot(`it names ${unknown.length} pages, more than the ${LOOKUP_LIMIT} RSCT checks in one call; split it`)
  const looked = await lookupAll(unknown, protection, env, deps)
  if (looked.governance !== null) return refuse(`${toolName} would change the org's governance in Notion (the governance key can see ${looked.governance})${hint}`)
  if (looked.cant) return cannot('Notion did not answer in time, or answered in a way RSCT cannot read')
  return PASS
}

export async function decideGovernance(rawStdin: string, env: NodeJS.ProcessEnv, cwd: string, deps: GovernanceGuardDeps = {}): Promise<GovernanceGuardDecision> {
  try {
    let payload: unknown
    try {
      payload = JSON.parse(rawStdin)
    } catch {
      return refuse('the guard could not read the tool call it was given, so nothing ran', '')
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return refuse('the guard could not read the tool call it was given, so nothing ran', '')
    const p = payload as Record<string, unknown>
    if (typeof p.tool_name !== 'string') return refuse('the tool call names no tool, so nothing ran', '')
    const server = p.mcp_server && typeof p.mcp_server === 'object' ? (p.mcp_server as Record<string, unknown>).source : undefined
    const kind = classifyTool(p.tool_name, server)
    if (kind.cls !== 'write') return PASS

    const started = (deps.now ?? Date.now)()
    const callCwd = typeof p.cwd === 'string' && p.cwd.length > 0 ? p.cwd : cwd
    const projectDir = resolveProjectRootFromArgs({ argv: [], env, cwd: callCwd })
    const protection = gather(projectDir, deps.home ?? notionHome(), deps)
    if (protection.roots.size === 0 && protection.cantTell.length === 0) return PASS
    if ((deps.now ?? Date.now)() - started > GATHER_DEADLINE_MS) {
      return refuse(`RSCT cannot tell whether ${p.tool_name} would change the org's governance in Notion: reading the universe took too long`)
    }
    const input = p.tool_input && typeof p.tool_input === 'object' && !Array.isArray(p.tool_input) ? (p.tool_input as Record<string, unknown>) : {}
    return await judge(p.tool_name, kind, input, protection, env, deps)
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err)
    return {
      exitCode: 2,
      message:
        `${PREFIX}: the governance guard failed (${why}), so nothing ran. STOP and tell the developer: they can make the change in Notion themselves. ` +
        'If every Notion tool is refused, they repair the guard: in their own editor, remove the entry that runs governance-guard.js from ' +
        '.claude/settings.json or .claude/settings.local.json, then run /rsct-setup again.',
    }
  }
}

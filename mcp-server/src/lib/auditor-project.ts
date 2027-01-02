import { readFileSync } from 'node:fs'
import { basename, dirname, join, relative } from 'node:path'
import { blobAt } from './contract-facts.js'
import { headFileReader, type GitExecutor, type HeadFile, type HeadPlace } from './git.js'
import { parsePackage } from './package-scripts.js'
import { canonicalPath, unconfirmedDetail, worktreeTopOf } from './repo-anchor.js'

export const AUDITOR_TIERS = ['trivial', 'small', 'standard', 'complex'] as const
export type AuditorTier = (typeof AUDITOR_TIERS)[number]
export const DEFAULT_AUDITOR_TIERS: readonly AuditorTier[] = ['small', 'standard', 'complex']

const FIELDS: readonly string[] = ['enabled', 'tiers', 'local_only', 'require_eval']

export interface AuditorBlock {
  enabled: boolean
  tiers: AuditorTier[]
  local_only: boolean
  require_eval: boolean
  warnings: string[]
}

export interface EffectiveAuditor {
  enabled: boolean
  tiers: AuditorTier[]
  local_only: boolean
  require_eval: boolean
  warnings: string[]
}

const OFF: EffectiveAuditor = { enabled: false, tiers: [], local_only: false, require_eval: false, warnings: [] }

function isTier(value: unknown): value is AuditorTier {
  return typeof value === 'string' && (AUDITOR_TIERS as readonly string[]).includes(value)
}

export function readAuditorBlock(raw: unknown): AuditorBlock {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { enabled: false, tiers: [...DEFAULT_AUDITOR_TIERS], local_only: false, require_eval: false, warnings: ['"auditor" is not a JSON object, so the auditor is off'] }
  }
  const block = raw as Record<string, unknown>
  const warnings: string[] = []
  for (const key of Object.keys(block)) if (!FIELDS.includes(key)) warnings.push(`"auditor.${key}" is not a known field and is ignored`)
  if (block.enabled !== undefined && typeof block.enabled !== 'boolean') warnings.push('"auditor.enabled" is not true or false, so the auditor is off')
  const flag = (name: 'local_only' | 'require_eval'): boolean => {
    const value = block[name]
    if (value === undefined || typeof value === 'boolean') return value === true
    warnings.push(`"auditor.${name}" is not true or false and counts as false`)
    return false
  }
  let tiers: AuditorTier[] = [...DEFAULT_AUDITOR_TIERS]
  if (block.tiers !== undefined) {
    const listed = block.tiers
    if (Array.isArray(listed) && listed.length > 0 && listed.every(isTier)) tiers = AUDITOR_TIERS.filter((t) => listed.includes(t))
    else warnings.push('"auditor.tiers" is not a list of trivial, small, standard and complex, so the default (small, standard, complex) applies')
  }
  return { enabled: block.enabled === true, tiers, local_only: flag('local_only'), require_eval: flag('require_eval'), warnings }
}

function blockOf(json: Record<string, unknown> | null): AuditorBlock | null {
  return json !== null && Object.prototype.hasOwnProperty.call(json, 'auditor') ? readAuditorBlock(json.auditor) : null
}

function jsonOf(text: string | null): Record<string, unknown> | null {
  if (text === null) return null
  const parsed = parsePackage('.rsct.json', { kind: 'text', text })
  return parsed.ok ? parsed.json : null
}

function textOrNull(path: string): string | null {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

function assumedOn(because: string): EffectiveAuditor {
  return { enabled: true, tiers: [...AUDITOR_TIERS], local_only: true, require_eval: true, warnings: [`the auditor is taken as on, for every tier and with local_only and require_eval, because ${because}`] }
}

export function effectiveAuditor(projectRoot: string, readHead: (place: HeadPlace) => (relFromTop: string) => HeadFile = headFileReader): EffectiveAuditor {
  const place = worktreeTopOf(projectRoot)
  if (place.state === 'unknown') return assumedOn(unconfirmedDetail(place))
  const top = place.top
  const atHead = readHead(place)
  const found: Array<{ block: AuditorBlock; label: string }> = []
  for (let dir = canonicalPath(projectRoot); ; dir = dirname(dir)) {
    const file = join(dir, '.rsct.json')
    const rel = relative(top, file).replace(/\\/g, '/')
    const copy = blockOf(jsonOf(textOrNull(file)))
    if (copy !== null) found.push({ block: copy, label: rel })
    const committed = atHead(rel)
    if (committed.state === 'failed') return assumedOn(`git could not read ${rel} at HEAD${committed.said === null ? '' : ` — git said: "${committed.said}"`}`)
    const head = blockOf(jsonOf(committed.state === 'present' ? committed.text : null))
    if (head !== null) found.push({ block: head, label: `${rel} at HEAD` })
    if (relative(top, dir) === '' || dirname(dir) === dir) break
  }
  if (found.length === 0) return OFF
  const on = found.filter((f) => f.block.enabled)
  const warnings = found.flatMap((f) => f.block.warnings.map((w) => `${w} (${f.label})`))
  if (on.length === 0) return { ...OFF, warnings }
  return {
    enabled: true,
    tiers: AUDITOR_TIERS.filter((t) => on.some((f) => f.block.tiers.includes(t))),
    local_only: on.some((f) => f.block.local_only),
    require_eval: on.some((f) => f.block.require_eval),
    warnings,
  }
}

export function auditorLoosening(before: Record<string, unknown> | null, after: Record<string, unknown> | null): string | null {
  const was = blockOf(before)
  const now = blockOf(after)
  if (was?.enabled === true && now?.enabled !== true) return 'switch the auditor off'
  if (was?.enabled === true && now?.enabled === true && was.tiers.some((t) => !now.tiers.includes(t))) return 'take a tier out of the auditor'
  const inUse = was?.enabled === true || now?.enabled === true
  const flags = (b: AuditorBlock | null): string => `${b?.local_only === true}/${b?.require_eval === true}`
  if (inUse && flags(was) !== flags(now)) return 'change local_only or require_eval of the auditor'
  return null
}

export interface AuditorCommitChange {
  files: string[]
  loosening: string[]
}

export function auditorCommitChange(
  projectRoot: string,
  paths: readonly string[],
  baseTree: string,
  tree: string,
  executor: GitExecutor,
  strict: boolean,
): AuditorCommitChange | null {
  const place = worktreeTopOf(projectRoot)
  if (place.state === 'unknown') return null
  const top = place.top
  const files: string[] = []
  const loosening: string[] = []
  for (const path of paths) {
    if (basename(path) !== '.rsct.json') continue
    const before = blobAt(executor, top, baseTree, path)
    const after = blobAt(executor, top, tree, path)
    if (before.state === 'failed' || after.state === 'failed') {
      if (strict) return null
      continue
    }
    const beforeJson = jsonOf(before.state === 'present' ? before.text : null)
    const afterJson = jsonOf(after.state === 'present' ? after.text : null)
    const was = blockOf(beforeJson)
    const now = blockOf(afterJson)
    if (was === null && now === null) continue
    if (JSON.stringify(beforeJson?.auditor) === JSON.stringify(afterJson?.auditor)) continue
    if (!was?.enabled && !now?.enabled) continue
    files.push(path)
    const how = auditorLoosening(beforeJson, afterJson)
    if (how !== null) loosening.push(`${path}: ${how}`)
  }
  return { files, loosening }
}

export function auditorCommitFacts(
  projectRoot: string,
  paths: readonly string[] | null,
  trees: { base: string; tree: string } | null,
  executor: GitExecutor,
): AuditorCommitChange | null {
  const on = effectiveAuditor(projectRoot).enabled
  if (paths === null) return on ? null : { files: [], loosening: [] }
  if (trees === null) return { files: [], loosening: [] }
  return auditorCommitChange(projectRoot, paths, trees.base, trees.tree, executor, on)
}

export function auditorCommitLines(change: AuditorCommitChange): string[] {
  if (change.files.length === 0) return []
  if (change.loosening.length > 0) return [`⚠ This commit switches the auditor off or loosens it: ${change.loosening.join('; ')}`]
  return [`This commit changes the auditor settings in ${change.files.join(', ')}`]
}

import { lstatSync, readFileSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { planArtifactHash, readPlanArtifact, type PlanPart } from './auditor-hash.js'
import { AUDITOR_TIERS, type AuditorTier } from './auditor-project.js'
import { appendAuditorRecord, asideName, auditorPlace, auditorStateDir, canonicalJson, ensureAuditorStateDir, makeFolder, placeReason, type AuditorDeps } from './auditor-records.js'
import { errorCode, renameWithRetry } from './notion-store.js'
import { tierRank } from './phase-scope.js'
import { canonicalPath } from './repo-anchor.js'

export function effectiveTier(...tiers: Array<string | null | undefined>): AuditorTier {
  const known = tiers.filter((t): t is AuditorTier => typeof t === 'string' && (AUDITOR_TIERS as readonly string[]).includes(t))
  if (known.length === 0) return 'standard'
  return known.reduce((a, b) => (tierRank(b) > tierRank(a) ? b : a))
}

function plansDir(projectRoot: string): string {
  const dir = join(ensureAuditorStateDir(projectRoot), 'plans')
  makeFolder(dir)
  if (!lstatSync(dir).isDirectory()) throw new Error(`${dir} is not a folder`)
  return dir
}

export function planFolder(projectRoot: string): string | null {
  const place = auditorPlace(projectRoot)
  return place.ok ? relative(place.root, canonicalPath(projectRoot)).replace(/\\/g, '/') || '.' : null
}

export function freezePlan(
  projectRoot: string,
  args: { planSlug: string | null; specSlug: string; tier: AuditorTier },
  deps: AuditorDeps = {},
): { ok: true; hash: string | null } | { ok: false; reason: string } {
  const folder = planFolder(projectRoot)
  if (folder === null) return { ok: false, reason: placeReason(projectRoot) }
  const artifact = readPlanArtifact(projectRoot, args.planSlug, args.specSlug)
  try {
    if (artifact !== null) {
      writeFileSync(join(plansDir(projectRoot), `${artifact.hash}.json`), `${canonicalJson({ plan: artifact.plan, spec: artifact.spec })}\n`, 'utf8')
    }
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) }
  }
  const recorded = appendAuditorRecord(
    projectRoot,
    'plan_frozen',
    args.specSlug,
    {
      plan_hash: artifact?.hash ?? null,
      plan_slug: args.planSlug,
      folder,
      tier: args.tier,
      files: { plan: artifact?.plan?.name ?? null, spec: artifact?.spec?.name ?? null },
    },
    deps,
  )
  return recorded.ok ? { ok: true, hash: artifact?.hash ?? null } : { ok: false, reason: recorded.reason }
}

function partOf(value: unknown): PlanPart | null | undefined {
  if (value === null) return null
  if (typeof value !== 'object') return undefined
  const v = value as Record<string, unknown>
  return typeof v.name === 'string' && typeof v.text === 'string' ? { name: v.name, text: v.text } : undefined
}

export type FrozenCopy = { state: 'present'; plan: PlanPart | null; spec: PlanPart | null } | { state: 'missing' } | { state: 'mismatch' } | { state: 'unreadable'; reason: string }

function frozenPath(projectRoot: string, hash: string): string | null {
  const dir = auditorStateDir(projectRoot)
  return dir === null ? null : join(dir, 'plans', `${hash}.json`)
}

export function readFrozenPlan(projectRoot: string, hash: string): FrozenCopy {
  if (!/^[0-9a-f]{64}$/.test(hash)) return { state: 'mismatch' }
  const path = frozenPath(projectRoot, hash)
  if (path === null) return { state: 'unreadable', reason: placeReason(projectRoot) }
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch (err) {
    const code = errorCode(err)
    if (code === 'ENOENT') return { state: 'missing' }
    return code === 'EISDIR' ? { state: 'mismatch' } : { state: 'unreadable', reason: code }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return { state: 'mismatch' }
  }
  if (parsed === null || typeof parsed !== 'object') return { state: 'mismatch' }
  const plan = partOf((parsed as Record<string, unknown>).plan)
  const spec = partOf((parsed as Record<string, unknown>).spec)
  if (plan === undefined || spec === undefined || planArtifactHash(plan, spec) !== hash) return { state: 'mismatch' }
  return { state: 'present', plan, spec }
}

export function isolateFrozenPlan(projectRoot: string, hash: string, deps: AuditorDeps = {}): string | null {
  const path = frozenPath(projectRoot, hash)
  const dir = auditorStateDir(projectRoot)
  if (path === null || dir === null) return null
  try {
    const aside = asideName(path, deps.now ?? new Date())
    renameWithRetry(path, aside)
    return aside.slice(dir.length + 1).replace(/\\/g, '/')
  } catch {
    return null
  }
}

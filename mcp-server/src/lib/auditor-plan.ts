import { lstatSync, readFileSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { planArtifactHash, readPlanArtifact, type PlanPart } from './auditor-hash.js'
import { AUDITOR_TIERS, type AuditorTier } from './auditor-project.js'
import { appendAuditorRecord, auditorStateDir, canonicalJson, ensureAuditorStateDir, makeFolder, type AuditorDeps } from './auditor-records.js'
import { tierRank } from './phase-scope.js'
import { anchorFor, canonicalPath } from './repo-anchor.js'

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

export function planFolder(projectRoot: string): string {
  return relative(anchorFor(projectRoot).root, canonicalPath(projectRoot)).replace(/\\/g, '/') || '.'
}

export function freezePlan(
  projectRoot: string,
  args: { planSlug: string | null; specSlug: string; tier: AuditorTier },
  deps: AuditorDeps = {},
): { ok: true; hash: string | null } | { ok: false; reason: string } {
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
      folder: planFolder(projectRoot),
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

export function readFrozenPlan(projectRoot: string, hash: string): { plan: PlanPart | null; spec: PlanPart | null } | null {
  if (!/^[0-9a-f]{64}$/.test(hash)) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(join(auditorStateDir(projectRoot), 'plans', `${hash}.json`), 'utf8'))
  } catch {
    return null
  }
  if (parsed === null || typeof parsed !== 'object') return null
  const plan = partOf((parsed as Record<string, unknown>).plan)
  const spec = partOf((parsed as Record<string, unknown>).spec)
  if (plan === undefined || spec === undefined || planArtifactHash(plan, spec) !== hash) return null
  return { plan, spec }
}

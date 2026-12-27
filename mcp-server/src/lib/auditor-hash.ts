import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { openSweepRepo, readCommitBlobId, readTouchedPaths, readWorkingBlobIds, type SweepRepo, type TouchedStatus } from './comment-sweep/git-reads.js'

export interface PlanPart {
  name: string
  text: string
}

export interface PlanArtifact {
  hash: string
  plan: PlanPart | null
  spec: PlanPart | null
}

export const TASK_SLUG_SHAPE = /^[A-Za-z0-9._-]+$/

const VOLATILE_ROW = /^\|\s*(?:status|last update)\s*\|/i

export function normalizePlanText(raw: string): string {
  const text = (raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw).replace(/\r\n?/g, '\n')
  const kept: string[] = []
  let inApproval = false
  for (const line of text.split('\n')) {
    if (/^##\s/.test(line)) inApproval = /^##\s+approval\s*$/i.test(line)
    if (inApproval || VOLATILE_ROW.test(line)) continue
    kept.push(line)
  }
  return kept.join('\n')
}

function part(label: string, piece: PlanPart | null): string {
  return piece === null ? `${label}\0absent\0` : `${label}\0${piece.name}\0${Buffer.byteLength(piece.text, 'utf8')}\0${piece.text}\0`
}

export function planArtifactHash(plan: PlanPart | null, spec: PlanPart | null): string {
  return createHash('sha256').update(`rsct-plan/v1\0${part('plan', plan)}${part('spec', spec)}`, 'utf8').digest('hex')
}

function readPart(projectRoot: string, entries: readonly string[], name: string): PlanPart | null {
  if (!entries.includes(name)) return null
  try {
    return { name, text: normalizePlanText(readFileSync(join(projectRoot, name), 'utf8')) }
  } catch {
    return null
  }
}

export function readPlanArtifact(projectRoot: string, planSlug: string | null, specSlug: string | null): PlanArtifact | null {
  if (planSlug === null && specSlug === null) return null
  if (planSlug !== null && !TASK_SLUG_SHAPE.test(planSlug)) return null
  if (specSlug !== null && !TASK_SLUG_SHAPE.test(specSlug)) return null
  let entries: string[]
  try {
    entries = readdirSync(projectRoot)
  } catch {
    return null
  }
  const plan = readPart(projectRoot, entries, `plan_${planSlug ?? specSlug ?? ''}.md`)
  const spec = specSlug === null ? null : readPart(projectRoot, entries, `spec_${specSlug}.md`)
  if (plan === null && spec === null) return null
  return { hash: planArtifactHash(plan, spec), plan, spec }
}

export interface ChangeEntry {
  status: TouchedStatus
  path: string
  blob: string
}

export type ChangeManifest = { ok: true; hash: string; entries: ChangeEntry[]; repo: SweepRepo } | { ok: false; reason: string }

const RSCT_STATE = /^(?:audit\.log|approvals-seen\.json(?:\.tmp)?|phase-state\.(?:json|lock)|(?:reports|auditor|memory\/sessions)\/.+)$/

function isRsctState(path: string, prefix: string): boolean {
  return [`.rsct/`, `${prefix}.rsct/`].some((folder) => path.startsWith(folder) && RSCT_STATE.test(path.slice(folder.length)))
}

export const NESTED_REPOSITORY = 'nested-repository'

function isNested(t: { path: string; status: TouchedStatus }): boolean {
  return t.status !== 'deleted' && t.path.endsWith('/')
}

export function changeHash(planHash: string | null, entries: readonly ChangeEntry[]): string {
  const listed = entries.map((e) => `${e.status}\0${e.path}\0${e.blob}`).join('\0')
  return createHash('sha256').update(`rsct-change/v1\0${planHash ?? 'absent'}\0${entries.length}\0${listed}`, 'utf8').digest('hex')
}

export function changeManifest(projectRoot: string, planHash: string | null): ChangeManifest {
  const repo = openSweepRepo(projectRoot)
  if (repo === null) return { ok: false, reason: 'git could not open the repository' }
  const touched = readTouchedPaths(repo)
  if (touched === null) return { ok: false, reason: 'git could not list the changed files' }
  const kept = touched.filter((t) => !isRsctState(t.path, repo.prefix))
  const blobs = readWorkingBlobIds(repo, kept.filter((t) => t.status !== 'deleted' && !isNested(t)).map((t) => t.path))
  if (blobs === null) return { ok: false, reason: 'git could not hash the changed files' }
  const entries: ChangeEntry[] = []
  for (const t of kept) {
    const blob = isNested(t) ? NESTED_REPOSITORY : t.status === 'deleted' ? (repo.headCommit === null ? null : readCommitBlobId(repo, repo.headCommit, t.path)) : (blobs.get(t.path) ?? null)
    if (blob === null) return { ok: false, reason: `git could not read ${t.path}` }
    entries.push({ status: t.status, path: t.path, blob })
  }
  return { ok: true, hash: changeHash(planHash, entries), entries, repo }
}

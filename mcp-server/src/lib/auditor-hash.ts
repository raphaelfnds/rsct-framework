import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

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

import type { AuditorRole, AuditorVerdict, VerdictCheck } from './auditor-provider.js'
import type { AuditorRecord } from './auditor-records.js'

export interface PreviousBlock {
  id: string
  title: string
  detail: string
  citation: { source: string; excerpt: string; ref: string } | null
}

export interface CheckContext {
  role: AuditorRole
  rules: ReadonlyMap<string, string>
  roadmapItem: string | null
  previous: readonly PreviousBlock[]
}

type Finding = AuditorVerdict['findings'][number]

export function normalizeSpaces(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

export function sourceKey(name: string): string {
  return name.trim().replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase()
}

export function ruleIndex(rules: ReadonlyArray<{ name: string; text: string }>): Map<string, string> {
  return new Map(rules.map((r) => [sourceKey(r.name), normalizeSpaces(r.text)]))
}

function cited(finding: Finding, rules: ReadonlyMap<string, string>): boolean {
  const c = finding.citation
  if (c === null) return false
  const excerpt = normalizeSpaces(c.excerpt)
  const source = rules.get(sourceKey(c.source))
  return excerpt.length > 0 && source !== undefined && source.includes(excerpt)
}

export function applyCitationRule(verdict: AuditorVerdict, rules: ReadonlyMap<string, string>): AuditorVerdict {
  const findings = verdict.findings.map((f): Finding => (f.severity === 'block' && !cited(f, rules) ? { ...f, severity: 'note' } : f))
  const blocks = findings.some((f) => f.severity === 'block')
  return { ...verdict, findings, decision: blocks ? 'reject' : 'approve' }
}

function roadmapOf(value: string): string {
  const v = value.trim()
  return /^outside$/i.test(v) ? 'outside' : v.toUpperCase()
}

export function checkVerdict(ctx: CheckContext): VerdictCheck {
  return (verdict) => {
    if (verdict.role !== ctx.role) return { ok: false, error: `role must be "${ctx.role}"` }
    if (ctx.roadmapItem !== null && roadmapOf(verdict.roadmap_item) !== roadmapOf(ctx.roadmapItem)) {
      return { ok: false, error: `roadmap_item must be "${ctx.roadmapItem}", the item the plan names` }
    }
    const sent = ctx.previous.map((p) => p.id).sort()
    const back = verdict.previous_blocks.map((p) => p.id).sort()
    if (sent.length !== back.length || sent.some((id, i) => id !== back[i])) {
      return { ok: false, error: sent.length === 0 ? 'previous_blocks must be an empty list: no earlier blocks were sent' : `previous_blocks must list each of ${sent.join(', ')} exactly once` }
    }
    const applied = applyCitationRule(verdict, ctx.rules)
    if (verdict.previous_blocks.some((p) => !p.resolved) && applied.decision !== 'reject') {
      return { ok: false, error: 'an earlier block marked as not resolved must also be a block finding that quotes the rule it breaks' }
    }
    return { ok: true, verdict: applied }
  }
}

function findingsOf(record: AuditorRecord): Finding[] {
  return Array.isArray(record.findings) ? (record.findings as Finding[]) : []
}

export function previousBlocks(records: readonly AuditorRecord[], role: AuditorRole, specSlug: string | null, planHash: string | null = null): PreviousBlock[] {
  let start = 0
  if (role !== 'acceptance') {
    records.forEach((r, i) => {
      if (r.type === 'plan_frozen' && r.spec_slug === specSlug) start = i + 1
    })
  }
  const scoped = records.slice(start)
  const last = scoped.filter((r) => r.type === 'verdict' && r.role === role && (role === 'acceptance' ? r.plan_hash === planHash : r.spec_slug === specSlug)).at(-1)
  if (last === undefined || last.decision !== 'reject') return []
  if (scoped.some((r) => r.type === 'released' && r.verdict_sig === last.sig)) return []
  return findingsOf(last)
    .filter((f) => f.severity === 'block')
    .map((f, i) => ({ id: `P${i + 1}`, title: f.title, detail: f.detail, citation: f.citation }))
}

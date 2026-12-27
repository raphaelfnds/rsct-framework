import { describe, expect, it } from 'vitest'
import type { AuditorVerdict } from '../../src/lib/auditor-provider.js'
import type { AuditorRecord } from '../../src/lib/auditor-records.js'
import { applyCitationRule, checkVerdict, previousBlocks, ruleIndex, type PreviousBlock } from '../../src/lib/auditor-verdict.js'

const RULES = ruleIndex([
  { name: 'CONVENTIONS.md', text: '# Conventions\n\n## Time\n\nStore every   timestamp\nin UTC.\n' },
  { name: 'docs/governance/naming.md', text: 'Use kebab-case for service names.' },
])

function finding(over: Partial<AuditorVerdict['findings'][number]> = {}): AuditorVerdict['findings'][number] {
  return { title: 'Local time', detail: 'd', citation: { source: 'CONVENTIONS.md', excerpt: 'Store every timestamp in UTC.', ref: 'Time' }, severity: 'block', ...over }
}

function verdict(over: Partial<AuditorVerdict> = {}): AuditorVerdict {
  return { role: 'reviewer', roadmap_item: 'outside', findings: [finding()], decision: 'reject', previous_blocks: [], ...over }
}

function rec(type: string, body: Record<string, unknown>, spec = 'feat'): AuditorRecord {
  return { v: 1, type, at: '2026-12-22T10:00:00.000Z', project: 'p', secret_id: 's', spec_slug: spec, sig: `${type}${String(body.n ?? '')}`.padEnd(64, '0'), ...body } as AuditorRecord
}

describe('the citation rule', () => {
  it('keeps a block that quotes a rule word for word, spaces and line breaks aside', () => {
    expect(applyCitationRule(verdict(), RULES)).toEqual(verdict())
    const spaced = verdict({ findings: [finding({ citation: { source: './CONVENTIONS.md', excerpt: '  Store every\ttimestamp in UTC. ', ref: '' } })] })
    expect(applyCitationRule(spaced, RULES).findings[0]!.severity, 'mutation: spaces compared literally').toBe('block')
  })

  it('turns into a note a block whose quote is not in the named rule, names no rule, or cites the change', () => {
    const invented = finding({ citation: { source: 'CONVENTIONS.md', excerpt: 'Never use local time.', ref: '' } })
    const elsewhere = finding({ citation: { source: 'docs/governance/naming.md', excerpt: 'Store every timestamp in UTC.', ref: '' } })
    const change = finding({ citation: { source: 'the change', excerpt: 'new Date().toLocaleString()', ref: '' } })
    const none = finding({ citation: null })
    for (const [f, label] of [
      [invented, 'mutation: a quote not checked against the source'],
      [elsewhere, 'mutation: the quote searched in every rule, not the named one'],
      [change, 'mutation: the change accepted as a rule'],
      [none, 'mutation: a block without a citation kept'],
    ] as const) {
      const out = applyCitationRule(verdict({ findings: [f] }), RULES)
      expect(out.findings[0]!.severity, label).toBe('note')
      expect(out.decision, 'mutation: a reject without a valid block kept').toBe('approve')
    }
  })

  it('turns into a note a block that quotes the rule in other capitals, or quotes only blanks', () => {
    const capitals = finding({ citation: { source: 'CONVENTIONS.md', excerpt: 'STORE EVERY TIMESTAMP IN UTC.', ref: '' } })
    const blank = finding({ citation: { source: 'CONVENTIONS.md', excerpt: ' \t ', ref: '' } })
    expect(applyCitationRule(verdict({ findings: [capitals] }), RULES).findings[0]!.severity, 'mutation: the quote compared without case').toBe('note')
    expect(applyCitationRule(verdict({ findings: [blank] }), RULES).findings[0]!.severity, 'mutation: an empty quote, found in every rule, kept as a block').toBe('note')
  })

  it('an approve that carries a valid block becomes a reject', () => {
    expect(applyCitationRule(verdict({ decision: 'approve' }), RULES).decision, 'mutation: the decision of the model trusted over a cited block').toBe('reject')
  })
})

describe('the checks inside the retry', () => {
  const ctx = { role: 'pm' as const, rules: RULES, roadmapItem: 'RM-012', previous: [] as PreviousBlock[] }

  it('refuses another role, another roadmap item, and accepts the plan item in any case', () => {
    expect(checkVerdict(ctx)(verdict({ role: 'qa', roadmap_item: 'RM-012' })), 'mutation: the role not checked').toEqual({ ok: false, error: 'role must be "pm"' })
    expect(checkVerdict(ctx)(verdict({ role: 'pm', roadmap_item: 'RM-013' })), 'mutation: the roadmap item not checked').toEqual({ ok: false, error: 'roadmap_item must be "RM-012", the item the plan names' })
    expect(checkVerdict(ctx)(verdict({ role: 'pm', roadmap_item: ' rm-012 ' })).ok).toBe(true)
    expect(checkVerdict({ ...ctx, roadmapItem: 'outside' })(verdict({ role: 'pm', roadmap_item: 'Outside' })).ok).toBe(true)
    expect(checkVerdict({ ...ctx, roadmapItem: null })(verdict({ role: 'pm', roadmap_item: 'anything' })).ok, 'mutation: a plan without a roadmap line blocks every answer').toBe(true)
  })

  it('wants every earlier block answered once by id, and none when none were sent', () => {
    const previous: PreviousBlock[] = [
      { id: 'P1', title: 'a', detail: '', citation: null },
      { id: 'P2', title: 'b', detail: '', citation: null },
    ]
    const c = { ...ctx, role: 'reviewer' as const, roadmapItem: null, previous }
    expect(checkVerdict(c)(verdict({ previous_blocks: [{ id: 'P1', resolved: true }] })), 'mutation: a missing id accepted').toEqual({ ok: false, error: 'previous_blocks must list each of P1, P2 exactly once' })
    expect(checkVerdict(c)(verdict({ previous_blocks: [{ id: 'P1', resolved: true }, { id: 'P1', resolved: true }] })).ok, 'mutation: a repeated id accepted').toBe(false)
    expect(checkVerdict(c)(verdict({ previous_blocks: [{ id: 'P2', resolved: true }, { id: 'P1', resolved: true }] })).ok).toBe(true)
    expect(checkVerdict({ ...c, previous: [] })(verdict({ previous_blocks: [{ id: 'P1', resolved: true }] })), 'mutation: ids accepted with nothing sent').toEqual({ ok: false, error: 'previous_blocks must be an empty list: no earlier blocks were sent' })
  })

  it('an earlier block left unresolved needs a valid block in the answer', () => {
    const c = { ...ctx, role: 'reviewer' as const, roadmapItem: null, previous: [{ id: 'P1', title: 'a', detail: '', citation: null }] }
    const unresolved = verdict({ decision: 'approve', findings: [], previous_blocks: [{ id: 'P1', resolved: false }] })
    expect(checkVerdict(c)(unresolved), 'mutation: unresolved and approved at once').toEqual({ ok: false, error: 'an earlier block marked as not resolved must also be a block finding that quotes the rule it breaks' })
    expect(checkVerdict(c)(verdict({ previous_blocks: [{ id: 'P1', resolved: false }] })).ok).toBe(true)
  })

  it('returns the verdict after the citation rule', () => {
    const out = checkVerdict({ ...ctx, role: 'reviewer', roadmapItem: null })(verdict({ findings: [finding({ citation: null })] }))
    expect(out, 'mutation: the citation rule skipped inside the retry').toEqual({ ok: true, verdict: verdict({ findings: [finding({ citation: null, severity: 'note' })], decision: 'approve' }) })
  })
})

describe('which rejection travels', () => {
  const reject = (n: number, role = 'reviewer', spec = 'feat'): AuditorRecord =>
    rec('verdict', { n, role, decision: 'reject', findings: [finding({ title: `block ${n}` }), finding({ title: `note ${n}`, severity: 'note' })] }, spec)

  it('carries the blocks of the last verdict of the role, with ids', () => {
    expect(previousBlocks([reject(1)], 'reviewer', 'feat')).toEqual([{ id: 'P1', title: 'block 1', detail: 'd', citation: finding().citation }])
    expect(previousBlocks([reject(1), reject(2)], 'reviewer', 'feat').map((p) => p.title), 'mutation: the first verdict carried, not the last').toEqual(['block 2'])
  })

  it('carries nothing after an approval, a release, a new frozen plan, or for another role or task', () => {
    const approve = rec('verdict', { n: 3, role: 'reviewer', decision: 'approve', findings: [] })
    expect(previousBlocks([reject(1), approve], 'reviewer', 'feat'), 'mutation: an older rejection carried past an approval').toEqual([])
    const r = reject(1)
    expect(previousBlocks([r, rec('released', { verdict_sig: r.sig })], 'reviewer', 'feat'), 'mutation: a released rejection carried').toEqual([])
    expect(previousBlocks([r, rec('plan_frozen', { plan_hash: null })], 'reviewer', 'feat'), 'mutation: a rejection from before the plan was frozen carried').toEqual([])
    expect(previousBlocks([reject(1, 'qa')], 'reviewer', 'feat'), 'mutation: the role not compared').toEqual([])
    expect(previousBlocks([reject(1, 'reviewer', 'other')], 'reviewer', 'feat'), 'mutation: the task not compared').toEqual([])
    expect(previousBlocks([rec('plan_frozen', { plan_hash: null }, 'other'), r], 'reviewer', 'feat'), 'mutation: another task\'s frozen plan ends the scope').toHaveLength(1)
  })
})

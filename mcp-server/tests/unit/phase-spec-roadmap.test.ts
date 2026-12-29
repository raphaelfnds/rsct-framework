import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

import type { CompletePhaseResult } from '../../src/lib/phase-machine.js'
import type { DialogOptions, DialogResult } from '../../src/lib/os-dialog.js'
import { phaseSpecCompleteHandler } from '../../src/tools/phase-spec-complete.js'

const NOW = new Date('2026-06-07T18:00:00.000Z')
const TS = '2026-06-07T17:59:45.000Z'
const REASON = 'urgent fix the developer asked for today'

let root: string
let dialogs: DialogOptions[]
let answer: DialogResult

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'rsct-spec-roadmap-'))
  dialogs = []
  answer = { response: 'yes', channel: 'linux-zenity' }
  config()
  state('spec')
})
afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

const put = (rel: string, text: string): void => {
  mkdirSync(join(root, rel, '..'), { recursive: true })
  writeFileSync(join(root, rel), text)
}
const config = (extra: Record<string, unknown> = {}): void =>
  put('.rsct.json', JSON.stringify({ rsct_version: '1.0.0', app: { name: 'demo', org: 'acme' }, ...extra }))
const state = (phase: string): void => put('.rsct/phase-state.json', JSON.stringify({ phase, spec_slug: 'feat-x' }))
const plan = (line: string, name = 'plan_feat-x.md'): void => put(name, `# Plan\n\n## Roadmap item\n\n${line}\n\n## Plan steps\n`)
const roadmap = (items: string): void => put('documentation/roadmap.md', `# Roadmap\n\n## Items\n\n${items}`)
const item = (id: string, status: string): string => `### ${id} — Title of ${id}\n**Status**: ${status}\n\n`

async function complete(extra: Record<string, unknown> = {}): Promise<CompletePhaseResult> {
  return (await phaseSpecCompleteHandler(
    {
      project_root: root,
      spec_ref: 'feat-x',
      dev_approval: { timestamp: TS, action_scope: 'spec_complete:spec_ref=feat-x', reason: 'the developer approved the spec' },
      ...extra,
    },
    {
      now: NOW,
      promptFn: async (options) => {
        dialogs.push(options)
        return answer
      },
    },
  )) as CompletePhaseResult
}

const events = (): Array<Record<string, unknown>> =>
  existsSync(join(root, '.rsct/audit.log'))
    ? readFileSync(join(root, '.rsct/audit.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>)
    : []
const activePhase = (): unknown => (JSON.parse(readFileSync(join(root, '.rsct/phase-state.json'), 'utf8')) as { phase?: string }).phase

async function refused(kind: string, extra?: Record<string, unknown>): Promise<string> {
  const out = await complete(extra)
  expect(out).toMatchObject({ status: 'rejected', reject_kind: kind, cleared: false })
  expect(dialogs).toEqual([])
  expect(activePhase()).toBe('spec')
  const logged = events().at(-1)
  expect(logged).toMatchObject({ event: 'spec.complete.rejected', reject_kind: kind })
  expect(events().some((e) => e['event'] === 'roadmap.outside')).toBe(false)
  expect(out.reason).toContain('rsct_phase_abandon')
  return out.reason ?? ''
}

describe('rsct_phase_spec_complete — the plan on disk', () => {
  it('refuses with no plan file, and names the file, the template and plan_slug', async () => {
    const reason = await refused('plan_not_found')
    expect(reason).toContain('plan_feat-x.md')
    expect(reason).toContain('~/.rsct/doc-templates/plan_slug.md.template')
    expect(reason).toContain('plan_slug')
  })

  it.each(['plan_feat-x.md', './plan_feat-x.md', '/some/where/plan_feat-x.md', 'C:\\work\\plan_feat-x.md'])(
    'reads the plan at the root when spec_ref is its path (%s)',
    async (path) => {
      put('.rsct/phase-state.json', JSON.stringify({ phase: 'spec', spec_slug: path }))
      plan(`outside the roadmap: ${REASON}`)
      expect((await complete({ spec_ref: path })).status).toBe('completed')
      expect(dialogs[0]?.message).toContain('Plan: plan_feat-x.md')
    },
  )

  it('takes the slug only from the path of a plan file, not from any other path', async () => {
    put('.rsct/phase-state.json', JSON.stringify({ phase: 'spec', spec_slug: 'docs/feat-x' }))
    plan(`outside the roadmap: ${REASON}`)
    expect(await refused('plan_not_found', { spec_ref: 'docs/feat-x' })).toContain("'docs/feat-x' cannot name a plan file")
  })

  it('never reads outside the project root through plan_slug', async () => {
    put('documentation/plan_y.md', '## Roadmap item\n\noutside the roadmap: not this file here\n')
    const reason = await refused('plan_not_found', { plan_slug: 'x/../documentation/plan_y' })
    expect(reason).toContain('cannot name a plan file')
  })

  it('does not fall back to another plan of the project', async () => {
    plan(`outside the roadmap: ${REASON}`, 'plan_other.md')
    await refused('plan_not_found')
  })

  it('reads the plan that plan_slug names, as in a plan of several phases', async () => {
    put('spec_feat-x.md', '# Spec of phase 1\n')
    expect(await refused('roadmap_line_invalid')).toContain('pass plan_slug with the slug of the master plan')
    plan(`outside the roadmap: ${REASON}`, 'plan_master.md')
    expect((await complete({ plan_slug: 'master' })).status).toBe('completed')
    expect(dialogs[0]?.message).toContain('Plan: plan_master.md')
  })

  it('accepts spec_<slug>.md as the plan of a single phase', async () => {
    plan(`outside the roadmap: ${REASON}`, 'spec_feat-x.md')
    expect((await complete()).status).toBe('completed')
  })
})

describe('rsct_phase_spec_complete — the roadmap line', () => {
  it.each([
    ['<TODO: one line>', 'empty "## Roadmap item" section'],
    ['RM-001 — advances\nRM-002 — completes', 'keep the main one'],
    ['RM-001 — touches', 'could not be read'],
    ['RM-20261213103000 — advances', 'an item id is RM- and one to twelve digits'],
    ['outside the roadmap: hotfix', 'without a reason of at least 10 characters'],
  ])('refuses %j and shows the forms it accepts', async (line, why) => {
    roadmap(item('RM-001', 'planned') + item('RM-002', 'planned'))
    plan(line)
    const reason = await refused('roadmap_line_invalid')
    expect(reason).toContain(why)
    expect(reason).toContain('`RM-NNN — completes`')
    expect(reason).toContain('`outside the roadmap: <reason>`')
  })

  it('refuses a plan with no section, whatever tier is on record', async () => {
    put('plan_feat-x.md', '# Plan from before the upgrade\n')
    put(
      '.rsct/phase-state.json',
      JSON.stringify({ phase: 'spec', spec_slug: 'feat-x', last_classify: { tier: 'trivial', tier_max: 'trivial', classified_at: TS } }),
    )
    expect(await refused('roadmap_line_invalid')).toContain('has no "## Roadmap item" section')
  })
})

describe('rsct_phase_spec_complete — the item in roadmap.md', () => {
  beforeEach(() => plan('RM-001 — advances'))

  it('refuses when the roadmap is missing, under another letter case, unread or still the template', async () => {
    expect(await refused('roadmap_item_unknown')).toContain('/rsct-setup creates it')
    put('documentation/ROADMAP.md', item('RM-001', 'planned'))
    expect(await refused('roadmap_item_unknown')).toContain("git mv 'documentation/ROADMAP.md'")
    rmSync(join(root, 'documentation'), { recursive: true })
    roadmap('#### RM-001 Login\n')
    expect(await refused('roadmap_item_unknown')).toContain("an item heading is '### RM-NNN' (one to twelve digits)")
    rmSync(join(root, 'documentation/roadmap.md'))
    mkdirSync(join(root, 'documentation/roadmap.md'))
    expect(await refused('roadmap_unreadable')).toContain('could not be read')
  })

  it('refuses an id that is not there and lists the open ones', async () => {
    roadmap(item('RM-002', 'planned') + item('RM-003', 'done') + item('RM-004', 'in progress'))
    const reason = await refused('roadmap_item_unknown')
    expect(reason).toContain('open items: RM-002, RM-004)')
    expect(reason).toContain('`outside the roadmap: <reason>`')
  })

  it('lists ten open ids at most, and counts the rest', async () => {
    roadmap(Array.from({ length: 12 }, (_, i) => item(`RM-${100 + i}`, 'planned')).join(''))
    expect(await refused('roadmap_item_unknown')).toContain('RM-108, RM-109, and 2 more)')
  })

  it('shows a title cleaned and cut, never as it is in the file', async () => {
    roadmap(`### RM-001 — ${'A\u202e'.repeat(300)}\n**Status**: planned\n`)
    expect((await complete()).status).toBe('completed')
    expect(dialogs[0]?.message).toContain(`Roadmap: advances RM-001 "${'A'.repeat(79)}…" (now planned).`)
  })

  it('refuses an id that appears twice, and one with no readable status', async () => {
    roadmap(item('RM-001', 'planned') + item('RM-001', 'done'))
    expect(await refused('roadmap_item_unknown')).toContain('appears 2 times')
    roadmap(item('RM-001', 'WIP'))
    expect(await refused('roadmap_item_unknown')).toContain('planned, in progress, done, dropped')
  })

  it.each(['done', 'dropped — no longer needed'])('refuses an item that is %s', async (status) => {
    roadmap(item('RM-001', status))
    expect(await refused('roadmap_item_closed')).toContain('set it back to `in progress`')
  })

  it.each(['planned', 'in progress'])('accepts an item that is %s, shows it in the dialog and records it', async (status) => {
    roadmap(item('RM-001', status))
    const out = await complete()
    expect(out).toMatchObject({ status: 'completed', next_recommended_phase: 'verification' })
    expect(dialogs).toHaveLength(1)
    expect(dialogs[0]?.message).toContain(`Plan: plan_feat-x.md\nRoadmap: advances RM-001 "Title of RM-001" (now ${status}).`)
    const done = events().find((e) => e['event'] === 'spec.complete')
    expect(done).toMatchObject({ plan_slug: 'feat-x', roadmap: { relation: 'advances', item: 'RM-001' } })
    expect(events().some((e) => e['event'] === 'roadmap.outside')).toBe(false)
  })
})

describe('rsct_phase_spec_complete — outside the roadmap', () => {
  beforeEach(() => plan(`outside the roadmap: ${REASON}`))

  it('is accepted with no roadmap at all, warns above the footer and leaves the reason below it', async () => {
    expect((await complete()).status).toBe('completed')
    const message = dialogs[0]?.message ?? ''
    const fact = message.indexOf('⚠ Roadmap: this plan is OUTSIDE the roadmap.')
    const reason = message.indexOf(`Agent's reason for staying outside the roadmap: "${REASON}"`)
    expect(fact).toBeGreaterThan(0)
    expect(reason).toBeGreaterThan(fact)
    expect(message.slice(fact, reason)).toContain('Folder: ')
  })

  it('records its own event, with the reason, only after the developer says yes', async () => {
    answer = { response: 'no', channel: 'linux-zenity' }
    expect((await complete()).status).toBe('rejected')
    expect(events().some((e) => e['event'] === 'roadmap.outside')).toBe(false)
    answer = { response: 'yes', channel: 'linux-zenity' }
    expect((await complete()).status).toBe('completed')
    expect(events().find((e) => e['event'] === 'roadmap.outside')).toMatchObject({
      tool: 'rsct_phase_spec_complete',
      spec_ref: 'feat-x',
      plan_slug: 'feat-x',
      reason: REASON,
      channel: 'linux-zenity',
    })
  })

  it('keeps today\'s behaviour in a project that trusts this call and has no dialog channel', async () => {
    config({ approval_modes: { trust_allowed_for: ['rsct_phase_spec_complete'] } })
    answer = { response: 'no-channel', channel: 'none' }
    const out = await complete()
    expect(out).toMatchObject({ status: 'completed', channel: 'trust' })
    expect(events().find((e) => e['event'] === 'roadmap.outside')).toMatchObject({ reason: REASON, channel: 'trust' })
  })
})

describe('rsct_phase_spec_complete — what already refused still refuses first', () => {
  it('another active phase is reported before the plan is read', async () => {
    state('code')
    expect(await complete()).toMatchObject({ status: 'rejected', reject_kind: 'phase_mismatch' })
  })
})

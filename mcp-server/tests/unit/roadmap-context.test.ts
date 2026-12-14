import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

import { loadContextHandler } from '../../src/tools/load-context.js'
import { statusHandler } from '../../src/tools/status.js'

let root: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'rsct-roadmap-ctx-'))
  mkdirSync(join(root, 'documentation'))
  writeFileSync(join(root, '.rsct.json'), JSON.stringify({ rsct_version: '1.0.0', app: { name: 'demo', org: 'acme' } }))
})
afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

const roadmap = (text: string): void => writeFileSync(join(root, 'documentation', 'roadmap.md'), text)
const item = (n: number, status: string, horizon: string): string =>
  `### RM-${String(n).padStart(3, '0')} — Item ${n}\n**Status**: ${status}\n**Horizon**: ${horizon}\n\n`

describe('rsct_load_context — the roadmap block', () => {
  it('returns the vision, the out-of-scope list and only the items in progress or due now', async () => {
    roadmap(
      '# Roadmap\n\n## Vision\n\nBooks for shops.\n\n## Out of scope\n\n- Payroll\n\n## Items\n\n' +
        item(1, 'done', 'now') +
        item(2, 'in progress', 'later') +
        item(3, 'planned', 'now') +
        item(4, 'planned', 'next') +
        item(5, 'dropped — no longer needed', 'now'),
    )
    const out = await loadContextHandler({ project_root: root })
    expect(out.roadmap).toEqual({
      state: 'ok',
      path: 'documentation/roadmap.md',
      vision: 'Books for shops.',
      out_of_scope: ['Payroll'],
      out_of_scope_omitted: 0,
      current_items: [
        { id: 'RM-002', title: 'Item 2', status: 'in progress', horizon: 'later' },
        { id: 'RM-003', title: 'Item 3', status: 'planned', horizon: 'now' },
      ],
      current_items_omitted: 0,
      items_total: 5,
    })
  })

  it('cuts both lists at twenty and says how many it left out', async () => {
    const lines = Array.from({ length: 23 }, (_, i) => `- Not this ${i}`).join('\n')
    const items = Array.from({ length: 25 }, (_, i) => item(i + 1, 'planned', 'now')).join('')
    roadmap(`## Out of scope\n\n${lines}\n\n## Items\n\n${items}`)
    const { roadmap: block } = await loadContextHandler({ project_root: root })
    expect(block.out_of_scope).toHaveLength(20)
    expect(block.out_of_scope_omitted).toBe(3)
    expect(block.current_items).toHaveLength(20)
    expect(block.current_items_omitted).toBe(5)
    expect(block.items_total).toBe(25)
  })

  it('cuts a long title and a long out-of-scope line at two hundred characters', async () => {
    roadmap(`## Out of scope\n\n- ${'b'.repeat(500)}\n\n## Items\n\n### RM-001 — ${'a'.repeat(500)}\n**Status**: planned\n**Horizon**: now\n`)
    const { roadmap: block } = await loadContextHandler({ project_root: root })
    expect(block.out_of_scope[0]?.length).toBeLessThanOrEqual(201)
    expect(block.current_items[0]?.title.length).toBeLessThanOrEqual(201)
    expect(block.current_items[0]?.title).toMatch(/^a{190}/)
  })

  it('says how to leave a wrong letter case and a file that cannot be read', async () => {
    writeFileSync(join(root, 'documentation', 'ROADMAP.md'), `## Items\n\n${item(1, 'planned', 'now')}`)
    const cased = await loadContextHandler({ project_root: root })
    expect(cased.roadmap.state).toBe('wrong_case')
    expect(cased.next_action_hints.join('\n')).toContain("git mv 'documentation/ROADMAP.md'")

    rmSync(join(root, 'documentation', 'ROADMAP.md'))
    mkdirSync(join(root, 'documentation', 'roadmap.md'))
    const unread = await loadContextHandler({ project_root: root })
    expect(unread.roadmap.state).toBe('unreadable')
    expect(unread.next_action_hints.join('\n')).toContain('treat the empty roadmap block as UNKNOWN')
  })

  it('an empty block is never presented as "none" when the file was not understood', async () => {
    roadmap('# Roadmap\n\nRM-001 Login\n')
    const unparsed = await loadContextHandler({ project_root: root })
    expect(unparsed.roadmap.state).toBe('ids_unparsed')
    expect(unparsed.next_action_hints.join('\n')).toContain('treat items_total of 0 as UNKNOWN')

    roadmap(`## Items\n\n${item(1, 'WIP', 'now')}${item(2, 'planned', 'now')}`)
    const unread = await loadContextHandler({ project_root: root })
    expect(unread.next_action_hints.join('\n')).toContain('no readable **Status** in RM-001 ')
  })

  it('gives no roadmap hint in a project RSCT does not manage', async () => {
    roadmap('# Roadmap\n\nRM-001 Login\n')
    rmSync(join(root, '.rsct.json'))
    const out = await loadContextHandler({ project_root: root })
    expect(out.next_action_hints.join('\n')).not.toContain('roadmap.md')
  })

  it('without the file the block is there, empty, and says so', async () => {
    const out = await loadContextHandler({ project_root: root })
    expect(out.roadmap).toMatchObject({ state: 'absent', vision: null, out_of_scope: [], current_items: [], items_total: 0 })
  })
})

describe('rsct_status — the two project documents', () => {
  it('names each one that is missing, and stops once it is there', async () => {
    const before = (await statusHandler({ project_root: root })).hints.join('\n')
    expect(before).toContain('documentation/roadmap.md is missing')
    expect(before).toContain('documentation/requirements.md is missing')

    roadmap(`## Items\n\n${item(1, 'planned', 'now')}`)
    writeFileSync(join(root, 'documentation', 'requirements.md'), '### RF-01 — Login\n')
    const after = (await statusHandler({ project_root: root })).hints.join('\n')
    expect(after).not.toContain('documentation/roadmap.md')
    expect(after).not.toContain('documentation/requirements.md')
  })

  it('says nothing in a project RSCT does not manage', async () => {
    rmSync(join(root, '.rsct.json'))
    expect((await statusHandler({ project_root: root })).hints.join('\n')).not.toContain('roadmap.md')
  })
})

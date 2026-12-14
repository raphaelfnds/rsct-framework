import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'

import {
  parseRoadmap,
  projectDocHints,
  readPlanRoadmapLine,
  readRoadmap,
  reasonHolds,
} from '../../src/lib/roadmap.js'

const TEMPLATES = resolve(__dirname, '..', '..', '..', 'doc-templates')
const template = (name: string): string => readFileSync(join(TEMPLATES, name), 'utf8').replace(/\r/g, '')

function installed(name: string): string {
  const body = template(name).split('\n').slice(1).join('\n').replace(/\[APP_NAME\]/g, 'demo').replace(/\[CREATED_AT\]/g, '2026-12-13')
  const sha = createHash('sha256').update(body).digest('hex')
  return `<!-- RSCT-GENERATED v=1.0.0 created=2026-12-13 sha256-body=${sha} -->\n${body}`
}

const ROADMAP = `<!-- RSCT-GENERATED v=1.0.0 created=2026-12-13 sha256-body=${'0'.repeat(64)} -->
# Roadmap — demo

## Vision

A ledger for small shops
that never loses a cent.

## Out of scope

- Payroll
- Tax filing, which a partner
  product already does
- <TODO: one more>

## Items

### RM-001 — Import bank statements
**Status**: done
**Horizon**: now

### RM-002: Reconcile accounts
- **Status:** In-Progress
- **Horizon**: \`next\`

<!--
### RM-003 — Commented out
**Status**: planned
-->

\`\`\`md
### RM-004 — An example in a fence
**Status**: planned
\`\`\`

### RM-005 — Export to spreadsheet
**Status**: dropped — the partner product covers it
**Horizon**: later

### RM-006 — Multi-currency
**Status**: planned | in progress
**Horizon**: soon

---

**Status**: planned
`

describe('parseRoadmap', () => {
  const parsed = parseRoadmap(ROADMAP)

  it('reads the vision and the out-of-scope list, joining wrapped lines and dropping the shipped TODO', () => {
    expect(parsed.vision).toBe('A ledger for small shops that never loses a cent.')
    expect(parsed.out_of_scope).toEqual(['Payroll', 'Tax filing, which a partner product already does'])
  })

  it('reads each item, and none from a comment or a fence', () => {
    expect(parsed.items).toEqual([
      { id: 'RM-001', title: 'Import bank statements', status: 'done', status_note: '', horizon: 'now' },
      { id: 'RM-002', title: 'Reconcile accounts', status: 'in progress', status_note: '', horizon: 'next' },
      { id: 'RM-005', title: 'Export to spreadsheet', status: 'dropped', status_note: 'the partner product covers it', horizon: 'later' },
      { id: 'RM-006', title: 'Multi-currency', status: null, status_note: '', horizon: null },
    ])
  })

  it('reads the same from a file with CRLF or lone CR line ends', () => {
    expect(parseRoadmap(ROADMAP.replace(/\n/g, '\r\n'))).toEqual(parsed)
    expect(parseRoadmap(ROADMAP.replace(/\n/g, '\r'))).toEqual(parsed)
  })

  it('cuts a long vision', () => {
    const long = parseRoadmap(`## Vision\n\n${'word '.repeat(400)}\n`).vision ?? ''
    expect(long.length).toBe(600)
    expect(long.endsWith('...')).toBe(true)
  })

  it('says when ids are there and no item could be read', () => {
    expect(parseRoadmap('## Items\n\n#### RM-001 Login\n')).toMatchObject({ items: [], ids_unparsed: true })
    expect(parseRoadmap('## Items\n')).toMatchObject({ items: [], ids_unparsed: false })
  })
})

describe('the shipped templates', () => {
  it.each(['roadmap.md.template', 'requirements.md.template', 'plan_slug.md.template'])(
    '%s carries no numbered id that a plan could cite',
    (name) => {
      expect(template(name)).not.toMatch(/\b(?:RM|RF|RNF)-\d/)
    },
  )

  it('the roadmap template parses to nothing, even with its marker gone', () => {
    expect(parseRoadmap(template('roadmap.md.template'))).toEqual({ vision: null, out_of_scope: [], items: [], ids_unparsed: false })
  })

  it('the plan template ships a roadmap section with no line yet', () => {
    expect(readPlanRoadmapLine(template('plan_slug.md.template'))).toEqual({ ok: false, problem: 'line_missing' })
  })

  it('the plan template asks for the original request and the acceptance criteria', () => {
    expect(template('plan_slug.md.template')).toMatch(/^## Original request$/m)
    expect(template('plan_slug.md.template')).toMatch(/^## Acceptance criteria$/m)
  })
})

describe('readPlanRoadmapLine', () => {
  const plan = (section: string): string => `# Plan: x\n\n## Goal\n\ntext RM-009 — completes\n\n## Roadmap item\n\n${section}\n\n## Original request\n\nRM-008 — advances\n`

  it.each([
    ['RM-001 — advances', { relation: 'advances', item: 'RM-001' }],
    ['- `RM-001` — **completes**', { relation: 'completes', item: 'RM-001' }],
    ['RM-12: Completes.', { relation: 'completes', item: 'RM-12' }],
    ['RM-001 - advances', { relation: 'advances', item: 'RM-001' }],
    ['> One line.\n\n<!-- RM-002 — advances -->\nRM-001 — advances', { relation: 'advances', item: 'RM-001' }],
    ['outside the roadmap: a fix for `src/*.ts` only', { relation: 'outside', reason: 'a fix for `src/*.ts` only' }],
    ['Outside the roadmap — urgent fix asked by\nthe developer today', { relation: 'outside', reason: 'urgent fix asked by the developer today' }],
  ])('reads %j', (section, line) => {
    expect(readPlanRoadmapLine(plan(section))).toEqual({ ok: true, line })
    expect(readPlanRoadmapLine(plan(section).replace(/\n/g, '\r\n'))).toEqual({ ok: true, line })
  })

  it.each([
    ['', 'line_missing'],
    ['<TODO: one line>', 'line_missing'],
    ['```\nRM-001 — advances\n```', 'line_missing'],
    ['RM-001 — advances\nRM-002 — completes', 'several_lines'],
    ['- RM-001 — advances\n- outside the roadmap: urgent fix today', 'several_lines'],
    ['RM-001 — touches', 'malformed'],
    ['RM-001', 'malformed'],
    ['RM-NNN — advances', 'malformed'],
    ['rm-001 — advances', 'malformed'],
    ['outside the roadmap', 'reason_too_short'],
    ['outside the roadmap: hotfix', 'reason_too_short'],
    ['outside the roadmap: <reason goes here>', 'reason_too_short'],
  ])('refuses %j as %s', (section, problem) => {
    expect(readPlanRoadmapLine(plan(section))).toEqual({ ok: false, problem })
  })

  it('reads an id of twelve digits and no longer one, in the plan and in the roadmap', () => {
    const id = `RM-${'9'.repeat(12)}`
    expect(readPlanRoadmapLine(plan(`${id} — advances`))).toEqual({ ok: true, line: { relation: 'advances', item: id } })
    expect(readPlanRoadmapLine(plan(`${id}9 — advances`))).toEqual({ ok: false, problem: 'malformed' })
    expect(parseRoadmap(`### ${id} — Long\n`).items).toHaveLength(1)
    expect(parseRoadmap(`### ${id}9 — Longer\n`)).toMatchObject({ items: [], ids_unparsed: true })
  })

  it('does not take a line from another section', () => {
    expect(readPlanRoadmapLine('# Plan\n\n## Goal\n\nRM-001 — advances\n')).toEqual({ ok: false, problem: 'section_missing' })
  })
})

describe('reasonHolds', () => {
  it('needs ten characters after trimming and refuses a placeholder', () => {
    expect(reasonHolds('ten chars.')).toBe(true)
    expect(reasonHolds('   nine ch.   ')).toBe(false)
    expect(reasonHolds('<why this is outside>')).toBe(false)
  })
})

describe('readRoadmap and projectDocHints', () => {
  let root: string
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'rsct-roadmap-'))
  })
  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })
  const write = (rel: string, text: string): void => {
    mkdirSync(join(root, 'documentation'), { recursive: true })
    writeFileSync(join(root, rel), text)
  }

  it('absent: both documents are named, with the way to create them', () => {
    expect(readRoadmap(root)).toMatchObject({ state: 'absent', items: [] })
    const hints = projectDocHints(root)
    expect(hints).toHaveLength(2)
    expect(hints[0]).toContain('documentation/roadmap.md is missing')
    expect(hints[1]).toContain('documentation/requirements.md is missing')
    expect(hints.every((hint) => hint.includes('/rsct-setup'))).toBe(true)
  })

  it('skeleton: the installed template is recognised, with CRLF too, and one edit ends it', () => {
    write('documentation/roadmap.md', installed('roadmap.md.template'))
    write('documentation/requirements.md', installed('requirements.md.template').replace(/\n/g, '\r\n'))
    expect(readRoadmap(root).state).toBe('skeleton')
    expect(projectDocHints(root).map((hint) => hint.includes('still the empty template'))).toEqual([true, true])
    write('documentation/roadmap.md', `${installed('roadmap.md.template')}\nedited\n`)
    write('documentation/requirements.md', `${installed('requirements.md.template')}\nedited\n`)
    expect(readRoadmap(root).state).toBe('no_items')
    expect(projectDocHints(root)).toEqual([])
  })

  it('ok and ids_unparsed', () => {
    write('documentation/roadmap.md', ROADMAP)
    expect(readRoadmap(root)).toMatchObject({ state: 'ok', found_as: 'documentation/roadmap.md' })
    write('documentation/roadmap.md', '# Roadmap\n\nRM-001 Login\n')
    expect(readRoadmap(root).state).toBe('ids_unparsed')
  })

  it('wrong_case: the name on disk decides, on every file system', () => {
    write('documentation/ROADMAP.md', ROADMAP)
    expect(readRoadmap(root)).toMatchObject({ state: 'wrong_case', found_as: 'documentation/ROADMAP.md', items: [] })
    expect(projectDocHints(root)[0]).toContain("git mv 'documentation/ROADMAP.md' 'documentation/roadmap.md'")
  })

  it('unreadable: a folder in place of the file is not read as "no items"', () => {
    mkdirSync(join(root, 'documentation', 'roadmap.md'), { recursive: true })
    expect(existsSync(join(root, 'documentation', 'roadmap.md'))).toBe(true)
    expect(readRoadmap(root).state).toBe('unreadable')
    expect(projectDocHints(root)[0]).toContain('could not be read')
  })
})

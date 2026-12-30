import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'

function hasGit(): boolean {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

import {
  loadContextHandler,
  type LoadContextOutput,
} from '../../src/tools/load-context.js'
import { statusHandler, type StatusOutput } from '../../src/tools/status.js'
import { fixtureCopy } from '../sandbox.js'

const FIXTURES = fixtureCopy()
const SAMPLE_RSCT = resolve(FIXTURES, 'sample-rsct')
const NO_RSCT = resolve(FIXTURES, 'no-rsct')
const RSCT_NO_BRANCH_KEY = resolve(FIXTURES, 'sample-rsct-universe')

describe('rsct_load_context', () => {
  it('returns a structured snapshot for an rsct project', async () => {
    const out = (await loadContextHandler({ project_root: SAMPLE_RSCT })) as LoadContextOutput

    expect(out.rsct_installed).toBe(true)
    expect(out.project.app_name).toBe('sample-app')
    expect(out.decisions.file_exists).toBe(true)
    expect(out.decisions.premises_count).toBeGreaterThanOrEqual(3)
    expect(out.decisions.adrs_count).toBeGreaterThanOrEqual(5)
    expect(out.decisions.recent_premises[0]?.id).toBe('#3')
    expect(out.decisions.recent_adrs[0]?.id).toBe('ADR-007')
    expect(out.project.protected_branches).toEqual(['main', 'test'])
  })

  it('reports the ENFORCED branch list when .rsct.json omits the key (#50)', async () => {
    const out = (await loadContextHandler({
      project_root: RSCT_NO_BRANCH_KEY,
    })) as LoadContextOutput

    expect(out.rsct_installed).toBe(true)
    expect(out.project.protected_branches).toEqual(['main', 'master', 'test', 'dev'])
  })

  it('reports no protected branches when the project is not rsct-managed (#50)', async () => {
    const out = (await loadContextHandler({ project_root: NO_RSCT })) as LoadContextOutput

    expect(out.rsct_installed).toBe(false)
    expect(out.project.protected_branches).toEqual([])
  })

  it('detects active plan and parses metadata', async () => {
    const out = (await loadContextHandler({ project_root: SAMPLE_RSCT })) as LoadContextOutput

    expect(out.active_plan).not.toBeNull()
    expect(out.active_plan?.slug).toBe('sample-task')
    expect(out.active_plan?.status).toBe('approved')
    expect(out.active_plan?.branch).toBe('feat/sample-task')
  })

  it('reports knowledge category coverage', async () => {
    const out = (await loadContextHandler({ project_root: SAMPLE_RSCT })) as LoadContextOutput

    expect(out.knowledge.directory_exists).toBe(true)
    expect(out.knowledge.categories_present).toContain('business-rules')
    expect(out.knowledge.categories_missing.length).toBeGreaterThan(0)
  })

  it('produces a setup hint when no rsct', async () => {
    const out = (await loadContextHandler({ project_root: NO_RSCT })) as LoadContextOutput

    expect(out.rsct_installed).toBe(false)
    expect(out.active_plan).toBeNull()
    expect(out.decisions.file_exists).toBe(false)
    expect(out.next_action_hints.some((h) => h.includes('/rsct-setup'))).toBe(true)
  })

  it('surfaces the install-drift hint in next_action_hints (parity with rsct_status)', async () => {
    const out = (await loadContextHandler({ project_root: SAMPLE_RSCT })) as LoadContextOutput
    expect(out.next_action_hints.some((h) => /was set up with RSCT v/.test(h))).toBe(true)
  })

  it('does NOT surface the install-drift hint when not an rsct project', async () => {
    const out = (await loadContextHandler({ project_root: NO_RSCT })) as LoadContextOutput
    expect(out.next_action_hints.some((h) => /was set up with RSCT v/.test(h))).toBe(false)
  })

  it('emits the SAME drift hint text as rsct_status (byte-for-byte parity)', async () => {
    const DRIFT = /was set up with RSCT v/
    const lc = (await loadContextHandler({ project_root: SAMPLE_RSCT })) as LoadContextOutput
    const st = (await statusHandler({ project_root: SAMPLE_RSCT })) as StatusOutput
    const lcHint = lc.next_action_hints.find((h) => DRIFT.test(h))
    const stHint = st.hints.find((h) => DRIFT.test(h))
    expect(lcHint).toBeDefined()
    expect(stHint).toBeDefined()
    expect(lcHint).toBe(stHint)
  })

  it('honors decisions_excerpt_count', async () => {
    const out = (await loadContextHandler({
      project_root: SAMPLE_RSCT,
      decisions_excerpt_count: 1,
    })) as LoadContextOutput

    expect(out.decisions.recent_premises.length).toBe(1)
    expect(out.decisions.recent_adrs.length).toBe(1)
  })

  it('rejects out-of-range decisions_excerpt_count', async () => {
    await expect(
      loadContextHandler({ project_root: SAMPLE_RSCT, decisions_excerpt_count: 999 }),
    ).rejects.toThrow()
  })

  it('active_phase is null for the sample fixture (no phase-state.json)', async () => {
    const out = (await loadContextHandler({
      project_root: SAMPLE_RSCT,
    })) as LoadContextOutput
    expect(out.active_phase).toBeNull()
  })
})

describe('rsct_load_context — active_phase block (CAP-2)', () => {
  let tmpRoot: string

  beforeEach(() => {
    tmpRoot = mkdtempSync(join(tmpdir(), 'rsct-lc-phase-'))
    writeFileSync(
      join(tmpRoot, '.rsct.json'),
      JSON.stringify({
        rsct_version: '1.0.0',
        app: { name: 'test', org: 'test' },
      }),
      'utf8',
    )
  })

  afterEach(() => {
    if (existsSync(tmpRoot)) {
      rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  function writePhaseStateFile(state: Record<string, unknown>): void {
    mkdirSync(join(tmpRoot, '.rsct'), { recursive: true })
    writeFileSync(
      join(tmpRoot, '.rsct', 'phase-state.json'),
      JSON.stringify(state),
      'utf8',
    )
  }

  it('returns null when phase-state.json is absent', async () => {
    const out = (await loadContextHandler({
      project_root: tmpRoot,
    })) as LoadContextOutput
    expect(out.active_phase).toBeNull()
  })

  it('returns null when phase-state.json has no phase field', async () => {
    writePhaseStateFile({ spec_slug: 'foo' })
    const out = (await loadContextHandler({
      project_root: tmpRoot,
    })) as LoadContextOutput
    expect(out.active_phase).toBeNull()
  })

  it('populates active_phase when phase-state has a phase (no verification)', async () => {
    writePhaseStateFile({
      phase: 'spec',
      spec_slug: 'feat-foo',
      started_at: '2026-06-07T10:00:00.000Z',
      scope_globs: ['src/**/*.ts'],
    })
    const out = (await loadContextHandler({
      project_root: tmpRoot,
    })) as LoadContextOutput
    expect(out.active_phase).not.toBeNull()
    expect(out.active_phase?.phase).toBe('spec')
    expect(out.active_phase?.spec_slug).toBe('feat-foo')
    expect(out.active_phase?.scope_globs).toEqual(['src/**/*.ts'])
    expect(out.active_phase?.verification).toBeNull()
  })

  it('populates active_phase.verification when phase=verification', async () => {
    writePhaseStateFile({
      phase: 'verification',
      spec_slug: 'feat-bar',
      verification: {
        spec_ref: 'feat-bar',
        spec_tier: 'standard',
        declared_paths: ['src/a.ts'],
        findings: [
          { id: 'v-gap-1', severity: 'address-now' },
          { id: 'v-forgotten-1', severity: 'defer' },
        ],
        started_at: '2026-06-07T11:00:00.000Z',
      },
    })
    const out = (await loadContextHandler({
      project_root: tmpRoot,
    })) as LoadContextOutput
    expect(out.active_phase?.verification).not.toBeNull()
    expect(out.active_phase?.verification?.spec_ref).toBe('feat-bar')
    expect(out.active_phase?.verification?.spec_tier).toBe('standard')
    expect(out.active_phase?.verification?.findings_count).toBe(2)
    expect(out.active_phase?.verification?.started_at).toBe(
      '2026-06-07T11:00:00.000Z',
    )
  })

  it('emits a hint when the verification phase is active', async () => {
    writePhaseStateFile({
      phase: 'verification',
      spec_slug: 'feat-baz',
      verification: {
        spec_ref: 'feat-baz',
        spec_tier: 'complex',
        findings: [{ id: 'v-1' }],
      },
    })
    const out = (await loadContextHandler({
      project_root: tmpRoot,
    })) as LoadContextOutput
    expect(
      out.next_action_hints.some(
        (h) =>
          h.includes('Active phase: verification') &&
          h.includes('feat-baz'),
      ),
    ).toBe(true)
  })
})

describe('rsct_load_context — decisions at bootstrap (#49)', () => {
  let root: string

  const writeDecisions = (content: string): void => {
    mkdirSync(join(root, 'documentation'), { recursive: true })
    writeFileSync(join(root, 'documentation', 'decisions.md'), content, 'utf8')
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'rsct-lc-dec-'))
    writeFileSync(
      join(root, '.rsct.json'),
      JSON.stringify({ rsct_version: '1.0.0', app: { name: 'test', org: 'test' } }),
      'utf8',
    )
  })
  afterEach(() => {
    if (existsSync(root)) rmSync(root, { recursive: true, force: true })
  })

  it('returns the ADRs of a project whose file uses `##` and a colon', async () => {
    writeDecisions(
      [
        '# Architectural decisions',
        '',
        '## Durable architectural decisions (ADRs)',
        '',
        '## ADR-001: Postgres over Mongo',
        'Relational integrity outweighed schema flexibility.',
        '',
        '## ADR-002 – Tenants never share a schema',
        'Hard multi-tenancy boundary.',
        '',
        '## #1 — Append-only ledger',
        'Financial events are immutable once committed.',
      ].join('\n'),
    )

    const out = (await loadContextHandler({ project_root: root })) as LoadContextOutput
    expect(out.decisions.file_exists).toBe(true)
    expect(out.decisions.adrs_count).toBe(2)
    expect(out.decisions.premises_count).toBe(1)
    expect(out.decisions.recent_adrs.map((a) => a.id)).toContain('ADR-001')
    expect(out.next_action_hints.some((h) => h.includes('no premise or ADR heading'))).toBe(false)
  })

  it('flags a file that mentions decision ids but parses to nothing', async () => {
    writeDecisions('# Decisions\n\n#### ADR-001 -- wrong level, wrong separator\nBody.\n')

    const out = (await loadContextHandler({ project_root: root })) as LoadContextOutput
    expect(out.decisions.adrs_count).toBe(0)
    expect(out.next_action_hints.some((h) => h.includes('mentions decision ids'))).toBe(true)
  })

  it('flags a decisions.md that exists but cannot be read', async () => {
    mkdirSync(join(root, 'documentation', 'decisions.md'), { recursive: true })

    const out = (await loadContextHandler({ project_root: root })) as LoadContextOutput
    expect(out.decisions.file_exists).toBe(true)
    expect(out.next_action_hints.some((h) => h.includes('could not be read'))).toBe(true)
  })

  it('stays silent on a scaffold with prose but no decision ids', async () => {
    writeDecisions('# Architectural decisions\n\n## Firm premises\n\n## ADRs\n')

    const out = (await loadContextHandler({ project_root: root })) as LoadContextOutput
    expect(out.next_action_hints.some((h) => h.includes('mentions decision ids'))).toBe(false)
  })
})

describe.skipIf(!hasGit())('rsct_load_context — protected-branch hint (#50)', () => {
  let root: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'rsct-lc-branch-'))
    const git = (args: string[]): void => {
      execFileSync('git', args, { cwd: root, stdio: 'ignore' })
    }
    git(['init', '-q'])
    git(['config', 'user.email', 't@t.t'])
    git(['config', 'user.name', 't'])
    writeFileSync(join(root, 'README.md'), '# app\n')
    git(['add', 'README.md'])
    git(['commit', '-qm', 'init'])
    git(['branch', '-M', 'main'])
    writeFileSync(
      join(root, '.rsct.json'),
      JSON.stringify({ rsct_version: '1.0.0', app: { name: 'test', org: 'test' } }),
      'utf8',
    )
  })
  afterEach(() => {
    if (existsSync(root)) rmSync(root, { recursive: true, force: true })
  })

  it('warns on `main` even though .rsct.json declares no protected branches', async () => {
    const out = (await loadContextHandler({ project_root: root })) as LoadContextOutput
    expect(out.git.branch).toBe('main')
    expect(out.next_action_hints.some((h) => h.includes("On the protected branch 'main'"))).toBe(
      true,
    )
  })
})

describe('rsct_load_context — the §0 bootstrap report (#53)', () => {
  const roots: string[] = []
  const BOOTSTRAP = /§0|bootstrap/i

  function project(state?: Record<string, unknown>): string {
    const dir = mkdtempSync(join(tmpdir(), 'rsct-lc-bs-'))
    roots.push(dir)
    writeFileSync(
      join(dir, '.rsct.json'),
      JSON.stringify({ rsct_version: '1.0.0', app: { name: 't', org: 't' } }),
      'utf8',
    )
    mkdirSync(join(dir, '.rsct'), { recursive: true })
    if (state !== undefined) {
      writeFileSync(
        join(dir, '.rsct', 'phase-state.json'),
        JSON.stringify(state),
        'utf8',
      )
    }
    return dir
  }

  afterEach(() => {
    while (roots.length > 0) {
      rmSync(roots.pop()!, { recursive: true, force: true })
    }
  })

  it('reports a MISSING marker on the first call, having established the baseline', async () => {
    const root = project()
    const out = (await loadContextHandler({ project_root: root })) as LoadContextOutput
    expect(
      out.next_action_hints.some((h) =>
        h.includes('No §0 bootstrap marker was on record'),
      ),
      'mutation: the marker evaluated after the stamp, so it always reads fresh',
    ).toBe(true)
    const stamped = JSON.parse(
      readFileSync(join(root, '.rsct', 'phase-state.json'), 'utf8'),
    ).bootstrap_at
    expect(Date.now() - new Date(stamped).getTime(), 'mutation: the stampBootstrapMarker call deleted').toBeLessThan(60_000)
  })

  it('reports a STALE marker with its age, and stays silent on a fresh one', async () => {
    const stale = project({
      bootstrap_at: new Date(Date.now() - 5 * 60 * 60 * 1000).toISOString(),
    })
    const staleOut = (await loadContextHandler({
      project_root: stale,
    })) as LoadContextOutput
    const line = staleOut.next_action_hints.find((h) =>
      h.includes('§0 was last recorded'),
    )
    expect(line).toBeDefined()
    expect(line).toContain('re-read plan, decisions and knowledge')
    const stamped = JSON.parse(
      readFileSync(join(stale, '.rsct', 'phase-state.json'), 'utf8'),
    ).bootstrap_at
    expect(Date.now() - new Date(stamped).getTime(), 'mutation: stampBootstrapMarker keeps an existing bootstrap_at').toBeLessThan(60_000)

    const fresh = project({ bootstrap_at: new Date().toISOString() })
    const freshOut = (await loadContextHandler({
      project_root: fresh,
    })) as LoadContextOutput
    expect(freshOut.next_action_hints.some((h) => BOOTSTRAP.test(h))).toBe(false)
  })

  it('does NOT write over an unparseable phase-state.json, and says the flag stayed', async () => {
    const root = project()
    const corrupt = '{"plan_authorization": {"plan_slug": "feat-x"}, '
    writeFileSync(join(root, '.rsct', 'phase-state.json'), corrupt, 'utf8')

    const out = (await loadContextHandler({ project_root: root })) as LoadContextOutput
    expect(readFileSync(join(root, '.rsct', 'phase-state.json'), 'utf8'), 'mutation: stamped anyway on a parse error').toBe(corrupt)
    expect(
      out.next_action_hints.some(
        (h) =>
          h.includes('could not be parsed') && h.includes('was NOT cleared'),
      ),
    ).toBe(true)
  })

  it('says context_stale was NOT cleared when the write does not land', async () => {
    const root = project({
      context_stale: { since: '2026-06-07T12:00:00.000Z', reason: 'plan_closed' },
    })
    mkdirSync(join(root, '.rsct', 'phase-state.lock'), { recursive: true })

    const out = (await loadContextHandler({ project_root: root })) as LoadContextOutput
    expect(
      out.next_action_hints.some(
        (h) =>
          h.includes('re-bootstrap flag (context_stale) was NOT cleared') &&
          h.includes('managed edits stay blocked'),
      ),
      'mutation: the context_stale branch dropped from the write-failure path',
    ).toBe(true)
    const after = JSON.parse(
      readFileSync(join(root, '.rsct', 'phase-state.json'), 'utf8'),
    )
    expect(after.context_stale, 'control: the flag really is still on disk').toBeDefined()
  })

  it('clears context_stale on a successful load — the D4 obligation is discharged', async () => {
    const root = project({
      phase: 'code',
      context_stale: { since: '2026-06-07T12:00:00.000Z', reason: 'plan_closed' },
    })
    const out = (await loadContextHandler({ project_root: root })) as LoadContextOutput
    const after = JSON.parse(
      readFileSync(join(root, '.rsct', 'phase-state.json'), 'utf8'),
    )
    expect(after.context_stale, 'mutation: readThenStampBootstrap drops opts, so clearStale is lost').toBeUndefined()
    expect(after.phase, 'control: the rest of the state survived').toBe('code')
    expect(
      out.next_action_hints.some((h) => h.includes('re-bootstrap flag')),
    ).toBe(false)
  })

  it('does NOT claim a re-bootstrap block when no flag was set', async () => {
    const root = project()
    mkdirSync(join(root, '.rsct', 'phase-state.lock'), { recursive: true })

    const out = (await loadContextHandler({ project_root: root })) as LoadContextOutput
    expect(
      out.next_action_hints.some((h) => h.includes('could not be written')),
      'control: the write really failed, so the branch was reached',
    ).toBe(true)
    expect(
      out.next_action_hints.some((h) => h.includes('re-bootstrap flag')),
      'mutation: the context_stale sub-hint shown with no flag set',
    ).toBe(false)
  })

  it('reports a locked phase-state in its own voice', async () => {
    const root = project({ bootstrap_at: new Date().toISOString() })
    writeFileSync(
      join(root, '.rsct', 'phase-state.lock'),
      JSON.stringify({ session_id: 'peer', locked_at: new Date().toISOString() }),
      'utf8',
    )
    const out = (await loadContextHandler({ project_root: root })) as LoadContextOutput
    const line = out.next_action_hints.find((h) =>
      h.includes('holds .rsct/phase-state.lock'),
    )
    expect(line).toBeDefined()
    expect(line, 'mutation: the status wording copied, or the locked branch dropped').toContain('the next rsct_load_context records it')
  })

  it('says nothing about §0 in a project that is not rsct-managed', async () => {
    const root = mkdtempSync(join(tmpdir(), 'rsct-lc-nofile-'))
    roots.push(root)
    const out = (await loadContextHandler({
      project_root: root,
    })) as LoadContextOutput
    expect(out.rsct_installed, 'control: the project really is not rsct-managed').toBe(false)
    expect(out.next_action_hints.some((h) => BOOTSTRAP.test(h))).toBe(false)
    expect(existsSync(join(root, '.rsct', 'phase-state.json')), 'mutation: the rsct_installed guard around the evaluate dropped').toBe(false)
  })

  it('agrees with rsct_status on the same state — same verdict, different voice', async () => {
    const seed = new Date(Date.now() - 5 * 60 * 60 * 1000).toISOString()
    const a = project({ bootstrap_at: seed })
    const b = project({ bootstrap_at: seed })

    const statusOut = (await statusHandler({ project_root: a })) as StatusOutput
    const loadOut = (await loadContextHandler({ project_root: b })) as LoadContextOutput

    const age = (hints: string[]): number => {
      const line = hints.find((h) => h.includes('§0 was last recorded'))
      expect(line, 'both tools must report the stale marker').toBeDefined()
      return Number(/last recorded (\d+) min ago/.exec(line ?? '')?.[1])
    }
    const statusAge = age(statusOut.hints)
    const loadAge = age(loadOut.next_action_hints)
    expect(statusAge).toBeGreaterThanOrEqual(298)
    expect(statusAge).toBeLessThanOrEqual(302)
    expect(Math.abs(statusAge - loadAge), 'mutation: the order or the threshold changed in one tool only').toBeLessThanOrEqual(1)
  })
})

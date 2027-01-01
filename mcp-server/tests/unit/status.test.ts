import { describe, it, expect, afterEach } from 'vitest'
import { execFileSync } from 'node:child_process'
import { resolve, join } from 'node:path'
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { statusHandler, type StatusOutput } from '../../src/tools/status.js'
import type { GitState } from '../../src/lib/git.js'
import type { UpdateOptions } from '../../src/lib/update-check.js'
import { RSCT_MCP_VERSION } from '../../src/lib/version.js'
import { fixtureCopy } from '../sandbox.js'

const NO_GIT: GitState = { available: false, branch: null, head_sha: null, is_clean: null, failure: null }
const status = (input: unknown, deps: Parameters<typeof statusHandler>[1] = {}) =>
  statusHandler(input, { gitStateOverride: NO_GIT, ...deps })

const FIXTURES = fixtureCopy()
const SAMPLE_RSCT = resolve(FIXTURES, 'sample-rsct')
const NO_RSCT = resolve(FIXTURES, 'no-rsct')
const RSCT_NO_BRANCH_KEY = resolve(FIXTURES, 'sample-rsct-universe')

describe('rsct_status', () => {
  it('reports rsct_installed=true and reads .rsct.json on an rsct project', async () => {
    const out = (await status({ project_root: SAMPLE_RSCT })) as StatusOutput

    expect(out.rsct_installed).toBe(true)
    expect(out.project.app_name).toBe('sample-app')
    expect(out.project.org_slug).toBe('sample-org')
    expect(out.project.rsct_version).toBe('1.0.0')
    expect(out.project.protected_branches).toEqual(['main', 'test'])
    expect(out.project.test_framework).toBe('JUnit 5')
    expect(out.mcp_server.name).toBe('rsct-mcp')
  })

  it('reports rsct_installed=false and surfaces a setup hint when no .rsct.json', async () => {
    const out = (await status({ project_root: NO_RSCT })) as StatusOutput

    expect(out.rsct_installed).toBe(false)
    expect(out.project.app_name).toBeNull()
    expect(out.project.protected_branches).toEqual([])
    expect(out.hints.some((h) => h.includes('/rsct-setup'))).toBe(true)
  })

  it('reports the ENFORCED branch list when .rsct.json omits the key (#50)', async () => {
    const out = (await status({ project_root: RSCT_NO_BRANCH_KEY })) as StatusOutput

    expect(out.rsct_installed).toBe(true)
    expect(out.project.protected_branches, 'mutation: the raw config read instead of the enforced list').toEqual(['main', 'master', 'test', 'dev'])
  })

  it('always includes mcp_server metadata', async () => {
    const out = (await status({})) as StatusOutput
    expect(out.mcp_server).toEqual({
      name: 'rsct-mcp',
      version: RSCT_MCP_VERSION,
    })
  })

  it('rejects unknown input keys (zod strict)', async () => {
    await expect(status({ unknown_key: 'x' })).rejects.toThrow()
  })

  const NEWER_TAG = `v${Number(RSCT_MCP_VERSION.split('.')[0]) + 1}.0.0`
  const seedHome = (data: Record<string, unknown>): string => {
    const h = mkdtempSync(join(tmpdir(), 'rsct-status-upd-'))
    mkdirSync(join(h, '.rsct'), { recursive: true })
    writeFileSync(join(h, '.rsct', 'update-check.json'), JSON.stringify(data))
    return h
  }
  const readHome = (h: string): Record<string, unknown> =>
    JSON.parse(readFileSync(join(h, '.rsct', 'update-check.json'), 'utf8'))
  const NOW = 1_000_000_000_000
  const FRESH = { last_checked: new Date(NOW).toISOString(), last_attempt: new Date(NOW).toISOString() }
  const upd = (h: string): { update: UpdateOptions } => ({
    update: { home: h, now: NOW, env: {}, fetcher: async () => ({ ok: true, json: async () => ({}) }) },
  })

  it('surfaces an update hint when the cache shows a newer release', async () => {
    const h = seedHome({ consent: 'yes', latest_tag: NEWER_TAG, ...FRESH })
    try {
      const out = (await status({ project_root: SAMPLE_RSCT }, upd(h))) as StatusOutput
      expect(out.hints.some((x) => /newer RSCT release/.test(x))).toBe(true)
    } finally {
      rmSync(h, { recursive: true, force: true })
    }
  })

  it('decline_update records the tag and suppresses the hint in the SAME call', async () => {
    const h = seedHome({ consent: 'yes', latest_tag: NEWER_TAG, ...FRESH })
    try {
      const out = (await status(
        { project_root: SAMPLE_RSCT, decline_update: NEWER_TAG },
        upd(h),
      )) as StatusOutput
      expect(out.hints.some((x) => /newer RSCT release/.test(x))).toBe(false)
      expect(out.hints.some((x) => /declined — it will not be raised again/.test(x))).toBe(true)
      expect(readHome(h).declined_tags).toEqual([NEWER_TAG.replace(/^v/, '')])
    } finally {
      rmSync(h, { recursive: true, force: true })
    }
  })

  it('decline_update for a release that is not on offer is rejected, not recorded', async () => {
    const h = seedHome({ consent: 'yes', latest_tag: NEWER_TAG, ...FRESH })
    try {
      const out = (await status(
        { project_root: SAMPLE_RSCT, decline_update: 'v99.99.99' },
        upd(h),
      )) as StatusOutput
      expect(out.hints.some((x) => /Decline ignored/.test(x))).toBe(true)
      expect(out.hints.some((x) => /newer RSCT release/.test(x)), 'control: the release is still offered').toBe(true)
      expect(readHome(h).declined_tags).toBeUndefined()
    } finally {
      rmSync(h, { recursive: true, force: true })
    }
  })

  it('update_check "off" silences everything without pitching how to undo it', async () => {
    const h = seedHome({ latest_tag: NEWER_TAG, ...FRESH })
    try {
      const out = (await status(
        { project_root: SAMPLE_RSCT, update_check: 'off' },
        upd(h),
      )) as StatusOutput
      expect(out.hints.some((x) => /newer RSCT release/.test(x))).toBe(false)
      expect(out.hints.some((x) => /update check is OFF on this machine/.test(x))).toBe(false)
      expect(out.hints.some((x) => /Update check turned OFF/.test(x))).toBe(true)
      expect(readHome(h).consent).toBe('no')
    } finally {
      rmSync(h, { recursive: true, force: true })
    }
  })

  it('tolerates unrecognized update_check values instead of throwing', async () => {
    const h = seedHome({ consent: 'yes', latest_tag: NEWER_TAG, ...FRESH })
    try {
      for (const value of ['true', 'yes', '', 'garbage', true, 1]) {
        const out = (await status(
          { project_root: SAMPLE_RSCT, update_check: value },
          upd(h),
        )) as StatusOutput
        expect(out.rsct_installed, 'control: the call still succeeded').toBe(true)
        expect(out.hints.some((x) => /Ignored update_check/.test(x))).toBe(true)
      }
      expect(readHome(h).consent, 'control: no ignored value changed the consent').toBe('yes')
    } finally {
      rmSync(h, { recursive: true, force: true })
    }
  })

  it('accepts update_check case-insensitively', async () => {
    const h = seedHome({ consent: 'no', latest_tag: NEWER_TAG, ...FRESH })
    try {
      const out = (await status(
        { project_root: SAMPLE_RSCT, update_check: ' On ' },
        upd(h),
      )) as StatusOutput
      expect(out.hints.some((x) => /Update check turned ON/.test(x))).toBe(true)
      expect(readHome(h).consent, 'mutation: .trim().toLowerCase() dropped, so the value is ignored').toBe('yes')
    } finally {
      rmSync(h, { recursive: true, force: true })
    }
  })

  it('says so when RSCT_UPDATE_CHECK overrides the setting it was just asked to change', async () => {
    const h = seedHome({ consent: 'no', latest_tag: NEWER_TAG, ...FRESH })
    try {
      const out = (await status({ project_root: SAMPLE_RSCT, update_check: 'on' }, {
        update: { home: h, now: NOW, env: { RSCT_UPDATE_CHECK: 'off' } },
      })) as StatusOutput
      expect(out.hints.some((x) => /takes precedence/.test(x)), 'mutation: "turned ON" confirmed while the environment switch keeps it off').toBe(true)
      expect(out.hints.some((x) => /newer RSCT release/.test(x))).toBe(false)
    } finally {
      rmSync(h, { recursive: true, force: true })
    }
  })

  it('a corrupt cache reports the real cause and never throws out of the tool', async () => {
    const h = mkdtempSync(join(tmpdir(), 'rsct-status-upd-'))
    try {
      mkdirSync(join(h, '.rsct'), { recursive: true })
      writeFileSync(join(h, '.rsct', 'update-check.json'), '{ not valid json')
      const out = (await status(
        { project_root: SAMPLE_RSCT, decline_update: NEWER_TAG },
        upd(h),
      )) as StatusOutput
      expect(out.rsct_installed).toBe(true)
      expect(out.hints.some((x) => /cannot be read or parsed/.test(x))).toBe(true)
    } finally {
      rmSync(h, { recursive: true, force: true })
    }
  })

  it('the global update-check kill switch is actually in force', () => {
    expect(process.env.RSCT_UPDATE_CHECK, 'mutation: tests/setup.ts deleted, renamed or no longer setting the switch').toBe('off')
  })

  it('includes a worktree block and ties the linked-worktree hint to it', async () => {
    const out = (await status({ project_root: SAMPLE_RSCT })) as StatusOutput
    expect(out.worktree).toBeDefined()
    expect(typeof out.worktree.is_worktree).toBe('boolean')
    expect(out.hints.some((h) => h.includes('linked git worktree'))).toBe(
      out.worktree.is_worktree,
    )
  })

  const DRIFT = /was set up with RSCT v/

  it('surfaces an install-drift hint when the project version is behind the binary', async () => {
    const out = (await status({ project_root: SAMPLE_RSCT })) as StatusOutput
    expect(out.hints.some((h) => DRIFT.test(h)), 'the sample fixture is stamped 1.0.0, behind the running binary').toBe(true)
  })

  it('does NOT surface an install-drift hint when not an rsct project', async () => {
    const out = (await status({ project_root: NO_RSCT })) as StatusOutput
    expect(out.hints.some((h) => DRIFT.test(h))).toBe(false)
  })

  it('does NOT surface an install-drift hint when the project version equals the binary', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rsct-drift-eq-'))
    try {
      writeFileSync(
        join(dir, '.rsct.json'),
        JSON.stringify({ rsct_version: RSCT_MCP_VERSION, app: { name: 'a', org: 'o' } }),
      )
      const out = (await status({ project_root: dir })) as StatusOutput
      expect(out.rsct_installed, 'control: the config was accepted, so the silence is not vacuous').toBe(true)
      expect(out.hints.some((h) => DRIFT.test(h))).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('escalates to a SECURITY hint when the enforcement scripts are absent', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rsct-drift-sec-'))
    try {
      writeFileSync(
        join(dir, '.rsct.json'),
        JSON.stringify({ rsct_version: RSCT_MCP_VERSION, app: { name: 'a', org: 'o' } }),
      )
      const out = (await status({ project_root: dir })) as StatusOutput
      expect(out.hints.some((h) => DRIFT.test(h))).toBe(false)
      const sec = out.hints.find((h) => h.includes('SECURITY'))
      expect(sec).toBeDefined()
      expect(sec).toContain('sanitize-permissions.js is not installed')
      expect(sec).toContain('edit-scope-guard.js is not installed')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('does NOT surface an install-drift hint when the project version is newer than the binary', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rsct-drift-new-'))
    try {
      writeFileSync(
        join(dir, '.rsct.json'),
        JSON.stringify({ rsct_version: '999.0.0', app: { name: 'a', org: 'o' } }),
      )
      const out = (await status({ project_root: dir })) as StatusOutput
      expect(out.rsct_installed, 'control: the config was accepted, so the silence is not vacuous').toBe(true)
      expect(out.hints.some((h) => DRIFT.test(h))).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('rsct_status — the §0 bootstrap report (#53)', () => {
  const roots: string[] = []
  const BOOTSTRAP = /§0|bootstrap/i

  function project(state?: Record<string, unknown>): string {
    const root = mkdtempSync(join(tmpdir(), 'rsct-status-bs-'))
    roots.push(root)
    writeFileSync(
      join(root, '.rsct.json'),
      JSON.stringify({ rsct_version: '1.0.0', app: { name: 't', org: 't' } }),
      'utf8',
    )
    mkdirSync(join(root, '.rsct'), { recursive: true })
    if (state !== undefined) {
      writeFileSync(
        join(root, '.rsct', 'phase-state.json'),
        JSON.stringify(state),
        'utf8',
      )
    }
    return root
  }

  const readState = (root: string): Record<string, unknown> =>
    JSON.parse(readFileSync(join(root, '.rsct', 'phase-state.json'), 'utf8'))

  afterEach(() => {
    while (roots.length > 0) {
      rmSync(roots.pop()!, { recursive: true, force: true })
    }
  })

  it('reports a MISSING marker on the first call, having recorded one', async () => {
    const root = project()
    const out = (await status({ project_root: root })) as StatusOutput
    expect(
      out.hints.some((h) => h.includes('No §0 bootstrap marker was on record')),
      'mutation: the marker evaluated after the stamp, so it always reads fresh',
    ).toBe(true)

    const stamped = readState(root).bootstrap_at
    expect(typeof stamped, 'mutation: the stampBootstrapMarker call deleted').toBe('string')
    const ageMs = Date.now() - new Date(stamped as string).getTime()
    expect(Number.isNaN(ageMs)).toBe(false)
    expect(ageMs).toBeLessThan(60_000)
  })

  it('reports a STALE marker with its age, and stays silent on a fresh one', async () => {
    const stale = project({
      bootstrap_at: new Date(Date.now() - 5 * 60 * 60 * 1000).toISOString(),
    })
    const staleOut = (await status({ project_root: stale })) as StatusOutput
    const line = staleOut.hints.find((h) => h.includes('§0 was last recorded'))
    expect(line).toBeDefined()
    expect(line).toContain('this rsct_status call refreshed it')
    const minutes = Number(/last recorded (\d+) min ago/.exec(line ?? '')?.[1])
    expect(minutes).toBeGreaterThanOrEqual(298)
    expect(minutes).toBeLessThanOrEqual(302)
    expect(
      Date.now() - new Date(readState(stale).bootstrap_at as string).getTime(),
      'mutation: stampBootstrapMarker keeps an existing bootstrap_at, so "refreshed it" is false',
    ).toBeLessThan(60_000)

    const fresh = project({ bootstrap_at: new Date().toISOString() })
    const freshOut = (await status({ project_root: fresh })) as StatusOutput
    expect(freshOut.hints.some((h) => BOOTSTRAP.test(h))).toBe(false)
  })

  it('flags a bootstrap_at that is not a parseable timestamp', async () => {
    const root = project({ bootstrap_at: 'not-a-timestamp' })
    const out = (await status({ project_root: root })) as StatusOutput
    expect(
      out.hints.some(
        (h) =>
          h.includes('is not a parseable timestamp') && h.includes('not-a-timestamp'),
      ),
      'mutation: the two missing branches collapsed, so a corrupt value reads as never recorded',
    ).toBe(true)
    expect(readState(root).bootstrap_at, 'mutation: stampBootstrapMarker keeps an existing bootstrap_at').not.toBe('not-a-timestamp')
  })

  it('never throws or floods hints on a junk bootstrap_at value', async () => {
    const throws = project({ bootstrap_at: { length: 100 } })
    const out = (await status({ project_root: throws })) as StatusOutput
    expect(out.rsct_installed, 'control: the call returned past an object with a numeric length').toBe(true)

    const flood = project({ bootstrap_at: 'x'.repeat(5000) })
    const floodOut = (await status({ project_root: flood })) as StatusOutput
    const line = floodOut.hints.find((h) => h.includes('not a parseable timestamp'))
    expect(line).toBeDefined()
    expect(line!.length, 'mutation: truncateForHint deleted').toBeLessThan(300)
  })

  it('does NOT write over an unparseable phase-state.json, and says why', async () => {
    const root = project()
    const corrupt = '{"plan_authorization": {"plan_slug": "feat-x"}, '
    writeFileSync(join(root, '.rsct', 'phase-state.json'), corrupt, 'utf8')

    const out = (await status({ project_root: root })) as StatusOutput
    expect(readFileSync(join(root, '.rsct', 'phase-state.json'), 'utf8'), 'mutation: stamped anyway on a parse error').toBe(corrupt)
    expect(
      out.hints.some(
        (h) =>
          h.includes('could not be parsed') &&
          h.includes('deliberately NOT written'),
      ),
    ).toBe(true)
  })

  it('reports a locked phase-state without claiming it refreshed anything', async () => {
    const root = project({ bootstrap_at: new Date().toISOString() })
    writeFileSync(
      join(root, '.rsct', 'phase-state.lock'),
      JSON.stringify({ session_id: 'peer', locked_at: new Date().toISOString() }),
      'utf8',
    )
    const out = (await status({ project_root: root })) as StatusOutput
    const lockHint = out.hints.find((h) => h.includes('holds .rsct/phase-state.lock'))
    expect(lockHint, 'control: the lock really held the write off').toBeDefined()
    expect(lockHint).toContain('was not recorded')
    expect(out.hints.some((h) => h.includes('refreshed it')), 'mutation: the !write.ok branch dropped').toBe(false)
  })

  it('reports a failed write, and does not claim to have recorded the marker', async () => {
    const root = project()
    mkdirSync(join(root, '.rsct', 'phase-state.lock'), { recursive: true })

    const out = (await status({ project_root: root })) as StatusOutput
    expect(
      out.hints.some((h) =>
        h.includes('keep reporting bootstrap as missing or stale'),
      ),
    ).toBe(true)
    expect(
      out.hints.some((h) => h.includes('could not record one (see below)')),
    ).toBe(true)
    expect(
      out.hints.some((h) => h.includes('recorded one, so the session')),
      'mutation: the !write.ok branch dropped',
    ).toBe(false)
    expect(existsSync(join(root, '.rsct', 'phase-state.json')), 'control: the write really failed').toBe(false)
  })

  it('does not claim downstream gates will warn when the marker is still fresh', async () => {
    const root = project({ bootstrap_at: new Date().toISOString() })
    mkdirSync(join(root, '.rsct', 'phase-state.lock'), { recursive: true })

    const out = (await status({ project_root: root })) as StatusOutput
    const line = out.hints.find((h) => h.includes('could not be written'))
    expect(line).toBeDefined()
    expect(line).toContain('still stands')
    expect(
      out.hints.some((h) =>
        h.includes('keep reporting bootstrap as missing or stale'),
      ),
      'mutation: the consequence clause made unconditional (markerFresh dropped)',
    ).toBe(false)
  })

  it('says nothing about §0 in a project that is not rsct-managed', async () => {
    const root = mkdtempSync(join(tmpdir(), 'rsct-status-nofile-'))
    roots.push(root)
    const out = (await status({ project_root: root })) as StatusOutput
    expect(out.rsct_installed, 'control: the project really is not rsct-managed').toBe(false)
    expect(out.hints.some((h) => h.includes('/rsct-setup'))).toBe(true)
    expect(out.hints.some((h) => BOOTSTRAP.test(h)), 'mutation: the rsct_installed guard around the evaluate dropped').toBe(false)
    expect(existsSync(join(root, '.rsct', 'phase-state.json')), 'mutation: the rsct_installed guard around the evaluate dropped').toBe(false)
  })
})

describe('rsct_status — the git state it reports', () => {
  it('reports an injected git state instead of reading git, and builds its hints from it', async () => {
    const injected: GitState = { available: true, branch: 'main', head_sha: 'abc1234', is_clean: false, failure: null }
    const out = (await statusHandler({ project_root: SAMPLE_RSCT }, { gitStateOverride: injected })) as StatusOutput
    expect(out.git, 'mutation: the handler ignores gitStateOverride').toEqual(injected)
    expect(out.hints.some((h) => h.includes("protected branch 'main'"))).toBe(true)
    expect(out.hints.some((h) => h.includes('uncommitted changes'))).toBe(true)
  })

  it('reads git for real when nothing is injected', async () => {
    const root = mkdtempSync(join(tmpdir(), 'rsct-status-git-'))
    try {
      const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
      git('init', '-q')
      git('config', 'user.email', 'test@example.com')
      git('config', 'user.name', 'Test')
      writeFileSync(join(root, 'a.txt'), 'a\n')
      git('add', '-A')
      git('commit', '-q', '-m', 'fixture')
      const out = (await statusHandler({ project_root: root })) as StatusOutput
      expect(out.git, 'mutation: the default no longer calls readGitState').toEqual({
        available: true,
        branch: git('symbolic-ref', '--short', 'HEAD'),
        head_sha: git('rev-parse', '--short', 'HEAD'),
        is_clean: true,
        failure: null,
      })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync, readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { headStaleness } from '../../src/lib/phase-scope.js'
import { getHeadSha, getHeadShaFull } from '../../src/lib/git.js'
import { phaseReviewStartHandler } from '../../src/tools/phase-review-start.js'
import { phaseReviewCompleteHandler } from '../../src/tools/phase-review-complete.js'

let tmpRoot: string
const FIXED_NOW = new Date('2026-06-07T18:00:00.000Z')
const VALID_TS = '2026-06-07T17:59:45.000Z'

beforeEach(() => {
  tmpRoot = mkdtempSync(join(tmpdir(), 'rsct-hs-'))
  mkdirSync(join(tmpRoot, '.rsct'), { recursive: true })
  writeFileSync(join(tmpRoot, '.rsct.json'), JSON.stringify({ version: '1' }), 'utf8')
})
afterEach(() => {
  if (existsSync(tmpRoot)) rmSync(tmpRoot, { recursive: true, force: true })
})

const SHA_A = 'a'.repeat(40)
const SHA_B = 'b'.repeat(40)

describe('two sha contracts, kept separate on purpose', () => {
  it('T-sha — getHeadShaFull asks git for the full HEAD', () => {
    const seen: string[][] = []
    const sha = getHeadShaFull('/anywhere', (_root, args) => {
      seen.push(args)
      return { ok: true, stdout: `${SHA_A}\n`, stderr: '', exitCode: 0 }
    })
    expect(seen, 'mutation: getHeadShaFull passes --short').toEqual([['rev-parse', 'HEAD']])
    expect(sha).toBe(SHA_A)
    expect(sha).toHaveLength(40)
  })

  it('T-sha-split — getHeadSha stays SHORT, so one audit field keeps one width', () => {
    const seen: string[][] = []
    getHeadSha('/anywhere', (_root, args) => {
      seen.push(args)
      return { ok: true, stdout: 'abc1234\n', stderr: '', exitCode: 0 }
    })
    expect(seen, 'mutation: getHeadSha widened to rev-parse HEAD').toEqual([['rev-parse', '--short', 'HEAD']])
  })

  it('T-sha-b — both degrade to null outside a repo, never to an empty string', () => {
    for (const fn of [getHeadSha, getHeadShaFull]) {
      expect(fn('/x', () => ({ ok: false, stdout: '', stderr: 'fatal', exitCode: 128 })), 'mutation: an empty string returned on failure').toBeNull()
      expect(fn('/x', () => ({ ok: true, stdout: '\n', stderr: '', exitCode: 0 })), 'mutation: an empty string returned on failure').toBeNull()
    }
  })

  it('T-sha-c — the stamp costs exactly one git invocation', () => {
    let calls = 0
    getHeadShaFull('/x', () => {
      calls++
      return { ok: true, stdout: SHA_A, stderr: '', exitCode: 0 }
    })
    expect(calls, 'mutation: the stamp read through readGitState, four spawns').toBe(1)
  })
})

describe('headStaleness — marks, never rejects', () => {
  it('T18 — an unknown is null, never true: no stamp, or no git, means "cannot tell"', () => {
    expect(headStaleness(undefined, SHA_A).head_stale, 'mutation: true when the stamp is missing').toBeNull()
    expect(headStaleness(SHA_A, null).head_stale, 'mutation: true when git is missing').toBeNull()
    expect(headStaleness(undefined, null).head_stale, 'mutation: true when both are missing').toBeNull()
  })

  it('T18b — equal is false, different is true, and both shas are reported back', () => {
    expect(headStaleness(SHA_A, SHA_A), 'mutation: the comparison inverted, or a missing sha coerced to an empty string').toEqual({
      head_stale: false,
      head_sha_at_start: SHA_A,
      head_sha_now: SHA_A,
    })
    expect(headStaleness(SHA_A, SHA_B).head_stale).toBe(true)
  })
})

describe('the REVIEW phase stamps and compares', () => {
  async function start() {
    return phaseReviewStartHandler(
      {
        project_root: tmpRoot,
        spec_ref: 'feat-foo',
        findings: [{ id: 'r-1', category: 'bug', title: 'x' }],
      },
      { now: FIXED_NOW },
    )
  }
  async function complete() {
    return phaseReviewCompleteHandler(
      {
        project_root: tmpRoot,
        spec_ref: 'feat-foo',
        findings_actions: [{ finding_id: 'r-1', action: 'accept' }],
        dev_approval: {
          timestamp: VALID_TS,
          action_scope: 'review_complete:spec_ref=feat-foo',
          reason: 'ok',
        },
      },
      { now: FIXED_NOW, promptFn: async () => ({ response: 'yes', channel: 'linux-zenity' }) },
    )
  }

  function statePath(): string {
    return join(tmpRoot, '.rsct/phase-state.json')
  }

  it('T17 — a moved HEAD is reported, and the phase still completes', async () => {
    execFileSync('git', ['init', '-q'], { cwd: tmpRoot })
    execFileSync('git', ['config', 'user.email', 't@t'], { cwd: tmpRoot })
    execFileSync('git', ['config', 'user.name', 't'], { cwd: tmpRoot })
    writeFileSync(join(tmpRoot, 'f.txt'), 'one', 'utf8')
    execFileSync('git', ['add', '-A'], { cwd: tmpRoot })
    execFileSync('git', ['commit', '-qm', 'one'], { cwd: tmpRoot })

    await start()
    const stamped = JSON.parse(readFileSync(statePath(), 'utf8')).review_findings.head_sha
    expect(stamped).toMatch(/^[0-9a-f]{40}$/)

    writeFileSync(join(tmpRoot, 'f.txt'), 'two', 'utf8')
    execFileSync('git', ['add', '-A'], { cwd: tmpRoot })
    execFileSync('git', ['commit', '-qm', 'two'], { cwd: tmpRoot })
    expect(getHeadShaFull(tmpRoot)).not.toBe(stamped)

    const out = await complete()
    expect(out.status, 'mutation: a moved HEAD turned into a rejection').toBe('completed')
    expect(out.head_stale).toBe(true)
    expect(out.hints.some((h) => h.includes('HEAD moved'))).toBe(true)
  })

  it('T17b — an unmoved HEAD reports false, and is not confused with "cannot tell"', async () => {
    execFileSync('git', ['init', '-q'], { cwd: tmpRoot })
    execFileSync('git', ['config', 'user.email', 't@t'], { cwd: tmpRoot })
    execFileSync('git', ['config', 'user.name', 't'], { cwd: tmpRoot })
    writeFileSync(join(tmpRoot, 'f.txt'), 'one', 'utf8')
    execFileSync('git', ['add', '-A'], { cwd: tmpRoot })
    execFileSync('git', ['commit', '-qm', 'one'], { cwd: tmpRoot })

    await start()
    const out = await complete()
    expect(out.head_stale).toBe(false)
    expect(out.hints.some((h) => h.includes('HEAD moved'))).toBe(false)
  })

  it('T18c — outside a git repo nothing is stamped and staleness stays null', async () => {
    await start()
    const state = JSON.parse(readFileSync(statePath(), 'utf8'))
    expect(state.review_findings.head_sha, 'mutation: head_sha written as null outside a repository').toBeUndefined()
    expect(state.review_findings.observed_at).toBe(FIXED_NOW.toISOString())

    const out = await complete()
    expect(out.head_stale).toBeNull()
    expect(out.hints.some((h) => h.includes('HEAD moved'))).toBe(false)
  })

  it('T18d — the stamp records when the findings were DECLARED, not when closed', async () => {
    await start()
    const state = JSON.parse(readFileSync(statePath(), 'utf8'))
    expect(state.review_findings.observed_at, 'mutation: the stamp taken at _complete instead of _start').toBe(state.review_findings.declared_at)
  })
})

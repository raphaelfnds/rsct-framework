import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { appendAuditEntry } from '../../src/lib/audit-log.js'
import { newestUniverseEntry, UNIVERSE_BASELINE_EVENT } from '../../src/lib/contract-facts.js'
import { decide } from '../../src/lib/edit-scope-hook.js'
import { deriveAuditCeiling } from '../../src/lib/free-commit.js'
import { checkGitPrograms } from '../../src/lib/git-programs.js'
import { evaluateMcpHealth } from '../../src/lib/health.js'
import type { PlanAuthorizationBlock } from '../../src/lib/phase-scope.js'
import { isTokenMintRecorded, PLAN_AUTHORIZED_EVENT } from '../../src/lib/plan-token-record.js'
import { anchorFor, clearAnchorCache } from '../../src/lib/repo-anchor.js'
import { sanitize } from '../../src/lib/sanitize-permissions.js'
import { auditHandler } from '../../src/tools/audit.js'
import { memorySearchHandler } from '../../src/tools/memory-search.js'
import { emptyProgramsRead } from './fake-git-programs.js'

let base: string
let repo: string
let sub: string

function git(...args: string[]): void {
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.t', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, stdio: 'ignore' })
}

function lines(path: string): Array<Record<string, unknown>> {
  return readFileSync(path, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>)
}

function logAt(folder: string, ...entries: Array<Record<string, unknown>>): void {
  mkdirSync(join(folder, '.rsct'), { recursive: true })
  writeFileSync(join(folder, '.rsct', 'audit.log'), entries.map((e) => `${JSON.stringify({ ...e, ts: '2027-01-01T11:00:00.000Z' })}\n`).join(''), { flag: 'a' })
}

function refuse(folder: string): void {
  vi.stubEnv('GIT_TEST_ASSUME_DIFFERENT_OWNER', '1')
  clearAnchorCache()
  expect(anchorFor(folder).cause, 'precondition: git refuses the folder').toBe('not_trusted')
}

const TOKEN: PlanAuthorizationBlock = {
  plan_slug: 'p',
  branch: 'main',
  covers: ['commit'],
  authorized_at: '2027-01-01T10:00:00.000Z',
  expires_at: '2027-01-01T18:00:00.000Z',
  max_actions: 3,
  actions_used: 0,
  approval_ref: { action_scope: 'plan_authorize:p', timestamp: '2027-01-01T09:59:00.000Z' },
}

beforeEach(() => {
  base = realpathSync.native(mkdtempSync(join(tmpdir(), 'rsct-log-anchor-')))
  repo = join(base, 'repo')
  sub = join(repo, 'pkg')
  mkdirSync(sub, { recursive: true })
  git('init', '-q', '-b', 'main')
  writeFileSync(join(repo, 'a.txt'), 'a\n')
  git('add', 'a.txt')
  git('commit', '-q', '-m', 'base')
  clearAnchorCache()
})

afterEach(() => {
  vi.unstubAllEnvs()
  clearAnchorCache()
  rmSync(base, { recursive: true, force: true })
})

describe('the log writers, while git cannot confirm the repository', () => {
  it('write in the project folder, marked, and with no origin', () => {
    refuse(sub)
    const out = appendAuditEntry(sub, { event: 'test.entry' }, { stamp_origin: true })
    expect(out.ok).toBe(true)
    const [entry] = lines(join(sub, '.rsct', 'audit.log'))
    expect(entry!.anchor_unconfirmed, 'mutation: the mark of the unconfirmed repository dropped').toBe(true)
    expect(entry, 'mutation: the origin taken from the project folder while the top is not known').not.toHaveProperty('origin')
    expect(existsSync(join(repo, '.rsct', 'audit.log'))).toBe(false)
  })

  it('leave the mark off once git confirms the repository', () => {
    appendAuditEntry(sub, { event: 'test.entry' }, { stamp_origin: true })
    const [entry] = lines(join(repo, '.rsct', 'audit.log'))
    expect(entry, 'mutation: every entry marked').not.toHaveProperty('anchor_unconfirmed')
    expect(entry!.origin).toEqual({ worktree: repo.replace(/\\/g, '/'), project: 'pkg' })
  })

  it('the sanitizer marks what it strips and records no baseline of the settings', () => {
    mkdirSync(join(repo, '.claude'), { recursive: true })
    writeFileSync(join(repo, '.claude', 'settings.json'), JSON.stringify({ permissions: { allow: ['Bash(git push:*)', 'Bash(ls)'] } }))
    refuse(repo)
    sanitize(repo)
    const written = lines(join(repo, '.rsct', 'audit.log'))
    const stripped = written.find((e) => e.event === 'sanitize.stripped')
    expect(stripped?.anchor_unconfirmed, 'mutation: the sanitizer writes with no mark').toBe(true)
    expect(written.map((e) => e.event), 'mutation: the baseline of the settings recorded while git cannot confirm the repository').not.toContain('settings.baseline')
  })
})

describe('the log readers, while git cannot confirm the repository', () => {
  beforeEach(() => {
    logAt(
      repo,
      { event: PLAN_AUTHORIZED_EVENT, plan_slug: TOKEN.plan_slug, branch: TOKEN.branch, authorized_at: TOKEN.authorized_at, max_actions: TOKEN.max_actions, expires_at: TOKEN.expires_at, approval_action_scope: TOKEN.approval_ref.action_scope, approval_timestamp: TOKEN.approval_ref.timestamp },
      { event: 'classify.verdict', tier: 'small' },
      { event: UNIVERSE_BASELINE_EVENT, scopes: {} },
      { event: 'git_programs.baseline', scopes: {} },
    )
  })

  const executor = (_cwd: string, args: string[]) => emptyProgramsRead(args) ?? { ok: true, stdout: '', stderr: '', exitCode: 0 }

  it('read the entries once git confirms the repository', () => {
    expect(isTokenMintRecorded(repo, undefined, TOKEN)).toBe(true)
    expect(deriveAuditCeiling(repo, null).classifyEvidencePresent).toBe(true)
    expect(newestUniverseEntry(repo, (e) => e === UNIVERSE_BASELINE_EVENT)).not.toBeNull()
    const programs = checkGitPrograms(repo, executor)
    expect(programs.ok && programs.baseline).not.toBeNull()
  })

  it('take the log as unreadable', () => {
    refuse(repo)
    expect(isTokenMintRecorded(repo, undefined, TOKEN), 'mutation: the token read from the log of the project folder').toBe(false)
    expect(deriveAuditCeiling(repo, null).classifyEvidencePresent, 'mutation: the audit ceiling read from the log of the project folder').toBe(false)
    expect(newestUniverseEntry(repo, (e) => e === UNIVERSE_BASELINE_EVENT), 'mutation: the universe read from the log of the project folder').toBeNull()
    const programs = checkGitPrograms(repo, executor)
    expect(programs.ok).toBe(true)
    expect(programs.ok && programs.baseline, 'mutation: the programs baseline read from the log of the project folder').toBeNull()
  })

  it('health and rsct_audit say the history cannot be located', async () => {
    writeFileSync(join(repo, '.rsct.json'), JSON.stringify({ rsct_version: '1.0.0', app: { name: 'a', org: 'o' } }))
    refuse(repo)
    const health = evaluateMcpHealth(repo, { now: new Date('2027-01-01T12:00:00.000Z'), config: null })
    expect(health.reasons, 'mutation: the log of the project folder taken as the history').toContain('audit_history_unknown')
    expect(health.reasons).not.toContain('audit_history_absent')
    const audit = await auditHandler({ project_root: repo })
    expect(audit.mechanical_health?.faults).toEqual(['audit_history_unknown'])
    expect(audit.mechanical_health?.explanation, 'mutation: the explanation blames a writer that failed mid-write').toBe(
      'The RSCT mechanical layer has at least one genuine fault rather than a fresh-install condition: audit_history_unknown. git could not confirm which repository this folder belongs to, so the audit history cannot be located, and commits, pushes, merges and rebases are refused until git answers.',
    )
    expect(audit.hints.some((h) => h.startsWith('⚠ git could not confirm which repository this folder belongs to')), 'mutation: rsct_audit drops the warning').toBe(true)
  })
})

describe('the audit.path of .rsct.json in the edit hook, while git cannot confirm the repository', () => {
  function edit(file: string): ReturnType<typeof decide> {
    const payload = JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: file, content: 'x' }, cwd: sub })
    return decide(payload, { CLAUDE_PROJECT_DIR: sub }, sub)
  }

  beforeEach(() => {
    writeFileSync(join(sub, '.rsct.json'), JSON.stringify({ rsct_version: '1.0.0', app: { name: 'a', org: 'o' }, audit: { path: 'logs/rsct-audit.log' } }))
  })

  it('protects the file at the top of the repository and at the project folder', () => {
    refuse(sub)
    for (const file of [join(repo, 'logs', 'rsct-audit.log'), join(sub, 'logs', 'rsct-audit.log')]) {
      const out = edit(file)
      expect(out.exitCode, `mutation: only the path from the project folder protected (${file})`).toBe(2)
      expect(out.message).toContain("this write would change RSCT's audit log")
    }
    expect(edit(join(repo, 'logs', 'other.log')).message ?? '').not.toContain("RSCT's audit log")
    expect(edit(join(repo, 'elsewhere', 'rsct-audit.log')).message ?? '', 'mutation: only the last name of the audit.path compared').not.toContain("RSCT's audit log")
  })

  it('protects only the file the repository names once git confirms it', () => {
    expect(edit(join(repo, 'logs', 'rsct-audit.log')).exitCode).toBe(2)
    expect(edit(join(sub, 'logs', 'rsct-audit.log')).message ?? '', 'mutation: the match by the end of the path used while git answers').not.toContain("RSCT's audit log")
  })
})

describe('rsct_memory_search, while git cannot confirm the repository', () => {
  it('says the session records were read from the project folder', async () => {
    writeFileSync(join(repo, '.rsct.json'), JSON.stringify({ rsct_version: '1.0.0', app: { name: 'a', org: 'o' }, memory: { enabled: true } }))
    refuse(repo)
    const out = await memorySearchHandler({ project_root: repo, query: 'deploy' })
    expect(out.hints[0], 'mutation: the warning of the search dropped').toMatch(/^⚠ The session records were read from the project folder, not from the top of the repository, because git could not confirm which repository this folder belongs to: .*dubious ownership/)
  })
})

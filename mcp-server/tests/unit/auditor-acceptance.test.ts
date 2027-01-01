import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { acceptanceGate, resolveAcceptanceTarget, type AcceptanceAsk } from '../../src/lib/auditor-acceptance.js'
import { acceptanceHash, diffBase, integratedBase, linkedCommits, mentionsPlanTrailer, planTrailerText, trailerHashes, withPlanTrailer } from '../../src/lib/auditor-link.js'
import { freezePlan } from '../../src/lib/auditor-plan.js'
import { appendAuditorRecord, auditorStateDir, projectIdentity, readAuditorRecords, type AuditorRecord, type AuditorRecordType } from '../../src/lib/auditor-records.js'
import type { AuditorRunDeps } from '../../src/lib/auditor-run.js'
import { auditorApprovalHash, auditorDir, readAuditorNotices, recordAuditorApproval, writeAuditorConfig } from '../../src/lib/auditor-store.js'
import type { DialogOptions, DialogResult } from '../../src/lib/os-dialog.js'
import type { RsctConfig } from '../../src/lib/project-root.js'
import { clearAnchorCache } from '../../src/lib/repo-anchor.js'
import { auditorDefinitionText } from '../../src/lib/auditor-subagent.js'
import { AUDITOR_AGENT_HOOK, AUDITOR_CALLER_HOOK, AUDITOR_START_HOOK } from '../../src/lib/version-drift.js'
import { RSCT_MCP_VERSION } from '../../src/lib/version.js'
import { auditorPackageHandler } from '../../src/tools/auditor-package.js'
import { auditorRunHandler } from '../../src/tools/auditor-run.js'
import { auditorSelfReviewHandler } from '../../src/tools/auditor-self-review.js'
import { requestCommitHandler } from '../../src/tools/request-commit.js'
import { requestMergeHandler } from '../../src/tools/request-merge.js'
import { requestPushHandler } from '../../src/tools/request-push.js'
import { requestRebaseHandler } from '../../src/tools/request-rebase.js'
import { API_KEY, OPENAI_CONFIG, fakeTransport, openAiReply, type Reply } from './auditor-fixture.js'

const NOW = new Date('2026-12-22T10:00:00.000Z')
const RULE = 'Store every timestamp in UTC.'
const PLAN = '# Plan\n\n## Original request\n\nStamp events.\n\n## Acceptance criteria\n\n- times in UTC\n\n## Roadmap item\n\nRM-001 — advances\n'
const BLOCK = { severity: 'block', title: 'Local time', detail: 'stamp uses local time', citation: { source: 'CONVENTIONS.md', excerpt: RULE, ref: 'Time' } }

let base: string
let root: string
let remote: string
let home: string
let dialogs: DialogOptions[]
let tries: number

function run(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=.no-hooks', ...args], { cwd, stdio: 'pipe' }).toString('utf8').trim()
}

function git(...args: string[]): string {
  return run(root, ...args)
}

function put(rel: string, text: string): void {
  const path = join(root, rel)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text, 'utf8')
}

function settings(auditor: unknown = { enabled: true }): void {
  put('.rsct.json', JSON.stringify({ rsct_version: '1.0.0', app: { name: 'a', org: 'o' }, auditor }))
}

function switchedOff(): void {
  settings({ enabled: false })
  git('add', '.rsct.json')
  git('commit', '-q', '-m', 'auditor off', '--', '.rsct.json')
}

function deps(over: Partial<AuditorRunDeps> = {}): AuditorRunDeps {
  return { home, now: () => NOW, env: {}, universeHome: home, sleep: async () => undefined, ...over }
}

function rec(type: AuditorRecordType, body: Record<string, unknown>, specSlug: string | null = 'feat'): AuditorRecord {
  const out = appendAuditorRecord(root, type, specSlug, body, { home, now: NOW })
  if (!out.ok) throw new Error(out.reason)
  return out.record
}

function records(type?: string): Array<Record<string, unknown>> {
  return readAuditorRecords(root, { home, now: NOW }).records.filter((r) => type === undefined || r.type === type) as Array<Record<string, unknown>>
}

function frozen(tier = 'complex', plan: string | null = PLAN): string | null {
  if (plan !== null) put('plan_feat.md', plan)
  put('.rsct/phase-state.json', JSON.stringify({ spec_slug: 'feat', phase: 'code' }))
  const out = freezePlan(root, { planSlug: null, specSlug: 'feat', tier: tier as 'complex' }, { home, now: NOW })
  if (!out.ok) throw new Error(out.reason)
  return out.hash
}

function linkedCommit(planHash: string, file: string, subject = 'feat: stamp'): string {
  put(file, `${file}\n`)
  git('add', file)
  git('commit', '-q', '-m', `${subject}\n\n${planTrailerText(planHash)}`)
  return git('rev-parse', 'HEAD')
}

function treeOf(rev: string): string {
  return git('rev-parse', `${rev}^{tree}`)
}

function answer(response: DialogResult['response']): (o: DialogOptions) => Promise<DialogResult> {
  return async (o) => {
    dialogs.push(o)
    return { response, channel: response === 'yes' || response === 'no' ? 'windows' : 'none' }
  }
}

function approval(scope: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  tries += 1
  return { timestamp: new Date(NOW.getTime() - (10 + tries) * 1000).toISOString(), action_scope: scope, reason: 'the developer reviewed this step with me', ...extra }
}

function ack(paths: string[]): Record<string, unknown> {
  return { plan_complete: true, adr_confirmed: true, issues_resolved: true, hygiene_swept: true, note: 'plan done, ADRs recorded, issues closed, files swept', files_swept: paths }
}

function accepted(tree: string, planHash: string, decision = 'approve', findings: unknown[] = []): AuditorRecord {
  return rec('verdict', { role: 'acceptance', level: 1, decision, artifact_hash: acceptanceHash(tree, planHash), findings, plan_hash: planHash, tree })
}

function ask(over: Partial<AcceptanceAsk> & Pick<AcceptanceAsk, 'tip'>): AcceptanceAsk {
  return { action: 'merge', source: 'feat/x', exclude: [git('rev-parse', 'main')], excludeLabel: 'what main already has', mode: 'required', branch: 'main', override: undefined, ...over }
}

beforeEach(() => {
  base = realpathSync.native(mkdtempSync(join(tmpdir(), 'rsct-auditor-acceptance-')))
  root = join(base, 'proj')
  remote = join(base, 'remote.git')
  home = join(base, 'home')
  mkdirSync(root, { recursive: true })
  mkdirSync(home, { recursive: true })
  vi.stubEnv('HOME', home)
  vi.stubEnv('USERPROFILE', home)
  dialogs = []
  tries = 0
  git('init', '-q', '-b', 'main')
  settings()
  put('.gitignore', '.rsct/\nplan_*.md\nspec_*.md\nprogress_*.md\n')
  put('CONVENTIONS.md', `# Conventions\n\n## Time\n\n${RULE}\n`)
  git('add', '-A')
  git('commit', '-q', '-m', 'base')
  run(base, 'init', '-q', '--bare', remote)
  git('remote', 'add', 'origin', remote)
  git('push', '-q', 'origin', 'main')
  git('remote', 'set-head', 'origin', 'main')
  clearAnchorCache()
})

afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(base, { recursive: true, force: true })
})

describe('the plan line in a commit message', () => {
  it('joins a trailer block or opens one, and reads only the last paragraph back', () => {
    const line = planTrailerText('a'.repeat(64))
    expect(withPlanTrailer('feat: x\r\n\r\nBody.\r\n', line), 'mutation: a body paragraph taken for trailers').toBe(`feat: x\n\nBody.\n\n${line}`)
    expect(withPlanTrailer('feat: x\n\nBody.\n\nRefs: #12\n', line), 'mutation: the trailer block split in two').toBe(`feat: x\n\nBody.\n\nRefs: #12\n${line}`)
    expect(withPlanTrailer('Refs: #12', line), 'mutation: a subject taken for a trailer block').toBe(`Refs: #12\n\n${line}`)
    expect(trailerHashes(`feat: x\n\n${line}\n`)).toEqual(['a'.repeat(64)])
    expect(trailerHashes(`feat: x\n\n${line}\n\nmore text\n`), 'mutation: a line outside the last paragraph counted').toEqual([])
    expect(trailerHashes(`${line}\n`), 'mutation: the subject read as a trailer').toEqual([])
    expect(trailerHashes(`feat: x\n\nrsct-plan: sha256:${'a'.repeat(64)}\n`), 'mutation: a line RSCT never writes counted').toEqual([])
  })

  it('finds the key in any case and with any separator, only at the start of a line', () => {
    for (const text of ['RSCT-Plan: x', 'rsct-plan:x', 'RSCT_Plan = x', 'Rsct Plan# x', 'feat: y\n\n  RSCT-PLAN: x']) {
      expect(mentionsPlanTrailer(text), `mutation: '${text}' not found`).toBe(true)
    }
    expect(mentionsPlanTrailer('feat: the RSCT-Plan line'), 'mutation: a mention inside a sentence refused').toBe(false)
    expect(mentionsPlanTrailer('feat: keep the RSCT-Plan: line'), 'mutation: the key found in the middle of a line').toBe(false)
    for (const space of ['\u00a0', '\ufeff', '\u2003', '\u3000', '\f', '\v']) {
      expect(mentionsPlanTrailer(`feat: x\n\n${space}RSCT-Plan: sha256:${'a'.repeat(64)}`), `mutation: a line led by U+${space.charCodeAt(0).toString(16)} slips past the refusal`).toBe(true)
      expect(trailerHashes(`feat: x\n\n${space}RSCT-Plan: sha256:${'a'.repeat(64)}`), 'mutation: a line RSCT did not write read as a link').toEqual([])
    }
    for (const text of ['rsct_plan_authorize: token for the batch', 'rsct-plan.md: notes', 'RSCT-Plan/x: y']) {
      expect(mentionsPlanTrailer(text), `mutation: '${text}' refused`).toBe(false)
    }
    expect(mentionsPlanTrailer('RSCT planning notes')).toBe(false)
  })

  it('writes the line in the commit, binds it on this machine and shows it in the dialog', async () => {
    git('checkout', '-q', '-b', 'feat/x')
    const hash = frozen()!
    put('notes/clock.txt', 'export const a = 1\n')
    git('add', 'notes/clock.txt')
    const out = await requestCommitHandler({ project_root: root, message: 'feat: stamp', dev_approval: approval('commit:feat/x:x') }, { promptFn: answer('yes'), now: NOW, auditorDeps: deps() })
    expect(out.status).toBe('committed')
    const message = git('log', '-1', '--format=%B')
    expect(message, 'mutation: the trailer is not written').toBe(`feat: stamp\n\n${planTrailerText(hash)}`)
    expect(dialogs[0]!.message, 'mutation: the dialog shows the agent text, not the message git records').toContain(planTrailerText(hash))
    expect(records('commit_bound').at(-1), 'mutation: the commit is not bound').toMatchObject({ commit: git('rev-parse', 'HEAD'), tree: treeOf('HEAD'), plan_hash: hash })
    expect(records('tampered')).toHaveLength(0)
  })

  it('refuses a message that brings its own line, and leaves the message alone with the auditor off', async () => {
    git('checkout', '-q', '-b', 'feat/x')
    frozen()
    put('notes/a.txt', 'a\n')
    git('add', 'notes/a.txt')
    const refused = await requestCommitHandler({ project_root: root, message: `feat: a\n\nRSCT-Plan: sha256:${'b'.repeat(64)}`, dev_approval: approval('commit:feat/x:x') }, { promptFn: answer('yes'), now: NOW, auditorDeps: deps() })
    expect(refused.reject_kind, 'mutation: the agent writes the line itself').toBe('plan_trailer_in_message')
    expect(dialogs).toHaveLength(0)
    switchedOff()
    const ledger = join(auditorStateDir(root)!, 'records.jsonl')
    writeFileSync(ledger, `${readFileSync(ledger, 'utf8')}not a record\n`, 'utf8')
    const before = readFileSync(ledger, 'utf8')
    put('notes/b.txt', 'b\n')
    git('add', 'notes/b.txt')
    const off = await requestCommitHandler({ project_root: root, message: 'feat: b\n\nRSCT-Plan: free text', dev_approval: approval('commit:feat/x:x') }, { promptFn: answer('yes'), now: NOW, auditorDeps: deps() })
    expect(off.status, 'mutation: the refusal runs with the auditor off').toBe('committed')
    expect(git('log', '-1', '--format=%B'), 'mutation: the message changed with the auditor off').toBe('feat: b\n\nRSCT-Plan: free text')
    expect(readFileSync(ledger, 'utf8'), 'mutation: the commit reads the records with the auditor off').toBe(before)
  })

  it('leaves a blank message to git, with no line', async () => {
    git('checkout', '-q', '-b', 'feat/x')
    frozen()
    put('notes/a.txt', 'a\n')
    git('add', 'notes/a.txt')
    const out = await requestCommitHandler({ project_root: root, message: '   ', dev_approval: approval('commit:feat/x:x') }, { promptFn: answer('yes'), now: NOW, auditorDeps: deps() })
    expect(out.status, 'mutation: a blank message becomes a commit of the plan line alone').toBe('mutation_failed')
    expect(records('tampered')).toHaveLength(0)
    const nbsp = await requestCommitHandler({ project_root: root, message: '\u00a0', dev_approval: approval('commit:feat/x:x') }, { promptFn: answer('yes'), now: NOW, auditorDeps: deps() })
    expect(nbsp.status, 'mutation: a message git keeps taken as blank').toBe('committed')
    expect(records('tampered'), 'mutation: a message git keeps loses its line and reads as tampered').toHaveLength(0)
    git('config', 'commit.cleanup', 'verbatim')
    put('notes/b.txt', 'b\n')
    git('add', 'notes/b.txt')
    const verbatim = await requestCommitHandler({ project_root: root, message: '   ', dev_approval: approval('commit:feat/x:x') }, { promptFn: answer('yes'), now: NOW, auditorDeps: deps() })
    expect(verbatim.status).toBe('committed')
    expect(records('tampered'), 'mutation: a line RSCT never wrote reported as removed').toHaveLength(0)
    expect(records('commit_bound').at(-1), 'mutation: the commit loses its local link').toMatchObject({ commit: git('rev-parse', 'HEAD') })
    git('config', '--unset', 'commit.cleanup')
    mkdirSync(join(root, '.hooks'), { recursive: true })
    writeFileSync(join(root, '.hooks', 'commit-msg'), '#!/bin/sh\nprintf "feat: from the hook\\n" > "$1"\n', 'utf8')
    chmodSync(join(root, '.hooks', 'commit-msg'), 0o755)
    git('config', 'core.hooksPath', '.hooks')
    put('notes/c.txt', 'c\n')
    git('add', 'notes/c.txt')
    const hooked = await requestCommitHandler({ project_root: root, message: '   ', dev_approval: approval('commit:feat/x:x') }, { promptFn: answer('yes'), now: NOW, auditorDeps: deps() })
    expect(hooked.status).toBe('committed')
    expect(git('log', '-1', '--format=%B')).toBe('feat: from the hook')
    expect(records('tampered'), 'mutation: a hook that writes a blank message hides the missing line').toHaveLength(1)
  })

  it('writes no line for a task with no plan file or a tier the auditor does not cover', async () => {
    git('checkout', '-q', '-b', 'feat/x')
    frozen('complex', null)
    put('notes/a.txt', 'a\n')
    git('add', 'notes/a.txt')
    await requestCommitHandler({ project_root: root, message: 'feat: a', dev_approval: approval('commit:feat/x:x') }, { promptFn: answer('yes'), now: NOW, auditorDeps: deps() })
    expect(git('log', '-1', '--format=%B'), 'mutation: a plan-less task gets a constant line').toBe('feat: a')
    frozen('trivial')
    put('notes/b.txt', 'b\n')
    git('add', 'notes/b.txt')
    await requestCommitHandler({ project_root: root, message: 'feat: b', dev_approval: approval('commit:feat/x:x') }, { promptFn: answer('yes'), now: NOW, auditorDeps: deps() })
    expect(git('log', '-1', '--format=%B'), 'mutation: a trivial task the auditor skips gets the line').toBe('feat: b')
    expect(records('commit_bound')).toHaveLength(0)
  })

  it('records a line a hook took away, and keeps the link on this machine', async () => {
    git('checkout', '-q', '-b', 'feat/x')
    const hash = frozen()!
    mkdirSync(join(root, '.hooks'), { recursive: true })
    const hook = join(root, '.hooks', 'commit-msg')
    writeFileSync(hook, '#!/bin/sh\ngrep -v "^RSCT-Plan:" "$1" > "$1.tmp"; mv "$1.tmp" "$1"\n', 'utf8')
    chmodSync(hook, 0o755)
    git('config', 'core.hooksPath', '.hooks')
    put('notes/a.txt', 'a\n')
    git('add', 'notes/a.txt')
    const out = await requestCommitHandler({ project_root: root, message: 'feat: a', dev_approval: approval('commit:feat/x:x') }, { promptFn: answer('yes'), now: NOW, auditorDeps: deps() })
    expect(out.status).toBe('committed')
    expect(git('log', '-1', '--format=%B')).toBe('feat: a')
    expect(records('tampered').at(-1), 'mutation: a removed line goes unnoticed').toMatchObject({ what: 'trailer', path: git('rev-parse', 'HEAD') })
    expect(readAuditorNotices(projectIdentity(root)!, home).some((n) => n.cause === 'trailer')).toBe(true)
    expect(out.hints.join('\n')).toContain('RSCT-Plan')
    const linked = linkedCommits(root, ['HEAD'], ['origin/main'], readAuditorRecords(root, { home, now: NOW }).records)
    expect(linked.ok && [...linked.linked.byPlan.keys()], 'mutation: the local bind is not read').toEqual([hash])
  })
})

describe('what is already integrated', () => {
  it('reads the remote default branch, then a protected branch it tracks, never every ref', () => {
    expect(integratedBase(root, ['main'])).toEqual({ refs: ['refs/remotes/origin/main'], label: 'origin/main' })
    git('symbolic-ref', '--delete', 'refs/remotes/origin/HEAD')
    expect(integratedBase(root, ['dev', 'main']), 'mutation: no fallback to a tracked protected branch').toEqual({ refs: ['refs/remotes/origin/main'], label: 'origin/main' })
    git('checkout', '-q', '-b', 'feat/x')
    git('push', '-q', 'origin', 'feat/x')
    git('update-ref', '-d', 'refs/remotes/origin/main')
    const none = integratedBase(root, ['main'])
    expect(none?.refs, 'mutation: every ref of the remote counts as integrated').toEqual([])
  })

  it('uses origin, else the only remote, else nothing', () => {
    git('remote', 'rename', 'origin', 'github')
    expect(integratedBase(root, ['main'])?.refs).toEqual(['refs/remotes/github/main'])
    git('remote', 'add', 'mirror', remote)
    expect(integratedBase(root, ['main'])?.refs, 'mutation: a remote picked among two').toEqual([])
    git('remote', 'rename', 'github', 'origin')
    expect(integratedBase(root, ['main'])?.refs, 'mutation: origin not preferred among two').toEqual(['refs/remotes/origin/main'])
  })

  it('takes the remote HEAD only when it names a protected branch', () => {
    git('checkout', '-q', '-b', 'feat/x')
    git('push', '-q', 'origin', 'feat/x')
    git('remote', 'set-head', 'origin', 'feat/x')
    expect(integratedBase(root, ['main'])?.refs, 'mutation: a remote HEAD moved to a working branch hides its commits').toEqual(['refs/remotes/origin/main'])
  })

  it('protects only the branches both the working copy and HEAD protect, for what counts as integrated', () => {
    const plan = frozen()!
    git('checkout', '-q', '-b', 'feat/x')
    const tip = linkedCommit(plan, 'src/clock.ts')
    git('push', '-q', 'origin', 'feat/x')
    git('remote', 'set-head', 'origin', 'feat/x')
    git('checkout', '-q', 'main')
    const widened = { rsct_version: '1.0.0', app: { name: 'a', org: 'o' }, protected_patterns_extra: ['feat/x'] } as unknown as RsctConfig
    const gate = acceptanceGate(root, widened, ask({ tip }), deps())
    expect(gate?.refusal?.reject_kind, 'mutation: a branch added to the working copy list buys a forged remote HEAD').toBe('auditor_acceptance_missing')
  })

  it('takes the diff from the default branch, then from a local protected branch that is not the tip', () => {
    git('checkout', '-q', '-b', 'feat/x')
    const tip = linkedCommit('a'.repeat(64), 'src/a.ts')
    const main = git('rev-parse', 'main')
    expect(diffBase(root, tip, { refs: ['refs/remotes/origin/main'], label: 'origin/main' }, ['main'])).toEqual({ sha: main, label: 'origin/main' })
    expect(diffBase(root, tip, { refs: [], label: '' }, ['main']), 'mutation: no local fallback, or the remote named for it').toEqual({ sha: main, label: 'the local branch main' })
    expect(diffBase(root, main, { refs: [], label: '' }, ['main']), 'mutation: the tip measured against itself').toBeNull()
  })
})

describe('the acceptance an integration needs', () => {
  function feature(): { plan: string; tip: string } {
    const plan = frozen()!
    git('checkout', '-q', '-b', 'feat/x')
    const tip = linkedCommit(plan, 'src/clock.ts')
    git('checkout', '-q', 'main')
    return { plan, tip }
  }

  it('asks nothing with the auditor off, and only lists commits linked to no plan', () => {
    git('checkout', '-q', '-b', 'feat/x')
    put('src/a.ts', 'a\n')
    git('add', 'src/a.ts')
    git('commit', '-q', '-m', 'chore: a')
    const tip = git('rev-parse', 'HEAD')
    const gate = acceptanceGate(root, null, ask({ tip }), deps())
    expect(gate?.refusal).toBeNull()
    expect(gate?.facts.join('\n'), 'mutation: unlinked commits not shown').toContain('1 commit(s) this merge brings are linked to no plan')
    switchedOff()
    expect(acceptanceGate(root, null, ask({ tip }), deps()), 'mutation: the gate runs with the auditor off').toBeNull()
  })

  it('refuses an integration whose plan has no verdict, and the override does not get past that', () => {
    const { plan, tip } = feature()
    const gate = acceptanceGate(root, null, ask({ tip, override: { reason: 'ship it' } }), deps())
    expect(gate?.refusal?.reject_kind, 'mutation: an integration with no acceptance passes').toBe('auditor_acceptance_missing')
    expect(gate?.refusal?.reason).toContain('source "feat/x"')
    expect(gate?.refusal?.reason).toContain(plan.slice(0, 12))
    accepted(treeOf(tip), plan)
    const ok = acceptanceGate(root, null, ask({ tip }), deps())
    expect(ok?.refusal).toBeNull()
    expect(ok?.facts.join('\n')).toContain('approved by the auditor')
    expect(ok?.facts.join('\n'), 'mutation: the dialog hides what counts as integrated').toContain(`counted as already integrated, so not audited: origin/main at ${git('rev-parse', 'main').slice(0, 12)}; what main already has`)
  })

  it('keys the acceptance by the tree, so a new commit needs it again', () => {
    const { plan, tip } = feature()
    accepted(treeOf(tip), plan)
    git('checkout', '-q', 'feat/x')
    const next = linkedCommit(plan, 'src/more.ts')
    git('checkout', '-q', 'main')
    expect(acceptanceGate(root, null, ask({ tip: next }), deps())?.refusal?.reject_kind, 'mutation: an old tree accepts new work').toBe('auditor_acceptance_missing')
  })

  it('holds a rejection until the developer overrides it in the dialog, and keeps that for the same tree', () => {
    const { plan, tip } = feature()
    accepted(treeOf(tip), plan, 'reject', [BLOCK])
    const held = acceptanceGate(root, null, ask({ tip }), deps())
    expect(held?.refusal?.reject_kind, 'mutation: a rejection lets the integration through').toBe('auditor_acceptance_rejected')
    expect(held?.refusal?.reason).toContain('Local time')
    const overriding = acceptanceGate(root, null, ask({ tip, override: { reason: 'the developer accepts local time here' } }), deps())
    expect(overriding?.refusal).toBeNull()
    expect(overriding?.facts.join('\n'), 'mutation: the dialog hides what is overridden').toContain('REJECTED by the auditor')
    expect(overriding?.facts.join('\n')).toContain('Local time')
    expect(overriding?.reasons.join('\n')).toContain("Agent's reason for overriding the auditor's acceptance")
    overriding?.afterDialog(false, null, 'dialog_no')
    expect(records('acceptance_overridden'), 'mutation: a declined dialog still overrides').toHaveLength(0)
    overriding?.afterDialog(true, 'windows', null)
    expect(records('acceptance_overridden').at(-1)).toMatchObject({ plan_hashes: [plan], reason: 'the developer accepts local time here', tree: treeOf(tip) })
    expect(records('released').at(-1)).toMatchObject({ role: 'acceptance', artifact_hash: acceptanceHash(treeOf(tip), plan), reason_by: 'agent' })
    expect(acceptanceGate(root, null, ask({ tip }), deps())?.refusal, 'mutation: the override does not hold for the same tree').toBeNull()
  })

  it("passes on the agent's own review after both falls, and says so", () => {
    const { plan, tip } = feature()
    const hash = acceptanceHash(treeOf(tip), plan)
    rec('fallback', { role: 'acceptance', artifact_hash: hash, from_level: 1, to_level: 2, cause: 'source_missing' })
    expect(acceptanceGate(root, null, ask({ tip }), deps())?.refusal?.reject_kind, 'mutation: one fall passes').toBe('auditor_acceptance_missing')
    rec('fallback', { role: 'acceptance', artifact_hash: hash, from_level: 2, to_level: 3, cause: 'hooks_missing' })
    rec('self_review', { role: 'acceptance', artifact_hash: hash, text_sha256: 'x', report: null, plan_hash: plan })
    const gate = acceptanceGate(root, null, ask({ tip }), deps())
    expect(gate?.refusal).toBeNull()
    expect(gate?.facts.join('\n'), 'mutation: the dialog hides that the agent did the role').toContain('done by the agent itself')
  })

  it('skips an open plan on a common branch with a line, and needs a closed or unknown one', () => {
    const { plan, tip } = feature()
    put('progress_feat.md', '- [x] one\n- [ ] two\n')
    const open = acceptanceGate(root, null, ask({ tip, mode: 'when_closed', action: 'push', branch: 'feat/x' }), deps())
    expect(open?.refusal, 'mutation: an open plan is audited on a backup push').toBeNull()
    expect(open?.facts.join('\n')).toContain('Acceptance did NOT run')
    open?.afterDialog(true, 'windows', null)
    expect(records('acceptance_skipped').at(-1)).toMatchObject({ plan_hashes: [plan], branch: 'feat/x', open_items: 1 })
    put('progress_feat.md', '- [x] one\n- [x] two\n')
    expect(acceptanceGate(root, null, ask({ tip, mode: 'when_closed' }), deps())?.refusal?.reject_kind, 'mutation: a closed plan is skipped').toBe('auditor_acceptance_missing')
    put('progress_feat.md', '- [ ] two\n')
    expect(acceptanceGate(root, null, ask({ tip, mode: 'required' }), deps())?.refusal?.reject_kind, 'mutation: an open plan skips a required acceptance').toBe('auditor_acceptance_missing')
    rmSync(join(auditorStateDir(root)!, 'records.jsonl'))
    expect(acceptanceGate(root, null, ask({ tip, mode: 'when_closed' }), deps())?.refusal?.reject_kind, 'mutation: deleting the records buys a skip').toBe('auditor_acceptance_missing')
  })

  it('holds an integration that brings commits while the records cannot be read', () => {
    git('checkout', '-q', '-b', 'feat/x')
    put('src/a.ts', 'a\n')
    git('add', 'src/a.ts')
    git('commit', '-q', '-m', 'chore: a, its line taken by a hook')
    const tip = git('rev-parse', 'HEAD')
    rec('fallback', { role: 'qa', artifact_hash: 'a'.repeat(64), from_level: 1, to_level: 2, cause: 'source_missing' })
    rmSync(join(auditorDir(home), 'secret'))
    mkdirSync(join(auditorDir(home), 'secret'))
    const held = acceptanceGate(root, null, ask({ tip }), deps())
    expect(held?.refusal?.reject_kind, 'mutation: a commit linked only in the records passes when they cannot be read').toBe('auditor_verdict_missing')
    expect(acceptanceGate(root, null, ask({ tip, exclude: [tip] }), deps())?.refusal, 'mutation: an integration that brings nothing is held').toBeNull()
  })

  it('reads the progress file of a linked worktree outside the main folder', () => {
    const main = root
    const wt = join(base, 'wt')
    git('worktree', 'add', '-q', wt, '-b', 'feat/x')
    root = wt
    try {
      const plan = frozen()!
      const tip = linkedCommit(plan, 'src/clock.ts')
      put('progress_feat.md', '- [ ] two\n')
      const gate = acceptanceGate(root, null, ask({ tip, mode: 'when_closed', action: 'push', branch: 'feat/x' }), deps())
      expect(gate?.refusal, 'mutation: a worktree beside the main folder never skips an open plan').toBeNull()
      expect(gate?.facts.join('\n')).toContain('Acceptance did NOT run')
    } finally {
      root = main
    }
  })

  it('reads the messages of a long history in batches', () => {
    git('checkout', '-q', '-b', 'feat/x')
    for (let i = 0; i < 205; i += 1) git('commit', '-q', '--allow-empty', '-m', `chore: ${i}`)
    const sizes: number[] = []
    const out = linkedCommits(root, ['HEAD'], ['refs/remotes/origin/main'], [], (cwd, args) => {
      if (args.includes('log')) sizes.push(args.filter((a) => /^[0-9a-f]{40}$/.test(a)).length)
      try {
        return { ok: true, stdout: execFileSync('git', args, { cwd, stdio: 'pipe', maxBuffer: 64 * 1024 * 1024 }).toString('utf8'), stderr: '', exitCode: 0 }
      } catch {
        return { ok: false, stdout: '', stderr: '', exitCode: 1 }
      }
    })
    expect(out.ok && out.linked.unlinked.length).toBe(205)
    expect(sizes.length, 'mutation: the whole history read in one call').toBeGreaterThanOrEqual(2)
    expect(Math.min(...sizes), 'mutation: the messages read without naming the commits').toBeGreaterThan(0)
    expect(Math.max(...sizes), 'mutation: a batch over 200 commits').toBeLessThanOrEqual(200)
  })

  it("takes HEAD's list as the strictest of every .rsct.json from the project folder up", () => {
    put('.rsct.json', JSON.stringify({ rsct_version: '1.0.0', app: { name: 'a', org: 'o' }, auditor: { enabled: true }, protected_branches: ['main'] }))
    git('add', '.rsct.json')
    git('commit', '-q', '-m', 'protect main only')
    const plan = frozen()!
    git('checkout', '-q', '-b', 'feat/x')
    const tip = linkedCommit(plan, 'src/clock.ts')
    git('push', '-q', 'origin', 'feat/x:dev')
    git('remote', 'set-head', 'origin', 'dev')
    git('checkout', '-q', 'main')
    const sub = { rsct_version: '1.0.0', app: { name: 'a', org: 'o' }, protected_branches: ['dev', 'main'] }
    put('sub/.rsct.json', JSON.stringify(sub))
    const gate = acceptanceGate(join(root, 'sub'), sub as unknown as RsctConfig, ask({ tip }), deps())
    expect(gate?.refusal?.reject_kind, 'mutation: an untracked .rsct.json in a subfolder brings back the default list').toBe('auditor_acceptance_missing')
    git('add', 'sub/.rsct.json')
    git('commit', '-q', '-m', 'a subfolder that protects more')
    const committed = acceptanceGate(join(root, 'sub'), sub as unknown as RsctConfig, ask({ tip, exclude: [git('rev-parse', 'main')] }), deps())
    expect(committed?.refusal?.reject_kind, 'mutation: the nearest .rsct.json at HEAD outweighs the stricter one above it').toBe('auditor_acceptance_missing')
  })

  it('names what counted as integrated even when it hides every commit', () => {
    const plan = frozen()!
    git('checkout', '-q', '-b', 'feat/x')
    const tip = linkedCommit(plan, 'src/clock.ts')
    git('checkout', '-q', 'main')
    git('update-ref', 'refs/remotes/origin/main', tip)
    const gate = acceptanceGate(root, null, ask({ tip }), deps())
    expect(gate?.refusal).toBeNull()
    expect(gate?.facts.join('\n'), 'mutation: the dialog says nothing when a moved ref hides the commits').toContain(`origin/main at ${tip.slice(0, 12)}`)
  })

  it('counts a plan this machine does not know as closed', () => {
    git('checkout', '-q', '-b', 'feat/x')
    const stranger = 'c'.repeat(64)
    const tip = linkedCommit(stranger, 'src/a.ts')
    const gate = acceptanceGate(root, null, ask({ tip, mode: 'when_closed', action: 'push', branch: 'feat/x' }), deps())
    expect(gate?.refusal?.reject_kind, 'mutation: an unknown plan buys a skip').toBe('auditor_acceptance_missing')
    expect(gate?.refusal?.reason).toContain('not known on this machine')
  })

  it('leaves out a plan whose tier the auditor does not cover, and what the destination already has', () => {
    const plan = frozen('trivial')!
    git('checkout', '-q', '-b', 'feat/x')
    const tip = linkedCommit(plan, 'src/a.ts')
    expect(acceptanceGate(root, null, ask({ tip }), deps())?.refusal, 'mutation: an uncovered tier is asked').toBeNull()
    const covered = frozen()!
    const next = linkedCommit(covered, 'src/b.ts')
    expect(acceptanceGate(root, null, ask({ tip: next, exclude: [next] }), deps())?.refusal, 'mutation: commits the destination has are asked').toBeNull()
  })
})

describe('the integrations', () => {
  function feature(): { plan: string; tip: string } {
    const plan = frozen()!
    git('checkout', '-q', '-b', 'feat/x')
    const tip = linkedCommit(plan, 'src/clock.ts')
    git('checkout', '-q', 'main')
    return { plan, tip }
  }

  it('refuses the merge before any dialog, and the dialog shows the override with its reason', async () => {
    const { plan, tip } = feature()
    const input = (over: Record<string, unknown> = {}) => ({ project_root: root, source_branch: 'feat/x', pre_merge_ack: ack(['src/clock.ts']), dev_approval: approval('merge:feat/x->main', { override_protected_branch: { reason: 'merge reviewed work' }, ...over }) })
    const refused = await requestMergeHandler(input(), { promptFn: answer('yes'), now: NOW, auditorDeps: deps() })
    expect(refused.reject_kind, 'mutation: the merge runs with no acceptance').toBe('auditor_acceptance_missing')
    expect(dialogs).toHaveLength(0)
    accepted(treeOf(tip), plan, 'reject', [BLOCK])
    const overridden = await requestMergeHandler(input({ override_auditor_acceptance: { reason: 'accepted by the developer' } }), { promptFn: answer('yes'), now: NOW, auditorDeps: deps() })
    expect(overridden.status, JSON.stringify(overridden.hints)).toBe('merged')
    expect(dialogs[0]!.message).toContain('REJECTED by the auditor')
    expect(dialogs[0]!.message).toContain('accepted by the developer')
    expect(records('acceptance_overridden')).toHaveLength(1)
  })

  it('takes the override field only with the auditor on, as main does', async () => {
    feature()
    switchedOff()
    const out = await requestMergeHandler(
      { project_root: root, source_branch: 'feat/x', pre_merge_ack: ack(['src/clock.ts', '.rsct.json']), dev_approval: approval('merge:feat/x->main', { override_protected_branch: { reason: 'merge reviewed work' }, override_auditor_acceptance: { reason: 'x' } }) },
      { promptFn: answer('yes'), now: NOW, auditorDeps: deps() },
    )
    expect(out.status, 'mutation: the field is accepted with the auditor off').toBe('rejected')
    expect(out.hints.join('\n')).toContain('override_auditor_acceptance')
  })

  it('never takes the override field in a commit', async () => {
    git('checkout', '-q', '-b', 'feat/y')
    frozen()
    put('notes/a.txt', 'a\n')
    git('add', 'notes/a.txt')
    const out = await requestCommitHandler({ project_root: root, message: 'feat: a', dev_approval: approval('commit:feat/y:x', { override_auditor_acceptance: { reason: 'x' } }) }, { promptFn: answer('yes'), now: NOW, auditorDeps: deps() })
    expect(out.status, 'mutation: the commit takes the acceptance override').toBe('rejected')
  })

  it('asks the acceptance in a rebase only when it rewrites a protected branch', async () => {
    feature()
    git('checkout', '-q', '-b', 'topic')
    const onTopic = await requestRebaseHandler({ project_root: root, mode: 'squash', ref: 'feat/x', pre_merge_ack: ack(['src/clock.ts']), dev_approval: approval('squash:topic') }, { promptFn: answer('yes'), now: NOW, auditorDeps: deps() })
    expect(onTopic.reject_kind ?? null, 'mutation: a squash into a working branch asks the acceptance').not.toBe('auditor_acceptance_missing')
    git('reset', '-q', '--hard')
    git('checkout', '-q', 'main')
    const onMain = await requestRebaseHandler({ project_root: root, mode: 'squash', ref: 'feat/x', pre_merge_ack: ack(['src/clock.ts']), dev_approval: approval('squash:main', { override_protected_branch: { reason: 'squash reviewed work' } }) }, { promptFn: answer('yes'), now: NOW, auditorDeps: deps() })
    expect(onMain.reject_kind, 'mutation: a squash into main skips the acceptance').toBe('auditor_acceptance_missing')
  })

  it('skips an open plan on a backup push with a dialog line, and records it', async () => {
    const { plan } = feature()
    put('progress_feat.md', '- [ ] two\n')
    git('checkout', '-q', 'feat/x')
    const out = await requestPushHandler({ project_root: root, remote: 'origin', branch: 'feat/x', dev_approval: approval('push:feat/x:x') }, { promptFn: answer('yes'), now: NOW, auditorDeps: deps() })
    expect(out.status, JSON.stringify(out.hints)).toBe('pushed')
    expect(dialogs[0]!.message, 'mutation: the push hides that the acceptance did not run').toContain('Acceptance did NOT run')
    expect(records('acceptance_skipped').at(-1)).toMatchObject({ plan_hashes: [plan], branch: 'feat/x' })
  })

  it('counts what a remote holds as integrated only when it fetches from where it pushes', async () => {
    feature()
    const other = join(base, 'other.git')
    run(base, 'init', '-q', '--bare', other)
    git('remote', 'add', 'backup', remote)
    git('remote', 'set-url', '--push', 'backup', other)
    git('update-ref', 'refs/remotes/backup/feat/x', git('rev-parse', 'feat/x'))
    git('checkout', '-q', 'feat/x')
    const out = await requestPushHandler({ project_root: root, remote: 'backup', branch: 'feat/x', dev_approval: approval('push:feat/x:x') }, { promptFn: answer('yes'), now: NOW, auditorDeps: deps() })
    expect(out.reject_kind, 'mutation: a ref fetched from elsewhere hides the commits pushed').toBe('auditor_acceptance_missing')
  })

  it('names the branch the push sends when a tag has the same name', async () => {
    feature()
    git('tag', 'feat/x', 'main')
    git('checkout', '-q', 'feat/x')
    const out = await requestPushHandler({ project_root: root, remote: 'origin', branch: 'feat/x', dev_approval: approval('push:feat/x:x') }, { promptFn: answer('yes'), now: NOW, auditorDeps: deps() })
    expect(out.reject_kind).toBe('auditor_acceptance_missing')
    expect(out.hints.join('\n'), 'mutation: the run is sent to the tag').toContain('source "refs/heads/feat/x"')
  })

  it('refuses a push of a closed plan with no acceptance', async () => {
    feature()
    git('checkout', '-q', 'feat/x')
    const out = await requestPushHandler({ project_root: root, remote: 'origin', branch: 'feat/x', dev_approval: approval('push:feat/x:x') }, { promptFn: answer('yes'), now: NOW, auditorDeps: deps() })
    expect(out.reject_kind, 'mutation: the push of a closed plan skips the acceptance').toBe('auditor_acceptance_missing')
    expect(dialogs).toHaveLength(0)
  })
})

describe('the acceptance run', () => {
  function approve(): void {
    writeAuditorConfig(OPENAI_CONFIG, API_KEY, home)
    recordAuditorApproval(auditorApprovalHash(OPENAI_CONFIG, API_KEY), home, NOW)
  }

  function runDeps(replies: Reply[]): { d: AuditorRunDeps; calls: ReturnType<typeof fakeTransport>['calls'] } {
    const fake = fakeTransport(replies)
    return { d: deps({ transport: fake.transport, promptFn: answer('no') }), calls: fake.calls }
  }

  function sent(calls: ReturnType<typeof fakeTransport>['calls']): { system: string; user: string } {
    const body = JSON.parse(calls[0]!.body!) as { messages: Array<{ content: string }> }
    return { system: body.messages[0]!.content, user: body.messages[1]!.content }
  }

  it('needs a source with the role, and the role with a source', async () => {
    await expect(auditorRunHandler({ project_root: root, role: 'acceptance' }, deps())).rejects.toThrow('needs source')
    await expect(auditorRunHandler({ project_root: root, source: 'main' }, deps())).rejects.toThrow('only for role')
  })

  it('answers not required when nothing the source brings is linked to a plan', async () => {
    git('checkout', '-q', '-b', 'feat/x')
    put('src/a.ts', 'a\n')
    git('add', 'src/a.ts')
    git('commit', '-q', '-m', 'chore: a')
    expect((await auditorRunHandler({ project_root: root, role: 'acceptance', source: 'feat/x' }, deps())).status).toBe('not_required')
  })

  it('audits the newest plan with no verdict first, and a rejected one last', () => {
    const older = frozen()!
    git('checkout', '-q', '-b', 'feat/x')
    linkedCommit(older, 'src/a.ts')
    const newer = frozen('complex', PLAN.replace('- times in UTC', '- times in UTC\n- names in full'))!
    const tip = linkedCommit(newer, 'src/b.ts')
    const first = resolveAcceptanceTarget(root, null, 'feat/x', deps())
    expect(first.ok && first.t.range?.planHash, 'mutation: the oldest plan first').toBe(newer)
    accepted(treeOf(tip), newer, 'reject', [BLOCK])
    const second = resolveAcceptanceTarget(root, null, 'feat/x', deps())
    expect(second.ok && second.t.range?.planHash, 'mutation: a rejected plan hides the next one').toBe(older)
    expect(newer).not.toBe(older)
    expect(second.ok && second.t.range?.commits.other.length).toBe(1)
  })

  it('sends the frozen plan, the commits and the change from the default branch, checks the roadmap item and records the tree', async () => {
    approve()
    const plan = frozen()!
    git('checkout', '-q', '-b', 'feat/x')
    put('CONVENTIONS.md', `# Conventions\n\n## Time\n\n${RULE}\n\n## Names\n\nUse full words.\n`)
    git('add', 'CONVENTIONS.md')
    git('commit', '-q', '-m', 'docs: names')
    const tip = linkedCommit(plan, 'src/clock.ts', 'feat: clock')
    git('checkout', '-q', 'main')
    const wrong = runDeps([openAiReply({ role: 'acceptance', roadmap_item: 'RM-999', findings: [], decision: 'approve', previous_blocks: [] })])
    const fell = await auditorRunHandler({ project_root: root, role: 'acceptance', source: 'feat/x' }, wrong.d)
    expect(fell.status, 'mutation: the roadmap item of the acceptance is not checked').toBe('fallback')
    const user = sent(wrong.calls).user
    expect(user).toContain('kind="commits"')
    expect(user).toContain('feat: clock')
    expect(user, 'mutation: a commit linked to no plan is hidden').toContain('docs: names')
    expect(user, 'mutation: the change to the rule file is not sent').toContain('Use full words.')
    expect(user, 'mutation: the change of the rule files is not shown apart').toContain('kind="rule-changes"')
    expect(user).toContain('+src/clock.ts')
    expect(user).toContain('Acceptance criteria')
    rmSync(join(auditorStateDir(root)!, 'records.jsonl'))
    const right = runDeps([openAiReply({ role: 'acceptance', roadmap_item: 'RM-001', findings: [], decision: 'approve', previous_blocks: [] })])
    const out = await auditorRunHandler({ project_root: root, role: 'acceptance', source: 'feat/x' }, right.d)
    expect(out.status).toBe('approved')
    expect(records('verdict').at(-1), 'mutation: the verdict does not name the plan and the tree').toMatchObject({ role: 'acceptance', plan_hash: plan, tree: treeOf(tip), artifact_hash: acceptanceHash(treeOf(tip), plan) })
    expect(acceptanceGate(root, null, ask({ tip }), deps())?.refusal).toBeNull()
  })

  it('sends the same system and user text for the acceptance with its commits', async () => {
    approve()
    const plan = frozen()!
    git('checkout', '-q', '-b', 'feat/x')
    put('CONVENTIONS.md', `# Conventions\n\n## Time\n\n${RULE}\n\n## Names\n\nUse full words.\n`)
    git('add', 'CONVENTIONS.md')
    git('commit', '-q', '-m', 'docs: names')
    linkedCommit(plan, 'src/clock.ts', 'feat: clock')
    git('checkout', '-q', 'main')
    const r = runDeps([openAiReply({ role: 'acceptance', roadmap_item: 'RM-001', findings: [], decision: 'approve', previous_blocks: [] })])
    expect((await auditorRunHandler({ project_root: root, role: 'acceptance', source: 'feat/x' }, { ...r.d, random: () => Buffer.alloc(16, 0xab) })).status).toBe('approved')
    const out = sent(r.calls)
    const digest = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex')
    expect(digest(out.system), 'mutation: the instructions of the acceptance changed').toBe('2e0efafa5df45ea73c728c7f8ed8510b46316580043946608423fe389257aa9b')
    const named = out.user.split(git('rev-parse', 'feat/x').trim().slice(0, 12)).join('<clock>').split(git('rev-parse', 'feat/x~1').trim().slice(0, 12)).join('<names>')
    expect(named.match(/\b[0-9a-f]{12}\b/g), 'mutation: a commit id sent that is not one of the two commits of the source').toBeNull()
    expect(digest(named), 'mutation: the blocks of the acceptance package changed, or its commits are listed otherwise').toBe('c475ffc144f8cb460c1b0c02d0927389985b79bf4e385f8445c6b59b82524e7a')
  })

  it('reads the rules at the tip, so a block may quote a rule the integration adds', async () => {
    approve()
    const plan = frozen()!
    git('checkout', '-q', '-b', 'feat/x')
    put('CONVENTIONS.md', `# Conventions\n\n## Time\n\n${RULE}\n\n## Names\n\nUse full words.\n`)
    git('add', 'CONVENTIONS.md')
    git('commit', '-q', '-m', 'docs: names')
    linkedCommit(plan, 'src/clock.ts', 'feat: clock')
    git('checkout', '-q', 'main')
    const named = { severity: 'block', title: 'Short name', detail: 'a short name', citation: { source: 'CONVENTIONS.md', excerpt: 'Use full words.', ref: 'Names' } }
    const { d } = runDeps([openAiReply({ role: 'acceptance', roadmap_item: 'RM-001', findings: [named], decision: 'reject', previous_blocks: [] })])
    const out = await auditorRunHandler({ project_root: root, role: 'acceptance', source: 'feat/x' }, d)
    expect(out.status, 'mutation: the rules are read at HEAD, not at the tip').toBe('rejected')
  })

  it('falls when the frozen copy is gone, and the agent then does the role with the same source', async () => {
    approve()
    const plan = frozen()!
    git('checkout', '-q', '-b', 'feat/x')
    const tip = linkedCommit(plan, 'src/clock.ts')
    rmSync(join(auditorStateDir(root)!, 'plans', `${plan}.json`))
    const { d } = runDeps([])
    const out = await auditorRunHandler({ project_root: root, role: 'acceptance', source: 'feat/x' }, d)
    expect(out.status, 'mutation: a missing frozen plan blocks the work').toBe('fallback')
    expect('message' in out && out.message).toContain('source "feat/x"')
    const pkg = await auditorSelfReviewHandler({ project_root: root, role: 'acceptance', source: 'feat/x' }, d)
    expect(pkg.status).toBe('package')
    const done = await auditorSelfReviewHandler({ project_root: root, role: 'acceptance', source: 'feat/x', review: 'The plan copy is gone; the change stamps UTC as asked. approve' }, d)
    expect(done.status).toBe('recorded')
    expect(acceptanceGate(root, null, ask({ tip }), deps())?.refusal, 'mutation: the own review does not count for the integration').toBeNull()
  })
})

describe('the acceptance at level 2', () => {
  it('names the role and the source in every call the subagent answer asks for', async () => {
    const plan = frozen()!
    put('.claude/settings.json', JSON.stringify({ hooks: { PreToolUse: [AUDITOR_AGENT_HOOK, AUDITOR_CALLER_HOOK].map((h) => ({ matcher: h.matcher, hooks: [{ type: 'command', command: h.command, onFailure: h.onFailure }] })), SubagentStart: [{ matcher: AUDITOR_START_HOOK.matcher, hooks: [{ type: 'command', command: AUDITOR_START_HOOK.command, onFailure: AUDITOR_START_HOOK.onFailure }] }] } }))
    put('.claude/agents/rsct-auditor.md', auditorDefinitionText(RSCT_MCP_VERSION))
    for (const name of ['auditor-agent-guard.js', 'auditor-caller-guard.js', 'auditor-subagent-start.js']) put(`.rsct/scripts/${name}`, `#!/usr/bin/env node\n// rsct-mcp v=${RSCT_MCP_VERSION} — installed by /rsct-setup\nprocess.exit(0)\n`)
    git('add', '-A')
    git('commit', '-q', '-m', 'subagent mode')
    git('checkout', '-q', '-b', 'feat/x')
    linkedCommit(plan, 'src/clock.ts')
    git('checkout', '-q', 'main')
    const d = deps({ claudeHome: home, clientVersion: () => '2.1.358', promptFn: async () => ({ response: 'no', channel: 'windows' }) })
    const early = await auditorRunHandler({ project_root: root, role: 'acceptance', source: 'feat/x', subagent_failed: 'none yet' }, d)
    expect(early, 'mutation: the next call sent to the phase role').toMatchObject({ status: 'no_subagent', message: expect.stringContaining('Call rsct_auditor_run with role "acceptance" and source "feat/x" without subagent_failed') })
    const out = await auditorRunHandler({ project_root: root, role: 'acceptance', source: 'feat/x' }, d)
    expect(out.status, 'mutation: the subagent level not offered for the acceptance').toBe('subagent')
    expect(out.message, 'mutation: the next run sent to the phase role').toContain('call rsct_auditor_run with role "acceptance" and source "feat/x" again')
    expect(out.message, 'mutation: the declaration sent to the phase role').toContain('rsct_auditor_run with role "acceptance", source "feat/x" and subagent_failed set to the reason')
    if (out.status !== 'subagent') throw new Error(`expected the subagent level, got ${out.status}`)
    const bare = await auditorPackageHandler({ project_root: root, code: String(out.code), page: 1 }, d)
    expect(JSON.stringify(bare), 'mutation: the tool sends the declaration to the phase role').toContain('rsct_auditor_run with role \\"acceptance\\", the same source and subagent_failed')
    const declared = await auditorRunHandler({ project_root: root, role: 'acceptance', source: 'feat/x', subagent_failed: 'no subagent here' }, d)
    expect(declared).toMatchObject({ status: 'fallback', level: 3 })
  })
})

describe('the protected branches of the last commit, while git cannot read them', () => {
  function loseCommittedSettings(): void {
    const blob = git('rev-parse', 'HEAD:.rsct.json')
    const object = join(root, '.git', 'objects', blob.slice(0, 2), blob.slice(2))
    chmodSync(object, 0o644)
    rmSync(object)
  }

  function branchWithCommit(): string {
    git('checkout', '-q', '-b', 'feat/x')
    put('src/a.ts', 'a\n')
    git('add', 'src/a.ts')
    git('commit', '-q', '-m', 'chore: a')
    const tip = git('rev-parse', 'HEAD')
    git('checkout', '-q', 'main')
    return tip
  }

  it('refuses the acceptance target instead of taking the default list', () => {
    branchWithCommit()
    loseCommittedSettings()
    const out = resolveAcceptanceTarget(root, null, 'feat/x', deps())
    expect(out.ok, 'mutation: a failed read of the last commit taken as no protected branches there').toBe(false)
    if (out.ok) return
    expect(out.message).toMatch(/^RSCT cannot tell what is already integrated: the protected branches of the last commit could not be read, because git could not read the last commit — git said: "/)
  })

  it('refuses the acceptance gate before any dialog', () => {
    const tip = branchWithCommit()
    loseCommittedSettings()
    const gate = acceptanceGate(root, null, ask({ tip }), deps())
    expect(gate?.refusal?.reject_kind, 'mutation: the gate goes on with the default list').toBe('auditor_verdict_missing')
    expect(gate?.refusal?.reason).toContain('the protected branches of the last commit could not be read, because git could not read the last commit')
  })
})

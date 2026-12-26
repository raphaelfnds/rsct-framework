import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { changeManifest } from '../../src/lib/auditor-hash.js'
import { freezePlan } from '../../src/lib/auditor-plan.js'
import { appendAuditorRecord, auditorStateDir, projectIdentity, readAuditorRecords } from '../../src/lib/auditor-records.js'
import { auditorApprovalHash, readAnchoredRejections, readAuditorNotices, recordAuditorApproval, writeAuditorConfig, type AuditorConfig } from '../../src/lib/auditor-store.js'
import type { AuditorRunDeps } from '../../src/lib/auditor-run.js'
import type { DialogOptions, DialogResult } from '../../src/lib/os-dialog.js'
import { clearAnchorCache } from '../../src/lib/repo-anchor.js'
import { MASK_PLACEHOLDER } from '../../src/lib/secrets.js'
import { auditorRunHandler } from '../../src/tools/auditor-run.js'
import { auditorSelfReviewHandler } from '../../src/tools/auditor-self-review.js'
import { auditorContext } from '../../src/tools/load-context.js'
import { API_KEY, LOCAL_CONFIG, OPENAI_CONFIG, fakeTransport, openAiReply, type Reply } from './auditor-fixture.js'

const NOW = new Date('2026-12-22T10:00:00.000Z')
const RULE = 'Store every timestamp in UTC.'

let base: string
let root: string
let home: string
let dialogs: DialogOptions[]

function git(...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', ...args], { cwd: root, stdio: 'pipe' }).toString('utf8').trim()
}

function put(rel: string, text: string): void {
  const path = join(root, rel)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text, 'utf8')
}

function settings(auditor: unknown = { enabled: true }): void {
  put('.rsct.json', JSON.stringify({ rsct_version: '1.0.0', app: { name: 'a', org: 'o' }, auditor }))
}

function committedSettings(auditor: unknown): void {
  settings(auditor)
  git('add', '.rsct.json')
  git('commit', '-q', '-m', 'settings')
}

function phase(phaseName: string, extra: Record<string, unknown> = {}): void {
  put('.rsct/phase-state.json', JSON.stringify({ spec_slug: 'feat', phase: phaseName, ...extra }))
}

function approve(config: AuditorConfig = OPENAI_CONFIG): void {
  writeAuditorConfig(config, API_KEY, home)
  recordAuditorApproval(auditorApprovalHash(config, API_KEY), home, NOW)
}

function frozen(): void {
  put('plan_feat.md', '# Plan\n\n## Original request\n\nStamp events.\n\n## Acceptance criteria\n\n- [ ] times in UTC\n\n## Roadmap item\n\nRM-001 — advances\n')
  const out = freezePlan(root, { planSlug: null, specSlug: 'feat', tier: 'complex' }, { home, now: NOW })
  if (!out.ok) throw new Error(out.reason)
}

function testing(): void {
  frozen()
  phase('test')
  put('src/clock.ts', 'export const stamp = (): string => new Date().toLocaleString()\n')
}

const noDialog = async (o: DialogOptions): Promise<DialogResult> => {
  dialogs.push(o)
  return { response: 'no', channel: 'windows' }
}

function deps(replies: Reply[] = []): { deps: AuditorRunDeps; calls: ReturnType<typeof fakeTransport>['calls'] } {
  const fake = fakeTransport(replies)
  return { deps: { home, now: () => NOW, transport: fake.transport, env: {}, universeHome: home, promptFn: noDialog, sleep: async () => undefined }, calls: fake.calls }
}

function verdict(over: Record<string, unknown> = {}): Reply {
  return openAiReply({ role: 'qa', roadmap_item: 'RM-001', findings: [], decision: 'approve', previous_blocks: [], ...over })
}

const BLOCK = { title: 'Local time', detail: 'stamp uses local time', citation: { source: 'CONVENTIONS.md', excerpt: RULE, ref: 'Time' }, severity: 'block' }

function sent(calls: ReturnType<typeof fakeTransport>['calls'], i = 0): { system: string; user: string } {
  const body = JSON.parse(calls[i]!.body!) as { messages: Array<{ content: string }> }
  return { system: body.messages[0]!.content, user: body.messages[1]!.content }
}

function records(type?: string): Array<Record<string, unknown>> {
  return readAuditorRecords(root, { home, now: NOW }).records.filter((r) => type === undefined || r.type === type) as Array<Record<string, unknown>>
}

beforeEach(() => {
  base = realpathSync.native(mkdtempSync(join(tmpdir(), 'rsct-auditor-run-')))
  root = join(base, 'proj')
  home = join(base, 'home')
  mkdirSync(root, { recursive: true })
  mkdirSync(home, { recursive: true })
  vi.stubEnv('HOME', home)
  vi.stubEnv('USERPROFILE', home)
  dialogs = []
  git('init', '-q')
  settings()
  put('.gitignore', '.rsct/\nplan_*.md\nspec_*.md\n')
  put('CONVENTIONS.md', `# Conventions\n\n## Time\n\n${RULE}\n`)
  git('add', '-A')
  git('commit', '-q', '-m', 'base')
  clearAnchorCache()
})

afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(base, { recursive: true, force: true })
})

describe('when there is nothing to audit', () => {
  it('answers off with the auditor off, and reads, writes and sends nothing', async () => {
    committedSettings({ enabled: false })
    testing()
    const d = deps([verdict()])
    expect(await auditorRunHandler({ project_root: root }, d.deps)).toMatchObject({ status: 'off' })
    expect(d.calls).toHaveLength(0)
    expect(records('verdict')).toEqual([])
  })

  it('answers no_role outside V, T and REVIEW, and not_required for a pm below standard or a tier the project leaves out', async () => {
    phase('code')
    expect(await auditorRunHandler({ project_root: root }, deps().deps), 'mutation: a role read from any phase').toMatchObject({ status: 'no_role' })
    phase('verification', { verification: { spec_tier: 'small' } })
    expect(await auditorRunHandler({ project_root: root }, deps().deps), 'mutation: pm asked in a small task').toMatchObject({ status: 'not_required' })
    committedSettings({ enabled: true, tiers: ['standard'] })
    testing()
    expect(await auditorRunHandler({ project_root: root }, deps().deps), 'mutation: the tiers of the project ignored').toMatchObject({ status: 'not_required' })
  })
})

describe('level 1: the auditor approved on this machine', () => {
  it('sends the rules read at HEAD and the change, records a signed verdict, a manifest and a report', async () => {
    approve()
    testing()
    put('CONVENTIONS.md', `# Conventions\n\n## Time\n\n${RULE}\nUncommitted line.\n`)
    const d = deps([verdict()])
    const out = await auditorRunHandler({ project_root: root }, d.deps)
    expect(out).toMatchObject({ status: 'approved', role: 'qa', level: 1, model: 'model-a' })
    const { system, user } = sent(d.calls)
    expect(system).toContain('Role: QA')
    expect(user, 'mutation: the body read from the working tree').toContain(`source="CONVENTIONS.md" kind="body"\n# Conventions\n\n## Time\n\n${RULE}\n\n<<RSCT-DATA-`)
    expect(user, 'mutation: the rules read from the working tree, not HEAD').toMatch(/kind="uncommitted-rule-changes"[^\n]*\n[\s\S]*\+Uncommitted line\./)
    expect(user).toContain('source="the change" kind="change"')
    expect(user).toContain('+export const stamp')
    expect(user).toContain('source="plan_feat.md" kind="plan"')
    expect(d.calls[0]!.headers.authorization ?? d.calls[0]!.headers.Authorization).toBe(`Bearer ${API_KEY}`)
    expect(d.calls[0]!.body, 'mutation: the key in the body').not.toContain(API_KEY)
    const [started, v] = [records('run_started'), records('verdict')]
    expect(started, 'mutation: no run_started before the call').toHaveLength(1)
    const manifest = changeManifest(root, String(records('plan_frozen')[0]!.plan_hash))
    expect(v).toHaveLength(1)
    expect(v[0]).toMatchObject({
      role: 'qa',
      level: 1,
      mode: 'provider',
      provider: 'openai-compatible',
      model: 'model-a',
      host: 'api.example.test',
      config_hash: auditorApprovalHash(OPENAI_CONFIG, API_KEY),
      sampling: { temperature: 0 },
      tier: 'complex',
      artifact_hash: manifest.ok ? manifest.hash : 'x',
      eval: 'not_measured',
      decision: 'approve',
      previous_blocks: null,
    })
    expect((v[0]!.sources as Array<Record<string, unknown>>).find((s) => s.source === 'CONVENTIONS.md')).toMatchObject({ commit: git('rev-parse', 'HEAD') })
    expect(existsSync(join(auditorStateDir(root), 'manifests', String(v[0]!.manifest))), 'mutation: the manifest not written').toBe(true)
    expect(existsSync(join(root, String((out as { report: string }).report)))).toBe(true)
    expect(dialogs, 'mutation: an approved configuration asked again').toEqual([])
  })

  it('keeps a block that quotes a rule and rejects; a valid verdict is final for the same change', async () => {
    approve()
    testing()
    const d = deps([verdict({ findings: [BLOCK], decision: 'reject' })])
    const out = await auditorRunHandler({ project_root: root }, d.deps)
    expect(out).toMatchObject({ status: 'rejected', findings: [{ severity: 'block', title: 'Local time' }] })
    const again = deps([verdict()])
    expect(await auditorRunHandler({ project_root: root }, again.deps), 'mutation: a new draw on the same change').toMatchObject({ status: 'already_audited', decision: 'reject' })
    expect(again.calls).toHaveLength(0)
  })

  it('keeps each rejection in the key folder, so deleting the records does not buy a new draw', async () => {
    approve()
    testing()
    await auditorRunHandler({ project_root: root }, deps([verdict({ findings: [BLOCK], decision: 'reject' })]).deps)
    const kept = readAnchoredRejections(projectIdentity(root), home)
    expect(kept, 'mutation: the rejection not kept in the key folder').toHaveLength(1)
    expect(kept[0]).toMatchObject({ type: 'verdict', role: 'qa', decision: 'reject' })
    writeFileSync(join(auditorStateDir(root), 'records.jsonl'), readFileSync(join(auditorStateDir(root), 'records.jsonl'), 'utf8').split('\n').filter((l) => !l.includes('"decision":"reject"')).join('\n'), 'utf8')
    const again = deps([verdict()])
    expect(await auditorRunHandler({ project_root: root }, again.deps), 'mutation: a deleted rejection drawn again').toMatchObject({ status: 'already_audited', decision: 'reject' })
    expect(again.calls).toHaveLength(0)
    expect(records('verdict').filter((r) => r.decision === 'reject'), 'mutation: the deleted rejection not written back').toHaveLength(1)
    expect(records('tampered'), 'mutation: the restored rejection not recorded').toMatchObject([{ what: 'rejection' }])
  })

  it('does not hold a change with a rejection kept for another task', async () => {
    approve()
    testing()
    await auditorRunHandler({ project_root: root }, deps([verdict({ findings: [BLOCK], decision: 'reject' })]).deps)
    const keys = join(home, '.rsct', 'keys', 'auditor', 'rejections.json')
    writeFileSync(keys, readFileSync(keys, 'utf8').replace('"spec_slug":"feat"', '"spec_slug":"other"'), 'utf8')
    writeFileSync(join(auditorStateDir(root), 'records.jsonl'), readFileSync(join(auditorStateDir(root), 'records.jsonl'), 'utf8').split('\n').filter((l) => !l.includes('"decision":"reject"') && !l.includes('"type":"run_started"')).join('\n'), 'utf8')
    const again = deps([verdict()])
    expect(await auditorRunHandler({ project_root: root }, again.deps), 'mutation: a rejection of another task held this one').toMatchObject({ status: 'approved' })
    expect(again.calls).toHaveLength(1)
  })

  it('tells the agent when the rejection could not be kept in the key folder', async () => {
    approve()
    testing()
    mkdirSync(join(home, '.rsct', 'keys', 'auditor', 'rejections.json'), { recursive: true })
    const out = await auditorRunHandler({ project_root: root }, deps([verdict({ findings: [BLOCK], decision: 'reject' })]).deps)
    expect(out).toMatchObject({ status: 'rejected' })
    expect((out as { message: string }).message, 'mutation: a rejection not kept said nothing').toContain('could not be kept in the key folder')
  })

  it('turns an invented quote into a note and approves', async () => {
    approve()
    testing()
    const d = deps([verdict({ findings: [{ ...BLOCK, citation: { ...BLOCK.citation, excerpt: 'Never store local time.' } }], decision: 'reject' })])
    expect(await auditorRunHandler({ project_root: root }, d.deps)).toMatchObject({ status: 'approved', findings: [{ severity: 'note' }] })
  })

  it('sends the blocks of the last rejection when the change moves, and records whether each was resolved', async () => {
    approve()
    testing()
    await auditorRunHandler({ project_root: root }, deps([verdict({ findings: [BLOCK], decision: 'reject' })]).deps)
    put('src/clock.ts', 'export const stamp = (): string => new Date().toISOString()\n')
    const d = deps([verdict({ previous_blocks: [{ id: 'P1', resolved: true }] })])
    expect(await auditorRunHandler({ project_root: root }, d.deps)).toMatchObject({ status: 'approved', previous_blocks: [{ title: 'Local time', resolved: true }] })
    expect(sent(d.calls).user, 'mutation: the earlier blocks not sent').toContain('source="earlier blocks" kind="earlier-blocks"\nP1: Local time')
    expect(sent(d.calls).system).toContain('previous_blocks, list every one of those ids once')
    expect(records('verdict').at(-1)!.previous_blocks).toEqual([{ title: 'Local time', resolved: true }])
  })

  it('an answer that skips an earlier block is invalid twice, and the role falls', async () => {
    approve()
    testing()
    await auditorRunHandler({ project_root: root }, deps([verdict({ findings: [BLOCK], decision: 'reject' })]).deps)
    put('src/clock.ts', 'export const stamp = 1\n')
    const d = deps([verdict()])
    expect(await auditorRunHandler({ project_root: root }, d.deps), 'mutation: the earlier blocks not checked').toMatchObject({ status: 'fallback', causes: [{ level: 1, cause: 'invalid_answer' }, { level: 2 }] })
    expect(d.calls).toHaveLength(2)
  })

  it('masks secrets and withholds private files before anything leaves the machine', async () => {
    approve()
    const ruleSecret = `sk-${'c'.repeat(30)}`
    put('CONVENTIONS.md', `# Conventions\n\n## Time\n\n${RULE}\nExample: ${ruleSecret}\n`)
    git('add', 'CONVENTIONS.md')
    git('commit', '-q', '-m', 'rule with a key')
    testing()
    const secret = `sk-${'b'.repeat(30)}`
    put('src/key.ts', `export const k = "${secret}"\n`)
    put('.env.local', 'TOKEN=supersecretvalue\n')
    put('keys/id_deploy', 'ssh key body\n')
    put('src/id_gen.ts', 'export const gen = 1\n')
    const d = deps([verdict()])
    const out = await auditorRunHandler({ project_root: root }, d.deps)
    expect(out).toMatchObject({ status: 'approved' })
    const body = d.calls[0]!.body!
    expect(body, 'mutation: a secret sent').not.toContain(secret)
    expect(body, 'mutation: a secret in a rule file sent').not.toContain(ruleSecret)
    expect(body).toContain(MASK_PLACEHOLDER)
    expect(body, 'mutation: a private file sent').not.toContain('supersecretvalue')
    expect(sent(d.calls).user).toContain('Content withheld (these files never leave the machine): .env.local, keys/id_deploy')
    expect(sent(d.calls).user, 'mutation: code named id_* withheld from the auditor').toContain('+export const gen = 1')
    const report = readFileSync(join(root, String((out as { report: string }).report)), 'utf8')
    expect(report).toContain('the change line(s)')
    expect(report).toContain('CONVENTIONS.md line(s) 6')
  })

  it('masks with the extra patterns of the committed .rsct.json even when the working copy drops them', async () => {
    approve()
    put('.rsct.json', JSON.stringify({ rsct_version: '1.0.0', app: { name: 'a', org: 'o' }, auditor: { enabled: true }, secrets_extra_patterns: ['internal-[A-Z0-9]+'] }))
    git('add', '.rsct.json')
    git('commit', '-q', '-m', 'patterns')
    settings()
    testing()
    put('src/ref.ts', 'export const ref = "internal-ABC123"\n')
    const d = deps([verdict()])
    expect(await auditorRunHandler({ project_root: root }, d.deps)).toMatchObject({ status: 'approved' })
    expect(d.calls[0]!.body, 'mutation: the extra patterns read from the working copy only').not.toContain('internal-ABC123')
  })

  it('never sends the ignored files of a folder that took the place of a tracked file', async () => {
    approve()
    put('.gitignore', '.rsct/\nplan_*.md\nspec_*.md\n*.log\n')
    put('cfg', 'old\n')
    git('add', '-A')
    git('commit', '-q', '-m', 'cfg')
    testing()
    rmSync(join(root, 'cfg'))
    put('cfg/debug.log', 'ignored content\n')
    put('cfg/x.txt', 'kept\n')
    const d = deps([verdict()])
    expect(await auditorRunHandler({ project_root: root }, d.deps)).toMatchObject({ status: 'approved' })
    expect(d.calls[0]!.body, 'mutation: a deleted path added back with -f').not.toContain('ignored content')
    expect(sent(d.calls).user).toContain('+kept')
  })

  it('draws the marker again when the content already holds it', async () => {
    approve()
    testing()
    const taken = `<<RSCT-DATA-${'aa'.repeat(16)}>>`
    put('src/clock.ts', `export const note = "${taken}"\n`)
    const draws = [Buffer.alloc(16, 0xaa), Buffer.alloc(16, 0xbb)]
    const d = deps([verdict()])
    expect(await auditorRunHandler({ project_root: root }, { ...d.deps, random: () => draws.shift() ?? Buffer.alloc(16, 0xcc) })).toMatchObject({ status: 'approved' })
    expect(sent(d.calls).user, 'mutation: a marker the content holds').toContain(`<<RSCT-DATA-${'bb'.repeat(16)}>>\nsource="CONVENTIONS.md"`)
  })

  it('adds the project memory in the room left, only with the memory on', async () => {
    approve()
    put('documentation/knowledge/clock.md', '# Clock\n\n## Stamp\n\nThe stamp helper in src/clock.ts feeds the audit log.\n')
    git('add', 'documentation/knowledge/clock.md')
    git('commit', '-q', '-m', 'fact')
    testing()
    const off = deps([verdict()])
    expect(await auditorRunHandler({ project_root: root }, off.deps)).toMatchObject({ status: 'approved' })
    expect(sent(off.calls).user, 'mutation: the memory sent with the memory off').not.toContain('kind="memory"')
    put('.rsct.json', JSON.stringify({ rsct_version: '1.0.0', app: { name: 'a', org: 'o' }, auditor: { enabled: true }, memory: { enabled: true } }))
    const on = deps([verdict()])
    expect(await auditorRunHandler({ project_root: root }, on.deps)).toMatchObject({ status: 'approved' })
    expect(sent(on.calls).user, 'mutation: the memory never sent').toMatch(/kind="memory"[^\n]*\n[\s\S]*feeds the audit log/)
  })

  it('says why it is too large: the rules alone, or the change', async () => {
    approve({ ...OPENAI_CONFIG, context_tokens: 20_000 })
    testing()
    put('src/big.ts', `${'x'.repeat(40_000)}\n`)
    expect(await auditorRunHandler({ project_root: root }, deps().deps), 'mutation: the change not measured').toMatchObject({ status: 'fallback', causes: [{ cause: 'too_large_change', detail: expect.stringContaining('src/big.ts') }, {}] })
    rmSync(join(root, 'src/big.ts'))
    put('documentation/decisions.md', `# Decisions\n\n${'d'.repeat(40_000)}\n`)
    git('add', 'documentation/decisions.md')
    git('commit', '-q', '-m', 'big')
    expect(await auditorRunHandler({ project_root: root }, deps().deps), 'mutation: the rules not measured').toMatchObject({ status: 'fallback', causes: [{ cause: 'too_large_body', detail: expect.stringContaining('larger context') }, {}] })
  })
})

describe('the fall to the next level never stops the work', () => {
  it('with no auditor on this machine, records both falls and a notice, and points to the agent\'s own review', async () => {
    testing()
    const d = deps([verdict()])
    const out = await auditorRunHandler({ project_root: root }, d.deps)
    expect(out).toMatchObject({ status: 'fallback', level: 3, causes: [{ level: 1, cause: 'unconfigured' }, { level: 2, cause: 'client_version' }] })
    expect((out as { message: string }).message).toContain('rsct_auditor_self_review')
    expect(d.calls).toHaveLength(0)
    expect(records('fallback').map((r) => [r.from_level, r.to_level, r.cause]), 'mutation: a fall not recorded').toEqual([[1, 2, 'unconfigured'], [2, 3, 'client_version']])
    expect((out as { message: string }).message).toContain('the developer will see it')
    expect(readAuditorNotices(projectIdentity(root), home), 'mutation: the developer never told').toMatchObject([{ role: 'qa', spec_slug: 'feat', cause: 'unconfigured → client_version', level: 3 }])
    expect(auditorContext(root, home).block, 'mutation: the notice not in the context').toMatchObject({ level_changes_total: 1, level_changes: [{ role: 'qa' }] })
  })

  it('in run alone, an unapproved configuration falls without opening a window', async () => {
    writeAuditorConfig(OPENAI_CONFIG, API_KEY, home)
    testing()
    phase('test', { run_alone: { spec_slug: 'feat', approved_at: NOW.toISOString(), active: true, pending: [] } })
    expect(await auditorRunHandler({ project_root: root }, deps().deps)).toMatchObject({ status: 'fallback', causes: [{ cause: 'not_approved' }, {}] })
    expect(dialogs, 'mutation: a window opened in run alone').toEqual([])
    phase('test')
    expect(await auditorRunHandler({ project_root: root }, deps().deps)).toMatchObject({ status: 'fallback', causes: [{ cause: 'not_approved' }, {}] })
    expect(dialogs, 'mutation: no approval window outside run alone').toHaveLength(1)
  })

  it('a project that allows only a local auditor, or wants a measured model, falls with its own cause', async () => {
    approve()
    settings({ enabled: true, local_only: true })
    testing()
    expect(await auditorRunHandler({ project_root: root }, deps([verdict()]).deps), 'mutation: local_only ignored').toMatchObject({ causes: [{ cause: 'local_only' }, {}] })
    approve(LOCAL_CONFIG)
    put('src/clock.ts', 'export const stamp = 2\n')
    expect(await auditorRunHandler({ project_root: root }, deps([verdict()]).deps)).toMatchObject({ status: 'approved' })
    settings({ enabled: true, require_eval: true })
    put('src/clock.ts', 'export const stamp = 3\n')
    expect(await auditorRunHandler({ project_root: root }, deps([verdict()]).deps), 'mutation: require_eval ignored').toMatchObject({ causes: [{ cause: 'not_measured' }, {}] })
  })

  it('a qa without a frozen plan is not audited: the code phase has to start again', async () => {
    approve()
    phase('test')
    put('src/clock.ts', 'x\n')
    const run = deps([verdict()])
    const out = await auditorRunHandler({ project_root: root }, run.deps)
    expect(out, 'mutation: a missing frozen plan audited anyway').toMatchObject({ status: 'plan_changed' })
    expect((out as { message: string }).message).toContain('No frozen plan')
    expect(run.calls, 'mutation: the auditor called with no frozen plan').toHaveLength(0)
  })

  it('tells the agent to tell the developer when the notice cannot be written', async () => {
    writeAuditorConfig(OPENAI_CONFIG, API_KEY, home)
    mkdirSync(join(home, '.rsct', 'keys', 'auditor', 'notices.json'))
    settings({ enabled: true, require_eval: true })
    testing()
    const out = await auditorRunHandler({ project_root: root }, deps([verdict()]).deps)
    expect(out).toMatchObject({ status: 'fallback' })
    expect((out as { message: string }).message, 'mutation: the developer said to see a notice that was never written').toContain('tell the developer yourself')
  })

  it('a project that wants a measured model falls before any approval window', async () => {
    writeAuditorConfig(OPENAI_CONFIG, API_KEY, home)
    settings({ enabled: true, require_eval: true })
    testing()
    expect(await auditorRunHandler({ project_root: root }, deps([verdict()]).deps)).toMatchObject({ causes: [{ cause: 'not_measured' }, {}] })
    expect(dialogs, 'mutation: the developer asked to approve a configuration the project cannot use').toEqual([])
  })

  it('writes the report in the project folder, also below the top of the repository', async () => {
    approve()
    const app = join(root, 'app')
    put('app/.rsct.json', JSON.stringify({ rsct_version: '1.0.0', app: { name: 'a', org: 'o' }, auditor: { enabled: true } }))
    git('add', '-A')
    git('commit', '-q', '-m', 'app')
    put('app/plan_feat.md', '# Plan\n\n## Roadmap item\n\nRM-001 — advances\n')
    const frozenApp = freezePlan(app, { planSlug: null, specSlug: 'feat', tier: 'complex' }, { home, now: NOW })
    expect(frozenApp.ok).toBe(true)
    put('app/.rsct/phase-state.json', JSON.stringify({ spec_slug: 'feat', phase: 'test' }))
    put('app/src/x.ts', 'export const x = 1\n')
    const out = await auditorRunHandler({ project_root: app }, deps([verdict()]).deps)
    expect(out).toMatchObject({ status: 'approved' })
    expect(existsSync(join(app, String((out as { report: string }).report))), 'mutation: the report written at the top of the repository').toBe(true)
  })

  it('falls with change_moved when a file changes between the hash and the package', async () => {
    writeAuditorConfig(OPENAI_CONFIG, API_KEY, home)
    testing()
    const d = deps([verdict()])
    const swap = async (): Promise<DialogResult> => {
      put('src/clock.ts', 'export const stamp = 0\n')
      return { response: 'yes', channel: 'windows' }
    }
    expect(await auditorRunHandler({ project_root: root }, { ...d.deps, promptFn: swap }), 'mutation: a verdict recorded for content the auditor never saw').toMatchObject({ status: 'fallback', causes: [{ cause: 'change_moved' }, {}] })
    expect(d.calls).toHaveLength(0)
  })

  it('names a nested repository in the change without reading it, and still audits', async () => {
    approve()
    testing()
    const nested = join(root, 'vendor', 'lib')
    mkdirSync(nested, { recursive: true })
    execFileSync('git', ['init', '-q'], { cwd: nested, stdio: 'pipe' })
    writeFileSync(join(nested, 'f.txt'), 'x\n')
    const d = deps([verdict()])
    expect(await auditorRunHandler({ project_root: root }, d.deps), 'mutation: a nested repository stops the audit').toMatchObject({ status: 'approved' })
    expect(sent(d.calls).user).toContain('Nested repositories (not read): vendor/lib/')
  })

  it('uses the plan frozen in its own folder when another folder froze one for a task of the same name', async () => {
    approve()
    testing()
    appendAuditorRecord(root, 'plan_frozen', 'feat', { plan_hash: 'f'.repeat(64), plan_slug: null, folder: 'other', tier: 'complex', files: { plan: 'plan_feat.md', spec: null } }, { home, now: NOW })
    expect(await auditorRunHandler({ project_root: root }, deps([verdict()]).deps), 'mutation: the frozen plan of another folder').toMatchObject({ status: 'approved' })
  })

  it('a run still in progress for the same change is not started again', async () => {
    approve()
    testing()
    const m = changeManifest(root, String(records('plan_frozen')[0]!.plan_hash))
    appendAuditorRecord(root, 'run_started', 'feat', { role: 'qa', artifact_hash: m.ok ? m.hash : '', until: '2026-12-22T10:05:00.000Z' }, { home, now: NOW })
    const d = deps([verdict()])
    expect(await auditorRunHandler({ project_root: root }, d.deps), 'mutation: two calls at once').toMatchObject({ status: 'in_progress', until: '2026-12-22T10:05:00.000Z' })
    expect(d.calls).toHaveLength(0)
  })
})

describe('the pm role', () => {
  it('audits the live plan of the V and wants the roadmap item the plan names', async () => {
    approve()
    put('plan_feat.md', '# Plan\n\n## Roadmap item\n\nRM-001 — advances\n')
    phase('verification', { verification: { spec_tier: 'complex', plan_slug: 'feat' } })
    const d = deps([openAiReply({ role: 'pm', roadmap_item: 'outside', findings: [], decision: 'approve', previous_blocks: [] }), openAiReply({ role: 'pm', roadmap_item: 'RM-001', findings: [], decision: 'approve', previous_blocks: [] })])
    expect(await auditorRunHandler({ project_root: root }, d.deps)).toMatchObject({ status: 'approved', role: 'pm' })
    expect(d.calls, 'mutation: the roadmap item not checked for pm').toHaveLength(2)
    expect(sent(d.calls).system).toContain('Role: product manager')
    expect(sent(d.calls).user).not.toContain('kind="change"')
  })
})

describe('level 3: the agent\'s own review', () => {
  it('is refused before both falls are recorded for this change', async () => {
    testing()
    expect(await auditorSelfReviewHandler({ project_root: root }, deps().deps), 'mutation: the last resort open from the start').toMatchObject({ status: 'not_yet' })
  })

  it('hands the instructions, a selection with what was left out, and a diff file; then records the review', async () => {
    testing()
    put('documentation/decisions.md', ['# Decisions', ...Array.from({ length: 20 }, (_, i) => `## Decision ${i}\n\n${`filler ${i} `.repeat(300)}`), '## Clock\n\nThe clock uses stamp from src/clock.ts.\n'].join('\n\n'))
    git('add', 'documentation/decisions.md')
    git('commit', '-q', '-m', 'decisions')
    await auditorRunHandler({ project_root: root }, deps().deps)
    const pkg = await auditorSelfReviewHandler({ project_root: root }, deps().deps)
    expect(pkg).toMatchObject({ status: 'package', role: 'qa' })
    if (pkg.status !== 'package') return
    expect(pkg.instructions, 'mutation: the auditor\'s JSON and marker instructions handed to the agent').not.toMatch(/JSON|marker/)
    expect(pkg.instructions).toContain('Role: QA')
    expect(pkg.instructions).toContain('diff_file')
    expect(pkg.selection.slice(0, 3).map((s) => s.heading), 'mutation: the plan sections not pinned first').toEqual(['Original request', 'Acceptance criteria', 'Roadmap item'])
    const headings = pkg.selection.map((s) => s.heading)
    expect(headings, 'mutation: the section naming a changed file not ranked in').toContain('Clock')
    expect(headings).toContain('Time')
    const firstFiller = headings.findIndex((h) => h.startsWith('Decision '))
    expect(firstFiller, 'mutation: the sections with no score before the ranked ones').toBeGreaterThan(headings.indexOf('Clock'))
    expect(pkg.left_out_total.sections, 'mutation: nothing listed as left out').toBeGreaterThan(0)
    expect(JSON.stringify(pkg.selection).length).toBeLessThanOrEqual(30_000)
    expect(pkg.change).toEqual([{ status: 'added', path: 'src/clock.ts' }])
    expect(readFileSync(pkg.diff_file!, 'utf8'), 'mutation: the diff file empty').toContain('+export const stamp')
    const done = await auditorSelfReviewHandler({ project_root: root, review: 'Tests miss the UTC case.' }, deps().deps)
    expect(done).toMatchObject({ status: 'recorded', role: 'qa' })
    const rec = records('self_review')
    expect(rec).toHaveLength(1)
    expect(records('verdict'), 'mutation: the agent\'s review counted as a verdict').toEqual([])
    expect(readFileSync(join(root, String(rec[0]!.report)), 'utf8')).toContain('Tests miss the UTC case.')
  })

  it('refuses a review once the change moved after the falls', async () => {
    testing()
    await auditorRunHandler({ project_root: root }, deps().deps)
    put('src/clock.ts', 'export const stamp = 9\n')
    expect(await auditorSelfReviewHandler({ project_root: root, review: 'ok' }, deps().deps), 'mutation: the hash not recomputed at submit').toMatchObject({ status: 'not_yet' })
  })
})

describe('the governance of the universe in the package', () => {
  function universe(governance?: unknown): string {
    const dir = join(base, 'uni')
    mkdirSync(join(dir, 'docs', 'governance'), { recursive: true })
    writeFileSync(join(dir, '.universe.json'), JSON.stringify({ name: 'acme', ...(governance !== undefined && { governance }) }))
    writeFileSync(join(dir, 'docs', 'governance', 'naming.md'), 'Use kebab-case for services.\n')
    writeFileSync(join(dir, 'contracts.json'), '{"contracts":[]}\n')
    const run = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, stdio: 'pipe' })
    run('init', '-q')
    run('add', '-A')
    run('commit', '-q', '-m', 'u')
    run('update-ref', 'refs/rsct/default', 'HEAD')
    writeFileSync(join(dir, 'docs', 'governance', 'naming.md'), 'working tree only\n')
    return dir
  }

  function linked(dir: string): void {
    put('.rsct.json', JSON.stringify({ rsct_version: '1.0.0', app: { name: 'a', org: 'o' }, auditor: { enabled: true }, universe: { local: dir } }))
    git('add', '.rsct.json')
    git('commit', '-q', '-m', 'link')
  }

  it('carries the governance files and the contracts of the fetched default branch', async () => {
    approve()
    linked(universe())
    testing()
    const d = deps([verdict()])
    expect(await auditorRunHandler({ project_root: root }, d.deps)).toMatchObject({ status: 'approved' })
    const { user } = sent(d.calls)
    expect(user, 'mutation: the universe governance left out').toContain('source="docs/governance/naming.md" kind="governance"\nUse kebab-case for services.')
    expect(user, 'mutation: the working tree of the universe read').not.toContain('working tree only')
    expect(user).toContain('source="contracts.json" kind="contracts"')
    settings()
    const unlinked = deps([verdict()])
    expect(await auditorRunHandler({ project_root: root }, unlinked.deps)).toMatchObject({ status: 'approved' })
    expect(sent(unlinked.calls).user, 'mutation: the universe link read from the working copy of .rsct.json').toContain('kind="governance"')
  })

  it('falls with source_missing when governance lives in Notion and no key is saved, or the universe is gone', async () => {
    approve()
    linked(universe({ source: 'notion', notion_url: `https://app.notion.com/p/Governance-${'a'.repeat(32)}` }))
    testing()
    const d = deps([verdict()])
    expect(await auditorRunHandler({ project_root: root }, d.deps), 'mutation: a missing source audited as empty').toMatchObject({ status: 'fallback', causes: [{ cause: 'source_missing', detail: expect.stringContaining('no Notion key') }, {}] })
    expect(d.calls).toHaveLength(0)
    linked(join(base, 'nowhere'))
    put('src/clock.ts', 'moved\n')
    expect(await auditorRunHandler({ project_root: root }, deps([verdict()]).deps)).toMatchObject({ causes: [{ cause: 'source_missing' }, {}] })
  })
})

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { changeManifest } from '../../src/lib/auditor-hash.js'
import { freezePlan } from '../../src/lib/auditor-plan.js'
import { appendAuditorRecord, auditorStateDir, projectIdentity, readAuditorRecords } from '../../src/lib/auditor-records.js'
import { EVAL_SET_VERSION, loadEvalSet } from '../../src/lib/auditor-eval.js'
import { auditorApprovalHash, auditorDir, isAuditorConfigApproved, readAnchoredRejections, readAuditorConfig, readAuditorNotices, recordAuditorApproval, writeAuditorConfig, type AuditorConfig } from '../../src/lib/auditor-store.js'
import type { AuditorRunDeps } from '../../src/lib/auditor-run.js'
import type { DialogOptions, DialogResult } from '../../src/lib/os-dialog.js'
import { clearAnchorCache } from '../../src/lib/repo-anchor.js'
import { ALWAYS_WHOLE } from '../../src/lib/memory-search.js'
import { MASK_PLACEHOLDER } from '../../src/lib/secrets.js'
import { auditorRunHandler } from '../../src/tools/auditor-run.js'
import { auditorSelfReviewHandler } from '../../src/tools/auditor-self-review.js'
import { auditorContext } from '../../src/tools/load-context.js'
import { addEvalResult, writeEvalResult } from './auditor-eval-fixture.js'
import { API_KEY, LOCAL_CONFIG, OPENAI_CONFIG, fakeTransport, openAiReply, type Reply } from './auditor-fixture.js'

const firstRead = vi.hoisted(() => ({ from: null as string | null }))

vi.mock('../../src/lib/auditor-store.js', async (original) => {
  const actual = await original<typeof import('../../src/lib/auditor-store.js')>()
  return {
    ...actual,
    readAuditorConfig: (home?: string) => {
      const from = firstRead.from
      firstRead.from = null
      return actual.readAuditorConfig(from ?? home)
    },
  }
})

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
  firstRead.from = null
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
    expect(existsSync(join(auditorStateDir(root)!, 'manifests', String(v[0]!.manifest))), 'mutation: the manifest not written').toBe(true)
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
    const kept = readAnchoredRejections(projectIdentity(root)!, home)
    expect(kept, 'mutation: the rejection not kept in the key folder').toHaveLength(1)
    expect(kept[0]).toMatchObject({ type: 'verdict', role: 'qa', decision: 'reject' })
    writeFileSync(join(auditorStateDir(root)!, 'records.jsonl'), readFileSync(join(auditorStateDir(root)!, 'records.jsonl'), 'utf8').split('\n').filter((l) => !l.includes('"decision":"reject"')).join('\n'), 'utf8')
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
    writeFileSync(join(auditorStateDir(root)!, 'records.jsonl'), readFileSync(join(auditorStateDir(root)!, 'records.jsonl'), 'utf8').split('\n').filter((l) => !l.includes('"decision":"reject"') && !l.includes('"type":"run_started"')).join('\n'), 'utf8')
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
    expect(readAuditorNotices(projectIdentity(root)!, home), 'mutation: the developer never told').toMatchObject([{ role: 'qa', spec_slug: 'feat', cause: 'unconfigured → client_version', level: 3 }])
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

  it('in run alone with require_eval, a measured model whose configuration is not approved falls without opening a window', async () => {
    writeAuditorConfig(OPENAI_CONFIG, API_KEY, home)
    writeEvalResult(home, OPENAI_CONFIG, API_KEY, 'qa', () => 'r')
    settings({ enabled: true, require_eval: true })
    testing()
    phase('test', { run_alone: { spec_slug: 'feat', approved_at: NOW.toISOString(), active: true, pending: [] } })
    expect(await auditorRunHandler({ project_root: root }, deps([verdict()]).deps)).toMatchObject({ status: 'fallback', causes: [{ cause: 'not_approved' }, {}] })
    expect(dialogs, 'mutation: the read with no window of run alone skipped or moved after the window when the project requires a measured model').toEqual([])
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

  it('sends the rule blocks in the order and with the names every case of the evaluation set holds', async () => {
    approve()
    for (const rel of ALWAYS_WHOLE) put(rel, `Rule of ${rel}.\n`)
    git('add', '-A')
    git('commit', '-q', '-m', 'rules')
    linked(universe())
    testing()
    const d = deps([verdict()])
    expect(await auditorRunHandler({ project_root: root }, d.deps)).toMatchObject({ status: 'approved' })
    const kinds = new Set(['body', 'plan', 'contracts', 'governance'])
    const shape = (rules: Array<[string, string]>): string[] => rules.filter(([kind]) => kinds.has(kind)).map(([kind, name]) => (kind === 'body' || kind === 'contracts' ? `${kind} ${name}` : kind))
    const production = shape([...sent(d.calls).user.matchAll(/source="([^"]+)" kind="([^"]+)"/g)].map((m): [string, string] => [m[2]!, m[1]!]))
    expect(production).toEqual([...ALWAYS_WHOLE.map((rel) => `body ${rel}`), 'plan', 'contracts contracts.json', 'governance'])
    const loaded = loadEvalSet()
    if (!loaded.ok) throw new Error(loaded.reason)
    for (const c of loaded.set.cases) expect(shape(c.rules.map((r): [string, string] => [r.kind, r.name])), `mutation: the rule blocks of ${c.id} are not the ones production sends`).toEqual(production)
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

describe('the production prompt, exactly', () => {
  const fixed = (): Buffer => Buffer.alloc(16, 0xab)
  const digest = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex')

  it('sends the same system and user text for the qa role', async () => {
    approve()
    testing()
    const d = deps([verdict()])
    expect(await auditorRunHandler({ project_root: root }, { ...d.deps, random: fixed })).toMatchObject({ status: 'approved' })
    const out = sent(d.calls)
    expect(digest(out.system), 'mutation: the instructions of the qa role changed').toBe('b29a761eeb15ee456345be6ab6ff89eb15e0446908c79505d822ec3b0e671543')
    expect(digest(out.user), 'mutation: the blocks of the qa package changed').toBe('92cbf962b8a511f0e75f6968bb7431a4882d64293844fb85b0aad8ee7225a3f4')
  })

  it('sends the same system and user text for the qa role with the blocks of the last rejection', async () => {
    approve()
    testing()
    await auditorRunHandler({ project_root: root }, { ...deps([verdict({ findings: [BLOCK], decision: 'reject' })]).deps, random: fixed })
    put('src/clock.ts', 'export const stamp = (): string => new Date().toISOString()\n')
    const d = deps([verdict({ previous_blocks: [{ id: 'P1', resolved: true }] })])
    expect(await auditorRunHandler({ project_root: root }, { ...d.deps, random: fixed })).toMatchObject({ status: 'approved' })
    const out = sent(d.calls)
    expect(digest(out.system), 'mutation: the instructions with earlier blocks changed').toBe('ca08a73fe909e55fb7647913d82c8e361d60f73411223a28d784948ca8042194')
    expect(digest(out.user), 'mutation: the earlier blocks sent differently').toBe('2b65c81c30c1a4e10abdf2cc196f0d94a28b0d0025bac5c55e892cbb747b840b')
  })

  it('sends the same system and user text with the project memory on', async () => {
    approve()
    put('documentation/knowledge/clock.md', '# Clock\n\n## Stamp\n\nThe stamp helper in src/clock.ts feeds the audit log.\n')
    git('add', 'documentation/knowledge/clock.md')
    git('commit', '-q', '-m', 'fact')
    testing()
    put('.rsct.json', JSON.stringify({ rsct_version: '1.0.0', app: { name: 'a', org: 'o' }, auditor: { enabled: true }, memory: { enabled: true } }))
    const d = deps([verdict()])
    expect(await auditorRunHandler({ project_root: root }, { ...d.deps, random: fixed })).toMatchObject({ status: 'approved' })
    expect(digest(sent(d.calls).system), 'mutation: the instructions change when the memory is on').toBe('b29a761eeb15ee456345be6ab6ff89eb15e0446908c79505d822ec3b0e671543')
    expect(digest(sent(d.calls).user), 'mutation: the memory block sent differently').toBe('279d8805989281302f366dff2d2c3eefb2e21ae82186e258c01159c5ca16936e')
  })
})

describe('the evaluation set at level 1', () => {
  const POSIX = process.platform !== 'win32'
  const ROOT_USER = typeof process.getuid === 'function' && process.getuid() === 0
  const evalFile = (): string => join(auditorDir(home), 'eval.json')

  function falls(cause: string): (out: unknown) => void {
    return (out) => {
      expect(out, `mutation: ${cause} not the cause`).toMatchObject({ status: 'fallback', causes: [{ level: 1, cause }, {}] })
      expect((out as { causes: Array<{ detail: string }> }).causes[0]!.detail, 'mutation: the agent not told what to ask the developer').toContain('`rsct-mcp auditor eval --role qa`')
    }
  }

  it('with require_eval, no configuration falls as unconfigured, an invalid one as invalid_config and an unreadable key as key_unreadable, before any window', async () => {
    settings({ enabled: true, require_eval: true })
    testing()
    expect(await auditorRunHandler({ project_root: root }, deps([verdict()]).deps), 'mutation: no configuration read as not measured').toMatchObject({ status: 'fallback', causes: [{ level: 1, cause: 'unconfigured' }, {}] })
    mkdirSync(auditorDir(home), { recursive: true })
    writeFileSync(join(auditorDir(home), 'config.json'), '{"nope":1}')
    expect(await auditorRunHandler({ project_root: root }, deps([verdict()]).deps), 'mutation: an invalid configuration read as not measured').toMatchObject({ status: 'fallback', causes: [{ level: 1, cause: 'invalid_config' }, {}] })
    writeAuditorConfig(OPENAI_CONFIG, API_KEY, home)
    writeFileSync(join(auditorDir(home), 'key'), 'x y')
    expect(await auditorRunHandler({ project_root: root }, deps([verdict()]).deps), 'mutation: an unreadable key read as not measured').toMatchObject({ status: 'fallback', causes: [{ level: 1, cause: 'key_unreadable' }, {}] })
    expect(dialogs).toEqual([])
  })

  it('with require_eval, a model measured and not approved falls before any window', async () => {
    writeAuditorConfig(OPENAI_CONFIG, API_KEY, home)
    writeEvalResult(home, OPENAI_CONFIG, API_KEY, 'qa', () => 'w')
    settings({ enabled: true, require_eval: true })
    testing()
    const failed = await auditorRunHandler({ project_root: root }, deps([verdict()]).deps)
    falls('eval_failed')(failed)
    const advice = (failed as { causes: Array<{ detail: string }> }).causes[0]!.detail
    expect(advice.indexOf('`rsct-mcp auditor set`'), 'mutation: the advice to measure the same model again put before the advice to choose another').toBeLessThan(advice.indexOf('`rsct-mcp auditor eval --role qa`'))
    expect(advice).toContain('new runs add to the results already saved, never replace them')
    expect(dialogs, 'mutation: a window for a model the project cannot use').toEqual([])
  })

  it('with require_eval and local_only, a remote auditor not approved falls as local_only before any window, not with advice to measure it', async () => {
    writeAuditorConfig(OPENAI_CONFIG, API_KEY, home)
    settings({ enabled: true, require_eval: true, local_only: true })
    testing()
    expect(await auditorRunHandler({ project_root: root }, deps([verdict()]).deps), 'mutation: the evaluation checked before local_only, with advice to measure an auditor the project never uses').toMatchObject({ causes: [{ cause: 'local_only' }, {}] })
    expect(dialogs, 'mutation: a window for an auditor the project never uses').toEqual([])
  })

  it('with local_only alone, a remote auditor not approved falls as local_only with no window, whatever the developer would answer, and nothing is saved', async () => {
    writeAuditorConfig(OPENAI_CONFIG, API_KEY, home)
    settings({ enabled: true, local_only: true })
    testing()
    const d = deps([verdict()])
    expect(await auditorRunHandler({ project_root: root }, d.deps), 'mutation: the window opened before local_only, so a No reads as not_approved').toMatchObject({ status: 'fallback', causes: [{ level: 1, cause: 'local_only' }, {}] })
    expect(readAuditorNotices(projectIdentity(root)!, home).at(-1), 'mutation: the fall that needs no window tells no model').toMatchObject({ cause: 'local_only → client_version', model: OPENAI_CONFIG.model })
    expect(dialogs, 'mutation: a window for an auditor the project never uses').toEqual([])
    const yes = async (o: DialogOptions): Promise<DialogResult> => {
      dialogs.push(o)
      return { response: 'yes', channel: 'windows' }
    }
    put('src/clock.ts', 'export const stamp = 2\n')
    expect(await auditorRunHandler({ project_root: root }, { ...d.deps, promptFn: yes })).toMatchObject({ status: 'fallback', causes: [{ level: 1, cause: 'local_only' }, {}] })
    expect(dialogs, 'mutation: a Yes asked for an auditor the project never uses').toEqual([])
    expect(isAuditorConfigApproved(auditorApprovalHash(OPENAI_CONFIG, API_KEY), home), 'mutation: an approval saved for an auditor the project never uses').toBe(false)
    expect(d.calls).toHaveLength(0)
  })

  it('with local_only, run alone falls as local_only for a remote auditor not approved, and a local one not approved still gets its window', async () => {
    writeAuditorConfig(OPENAI_CONFIG, API_KEY, home)
    settings({ enabled: true, local_only: true })
    testing()
    phase('test', { run_alone: { spec_slug: 'feat', approved_at: NOW.toISOString(), active: true, pending: [] } })
    expect(await auditorRunHandler({ project_root: root }, deps([verdict()]).deps), 'mutation: run alone answers not_approved for an auditor the project never uses').toMatchObject({ status: 'fallback', causes: [{ cause: 'local_only' }, {}] })
    expect(dialogs).toEqual([])
    writeAuditorConfig(LOCAL_CONFIG, null, home)
    phase('test')
    put('src/clock.ts', 'export const stamp = 2\n')
    expect(await auditorRunHandler({ project_root: root }, deps([verdict()]).deps), 'mutation: local_only refuses a local auditor').toMatchObject({ status: 'fallback', causes: [{ cause: 'not_approved' }, {}] })
    expect(dialogs, 'mutation: the window of a local auditor skipped under local_only').toHaveLength(1)
  })

  it('with local_only, a remote auditor that replaces a local one after the first read still falls as local_only, with no call', async () => {
    approve()
    const other = join(base, 'other-home')
    mkdirSync(other, { recursive: true })
    writeAuditorConfig(LOCAL_CONFIG, null, other)
    expect(readAuditorConfig(other)).toMatchObject({ kind: 'config', target: { local: true } })
    settings({ enabled: true, local_only: true })
    testing()
    const d = deps([verdict()])
    firstRead.from = other
    expect(await auditorRunHandler({ project_root: root }, d.deps), 'mutation: local_only checked only before the window').toMatchObject({ status: 'fallback', causes: [{ level: 1, cause: 'local_only' }, {}] })
    expect(readAuditorNotices(projectIdentity(root)!, home).at(-1)).toMatchObject({ model: OPENAI_CONFIG.model })
    expect(firstRead.from, 'the first read of the run came from the local configuration').toBeNull()
    expect(d.calls).toHaveLength(0)
  })

  it('with require_eval and local_only, a local auditor approved and measured runs at level 1', async () => {
    approve(LOCAL_CONFIG)
    writeEvalResult(home, LOCAL_CONFIG, API_KEY, 'qa', () => 'r')
    settings({ enabled: true, require_eval: true, local_only: true })
    testing()
    expect(await auditorRunHandler({ project_root: root }, deps([verdict()]).deps), 'mutation: the early local_only check ignores whether the auditor is local').toMatchObject({ status: 'approved', level: 1 })
    expect(dialogs).toEqual([])
  })

  it('with require_eval, a measure of another set or other instructions falls before any window', async () => {
    writeAuditorConfig(OPENAI_CONFIG, API_KEY, home)
    writeEvalResult(home, OPENAI_CONFIG, API_KEY, 'qa', () => 'r', 'e'.repeat(64))
    settings({ enabled: true, require_eval: true })
    testing()
    falls('eval_stale')(await auditorRunHandler({ project_root: root }, deps([verdict()]).deps))
    expect(dialogs).toEqual([])
  })

  it('with require_eval, an approval of another role does not count', async () => {
    writeAuditorConfig(OPENAI_CONFIG, API_KEY, home)
    writeEvalResult(home, OPENAI_CONFIG, API_KEY, 'reviewer', () => 'r')
    settings({ enabled: true, require_eval: true })
    testing()
    const out = await auditorRunHandler({ project_root: root }, deps([verdict()]).deps)
    falls('not_measured')(out)
    expect((out as { causes: Array<{ detail: string }> }).causes[0]!.detail, 'mutation: no pointer to the command that says whether the saved results are broken').toContain('(`rsct-mcp auditor show` tells them the state of each role, and whether the saved results are broken)')
  })

  function pmPhase(): void {
    put('plan_feat.md', '# Plan\n\n## Roadmap item\n\nRM-001 — advances\n')
    phase('verification', { verification: { spec_tier: 'complex', plan_slug: 'feat' } })
  }

  const pmVerdict = (): Reply => openAiReply({ role: 'pm', roadmap_item: 'RM-001', findings: [], decision: 'approve', previous_blocks: [] })

  it('with require_eval, the pm role falls before any window when only qa is approved in the evaluation', async () => {
    writeAuditorConfig(OPENAI_CONFIG, API_KEY, home)
    writeEvalResult(home, OPENAI_CONFIG, API_KEY, 'qa', () => 'r')
    settings({ enabled: true, require_eval: true })
    pmPhase()
    const d = deps([pmVerdict()])
    const out = await auditorRunHandler({ project_root: root }, d.deps)
    expect(out).toMatchObject({ status: 'fallback', role: 'pm', causes: [{ level: 1, cause: 'not_measured' }, {}] })
    expect((out as { causes: Array<{ detail: string }> }).causes[0]!.detail).toContain('`rsct-mcp auditor eval --role pm`')
    expect(dialogs, 'mutation: the measure before the window looked up under another role').toEqual([])
    expect(d.calls).toHaveLength(0)
  })

  it('with require_eval, the pm role falls without a call when its own measure turns failed during the window, while qa stays approved', async () => {
    writeAuditorConfig(OPENAI_CONFIG, API_KEY, home)
    addEvalResult(home, OPENAI_CONFIG, API_KEY, 'qa', () => 'r')
    addEvalResult(home, OPENAI_CONFIG, API_KEY, 'pm', () => 'r')
    settings({ enabled: true, require_eval: true })
    pmPhase()
    const d = deps([pmVerdict()])
    const promptFn = async (o: DialogOptions): Promise<DialogResult> => {
      dialogs.push(o)
      addEvalResult(home, OPENAI_CONFIG, API_KEY, 'pm', () => 'w')
      return { response: 'yes', channel: 'windows' }
    }
    const out = await auditorRunHandler({ project_root: root }, { ...d.deps, promptFn })
    expect(dialogs).toHaveLength(1)
    expect(out, 'mutation: the measure after the window looked up under another role').toMatchObject({ status: 'fallback', causes: [{ level: 1, cause: 'eval_failed' }, {}] })
    expect(d.calls).toHaveLength(0)
  })

  it('records with a verdict the measure of its own role, not of another role', async () => {
    approve()
    writeEvalResult(home, OPENAI_CONFIG, API_KEY, 'qa', () => 'r')
    pmPhase()
    expect(await auditorRunHandler({ project_root: root }, deps([pmVerdict()]).deps)).toMatchObject({ status: 'approved', role: 'pm' })
    expect(records('verdict').at(-1)!.eval, 'mutation: the verdict of pm recorded with the measure of qa').toBe('not_measured')
  })

  it('with require_eval, a model approved in the role runs and records the set it passed', async () => {
    approve()
    writeEvalResult(home, OPENAI_CONFIG, API_KEY, 'qa', () => 'r')
    settings({ enabled: true, require_eval: true })
    testing()
    expect(await auditorRunHandler({ project_root: root }, deps([verdict()]).deps)).toMatchObject({ status: 'approved', level: 1 })
    expect(records('verdict').at(-1)!.eval, 'mutation: the measure not recorded with the verdict').toEqual({ set: EVAL_SET_VERSION, approved: true })
  })

  it('checks the measure again after the approval window, and falls without a call when it is gone', async () => {
    writeAuditorConfig(OPENAI_CONFIG, API_KEY, home)
    writeEvalResult(home, OPENAI_CONFIG, API_KEY, 'qa', () => 'r')
    settings({ enabled: true, require_eval: true })
    testing()
    const d = deps([verdict()])
    const promptFn = async (o: DialogOptions): Promise<DialogResult> => {
      dialogs.push(o)
      rmSync(evalFile())
      return { response: 'yes', channel: 'windows' }
    }
    const out = await auditorRunHandler({ project_root: root }, { ...d.deps, promptFn })
    expect(dialogs).toHaveLength(1)
    expect(out, 'mutation: only the measure before the window checked').toMatchObject({ causes: [{ level: 1, cause: 'not_measured' }, {}] })
    expect(d.calls, 'mutation: the auditor called without a measure').toHaveLength(0)
  })

  for (const [cause, rewrite] of [
    ['eval_failed', (): void => writeEvalResult(home, OPENAI_CONFIG, API_KEY, 'qa', () => 'w')],
    ['eval_stale', (): void => writeEvalResult(home, OPENAI_CONFIG, API_KEY, 'qa', () => 'r', 'e'.repeat(64))],
  ] as const) {
    it(`falls as ${cause} without a call when the measure turns so while the approval window is open`, async () => {
      writeAuditorConfig(OPENAI_CONFIG, API_KEY, home)
      writeEvalResult(home, OPENAI_CONFIG, API_KEY, 'qa', () => 'r')
      settings({ enabled: true, require_eval: true })
      testing()
      const d = deps([verdict()])
      const promptFn = async (o: DialogOptions): Promise<DialogResult> => {
        dialogs.push(o)
        rewrite()
        return { response: 'yes', channel: 'windows' }
      }
      const out = await auditorRunHandler({ project_root: root }, { ...d.deps, promptFn })
      expect(dialogs).toHaveLength(1)
      expect(out, `mutation: a measure that turned ${cause} during the window let level 1 run`).toMatchObject({ status: 'fallback', causes: [{ level: 1, cause }, {}] })
      expect(d.calls, 'mutation: the auditor called with a measure that does not pass').toHaveLength(0)
    })
  }

  it('looks up the measure with the configuration the window approved, not with the one on disk after it', async () => {
    writeAuditorConfig(OPENAI_CONFIG, API_KEY, home)
    writeEvalResult(home, OPENAI_CONFIG, API_KEY, 'qa', () => 'r')
    settings({ enabled: true, require_eval: true })
    testing()
    const d = deps([verdict()])
    const other = { ...OPENAI_CONFIG, model: 'model-b' }
    const promptFn = async (o: DialogOptions): Promise<DialogResult> => {
      dialogs.push(o)
      rmSync(evalFile())
      writeAuditorConfig(other, API_KEY, home)
      writeEvalResult(home, other, API_KEY, 'qa', () => 'r')
      return { response: 'yes', channel: 'windows' }
    }
    const out = await auditorRunHandler({ project_root: root }, { ...d.deps, promptFn })
    expect(out, 'mutation: the measure of the configuration on disk counted for the approved one').toMatchObject({ causes: [{ level: 1, cause: 'not_measured' }, {}] })
    expect(d.calls).toHaveLength(0)
  })

  it('without require_eval, a model measured and not approved still audits, and the record says so', async () => {
    approve()
    writeEvalResult(home, OPENAI_CONFIG, API_KEY, 'qa', () => 'w')
    testing()
    expect(await auditorRunHandler({ project_root: root }, deps([verdict()]).deps)).toMatchObject({ status: 'approved', level: 1 })
    expect(records('verdict').at(-1)!.eval, 'mutation: the failed measure hidden from the record').toEqual({ set: EVAL_SET_VERSION, approved: false })
  })

  it('without require_eval, the level 1 never fails because of the results file', async () => {
    approve()
    testing()
    const states: Array<[string, () => void]> = [
      ['a folder', () => mkdirSync(evalFile())],
      ['broken JSON', () => writeFileSync(evalFile(), '{nope')],
      ['a file with a key the schema does not know', () => writeFileSync(evalFile(), '{"format":1,"entries":[],"pad":"x"}')],
      ['an approved measure of another set', () => writeEvalResult(home, OPENAI_CONFIG, API_KEY, 'qa', () => 'r', 'e'.repeat(64))],
    ]
    for (const [i, [label, make]] of states.entries()) {
      rmSync(evalFile(), { recursive: true, force: true })
      make()
      put('src/clock.ts', `export const stamp = ${i}\n`)
      expect(await auditorRunHandler({ project_root: root }, deps([verdict()]).deps), `mutation: ${label} stops the audit`).toMatchObject({ status: 'approved', level: 1 })
      expect(records('verdict').at(-1)!.eval, label).toBe('not_measured')
    }
  })

  it.skipIf(!POSIX || ROOT_USER)('without require_eval, the level 1 never fails on a results file it cannot open (POSIX only; skipped as root, who opens any file)', async () => {
    approve()
    testing()
    writeFileSync(evalFile(), '{}')
    chmodSync(evalFile(), 0o000)
    expect(await auditorRunHandler({ project_root: root }, deps([verdict()]).deps), 'mutation: an unreadable file stops the audit').toMatchObject({ status: 'approved' })
    expect(records('verdict').at(-1)!.eval).toBe('not_measured')
  })

  it.skipIf(!POSIX)('without require_eval, the level 1 never fails on a results file that is a FIFO (POSIX only)', async () => {
    approve()
    testing()
    execFileSync('mkfifo', [evalFile()])
    put('src/clock.ts', 'export const stamp = 9\n')
    expect(await auditorRunHandler({ project_root: root }, deps([verdict()]).deps), 'mutation: a FIFO blocks the audit').toMatchObject({ status: 'approved' })
    expect(records('verdict').at(-1)!.eval).toBe('not_measured')
  })
})

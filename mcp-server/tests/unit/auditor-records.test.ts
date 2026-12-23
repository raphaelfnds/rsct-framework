import { createHmac } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { normalizePlanText, planArtifactHash, readPlanArtifact } from '../../src/lib/auditor-hash.js'
import { effectiveTier, freezePlan, readFrozenPlan } from '../../src/lib/auditor-plan.js'
import { appendAuditorRecord, auditorStateDir, canonicalJson, projectIdentity, readAuditorRecords } from '../../src/lib/auditor-records.js'
import { ensureMachineSecret } from '../../src/lib/auditor-store.js'
import { clearAnchorCache } from '../../src/lib/repo-anchor.js'
import { commitAll, git, initSweepRepo } from '../sweep-repo.js'

const NOW = new Date('2026-12-22T10:00:00.000Z')

let base: string
let project: string
let home: string

function put(path: string, text: string): string {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text, 'utf8')
  return path
}

const deps = () => ({ home, now: NOW })
const recordsFile = (root: string) => join(auditorStateDir(root), 'records.jsonl')

beforeEach(() => {
  base = realpathSync.native(mkdtempSync(join(tmpdir(), 'rsct-auditor-records-')))
  project = join(base, 'proj')
  home = join(base, 'home')
  mkdirSync(project, { recursive: true })
  mkdirSync(home, { recursive: true })
  clearAnchorCache()
})

afterEach(() => {
  rmSync(base, { recursive: true, force: true })
})

describe('the signed auditor records', () => {
  it('appends a record that reads back as valid, behind a .gitignore that hides the whole folder', () => {
    const out = appendAuditorRecord(project, 'plan_frozen', 'feat-a', { plan_hash: 'x', tier: 'complex' }, deps())
    expect(out.ok).toBe(true)
    expect(readFileSync(join(auditorStateDir(project), '.gitignore'), 'utf8'), 'mutation: no ignore file in the folder').toBe('*\n')
    const read = readAuditorRecords(project, deps())
    expect(read.records).toHaveLength(1)
    expect(read.records[0]).toMatchObject({ v: 1, type: 'plan_frozen', at: NOW.toISOString(), spec_slug: 'feat-a', plan_hash: 'x', tier: 'complex', project: projectIdentity(project) })
    expect(read.invalid).toEqual([])
    expect(read.partial).toBe(false)
  })

  it('signs the type, the version and the canonical JSON of the record without its signature', () => {
    const out = appendAuditorRecord(project, 'verdict', 's', { decision: 'approve' }, deps())
    if (!out.ok) throw new Error(out.reason)
    const secret = ensureMachineSecret(home, NOW)
    if (!secret.ok) throw new Error('no secret')
    const { sig, ...unsigned } = out.record
    const expected = createHmac('sha256', secret.secret).update(`rsct-auditor/verdict/v1\n${canonicalJson(unsigned)}`, 'utf8').digest('hex')
    expect(sig, 'mutation: the type left out of the signed text').toBe(expected)
  })

  it('keeps a .gitignore the folder already has', () => {
    put(join(auditorStateDir(project), '.gitignore'), 'mine\n')
    appendAuditorRecord(project, 'shown', null, {}, deps())
    expect(readFileSync(join(auditorStateDir(project), '.gitignore'), 'utf8'), 'mutation: the ignore file overwritten').toBe('mine\n')
  })

  it('reads a changed field as a bad signature, the type included', () => {
    appendAuditorRecord(project, 'verdict', 's', { decision: 'reject' }, deps())
    appendAuditorRecord(project, 'verdict', 's', { decision: 'approve' }, deps())
    const lines = readFileSync(recordsFile(project), 'utf8').split('\n')
    lines[0] = lines[0]!.replace('"reject"', '"approve"')
    lines[1] = lines[1]!.replace('"type":"verdict"', '"type":"opinion"')
    writeFileSync(recordsFile(project), lines.join('\n'), 'utf8')
    const read = readAuditorRecords(project, deps())
    expect(read.records, 'mutation: the signature not checked').toEqual([])
    expect(read.invalid).toEqual([{ line: 1, why: 'signature' }, { line: 2, why: 'signature' }])
  })

  it('counts records of another project or another machine secret as foreign, and a bad line as shape', () => {
    const other = join(base, 'other')
    mkdirSync(other)
    appendAuditorRecord(other, 'shown', null, {}, deps())
    const foreignLine = readFileSync(recordsFile(other), 'utf8')
    appendAuditorRecord(project, 'shown', null, {}, { home: join(base, 'home2'), now: NOW })
    const otherSecret = readFileSync(recordsFile(project), 'utf8')
    writeFileSync(recordsFile(project), `${foreignLine}${otherSecret}not json\n{"v":1}\n`, 'utf8')
    const read = readAuditorRecords(project, deps())
    expect(read.foreign, 'mutation: the project or the secret not compared').toBe(2)
    expect(read.records).toEqual([])
    expect(read.invalid).toEqual([{ line: 3, why: 'shape' }, { line: 4, why: 'shape' }])
  })

  it('reads a last line with no newline as partial and leaves it out', () => {
    appendAuditorRecord(project, 'shown', null, {}, deps())
    const text = readFileSync(recordsFile(project), 'utf8')
    writeFileSync(recordsFile(project), `${text}${text.trimEnd()}`, 'utf8')
    const read = readAuditorRecords(project, deps())
    expect(read.partial, 'mutation: a cut line read as whole').toBe(true)
    expect(read.records).toHaveLength(1)
  })

  it('drops a cut last line before it writes the next record', () => {
    appendAuditorRecord(project, 'shown', null, {}, deps())
    const text = readFileSync(recordsFile(project), 'utf8')
    writeFileSync(recordsFile(project), `${text}{"v":1,"type":"sh`, 'utf8')
    appendAuditorRecord(project, 'released', null, {}, deps())
    const read = readAuditorRecords(project, deps())
    expect(read.records.map((r) => r.type), 'mutation: the record glued to the cut line').toEqual(['shown', 'released'])
    expect(read.invalid, 'mutation: the cut line left in the middle of the file').toEqual([])
    expect(readFileSync(recordsFile(project), 'utf8').startsWith(text), 'mutation: a complete line cut with the partial one').toBe(true)
  })

  it('refuses a field that belongs to the envelope, and a folder that is busy', () => {
    expect(appendAuditorRecord(project, 'shown', null, { sig: 'x' }, deps())).toEqual({ ok: false, reason: '"sig" belongs to the record envelope' })
    put(join(auditorStateDir(project), 'records.lock'), '')
    const busy = appendAuditorRecord(project, 'shown', null, {}, deps())
    expect(busy.ok, 'mutation: the lock not taken').toBe(false)
    expect(existsSync(recordsFile(project))).toBe(false)
  })

  it.skipIf(process.platform === 'win32')('refuses to write through a folder that is a link', () => {
    const target = join(base, 'elsewhere')
    mkdirSync(target)
    mkdirSync(join(project, '.rsct'))
    symlinkSync(target, join(project, '.rsct', 'auditor'))
    const out = appendAuditorRecord(project, 'shown', null, {}, deps())
    expect(out.ok, 'mutation: the link followed').toBe(false)
    expect(out.ok ? '' : out.reason, 'mutation: the link reported as some other folder').toContain('is a link')
    expect(existsSync(join(target, 'records.jsonl'))).toBe(false)
  })

  it.skipIf(process.platform === 'win32')('never writes or cuts through a records file that is a link', () => {
    appendAuditorRecord(project, 'shown', null, {}, deps())
    const outside = join(base, 'outside.txt')
    writeFileSync(outside, 'keep\nlast line with no break', 'utf8')
    rmSync(recordsFile(project))
    symlinkSync(outside, recordsFile(project))
    const out = appendAuditorRecord(project, 'released', null, {}, deps())
    expect(out.ok, 'mutation: a record written through the link').toBe(false)
    expect(readFileSync(outside, 'utf8'), 'mutation: the file behind the link cut or written').toBe('keep\nlast line with no break')
  })

  it('writes the records of a linked worktree in the main worktree', () => {
    initSweepRepo(project)
    put(join(project, 'a.txt'), 'a\n')
    commitAll(project)
    const linked = join(base, 'linked')
    git(project, 'worktree', 'add', '-q', linked, '-b', 'side')
    clearAnchorCache()
    appendAuditorRecord(linked, 'shown', null, {}, deps())
    expect(existsSync(recordsFile(project)), 'mutation: records kept in the linked worktree').toBe(true)
    expect(existsSync(join(linked, '.rsct', 'auditor'))).toBe(false)
    expect(projectIdentity(linked)).toBe(projectIdentity(project))
    expect(readAuditorRecords(project, deps()).records).toHaveLength(1)
  })

  it('writes canonical JSON with sorted keys and no undefined field', () => {
    expect(canonicalJson({ b: 1, a: { d: [2, { z: 1, y: undefined }], c: null } })).toBe('{"a":{"c":null,"d":[2,{"z":1}]},"b":1}')
  })
})

describe('the hash of the plan', () => {
  const PLAN = '\uFEFF# Plan\r\n\r\n| Field | Value |\r\n| Status | draft |\r\n| Last update | 2026-12-01 |\r\n\r\n## Steps\r\n1. do it\r\n\r\n## Approval\r\nApproved by dev.\r\n\r\n## Notes\r\nkeep\r\n'

  it('ignores the BOM, the line endings, the Status and Last update rows and the Approval section', () => {
    const text = normalizePlanText(PLAN)
    expect(text).toBe('# Plan\n\n| Field | Value |\n\n## Steps\n1. do it\n\n## Notes\nkeep\n')
    const other = PLAN.replace('| draft |', '| approved |').replace('2026-12-01', '2026-12-22').replace('Approved by dev.', 'Approved again.')
    expect(normalizePlanText(other), 'mutation: a volatile row kept in the hash').toBe(text)
    expect(normalizePlanText(PLAN.replace('do it', 'do more'))).not.toBe(text)
  })

  it('tells apart an absent file, an empty file, and a plan moved into the spec', () => {
    const empty = { name: 'plan_a.md', text: '' }
    expect(planArtifactHash(null, null)).not.toBe(planArtifactHash(empty, null))
    expect(planArtifactHash({ name: 'x.md', text: 't' }, null), 'mutation: the label left out').not.toBe(planArtifactHash(null, { name: 'x.md', text: 't' }))
    expect(planArtifactHash({ name: 'a.md', text: 'b\0c' }, null)).not.toBe(planArtifactHash({ name: 'a.md', text: 'b' }, { name: 'c', text: '' }))
    expect(planArtifactHash(null, { name: '1', text: 'absent' }), 'mutation: the labels left out').not.toBe(planArtifactHash({ name: 'absent', text: '6' }, null))
    expect(planArtifactHash({ name: 'p', text: 'a' }, { name: 'x', text: 'yspec\0absent\0' }), 'mutation: the sizes left out').not.toBe(
      planArtifactHash({ name: 'p', text: 'aspec\0x\0y' }, null),
    )
  })

  it('reads the plan and the spec at the project root, and refuses an unsafe slug', () => {
    put(join(project, 'plan_feat.md'), PLAN)
    put(join(project, 'spec_feat-s.md'), 'spec\n')
    const both = readPlanArtifact(project, 'feat', 'feat-s')
    expect(both?.plan?.name).toBe('plan_feat.md')
    expect(both?.spec?.text).toBe('spec\n')
    expect(readPlanArtifact(project, null, 'feat-s')?.plan, 'mutation: the plan read under the spec slug when absent').toBeNull()
    expect(readPlanArtifact(project, null, 'feat')?.plan?.name, 'mutation: no plan slug means no plan').toBe('plan_feat.md')
    expect(readPlanArtifact(project, '../feat', 'feat-s'), 'mutation: the slug not checked').toBeNull()
    put(join(project, 'plan__wip.md'), 'wip\n')
    expect(readPlanArtifact(project, '_wip', null)?.plan?.name, 'mutation: a slug the code start accepts read as unsafe').toBe('plan__wip.md')
    expect(readPlanArtifact(project, 'none', 'none')).toBeNull()
    expect(readPlanArtifact(project, null, null)).toBeNull()
  })
})

describe('the frozen plan', () => {
  it('takes the higher of the two tiers', () => {
    expect(effectiveTier('standard', 'complex')).toBe('complex')
    expect(effectiveTier('complex', 'small'), 'mutation: the last tier wins').toBe('complex')
    expect(effectiveTier(undefined, 'small')).toBe('small')
    expect(effectiveTier('odd', null)).toBe('standard')
  })

  it('keeps a copy that reads back only while it matches its hash, and records it', () => {
    put(join(project, 'plan_feat.md'), '# Plan\n| Status | draft |\n')
    const frozen = freezePlan(project, { planSlug: 'feat', specSlug: 'feat', tier: 'complex' }, deps())
    expect(frozen.ok).toBe(true)
    if (!frozen.ok || frozen.hash === null) return
    expect(readFrozenPlan(project, frozen.hash)).toMatchObject({ state: 'present', plan: { name: 'plan_feat.md', text: '# Plan\n' } })
    const record = readAuditorRecords(project, deps()).records[0]
    expect(record).toMatchObject({ type: 'plan_frozen', spec_slug: 'feat', plan_hash: frozen.hash, plan_slug: 'feat', tier: 'complex' })
    const copy = join(auditorStateDir(project), 'plans', `${frozen.hash}.json`)
    writeFileSync(copy, readFileSync(copy, 'utf8').replace('# Plan', '# Other'), 'utf8')
    expect(readFrozenPlan(project, frozen.hash), 'mutation: a changed copy trusted').toEqual({ state: 'mismatch' })
    expect(readFrozenPlan(project, '../x')).toEqual({ state: 'mismatch' })
    expect(readFrozenPlan(project, 'a'.repeat(64)), 'mutation: a copy that is gone read as changed').toEqual({ state: 'missing' })
  })

  it('records a task with no plan file, with no hash', () => {
    const frozen = freezePlan(project, { planSlug: null, specSlug: 'quick', tier: 'small' }, deps())
    expect(frozen).toEqual({ ok: true, hash: null })
    expect(readAuditorRecords(project, deps()).records[0]).toMatchObject({ plan_hash: null, tier: 'small' })
  })
})

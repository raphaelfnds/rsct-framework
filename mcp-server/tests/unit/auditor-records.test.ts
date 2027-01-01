import { createHmac } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { normalizePlanText, planArtifactHash, readPlanArtifact } from '../../src/lib/auditor-hash.js'
import { effectiveTier, freezePlan, readFrozenPlan } from '../../src/lib/auditor-plan.js'
import {
  appendAuditorRecord,
  appendAuditorRecordWith,
  auditorStateDir,
  canonicalJson,
  fellFrom,
  grantsPassage,
  isolateAuditorRecords,
  projectIdentity,
  readAuditorRecords,
  readAuditorRecordsWith,
  restoreAuditorRecord,
  type MachineSecret,
} from '../../src/lib/auditor-records.js'
import { ensureMachineSecret } from '../../src/lib/auditor-store.js'
import { clearAnchorCache } from '../../src/lib/repo-anchor.js'
import { commitAll, git, initSweepRepo } from '../sweep-repo.js'

const auditOff = vi.hoisted(() => ({ value: false }))

vi.mock('../../src/lib/project-root.js', async (original) => {
  const real = await original<typeof import('../../src/lib/project-root.js')>()
  return { ...real, readProjectAuditConfig: (root: string) => (auditOff.value ? { enabled: false } : real.readProjectAuditConfig(root)) }
})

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
const recordsFile = (root: string) => join(auditorStateDir(root)!, 'records.jsonl')

beforeEach(() => {
  base = realpathSync.native(mkdtempSync(join(tmpdir(), 'rsct-auditor-records-')))
  project = join(base, 'proj')
  home = join(base, 'home')
  mkdirSync(project, { recursive: true })
  mkdirSync(home, { recursive: true })
  clearAnchorCache()
})

afterEach(() => {
  auditOff.value = false
  rmSync(base, { recursive: true, force: true })
})

describe('the signed auditor records', () => {
  it('appends a record that reads back as valid, behind a .gitignore that hides the whole folder', () => {
    const out = appendAuditorRecord(project, 'plan_frozen', 'feat-a', { plan_hash: 'x', tier: 'complex' }, deps())
    expect(out.ok).toBe(true)
    expect(readFileSync(join(auditorStateDir(project)!, '.gitignore'), 'utf8'), 'mutation: no ignore file in the folder').toBe('*\n')
    const read = readAuditorRecords(project, deps())
    expect(read.records).toHaveLength(1)
    expect(read.records[0]).toMatchObject({ v: 1, type: 'plan_frozen', at: NOW.toISOString(), spec_slug: 'feat-a', plan_hash: 'x', tier: 'complex', project: projectIdentity(project)! })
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
    put(join(auditorStateDir(project)!, '.gitignore'), 'mine\n')
    appendAuditorRecord(project, 'shown', null, {}, deps())
    expect(readFileSync(join(auditorStateDir(project)!, '.gitignore'), 'utf8'), 'mutation: the ignore file overwritten').toBe('mine\n')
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
    put(join(auditorStateDir(project)!, 'records.lock'), '')
    const busy = appendAuditorRecord(project, 'shown', null, {}, deps())
    expect(busy.ok, 'mutation: the lock not taken').toBe(false)
    expect(busy, 'mutation: the lock file not named').toMatchObject({ reason: expect.stringContaining(join(auditorStateDir(project)!, 'records.lock')) })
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
    expect(projectIdentity(linked)!).toBe(projectIdentity(project)!)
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
    const copy = join(auditorStateDir(project)!, 'plans', `${frozen.hash}.json`)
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

function machineSecret(): MachineSecret {
  const made = ensureMachineSecret(home, NOW)
  if (!made.ok) throw new Error(made.reason)
  return { id: made.id, secret: made.secret }
}

describe('the records written and read with a given secret', () => {
  it('writes and reads in the same format and signature as the records of the machine secret', () => {
    const secret = machineSecret()
    const out = appendAuditorRecordWith(secret, project, 'verdict', 's', { decision: 'approve' }, NOW)
    if (!out.ok) throw new Error(out.reason)
    expect(out.record).toMatchObject({ v: 1, type: 'verdict', at: NOW.toISOString(), project: projectIdentity(project)!, secret_id: secret.id, spec_slug: 's', decision: 'approve' })
    const { sig, ...unsigned } = out.record
    const expected = createHmac('sha256', secret.secret).update(`rsct-auditor/verdict/v1\n${canonicalJson(unsigned)}`, 'utf8').digest('hex')
    expect(sig, 'mutation: the record signed another way than the default').toBe(expected)
    appendAuditorRecord(project, 'shown', null, {}, deps())
    const withRead = readAuditorRecordsWith(secret, project)
    expect(withRead.records.map((r) => r.type), 'mutation: a record of the default writer not read with the same secret').toEqual(['verdict', 'shown'])
    expect(withRead.records[0], 'mutation: the record read back changed').toEqual(out.record)
    expect(readAuditorRecords(project, deps()).records, 'mutation: a record of the given secret not read by the default reader').toEqual(withRead.records)
  })

  it('uses only the secret it is given, and never the home', () => {
    const secret: MachineSecret = { id: 'fedcba9876543210', secret: Buffer.alloc(32, 3) }
    expect(appendAuditorRecordWith(secret, project, 'shown', null, {}, NOW).ok).toBe(true)
    expect(readAuditorRecordsWith(secret, project).records, 'mutation: the record read with another secret than the one given').toHaveLength(1)
    expect(readdirSync(home), 'mutation: the machine secret created in the home').toEqual([])
  })

  it('does not read as its own a record written with another secret', () => {
    const secret = machineSecret()
    appendAuditorRecordWith({ id: 'fedcba9876543210', secret: Buffer.alloc(32, 9) }, project, 'shown', null, {}, NOW)
    const foreign = readAuditorRecordsWith(secret, project)
    expect(foreign.records, 'mutation: the secret id not compared').toEqual([])
    expect(foreign.foreign).toBe(1)
    appendAuditorRecordWith({ id: secret.id, secret: Buffer.alloc(32, 9) }, project, 'shown', null, {}, NOW)
    const forged = readAuditorRecordsWith(secret, project)
    expect(forged.records, 'mutation: the signature not checked by the reader with a secret').toEqual([])
    expect(forged.invalid).toEqual([{ line: 2, why: 'signature' }])
  })

  it('refuses a field that belongs to the envelope, and writes nothing', () => {
    const secret = machineSecret()
    expect(appendAuditorRecordWith(secret, project, 'shown', null, { type: 'verdict' }, NOW), 'mutation: the envelope not guarded in the variant with a secret').toEqual({
      ok: false,
      reason: '"type" belongs to the record envelope',
    })
    expect(existsSync(recordsFile(project))).toBe(false)
  })
})

describe('a records file that is not a regular file', () => {
  it('is read as misplaced when it is a folder, by both readers', () => {
    mkdirSync(recordsFile(project), { recursive: true })
    const read = readAuditorRecords(project, deps())
    expect(read.misplaced, 'mutation: a folder read as a failure or as no records').toBe(true)
    expect(read.unreadable).toBe('not a regular file')
    expect(read.records).toEqual([])
    expect(readAuditorRecordsWith(machineSecret(), project), 'mutation: the reader with a secret takes a folder').toMatchObject({ misplaced: true, unreadable: 'not a regular file', records: [] })
  })

  it.skipIf(process.platform === 'win32')('is read as misplaced when it is a link, even to valid records', () => {
    appendAuditorRecord(project, 'shown', null, {}, deps())
    const outside = join(base, 'outside.jsonl')
    renameSync(recordsFile(project), outside)
    symlinkSync(outside, recordsFile(project))
    expect(readAuditorRecords(project, deps()), 'mutation: the link followed').toMatchObject({ misplaced: true, records: [] })
    expect(readAuditorRecordsWith(machineSecret(), project), 'mutation: the link followed by the reader with a secret').toMatchObject({ misplaced: true, records: [] })
  })

  it('is read as misplaced when it is larger than the limit', () => {
    put(recordsFile(project), '')
    truncateSync(recordsFile(project), 64 * 1024 * 1024 + 1)
    expect(readAuditorRecords(project, deps()), 'mutation: the size not checked').toMatchObject({ misplaced: true, unreadable: 'larger than 64 MB' })
    expect(readAuditorRecordsWith(machineSecret(), project)).toMatchObject({ misplaced: true, unreadable: 'larger than 64 MB' })
  })
})

describe('the mirror of the auditor records in the audit log', () => {
  const auditLog = (root: string) => join(dirname(auditorStateDir(root)!), 'audit.log')

  function entries(path: string = auditLog(project)): Array<Record<string, unknown>> {
    if (!existsSync(path)) return []
    return readFileSync(path, 'utf8')
      .split('\n')
      .filter((l) => l.length > 0)
      .map((l) => JSON.parse(l) as Record<string, unknown>)
      .filter((e) => String(e.event).startsWith('auditor.'))
  }

  function auditOn(audit: Record<string, unknown> = { enabled: true }): void {
    put(join(project, '.rsct.json'), JSON.stringify({ rsct_version: '1.0.0', app: { name: 'a', org: 'o' }, audit }))
  }

  it('writes one entry per record, with its type, spec, signature and the mirrored scalar fields only', () => {
    auditOn()
    const body = {
      role: 'reviewer',
      artifact_hash: 'h'.repeat(64),
      decision: 'reject',
      level: 2,
      mode: 'subagent',
      cause: 'timeout',
      from_level: 2,
      to_level: 1,
      what: 'pending',
      code_sha256: 'c'.repeat(64),
      agent_id: 'agent-1',
      declared_by: 'dev',
      findings: [{ title: 't', severity: 'block' }],
      plan_hash: 'p'.repeat(64),
    }
    const out = appendAuditorRecord(project, 'verdict', 'feat-a', body, deps())
    if (!out.ok) throw new Error(out.reason)
    const { findings: _f, plan_hash: _p, ...mirrored } = body
    expect(entries(), 'mutation: a field not mirrored, or a field mirrored that is not in the list').toEqual([
      { event: 'auditor.verdict', spec_slug: 'feat-a', record_sig: out.record.sig, ...mirrored, ts: expect.any(String) },
    ])
    appendAuditorRecord(project, 'shown', null, {}, deps())
    expect(entries().map((e) => e.event), 'mutation: only some records mirrored').toEqual(['auditor.verdict', 'auditor.shown'])
    expect(entries()[1], 'mutation: an absent field mirrored as null').toEqual({ event: 'auditor.shown', spec_slug: null, record_sig: expect.any(String), ts: expect.any(String) })
  })

  it('leaves out a mirrored field that holds an object or a list', () => {
    auditOn()
    appendAuditorRecord(project, 'fallback', 's', { role: { name: 'reviewer' }, what: ['a', 'b'], level: 1 }, deps())
    const [entry] = entries()
    expect(entry, 'mutation: an object or a list copied into the audit log').not.toHaveProperty('role')
    expect(entry).not.toHaveProperty('what')
    expect(entry?.level).toBe(1)
  })

  it('mirrors the records written with a given secret', () => {
    auditOn()
    const out = appendAuditorRecordWith(machineSecret(), project, 'subagent_bound', 's', { code_sha256: 'c'.repeat(64), agent_id: 'agent-9' }, NOW)
    if (!out.ok) throw new Error(out.reason)
    expect(entries(), 'mutation: the variant with a secret does not mirror').toEqual([
      { event: 'auditor.subagent_bound', spec_slug: 's', record_sig: out.record.sig, code_sha256: 'c'.repeat(64), agent_id: 'agent-9', ts: expect.any(String) },
    ])
  })

  it('writes to the audit log path the project configures', () => {
    auditOn({ path: 'logs/rsct.jsonl' })
    appendAuditorRecord(project, 'shown', null, {}, deps())
    expect(entries(join(project, 'logs', 'rsct.jsonl')).map((e) => e.event), 'mutation: the audit configuration of the project not read').toEqual(['auditor.shown'])
    expect(entries()).toEqual([])
  })

  it('writes nothing to the audit log when it is off, and still keeps the record', () => {
    auditOn()
    auditOff.value = true
    expect(appendAuditorRecord(project, 'shown', null, {}, deps()).ok).toBe(true)
    expect(existsSync(auditLog(project)), 'mutation: the mirror ignores the configuration that turns the log off').toBe(false)
    expect(readAuditorRecords(project, deps()).records).toHaveLength(1)
  })

  it('writes nothing to the audit log for a record that was not written', () => {
    auditOn()
    appendAuditorRecord(project, 'shown', null, { sig: 'x' }, deps())
    mkdirSync(recordsFile(project), { recursive: true })
    expect(appendAuditorRecord(project, 'shown', null, {}, deps()).ok).toBe(false)
    expect(entries(), 'mutation: the mirror written before the record, or for a refused record').toEqual([])
  })

  it('mirrors a restored record, and nothing for a record it refuses', () => {
    auditOn()
    const out = appendAuditorRecord(project, 'verdict', 's', { decision: 'approve', role: 'pm' }, deps())
    if (!out.ok) throw new Error(out.reason)
    rmSync(recordsFile(project))
    rmSync(auditLog(project))
    expect(restoreAuditorRecord(project, out.record, deps())).toEqual({ ok: true })
    expect(entries(), 'mutation: a restored record not mirrored').toEqual([
      { event: 'auditor.verdict', spec_slug: 's', record_sig: out.record.sig, decision: 'approve', role: 'pm', ts: expect.any(String) },
    ])
    expect(restoreAuditorRecord(project, { ...out.record, decision: 'reject' }, deps()).ok).toBe(false)
    expect(entries(), 'mutation: a refused restore mirrored').toHaveLength(1)
  })

  it('mirrors the tampered marker of an isolation, and nothing when nothing was tampered', () => {
    auditOn()
    appendAuditorRecord(project, 'verdict', 's', { decision: 'approve' }, deps())
    expect(isolateAuditorRecords(project, deps())).toEqual({ ok: true, isolated_to: null })
    expect(entries().map((e) => e.event), 'mutation: a marker mirrored with nothing tampered').toEqual(['auditor.verdict'])
    writeFileSync(recordsFile(project), readFileSync(recordsFile(project), 'utf8').replace('"approve"', '"reject"'), 'utf8')
    const isolated = isolateAuditorRecords(project, deps())
    expect(isolated.ok && isolated.isolated_to !== null).toBe(true)
    const marker = readAuditorRecords(project, deps()).records.find((r) => r.type === 'tampered')
    expect(marker).toBeDefined()
    expect(entries().filter((e) => e.event === 'auditor.tampered'), 'mutation: the tampered marker not mirrored').toEqual([
      { event: 'auditor.tampered', spec_slug: null, record_sig: marker!.sig, what: 'signature', ts: expect.any(String) },
    ])
  })
})

describe('which records grant passage and which falls count', () => {
  const rec = (type: string, extra: Record<string, unknown> = {}) => ({ type, at: NOW.toISOString(), spec_slug: 'feat', ...extra }) as unknown as Parameters<typeof grantsPassage>[0]

  it('keeps the pages served when tampering sets the passage records aside', () => {
    expect(grantsPassage(rec('subagent_page')), 'mutation: a served page dropped with the passage records, so a new draw is given').toBe(false)
    for (const type of ['subagent_pending', 'subagent_started', 'subagent_bound', 'fallback', 'verdict']) expect(grantsPassage(rec(type)), `mutation: ${type} kept after tampering`).toBe(true)
    expect(grantsPassage(rec('verdict', { decision: 'reject' }))).toBe(false)
  })

  it('counts a fall from level 2 only when no code was closed by a hook or a tool', () => {
    expect(fellFrom(rec('fallback', { from_level: 1, code_sha256: 'a'.repeat(64) }), 1)).toBe(true)
    expect(fellFrom(rec('fallback', { from_level: 2 }), 2), 'mutation: a fall of level 2 itself not counted').toBe(true)
    expect(fellFrom(rec('fallback', { from_level: 2, code_sha256: 'a'.repeat(64), declared_by: 'agent' }), 2), 'mutation: the agent\'s declaration not counted').toBe(true)
    expect(fellFrom(rec('fallback', { from_level: 2, code_sha256: 'a'.repeat(64), declared_by: 'hook' }), 2), 'mutation: a code a hook closed counted as a fall').toBe(false)
    expect(fellFrom(rec('fallback', { from_level: 2, code_sha256: 'a'.repeat(64) }), 2), 'mutation: a code a tool or an expiry closed counted as a fall').toBe(false)
    expect(fellFrom(rec('fallback', { from_level: 1 }), 2)).toBe(false)
    expect(fellFrom(rec('opinion', { from_level: 2 }), 2)).toBe(false)
  })
})

describe.skipIf(process.platform !== 'win32')('projectIdentity: two spellings of one Windows folder (#166)', () => {
  let dir: string
  beforeEach(() => {
    dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'rsct-identity-')))
    clearAnchorCache()
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('gives one identity for a drive path written with other slashes and case', () => {
    const given = join(dir, 'Gone', 'Tail')
    const other = `${dir[0]!.toLowerCase()}${dir.slice(1)}`.replace(/\\/g, '/') + '/GONE/TAIL'
    expect(projectIdentity(other)!, 'mutation: case kept in the identity on Windows').toBe(projectIdentity(given)!)
  })

  const share = process.platform === 'win32' ? `\\\\localhost\\${tmpdir()[0]}$${tmpdir().slice(2)}` : ''
  it.skipIf(process.platform !== 'win32' || !existsSync(share))('gives one identity for a UNC path written with other slashes and case', () => {
    const unc = `\\\\localhost\\${dir[0]}$${dir.slice(2)}`
    const given = join(unc, 'Gone', 'Tail')
    const other = `//LOCALHOST/${dir[0]!.toLowerCase()}$${dir.slice(2).replace(/\\/g, '/')}/GONE/TAIL`
    const started = Date.now()
    expect(projectIdentity(other)!, 'mutation: case kept in the identity on Windows').toBe(projectIdentity(given)!)
    expect(Date.now() - started, 'the share answered slowly').toBeLessThan(15_000)
  }, 20_000)
})

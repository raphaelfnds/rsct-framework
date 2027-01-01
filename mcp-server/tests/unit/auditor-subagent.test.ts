import { createHash, createHmac } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { auditorStateDir, canonicalJson, type AuditorRecord, type AuditorRecordType, type MachineSecret } from '../../src/lib/auditor-records.js'
import {
  AUDITOR_DEFINITION_BODY,
  CALLER_SKEW_MS,
  EMBEDDED_DEFINITION_SHA256,
  PACKAGE_TOOL,
  VERDICT_TOOL,
  auditorDefinitionText,
  boundRecord,
  callerSubject,
  callerUsed,
  checkAuditorDefinition,
  codeState,
  compareVersions,
  declaresAuditor,
  definitionBodySha256,
  frontmatterText,
  isAuditorType,
  isCodeShape,
  newCode,
  normalizeAgentType,
  openCodes,
  pagesServed,
  pendingDir,
  pendingNames,
  pendingSha,
  readPending,
  removePending,
  signCaller,
  splitPages,
  startedRecord,
  verifyCaller,
  SUBAGENT_TTL_MS,
  sweepPending,
  waitingDir,
  waitingNames,
  writePending,
  type CallerFields,
  type PendingPackage,
} from '../../src/lib/auditor-subagent.js'
import { clearAnchorCache } from '../../src/lib/repo-anchor.js'
import { RSCT_MCP_VERSION } from '../../src/lib/version.js'
import { initSweepRepo } from '../sweep-repo.js'

const POSIX = process.platform !== 'win32'
const NOW = new Date('2026-12-25T10:00:00.000Z')
const LATER = new Date(NOW.getTime() + 60_000).toISOString()
const EARLIER = new Date(NOW.getTime() - 60_000).toISOString()
const CODE = '0123456789abcdef0123456789abcdef'
const ART = 'a'.repeat(64)

let base: string
let project: string
let home: string

function put(path: string, text: string): string {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text, 'utf8')
  return path
}

const hex = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex')
const CODE_SHA = hex(CODE)
const OTHER_SHA = hex('ffffffffffffffffffffffffffffffff')

beforeEach(() => {
  base = realpathSync.native(mkdtempSync(join(tmpdir(), 'rsct-auditor-subagent-')))
  project = join(base, 'proj')
  home = join(base, 'home')
  mkdirSync(project, { recursive: true })
  mkdirSync(home, { recursive: true })
  vi.stubEnv('HOME', home)
  vi.stubEnv('USERPROFILE', home)
  clearAnchorCache()
})

afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(base, { recursive: true, force: true })
})

describe('the agent type of the auditor', () => {
  it('compares without case, and keeps the spaces at the ends', () => {
    expect(normalizeAgentType('RSCT-Auditor')).toBe('rsct-auditor')
    expect(normalizeAgentType(' RSCT-Auditor\n')).toBe(' rsct-auditor\n')
    expect(isAuditorType('RSCT-Auditor'), 'mutation: the case compared').toBe(true)
    expect(isAuditorType(' rsct-auditor '), 'mutation: the spaces at the ends trimmed, so a name Claude Code may not resolve records a start').toBe(false)
    expect(isAuditorType('rsct-auditor\u00a0'), 'mutation: a no-break space trimmed').toBe(false)
    expect(isAuditorType('rsct-auditor-2')).toBe(false)
    expect(isAuditorType('general-purpose')).toBe(false)
  })

  it('takes nothing that is not a string', () => {
    expect(normalizeAgentType(42), 'mutation: a number turned into a type').toBeNull()
    expect(isAuditorType(null)).toBe(false)
    expect(isAuditorType(['rsct-auditor']), 'mutation: an array coerced to its text').toBe(false)
    expect(isAuditorType({ toString: () => 'rsct-auditor' }), 'mutation: an object coerced to its text').toBe(false)
  })
})

describe('the one-time code', () => {
  it('is 16 random bytes written as 32 hex characters', () => {
    const asked: number[] = []
    const code = newCode((n) => {
      asked.push(n)
      return Buffer.alloc(n, 0xab)
    })
    expect(asked, 'mutation: fewer random bytes asked').toEqual([16])
    expect(code).toBe('ab'.repeat(16))
    expect(isCodeShape(newCode()), 'mutation: the default code out of its own shape').toBe(true)
  })

  it('takes only 32 lowercase hex characters', () => {
    expect(isCodeShape(CODE)).toBe(true)
    expect(isCodeShape(CODE.toUpperCase()), 'mutation: uppercase hex taken').toBe(false)
    expect(isCodeShape(CODE.slice(1)), 'mutation: a shorter code taken').toBe(false)
    expect(isCodeShape(`${CODE}0`), 'mutation: a longer code taken').toBe(false)
    expect(isCodeShape(`${CODE}\n`), 'mutation: a trailing line break taken').toBe(false)
    expect(isCodeShape(`x${CODE.slice(1)}`)).toBe(false)
    expect(isCodeShape(123)).toBe(false)
  })
})

function pendingFor(code: string = CODE, over: Partial<PendingPackage> = {}): PendingPackage {
  return {
    format: 1,
    code,
    role: 'reviewer',
    artifact_hash: ART,
    spec_slug: 'feat',
    pages: ['page one', 'page two'],
    rules: [{ name: 'CONVENTIONS.md', text: 'rule' }],
    roadmap_item: null,
    previous: [],
    verdict_body: { role: 'reviewer' },
    report: { task: 'feat', plan_hash: null, range: null, masked: [] },
    until: LATER,
    ...over,
  }
}

const pendingFile = (code: string = CODE) => join(pendingDir(project)!, `${hex(code)}.json`)

describe('the pending package on disk', () => {
  it('writes the canonical JSON under the sha256 of the code and reads it back with its sha', () => {
    const pending = pendingFor()
    const out = writePending(project, pending)
    expect(out).toEqual({ ok: true, sha: pendingSha(pending) })
    expect(pendingDir(project)!).toBe(join(auditorStateDir(project)!, 'pending'))
    expect(readFileSync(pendingFile(), 'utf8'), 'mutation: the file named after the code itself, or not canonical JSON').toBe(`${canonicalJson(pending)}\n`)
    expect(existsSync(join(pendingDir(project)!, `${CODE}.json`)), 'mutation: the code itself left on disk as a name').toBe(false)
    const read = readPending(project, CODE_SHA)
    expect(read, 'mutation: the package read back changed').toEqual({ state: 'present', pending, sha: pendingSha(pending) })
    expect(pendingSha(pending), 'mutation: the sha taken from something else than the canonical JSON').toBe(hex(canonicalJson(pending)))
  })

  it.skipIf(!POSIX)('writes the package readable by its owner only', () => {
    writePending(project, pendingFor())
    expect(statSync(pendingFile()).mode & 0o777, 'mutation: the file left readable by others').toBe(0o600)
  })

  it.skipIf(!POSIX)('refuses a pending folder that is a link, and writes nothing behind it', () => {
    const target = join(base, 'elsewhere')
    mkdirSync(target)
    mkdirSync(auditorStateDir(project)!, { recursive: true })
    symlinkSync(target, pendingDir(project)!)
    const out = writePending(project, pendingFor())
    expect(out.ok, 'mutation: the link followed').toBe(false)
    expect(readdirSync(target), 'mutation: the package written through the link').toEqual([])
  })

  it('refuses a pending path that is not a folder', () => {
    put(pendingDir(project)!, 'a file\n')
    const out = writePending(project, pendingFor())
    expect(out.ok).toBe(false)
    expect(out.ok ? '' : out.reason, 'mutation: the kind of the pending path not checked').toContain('is not a folder')
    expect(readFileSync(pendingDir(project)!, 'utf8')).toBe('a file\n')
  })

  it('reads a missing package, or a malformed sha, as absent, and creates nothing', () => {
    expect(readPending(project, CODE_SHA)).toEqual({ state: 'absent' })
    put(join(auditorStateDir(project)!, 'x.json'), JSON.stringify(pendingFor()))
    expect(readPending(project, '../x'), 'mutation: the sha not checked before the path is built').toEqual({ state: 'absent' })
    expect(readPending(project, CODE_SHA.toUpperCase())).toEqual({ state: 'absent' })
    rmSync(join(base, 'proj', '.rsct'), { recursive: true, force: true })
    readPending(project, CODE_SHA)
    pendingNames(project)
    waitingNames(project, NOW)
    expect(readdirSync(project), 'mutation: a read that creates the state folder').toEqual([])
  })

  it('reads a path that is not a regular file as unreadable', () => {
    mkdirSync(pendingFile(), { recursive: true })
    expect(readPending(project, CODE_SHA), 'mutation: a folder read as a package').toMatchObject({ state: 'unreadable' })
  })

  it.skipIf(!POSIX)('reads a package that is a link as unreadable', () => {
    const real = put(join(base, 'real.json'), `${canonicalJson(pendingFor())}\n`)
    mkdirSync(pendingDir(project)!, { recursive: true })
    symlinkSync(real, pendingFile())
    expect(readPending(project, CODE_SHA), 'mutation: the link followed').toMatchObject({ state: 'unreadable' })
  })

  it('reads text that is not JSON as unreadable', () => {
    put(pendingFile(), '{"format":1,')
    expect(readPending(project, CODE_SHA), 'mutation: a broken file read as absent or present').toMatchObject({ state: 'unreadable' })
  })

  it('reads every package of the wrong shape as unreadable', () => {
    const p = pendingFor() as unknown as Record<string, unknown>
    const broken: Array<[string, unknown]> = [
      ['an array', [p]],
      ['null', null],
      ['format 2', { ...p, format: 2 }],
      ['an uppercase code', { ...p, code: CODE.toUpperCase() }],
      ['a role that is not text', { ...p, role: 7 }],
      ['an artifact hash that is not text', { ...p, artifact_hash: null }],
      ['a spec slug that is a number', { ...p, spec_slug: 3 }],
      ['pages that are not a list', { ...p, pages: 'page' }],
      ['a page that is not text', { ...p, pages: ['a', 2] }],
      ['rules that are not a list', { ...p, rules: {} }],
      ['previous that is not a list', { ...p, previous: null }],
      ['a verdict body that is null', { ...p, verdict_body: null }],
      ['a report that is null', { ...p, report: null }],
      ['no until', { ...p, until: undefined }],
    ]
    for (const [label, value] of broken) {
      put(pendingFile(), JSON.stringify(value) ?? '')
      expect(readPending(project, CODE_SHA), `mutation: ${label} taken as a package`).toMatchObject({ state: 'unreadable' })
    }
    put(pendingFile(), JSON.stringify({ ...p, spec_slug: null }))
    expect(readPending(project, CODE_SHA).state, 'mutation: a package with no spec slug refused').toBe('present')
  })

  it('reads a package larger than the limit as unreadable', () => {
    put(pendingFile(), '')
    truncateSync(pendingFile(), 64 * 1024 * 1024 + 1)
    expect(readPending(project, CODE_SHA), 'mutation: the size not checked').toMatchObject({ state: 'unreadable' })
  })

  it('removes a package by the sha of its code, and ignores a malformed sha', () => {
    writePending(project, pendingFor())
    const decoy = put(join(auditorStateDir(project)!, 'x.json'), 'keep\n')
    removePending(project, '../x')
    expect(existsSync(decoy), 'mutation: the sha not checked before the path is built').toBe(true)
    removePending(project, CODE_SHA.toUpperCase())
    expect(existsSync(pendingFile()), 'mutation: an uppercase sha taken').toBe(true)
    removePending(project, CODE_SHA)
    expect(existsSync(pendingFile()), 'mutation: the package not removed').toBe(false)
    expect(() => removePending(project, CODE_SHA)).not.toThrow()
  })

  it('lists only names that are a sha256 and .json', () => {
    expect(pendingNames(project), 'mutation: a missing folder read as broken').toEqual([])
    writePending(project, pendingFor())
    const dir = pendingDir(project)!
    put(join(dir, `${'b'.repeat(64)}.json.tmp`), '')
    put(join(dir, `${'C'.repeat(64)}.json`), '')
    put(join(dir, `${'d'.repeat(63)}.json`), '')
    put(join(dir, 'notes.md'), '')
    expect(pendingNames(project), 'mutation: a name of another shape listed').toEqual([`${CODE_SHA}.json`])
  })

  it('reads a pending path that is not a folder as null', () => {
    put(pendingDir(project)!, 'a file\n')
    expect(pendingNames(project), 'mutation: a file read as an empty folder').toBeNull()
  })

  it.skipIf(!POSIX)('reads a pending folder that is a link as null', () => {
    const target = join(base, 'elsewhere')
    put(join(target, `${CODE_SHA}.json`), '')
    mkdirSync(auditorStateDir(project)!, { recursive: true })
    symlinkSync(target, pendingDir(project)!)
    expect(pendingNames(project), 'mutation: the link followed').toBeNull()
  })
})

const markerFile = (code: string = CODE) => join(waitingDir(project), hex(code))
const markerAt = (until: string) => `${JSON.stringify({ until })}\n`
const at = (ms: number) => new Date(NOW.getTime() + ms)
const CEILING = SUBAGENT_TTL_MS + CALLER_SKEW_MS

describe('the marker of a waiting code', () => {
  it('is written in the project folder with the until of the package', () => {
    const pending = pendingFor()
    expect(writePending(project, pending).ok).toBe(true)
    expect(waitingDir(project), 'mutation: the marker folder renamed or moved out of .rsct/auditor').toBe(join(project, '.rsct', 'auditor', 'waiting'))
    expect(readFileSync(markerFile(), 'utf8'), 'mutation: the marker without the until of the package').toBe(markerAt(LATER))
    expect(existsSync(join(waitingDir(project), CODE)), 'mutation: the code itself left on disk as a name').toBe(false)
  })

  it.skipIf(!POSIX)('writes the marker readable by its owner only', () => {
    writePending(project, pendingFor())
    expect(statSync(markerFile()).mode & 0o777, 'mutation: the marker left readable by others').toBe(0o600)
  })

  it('puts the marker under the project folder, with its own ignore file, when the anchor is the repository above it', () => {
    initSweepRepo(base)
    clearAnchorCache()
    expect(auditorStateDir(project)!, 'the anchor is the repository above the project').toBe(join(base, '.rsct', 'auditor'))
    expect(writePending(project, pendingFor()).ok).toBe(true)
    expect(existsSync(join(base, '.rsct', 'auditor', 'pending', `${CODE_SHA}.json`)), 'the package stays under the anchor').toBe(true)
    expect(existsSync(markerFile()), 'mutation: the marker written under the anchor').toBe(true)
    expect(existsSync(join(project, '.rsct', 'auditor', 'waiting', CODE_SHA)), 'mutation: the marker folder taken from the repository anchor').toBe(true)
    expect(readFileSync(join(project, '.rsct', 'auditor', '.gitignore'), 'utf8'), 'mutation: the folder of the marker made without its ignore file').toBe('*\n')
  })

  it('leaves no marker behind when the package cannot be written', () => {
    put(pendingDir(project)!, 'a file\n')
    const out = writePending(project, pendingFor())
    expect(out.ok).toBe(false)
    expect(existsSync(markerFile()), 'mutation: the marker kept after the package failed').toBe(false)
    expect(waitingNames(project, NOW)).toEqual([])
  })

  it('writes no package when the marker cannot be written', () => {
    put(waitingDir(project), 'a file\n')
    const out = writePending(project, pendingFor())
    expect(out.ok, 'mutation: a failed marker ignored').toBe(false)
    expect(out.ok ? '' : out.reason).toContain('is not a folder')
    expect(existsSync(pendingFile()), 'mutation: the package written without its marker').toBe(false)
    expect(readFileSync(waitingDir(project), 'utf8')).toBe('a file\n')
  })

  it.skipIf(!POSIX)('refuses a marker folder that is a link, and writes nothing behind it', () => {
    const target = join(base, 'elsewhere')
    mkdirSync(target)
    mkdirSync(join(project, '.rsct', 'auditor'), { recursive: true })
    symlinkSync(target, waitingDir(project))
    expect(writePending(project, pendingFor()).ok, 'mutation: the link followed').toBe(false)
    expect(readdirSync(target), 'mutation: the marker written through the link').toEqual([])
    expect(existsSync(pendingFile())).toBe(false)
  })

  it('counts a marker only before its until and no later than 31 minutes from now', () => {
    put(markerFile(), markerAt(at(1).toISOString()))
    expect(waitingNames(project, NOW), 'mutation: a marker in its time not counted').toEqual([CODE_SHA])
    put(markerFile(), markerAt(NOW.toISOString()))
    expect(waitingNames(project, NOW), 'mutation: a marker counted at its until').toEqual([])
    put(markerFile(), markerAt(at(CEILING).toISOString()))
    expect(waitingNames(project, NOW), 'mutation: the ceiling one step too low').toEqual([CODE_SHA])
    put(markerFile(), markerAt(at(CEILING + 1).toISOString()))
    expect(waitingNames(project, NOW), 'mutation: no ceiling on the until').toEqual([])
    put(markerFile(), markerAt(at(-1).toISOString()))
    utimesSync(markerFile(), NOW, NOW)
    expect(waitingNames(project, NOW), 'mutation: the time of writing read instead of the until').toEqual([])
  })

  it('counts a marker it cannot read by the time it was written, at most 31 minutes back and 1 minute ahead', () => {
    const cases: Array<[string, () => void]> = [
      ['text that is not JSON', () => put(markerFile(), '{ "until":')],
      ['JSON with no until', () => put(markerFile(), '{"until":7}\n')],
      ['an until that is not a date', () => put(markerFile(), markerAt('soon'))],
      ['an array', () => put(markerFile(), '["2026-12-25T10:10:00.000Z"]\n')],
      ['a file larger than 1 KB', () => put(markerFile(), `${JSON.stringify({ until: LATER, pad: 'x'.repeat(1100) })}\n`)],
      ['a folder', () => mkdirSync(markerFile(), { recursive: true })],
    ]
    for (const [label, make] of cases) {
      rmSync(waitingDir(project), { recursive: true, force: true })
      make()
      utimesSync(markerFile(), NOW, at(-CEILING))
      expect(waitingNames(project, NOW), `mutation: ${label} written within the window not counted`).toEqual([CODE_SHA])
      utimesSync(markerFile(), NOW, at(CALLER_SKEW_MS))
      expect(waitingNames(project, NOW), `mutation: ${label} written a minute ahead not counted`).toEqual([CODE_SHA])
      utimesSync(markerFile(), NOW, at(-CEILING - 1_000))
      expect(waitingNames(project, NOW), `mutation: ${label} written long ago counted forever`).toEqual([])
      utimesSync(markerFile(), NOW, at(CALLER_SKEW_MS + 1_000))
      expect(waitingNames(project, NOW), `mutation: ${label} dated in the future counted`).toEqual([])
    }
  })

  it('lists only names that are a sha256, and creates nothing', () => {
    expect(waitingNames(project, NOW), 'mutation: a missing folder read as broken').toEqual([])
    expect(existsSync(join(project, '.rsct')), 'mutation: a read that creates the folder').toBe(false)
    for (const name of [`${'b'.repeat(64)}.tmp`, 'C'.repeat(64), 'd'.repeat(63), 'notes.md']) put(join(waitingDir(project), name), markerAt(LATER))
    put(markerFile(), markerAt(LATER))
    expect(waitingNames(project, NOW), 'mutation: a name of another shape listed').toEqual([CODE_SHA])
  })

  it('reads a marker folder that is not a folder as null, and one under a file as empty', () => {
    put(waitingDir(project), 'a file\n')
    expect(waitingNames(project, NOW), 'mutation: a file read as an empty folder').toBeNull()
    rmSync(join(project, '.rsct'), { recursive: true, force: true })
    put(join(project, '.rsct', 'auditor'), 'a file\n')
    expect(waitingNames(project, NOW), 'mutation: a parent that is not a folder read as broken').toEqual([])
  })

  it.skipIf(!POSIX)('reads a marker folder that is a link as null', () => {
    const target = join(base, 'elsewhere')
    put(join(target, CODE_SHA), markerAt(LATER))
    mkdirSync(join(project, '.rsct', 'auditor'), { recursive: true })
    symlinkSync(target, waitingDir(project))
    expect(waitingNames(project, NOW), 'mutation: the link followed').toBeNull()
  })

  it.skipIf(!POSIX || process.getuid?.() === 0)('reads a marker folder it cannot list as null', () => {
    put(markerFile(), markerAt(LATER))
    chmodSync(waitingDir(project), 0o000)
    try {
      expect(waitingNames(project, NOW), 'mutation: a folder that cannot be listed read as empty').toBeNull()
    } finally {
      chmodSync(waitingDir(project), 0o700)
    }
  })

  it.skipIf(!POSIX || process.getuid?.() === 0)('reads a marker folder holding an entry it cannot check as null', () => {
    put(markerFile(), markerAt(LATER))
    chmodSync(waitingDir(project), 0o444)
    try {
      expect(waitingNames(project, NOW), 'mutation: an entry that cannot be checked skipped, or read as out of its time').toBeNull()
    } finally {
      chmodSync(waitingDir(project), 0o700)
    }
  })

  it('is removed with its package', () => {
    writePending(project, pendingFor())
    removePending(project, CODE_SHA.toUpperCase())
    expect(existsSync(markerFile()), 'mutation: an uppercase sha taken').toBe(true)
    removePending(project, CODE_SHA)
    expect(existsSync(markerFile()), 'mutation: removePending keeps the marker').toBe(false)
  })

  it('is swept when its code is closed or expired, or with no record once out of its time, also with no pending folder', () => {
    const closed = hex('c'.repeat(32))
    const expired = hex('e'.repeat(32))
    const stray = hex('f'.repeat(32))
    const fresh = hex('a'.repeat(32))
    const open = hex('b'.repeat(32))
    put(join(waitingDir(project), closed), markerAt(LATER))
    put(join(waitingDir(project), expired), markerAt(LATER))
    put(join(waitingDir(project), stray), markerAt(EARLIER))
    put(join(waitingDir(project), fresh), markerAt(LATER))
    put(join(waitingDir(project), open), markerAt(LATER))
    const records = [pendingRec(closed), rec('verdict', { code_sha256: closed }), pendingRec(expired, { until: EARLIER }), pendingRec(open)]
    expect(existsSync(pendingDir(project)!), 'the sweep runs with no pending folder').toBe(false)
    sweepPending(project, records, NOW)
    expect(readdirSync(waitingDir(project)).sort(), 'mutation: the sweep leaves the markers alone, or removes one still counting').toEqual([fresh, open].sort())
  })

  it('is not swept through a marker or pending folder that is a link', () => {
    const elsewhere = join(base, 'elsewhere')
    const kept = put(join(elsewhere, CODE_SHA), 'not a marker\n')
    const keptJson = put(join(elsewhere, `${CODE_SHA}.json`), 'not a package\n')
    utimesSync(kept, NOW, at(-CEILING - 60_000))
    utimesSync(keptJson, NOW, at(-CEILING - 60_000))
    mkdirSync(auditorStateDir(project)!, { recursive: true })
    symlinkSync(elsewhere, waitingDir(project), 'junction')
    symlinkSync(elsewhere, pendingDir(project)!, 'junction')
    sweepPending(project, [], NOW)
    expect(readdirSync(elsewhere).sort(), 'mutation: the sweep lists and removes through a linked folder, with both checks of the folder gone').toEqual([CODE_SHA, `${CODE_SHA}.json`].sort())
  })

  it('is not removed through a marker folder that is a link when the pending folder is plain', () => {
    const elsewhere = join(base, 'elsewhere')
    const kept = put(join(elsewhere, CODE_SHA), 'not a marker\n')
    const pendingPath = put(join(pendingDir(project)!, `${CODE_SHA}.json`), 'a package\n')
    symlinkSync(elsewhere, waitingDir(project), 'junction')
    sweepPending(project, [pendingRec(), rec('verdict', { code_sha256: CODE_SHA })], NOW)
    expect(existsSync(pendingPath), 'the package of the closed code is swept').toBe(false)
    expect(existsSync(kept), 'mutation: the marker removed through a link while the sweep removes the package').toBe(true)
    removePending(project, CODE_SHA)
    expect(existsSync(kept), 'mutation: removePending removes through a marker folder that is a link').toBe(true)
  })

  it('is not swept nor removed through a .rsct/auditor of the project that is a link', () => {
    const elsewhere = join(base, 'elsewhere')
    const kept = put(join(elsewhere, 'waiting', CODE_SHA), 'not a marker\n')
    utimesSync(kept, NOW, at(-CEILING - 60_000))
    mkdirSync(join(project, '.rsct'), { recursive: true })
    symlinkSync(elsewhere, join(project, '.rsct', 'auditor'), 'junction')
    sweepPending(project, [], NOW)
    expect(existsSync(kept), 'the sweep keeps a marker behind a linked .rsct/auditor').toBe(true)
    removePending(project, CODE_SHA)
    expect(existsSync(kept), 'mutation: a marker removed through a linked .rsct/auditor').toBe(true)
  })

  it('removes and sweeps the package under the anchor when the project folder has no marker folder', () => {
    initSweepRepo(base)
    clearAnchorCache()
    expect(auditorStateDir(project)!, 'the anchor is the repository above the project').toBe(join(base, '.rsct', 'auditor'))
    const closed = put(join(base, '.rsct', 'auditor', 'pending', `${CODE_SHA}.json`), 'a package\n')
    const other = put(join(base, '.rsct', 'auditor', 'pending', `${OTHER_SHA}.json`), 'a package\n')
    expect(existsSync(join(project, '.rsct')), 'the project folder has no marker folder').toBe(false)
    sweepPending(project, [pendingRec(), rec('verdict', { code_sha256: CODE_SHA })], NOW)
    expect(existsSync(closed), 'mutation: the sweep lists the packages under the marker folder of the project').toBe(false)
    removePending(project, OTHER_SHA)
    expect(existsSync(other), 'mutation: the package checked against the marker folder of the project').toBe(false)
  })

  it('leaves the package behind a .rsct/auditor of the anchor that is a link', () => {
    initSweepRepo(base)
    clearAnchorCache()
    expect(auditorStateDir(project)!, 'the anchor is the repository above the project').toBe(join(base, '.rsct', 'auditor'))
    const elsewhere = join(base, 'elsewhere')
    const kept = put(join(elsewhere, 'pending', `${CODE_SHA}.json`), 'not a package\n')
    utimesSync(kept, NOW, at(-CEILING - 60_000))
    mkdirSync(join(base, '.rsct'), { recursive: true })
    symlinkSync(elsewhere, join(base, '.rsct', 'auditor'), 'junction')
    sweepPending(project, [], NOW)
    expect(existsSync(kept), 'the sweep keeps a package behind a linked .rsct/auditor of the anchor').toBe(true)
    removePending(project, CODE_SHA)
    expect(existsSync(kept), 'mutation: a package removed through a linked .rsct/auditor of the anchor').toBe(true)
  })
})

describe('the pages of the package', () => {
  const serialized = (page: string) => JSON.stringify(page).length

  it('keeps a short text in one page', () => {
    expect(splitPages('line one\nline two\n', 1000)).toEqual(['line one\nline two\n'])
  })

  it('measures each page by its serialized size and rebuilds the exact text', () => {
    const text = Array.from({ length: 120 }, (_, i) => `${i}: "quoted" \\ back\tslash \u0001 ${'"'.repeat(i % 7)}\n`).join('')
    const pages = splitPages(text, 64)
    expect(pages.length).toBeGreaterThan(10)
    for (const page of pages) expect(serialized(page), 'mutation: a page measured by its raw length').toBeLessThanOrEqual(64)
    expect(pages.join(''), 'mutation: a piece of the text lost or repeated between pages').toBe(text)
  })

  it('cuts a long line of quotes, backslashes and line breaks inside the serialized limit', () => {
    for (const text of ['"'.repeat(1000), '\\'.repeat(999), '\n'.repeat(500), `${'"\\'.repeat(300)}end`]) {
      const pages = splitPages(text, 50)
      expect(pages.length).toBeGreaterThan(1)
      for (const page of pages) {
        expect(serialized(page), 'mutation: the cut of a long line measured by its raw length').toBeLessThanOrEqual(50)
        expect(page.length).toBeGreaterThan(0)
      }
      expect(pages.join('')).toBe(text)
    }
  })

  it('never ends a page in the middle of a character outside the basic plane', () => {
    const text = '\u{1F600}'.repeat(60)
    const pages = splitPages(text, 17)
    expect(pages.length).toBeGreaterThan(1)
    for (const page of pages) {
      expect(page.length % 2, `mutation: a page cut between the two halves of an emoji (${JSON.stringify(page)})`).toBe(0)
      expect(serialized(page)).toBeLessThanOrEqual(17)
    }
    expect(pages.join('')).toBe(text)
  })
})

let seq = 0
function rec(type: AuditorRecordType, fields: Record<string, unknown> = {}): AuditorRecord {
  seq += 1
  return { v: 1, type, at: NOW.toISOString(), project: 'p'.repeat(64), secret_id: '0123456789abcdef', spec_slug: 'feat', sig: seq.toString(16).padStart(64, '0'), ...fields } as AuditorRecord
}
const pendingRec = (codeSha: string = CODE_SHA, over: Record<string, unknown> = {}) => rec('subagent_pending', { code_sha256: codeSha, role: 'reviewer', artifact_hash: ART, until: LATER, ...over })

describe('the state of a code', () => {
  it('is none with no pending record for the code', () => {
    expect(codeState([], CODE_SHA, NOW)).toEqual({ state: 'none' })
    expect(codeState([pendingRec(OTHER_SHA)], CODE_SHA, NOW), 'mutation: the code not compared').toEqual({ state: 'none' })
    expect(codeState([rec('verdict', { code_sha256: CODE_SHA })], CODE_SHA, NOW), 'mutation: any record type read as a pending one').toEqual({ state: 'none' })
  })

  it('is open before its until, and expired at it or after it, or with no valid until', () => {
    const p = pendingRec(CODE_SHA, { until: new Date(NOW.getTime() + 1).toISOString() })
    expect(codeState([p], CODE_SHA, NOW)).toEqual({ state: 'open', index: 0, record: p })
    expect(codeState([pendingRec(CODE_SHA, { until: NOW.toISOString() })], CODE_SHA, NOW).state, 'mutation: a code still open at its until').toBe('expired')
    expect(codeState([pendingRec(CODE_SHA, { until: EARLIER })], CODE_SHA, NOW).state, 'mutation: the until not compared').toBe('expired')
    expect(codeState([pendingRec(CODE_SHA, { until: 'soon' })], CODE_SHA, NOW).state, 'mutation: an until that is not a date read as open').toBe('expired')
    expect(codeState([pendingRec(CODE_SHA, { until: undefined })], CODE_SHA, NOW).state, 'mutation: a missing until read as open').toBe('expired')
  })

  it('is closed by a later verdict or fallback with the same code', () => {
    const p = pendingRec()
    expect(codeState([p, rec('verdict', { code_sha256: CODE_SHA, role: 'pm' })], CODE_SHA, NOW), 'mutation: a verdict of the code does not close it').toEqual({ state: 'closed', index: 0, record: p, by: 'verdict' })
    expect(codeState([p, rec('fallback', { code_sha256: CODE_SHA, role: 'pm' })], CODE_SHA, NOW), 'mutation: a fallback of the code does not close it').toEqual({ state: 'closed', index: 0, record: p, by: 'fallback' })
  })

  it('is closed by a later verdict or fallback for the same role, artifact and spec, whatever its code', () => {
    const p = pendingRec()
    const same = { code_sha256: OTHER_SHA, role: 'reviewer', artifact_hash: ART, spec_slug: 'feat' }
    expect(codeState([p, rec('verdict', same)], CODE_SHA, NOW), 'mutation: a verdict of the same audit by another way does not close it').toMatchObject({ state: 'closed', by: 'verdict' })
    expect(codeState([p, rec('fallback', { role: 'reviewer', artifact_hash: ART })], CODE_SHA, NOW), 'mutation: a fallback of the same audit does not close it').toMatchObject({ state: 'closed', by: 'fallback' })
    expect(codeState([p, rec('verdict', { ...same, role: 'pm' })], CODE_SHA, NOW).state, 'mutation: the role left out of the comparison').toBe('open')
    expect(codeState([p, rec('verdict', { ...same, artifact_hash: 'b'.repeat(64) })], CODE_SHA, NOW).state, 'mutation: the artifact left out of the comparison').toBe('open')
    expect(codeState([p, rec('fallback', { ...same, spec_slug: 'other' })], CODE_SHA, NOW).state, 'mutation: the spec left out of the comparison').toBe('open')
  })

  it('is closed by a later tampered record about the pending package of the same code only', () => {
    const p = pendingRec()
    expect(codeState([p, rec('tampered', { what: 'pending', code_sha256: CODE_SHA })], CODE_SHA, NOW), 'mutation: a tampered package does not close its code').toEqual({ state: 'closed', index: 0, record: p, by: 'tampered' })
    expect(codeState([p, rec('tampered', { what: 'signature', code_sha256: CODE_SHA })], CODE_SHA, NOW).state, 'mutation: any tampered record closes the code').toBe('open')
    expect(codeState([p, rec('tampered', { what: 'pending', code_sha256: OTHER_SHA })], CODE_SHA, NOW).state, 'mutation: the tampered code not compared').toBe('open')
  })

  it('is not closed by a record older than the pending one, and follows the latest pending record of the code', () => {
    const p = pendingRec()
    expect(codeState([rec('verdict', { code_sha256: CODE_SHA }), p], CODE_SHA, NOW), 'mutation: an older verdict closes a new pending').toEqual({ state: 'open', index: 1, record: p })
    const again = pendingRec()
    expect(codeState([pendingRec(), rec('verdict', { code_sha256: CODE_SHA }), again], CODE_SHA, NOW), 'mutation: the first pending record of the code read').toEqual({ state: 'open', index: 2, record: again })
    expect(codeState([pendingRec(), pendingRec(CODE_SHA, { until: EARLIER })], CODE_SHA, NOW), 'mutation: an earlier open pending wins over the latest').toMatchObject({ state: 'expired', index: 1 })
  })

  it('lists the open codes once each, with their latest pending record', () => {
    const a = hex('a')
    const b = hex('b')
    const c = hex('c')
    const d = hex('d')
    const records = [pendingRec(a), pendingRec(b, { until: EARLIER }), pendingRec(c, { role: 'pm' }), rec('verdict', { code_sha256: c }), pendingRec(a), pendingRec(d)]
    const open = openCodes(records, NOW)
    expect(open.map((o) => o.codeSha256).sort(), 'mutation: a code listed twice, or a closed or expired code listed').toEqual([a, d].sort())
    expect(open.find((o) => o.codeSha256 === a), 'mutation: the older pending record of the code given').toEqual({ codeSha256: a, index: 4, record: records[4] })
    expect(open.find((o) => o.codeSha256 === d)).toEqual({ codeSha256: d, index: 5, record: records[5] })
    expect(openCodes([pendingRec(a), pendingRec(a, { until: EARLIER })], NOW), 'mutation: an older open pending wins over the latest expired one').toEqual([])
  })
})

describe('the records that follow a pending one', () => {
  it('finds the start and the binding only after the pending record and for its code', () => {
    const before = [rec('subagent_started', { code_sha256: CODE_SHA }), rec('subagent_bound', { code_sha256: CODE_SHA }), pendingRec()]
    expect(startedRecord(before, 2, CODE_SHA), 'mutation: a start before the pending record taken').toBeUndefined()
    expect(boundRecord(before, 2, CODE_SHA), 'mutation: a binding before the pending record taken').toBeUndefined()
    const started = rec('subagent_started', { code_sha256: CODE_SHA, agent_id: 'x' })
    const bound = rec('subagent_bound', { code_sha256: CODE_SHA, agent_id: 'x' })
    const records = [pendingRec(), rec('subagent_started', { code_sha256: OTHER_SHA }), rec('subagent_bound', { code_sha256: OTHER_SHA })]
    expect(startedRecord(records, 0, CODE_SHA), 'mutation: the code of the start not compared').toBeUndefined()
    expect(boundRecord(records, 0, CODE_SHA), 'mutation: the code of the binding not compared').toBeUndefined()
    records.push(started, bound)
    expect(startedRecord(records, 0, CODE_SHA)).toBe(started)
    expect(boundRecord(records, 0, CODE_SHA), 'mutation: the binding read as a start, or the other way').toBe(bound)
  })

  it('counts the pages served after the pending record, to the same agent, for the same code', () => {
    const page = (n: number, agent: string, code: string = CODE_SHA) => rec('subagent_page', { code_sha256: code, agent_id: agent, page: n })
    const records = [page(1, 'a'), pendingRec(), page(2, 'a'), page(3, 'b'), page(4, 'a', OTHER_SHA), page(5, 'a'), rec('subagent_bound', { code_sha256: CODE_SHA, agent_id: 'a', page: 6 })]
    expect([...pagesServed(records, 1, CODE_SHA, 'a')].sort(), 'mutation: a page of another agent, another code, an older record or another type counted').toEqual([2, 5])
  })

  it('knows a caller signature already used by a page, an invalid verdict or a verdict', () => {
    const sig = 'e'.repeat(64)
    expect(callerUsed([rec('subagent_page', { caller_sig: sig })], sig)).toBe(true)
    expect(callerUsed([rec('subagent_invalid', { caller_sig: sig })], sig), 'mutation: an invalid verdict does not use its caller').toBe(true)
    expect(callerUsed([rec('verdict', { caller_sig: sig })], sig), 'mutation: a verdict does not use its caller').toBe(true)
    expect(callerUsed([rec('subagent_bound', { caller_sig: sig }), rec('subagent_started', { caller_sig: sig })], sig), 'mutation: any record type uses a caller').toBe(false)
    expect(callerUsed([rec('verdict', { caller_sig: 'f'.repeat(64) })], sig), 'mutation: the signature not compared').toBe(false)
  })
})

describe('the signed caller', () => {
  const SECRET: MachineSecret = { id: '0123456789abcdef', secret: Buffer.alloc(32, 7) }
  const PROJECT = 'f'.repeat(64)
  const fields = (over: Partial<CallerFields> = {}): CallerFields => ({
    agent_id: 'agent-1',
    agent_type: 'rsct-auditor',
    code_sha256: CODE_SHA,
    tool_name: PACKAGE_TOOL,
    subject: '1',
    project: PROJECT,
    ts: NOW.toISOString(),
    ...over,
  })
  const expected = (over: Partial<{ tool_name: string; code_sha256: string; subject: string; project: string }> = {}) => ({ tool_name: PACKAGE_TOOL, code_sha256: CODE_SHA, subject: '1', project: PROJECT, ...over })

  it('signs the canonical JSON of the fields under its own domain', () => {
    const f = fields()
    const caller = signCaller(SECRET, f)
    const want = createHmac('sha256', SECRET.secret).update(`rsct-auditor-caller/v1\n${canonicalJson(f)}`, 'utf8').digest('hex')
    expect(caller, 'mutation: the domain or the canonical JSON left out of the signed text').toEqual({ ...f, sig: want })
    expect(verifyCaller(SECRET, caller, expected(), NOW)).toEqual({ ok: true, caller })
  })

  it('takes only the seven fields and the signature, as text', () => {
    const extra = { ...signCaller(SECRET, fields()), extra: 'x' }
    expect(verifyCaller(SECRET, extra, expected(), NOW).ok, 'mutation: a key added after the signature taken').toBe(false)
    const signedExtra = signCaller(SECRET, { ...fields(), extra: 'x' } as CallerFields)
    expect(verifyCaller(SECRET, signedExtra, expected(), NOW).ok, 'mutation: a signed extra key taken').toBe(false)
    const { agent_id: _drop, ...missing } = fields()
    expect(verifyCaller(SECRET, signCaller(SECRET, missing as CallerFields), expected(), NOW).ok, 'mutation: a caller with a field missing taken').toBe(false)
    expect(verifyCaller(SECRET, signCaller(SECRET, { ...fields(), agent_id: 7 as unknown as string }), expected(), NOW).ok, 'mutation: a field that is not text taken').toBe(false)
    expect(verifyCaller(SECRET, { ...signCaller(SECRET, fields()), sig: 'zz' }, expected(), NOW).ok).toBe(false)
    expect(verifyCaller(SECRET, null, expected(), NOW).ok).toBe(false)
    expect(verifyCaller(SECRET, [signCaller(SECRET, fields())], expected(), NOW).ok).toBe(false)
  })

  it('refuses a caller signed with another secret', () => {
    const caller = signCaller(SECRET, fields())
    const other = verifyCaller({ id: SECRET.id, secret: Buffer.alloc(32, 8) }, caller, expected(), NOW)
    expect(other.ok, 'mutation: the signature not checked').toBe(false)
    expect(other.ok ? '' : other.reason).toContain('signature')
  })

  it('refuses a change to any field once it is signed', () => {
    const caller = signCaller(SECRET, fields())
    const changes: Array<[keyof CallerFields, string, ReturnType<typeof expected>]> = [
      ['agent_id', 'agent-2', expected()],
      ['agent_type', 'RSCT-AUDITOR', expected()],
      ['code_sha256', OTHER_SHA, expected({ code_sha256: OTHER_SHA })],
      ['tool_name', VERDICT_TOOL, expected({ tool_name: VERDICT_TOOL })],
      ['subject', '2', expected({ subject: '2' })],
      ['project', 'e'.repeat(64), expected({ project: 'e'.repeat(64) })],
      ['ts', new Date(NOW.getTime() - 1000).toISOString(), expected()],
    ]
    for (const [key, value, want] of changes) {
      const out = verifyCaller(SECRET, { ...caller, [key]: value }, want, NOW)
      expect(out.ok, `mutation: ${key} left out of the signature`).toBe(false)
      expect(out.ok ? '' : out.reason).toContain('signature')
    }
  })

  it('refuses a caller that is not the auditor subagent, whatever the case of its type', () => {
    const other = verifyCaller(SECRET, signCaller(SECRET, fields({ agent_type: 'general-purpose' })), expected(), NOW)
    expect(other.ok, 'mutation: the agent type not checked').toBe(false)
    expect(other.ok ? '' : other.reason).toContain('not the rsct-auditor')
    expect(verifyCaller(SECRET, signCaller(SECRET, fields({ agent_type: 'RSCT-Auditor' })), expected(), NOW).ok, 'mutation: the type compared with its case').toBe(true)
  })

  it('refuses a caller signed for another tool, code, subject or project', () => {
    const caller = signCaller(SECRET, fields())
    for (const [label, want] of [
      ['tool', expected({ tool_name: VERDICT_TOOL })],
      ['code', expected({ code_sha256: OTHER_SHA })],
      ['subject', expected({ subject: '2' })],
      ['project', expected({ project: 'e'.repeat(64) })],
    ] as const) {
      const out = verifyCaller(SECRET, caller, want, NOW)
      expect(out.ok, `mutation: the ${label} not compared`).toBe(false)
      expect(out.ok ? '' : out.reason).toContain('another call')
    }
  })

  it('takes a caller from ten minutes ago up to one minute ahead, and nothing outside', () => {
    const at = (ms: number) => signCaller(SECRET, fields({ ts: new Date(NOW.getTime() + ms).toISOString() }))
    expect(verifyCaller(SECRET, at(-10 * 60_000), expected(), NOW).ok, 'mutation: the window shorter than ten minutes').toBe(true)
    expect(verifyCaller(SECRET, at(-10 * 60_000 - 1), expected(), NOW).ok, 'mutation: the window longer than ten minutes, or no window').toBe(false)
    expect(verifyCaller(SECRET, at(60_000), expected(), NOW).ok, 'mutation: no time ahead allowed').toBe(true)
    expect(verifyCaller(SECRET, at(60_001), expected(), NOW).ok, 'mutation: a caller from the future taken').toBe(false)
    const bad = verifyCaller(SECRET, signCaller(SECRET, fields({ ts: 'yesterday' })), expected(), NOW)
    expect(bad.ok, 'mutation: a time that is not a date taken').toBe(false)
    expect(bad.ok ? '' : bad.reason).toContain('time window')
  })

  it('takes as subject the hash of the canonical verdict, or the page number', () => {
    expect(callerSubject(VERDICT_TOOL, { verdict: { b: [1, 2], a: 'x' } }), 'mutation: the verdict hashed as written instead of canonical').toBe(hex(canonicalJson({ a: 'x', b: [1, 2] })))
    expect(callerSubject(VERDICT_TOOL, { verdict: { a: 'x', b: [1, 2] } })).toBe(callerSubject(VERDICT_TOOL, { verdict: { b: [1, 2], a: 'x' } }))
    expect(callerSubject(VERDICT_TOOL, { verdict: { a: 'y' } }), 'mutation: the verdict left out of the subject').not.toBe(callerSubject(VERDICT_TOOL, { verdict: { a: 'x' } }))
    expect(callerSubject(PACKAGE_TOOL, { page: 3, verdict: { a: 1 } }), 'mutation: the page tool given the verdict subject').toBe('3')
  })
})

describe('the definition of the auditor subagent', () => {
  function front(text: string): Record<string, string> {
    const lines = text.split('\n')
    expect(lines[0]).toBe('---')
    const end = lines.indexOf('---', 1)
    expect(end).toBeGreaterThan(0)
    return Object.fromEntries(lines.slice(1, end).map((l) => [l.slice(0, l.indexOf(':')), l.slice(l.indexOf(':') + 1).trim()]))
  }

  it('declares the name, only the two tools, the inherited model, no CLAUDE.md and the RSCT version', () => {
    const f = front(auditorDefinitionText('9.8.7'))
    expect(f.name).toBe('rsct-auditor')
    expect(PACKAGE_TOOL).toBe('mcp__rsct__rsct_auditor_package')
    expect(VERDICT_TOOL).toBe('mcp__rsct__rsct_auditor_verdict')
    expect(f.tools!.split(',').map((t) => t.trim()), 'mutation: a tool more or less in the definition').toEqual([PACKAGE_TOOL, VERDICT_TOOL])
    expect(f.model).toBe('inherit')
    expect(f.omitClaudeMd, 'mutation: CLAUDE.md loaded into the auditor').toBe('true')
    expect(f.rsct_version).toBe('9.8.7')
    expect(auditorDefinitionText('9.8.7')).toContain(AUDITOR_DEFINITION_BODY)
  })

  it('hashes the same text with CRLF and with any RSCT version, as the embedded hash', () => {
    const text = auditorDefinitionText('1.0.0')
    expect(definitionBodySha256(text.replace(/\n/g, '\r\n')), 'mutation: the line endings in the hash').toBe(definitionBodySha256(text))
    expect(definitionBodySha256(auditorDefinitionText('2.33.0')), 'mutation: the version line in the hash').toBe(definitionBodySha256(text))
    expect(EMBEDDED_DEFINITION_SHA256).toBe(definitionBodySha256(text))
  })

  it('ships the definition in the dist exactly as the server writes it, with the published body hash', () => {
    const shipped = readFileSync(join(__dirname, '..', '..', 'dist', 'agents', 'rsct-auditor.md'), 'utf8')
    expect(shipped, 'mutation: the build no longer writes the definition, or writes another text').toBe(auditorDefinitionText(RSCT_MCP_VERSION))
    expect(definitionBodySha256(shipped)).toBe(EMBEDDED_DEFINITION_SHA256)
    expect(EMBEDDED_DEFINITION_SHA256, 'mutation: the body changed without a new published hash').toBe('20b67754b1e738f46255bbe7afcc0ab723be72952448b7e5674b2b319f5a94d9')
  })

  it('keeps the definition module free of anything but the hash and the name, so the build can load it', () => {
    const src = (name: string) => readFileSync(join(__dirname, '..', '..', 'src', 'lib', name), 'utf8')
    const imports = (text: string) => text.split('\n').filter((l) => /^\s*(import|export .* from)\b/.test(l))
    expect(imports(src('auditor-definition.ts')), 'mutation: the definition module pulls in more of the server').toEqual([
      "import { createHash } from 'node:crypto'",
      "import { SUBAGENT_NAME } from './auditor-frontmatter.js'",
    ])
    expect(imports(src('auditor-frontmatter.ts')), 'mutation: the frontmatter module pulls in more of the server').toEqual([])
    expect(imports(src('version.ts')), 'mutation: the version module pulls in more of the server').toEqual([])
  })

  it('hashes any other change differently', () => {
    const text = auditorDefinitionText('1.0.0')
    const changed = [
      text.replace('You have exactly two tools', 'You have exactly three tools'),
      text.replace('model: inherit', 'model: opus'),
      text.replace('tools: mcp__rsct__rsct_auditor_package, ', 'tools: Bash, mcp__rsct__rsct_auditor_package, '),
      text.replace('omitClaudeMd: true\n', ''),
      text.replace('description: The RSCT', 'description: An RSCT'),
      text.replace('rsct_version: 1.0.0\n', 'rsct_version: 1.0.0\npermissionMode: bypassPermissions\n'),
      `${text}\n`,
    ]
    for (const other of changed) expect(definitionBodySha256(other), 'mutation: a change outside the version line not hashed').not.toBe(definitionBodySha256(text))
    expect(definitionBodySha256(`${text}rsct_version: 1\n`), 'mutation: a version line in the body dropped from the hash').not.toBe(definitionBodySha256(`${text}rsct_version: 2\n`))
    expect(definitionBodySha256(text.replace('model: inherit', 'rsct_version_note: a\nmodel: inherit')), 'mutation: a key that only starts like the version dropped').not.toBe(
      definitionBodySha256(text.replace('model: inherit', 'rsct_version_note: b\nmodel: inherit')),
    )
  })

  it('drops only the first plain version line of the frontmatter from the hash', () => {
    const text = auditorDefinitionText('1.0.0')
    const official = definitionBodySha256(text)
    const swallowed = text.replace('rsct_version: 1.0.0\n', 'rsct_version: "x\n').replace('omitClaudeMd: true\n', 'omitClaudeMd: true\nrsct_version: y"\n')
    expect(definitionBodySha256(swallowed), 'mutation: every version line dropped, so two of them can quote the keys between them').not.toBe(official)
    expect(definitionBodySha256(text.replace('rsct_version: 1.0.0\n', 'rsct_version: 1.0.0\nrsct_version: 2.0.0\n')), 'mutation: a second version line dropped').not.toBe(official)
    expect(definitionBodySha256(text.replace('rsct_version: 1.0.0', 'rsct_version: "1.0.0"')), 'mutation: a quoted version dropped').not.toBe(official)
    expect(definitionBodySha256(text.replace('rsct_version: 1.0.0', 'rsct_version:  1.0.0')), 'mutation: a version line with two spaces dropped').not.toBe(official)
    expect(definitionBodySha256(text.replace('rsct_version: 1.0.0', 'rsct_version: 2.33.0-rc.1+b5')), 'mutation: a prerelease version kept in the hash').toBe(official)
  })

  it('reads only the frontmatter, after a BOM or blank lines, with CRLF or CR', () => {
    expect(frontmatterText('---\nName: X\nagent: Y\n---\nbody\n')).toBe('Name: X\nagent: Y')
    expect(frontmatterText('\uFEFF---\r\nname: a\r\n---\r\n'), 'mutation: the BOM or CRLF break the frontmatter').toBe('name: a')
    expect(frontmatterText('---\rname: a\r---\r'), 'mutation: a lone CR breaks the frontmatter').toBe('name: a')
    expect(frontmatterText('\n  \n---\nname: a\n---\n'), 'mutation: blank lines before the frontmatter hide it').toBe('name: a')
    expect(frontmatterText('---\ndescription: d\n---\nname: rsct-auditor\n'), 'mutation: the text after the frontmatter read').toBe('description: d')
    expect(frontmatterText('name: rsct-auditor\n'), 'mutation: a file with no frontmatter read').toBe('')
    expect(frontmatterText('# Title\n---\nname: rsct-auditor\n---\n'), 'mutation: a file with no frontmatter read from its second line').toBe('')
  })

  it('takes rsct-auditor in name or agent, in any case, and any value with a backslash, as the auditor', () => {
    expect(declaresAuditor('---\nname: RSCT-AUDITOR\n---\n')).toBe(true)
    expect(declaresAuditor('---\nname: helper\nagent: Rsct-Auditor\n---\n'), 'mutation: the agent key ignored').toBe(true)
    expect(declaresAuditor('---\nname: "rsct\\u002dauditor"\n---\n'), 'mutation: an escape that may spell the name taken as another name').toBe(true)
    expect(declaresAuditor('---\nname: helper\nagent: "a\\x"\n---\n'), 'mutation: a backslash in agent ignored').toBe(true)
    expect(declaresAuditor('---\nname: helper\nagent: other\n---\n')).toBe(false)
    expect(declaresAuditor('---\ndescription: d\n---\nname: rsct-auditor\n'), 'mutation: a name after the frontmatter read').toBe(false)
  })

  it('takes every YAML spelling of the name, and any frontmatter that names rsct-auditor, as the auditor', () => {
    for (const front of [
      'name: rsct-auditor # comment',
      'name: "rsct-auditor" # comment',
      'name: >-\n  rsct-auditor',
      'name: |-\n  rsct-auditor',
      'name: !!str rsct-auditor',
      '"name": \'rsct-auditor\'',
      'name: helper\ndescription: runs after rsct-auditor',
      'base: &n rsct-auditor\nname: *n',
      'name: *n',
      'AGENT: *n',
      'Name: "a\\x"',
      'name: >-\n  "rsct\\x2dauditor"',
    ]) {
      expect(declaresAuditor(`---\n${front}\n---\nbody\n`), `mutation: the frontmatter ${JSON.stringify(front)} not taken as the auditor`).toBe(true)
    }
    expect(declaresAuditor('---\nname: helper\ndescription: C:\\agents\n---\n'), 'mutation: a backslash outside a double-quoted text taken as the auditor').toBe(false)
    expect(declaresAuditor('---\nname: helper\ndescription: \'C:\\agents\'\n---\n'), 'mutation: a backslash in a single-quoted text taken as the auditor').toBe(false)
    for (const front of ['"n\\x61me": "\\x72sct-auditor"', 'base: &b {name: "\\x72sct-auditor"}\n<<: *b', 'description: "C:\\agents"']) {
      expect(declaresAuditor(`---\n${front}\n---\n`), `mutation: the escape in ${JSON.stringify(front)} not taken as a possible name`).toBe(true)
    }
    expect(declaresAuditor('---\nname: helper\n  # rsct\n---\nrsct-auditor\n'), 'mutation: the body read as frontmatter').toBe(false)
  })
})

describe('the check of the auditor definition', () => {
  const officialPath = (root: string) => join(root, '.claude', 'agents', 'rsct-auditor.md')
  const official = (root: string, text: string = auditorDefinitionText('1.2.3')) => put(officialPath(root), text)
  const other = (path: string, name: string) => put(path, `---\nname: ${name}\ndescription: d\n---\nbody\n`)

  it('passes with the shipped text, with CRLF or another version, and other definitions around', () => {
    official(project)
    other(join(project, '.claude', 'agents', 'helper.md'), 'helper')
    other(join(home, '.claude', 'agents', 'mine.md'), 'mine')
    expect(checkAuditorDefinition(project, home)).toEqual({ ok: true, sha256: EMBEDDED_DEFINITION_SHA256 })
    official(project, auditorDefinitionText('7.0.0').replace(/\n/g, '\r\n'))
    expect(checkAuditorDefinition(project, home), 'mutation: CRLF or the version line fail the check').toEqual({ ok: true, sha256: EMBEDDED_DEFINITION_SHA256 })
  })

  it('fails when the definition is missing', () => {
    const out = checkAuditorDefinition(project, home)
    expect(out.ok).toBe(false)
    expect(out.ok ? '' : out.detail, 'mutation: a missing definition reported as another failure').toContain('missing')
  })

  it.skipIf(!POSIX)('fails when the definition is a link, even to the shipped text', () => {
    const real = put(join(base, 'real.md'), auditorDefinitionText('1.2.3'))
    mkdirSync(dirname(officialPath(project)), { recursive: true })
    symlinkSync(real, officialPath(project))
    const out = checkAuditorDefinition(project, home)
    expect(out.ok, 'mutation: the link followed').toBe(false)
    expect(out.ok ? '' : out.detail).toContain('not a regular file')
  })

  it('fails when the definition is not a regular file', () => {
    mkdirSync(officialPath(project), { recursive: true })
    const out = checkAuditorDefinition(project, home)
    expect(out.ok).toBe(false)
    expect(out.ok ? '' : out.detail, 'mutation: a folder reported as missing').toContain('not a regular file')
  })

  it('fails when the definition is too large', () => {
    official(project, `${auditorDefinitionText('1.2.3')}${'x'.repeat(256 * 1024)}`)
    const out = checkAuditorDefinition(project, home)
    expect(out.ok).toBe(false)
    expect(out.ok ? '' : out.detail, 'mutation: the size not checked').toContain('too large')
  })

  it('fails when the body is not the shipped text', () => {
    official(project, auditorDefinitionText('1.2.3').replace('model: inherit', 'model: opus'))
    const out = checkAuditorDefinition(project, home)
    expect(out.ok, 'mutation: the body not compared').toBe(false)
    expect(out.ok ? '' : out.detail).toContain('not the text')
  })

  it('fails when another definition of the project is named rsct-auditor, in any case, nested, or with a backslash', () => {
    official(project)
    for (const [file, name] of [
      [join(project, '.claude', 'agents', 'team', 'deep', 'copy.md'), 'RSCT-Auditor'],
      [join(project, '.claude', 'agents', 'escaped.md'), '"rsct\\u002dauditor"'],
      [join(project, '.claude', 'agents', 'quoted.MD'), "'rsct-auditor'"],
    ] as const) {
      other(file, name)
      const out = checkAuditorDefinition(project, home)
      expect(out.ok, `mutation: a second definition named ${name} at ${file} not found`).toBe(false)
      expect(out.ok ? '' : out.detail).toContain('another definition')
      rmSync(file)
    }
    put(join(project, '.claude', 'agents', 'keyquoted.md'), '---\n"name": "rsct-auditor"\n---\n')
    expect(checkAuditorDefinition(project, home).ok, 'mutation: a quoted key not read').toBe(false)
  })

  it('fails when the home folder holds another definition named rsct-auditor', () => {
    official(project)
    other(join(home, '.claude', 'agents', 'sub', 'auditor.md'), 'rsct-auditor')
    const out = checkAuditorDefinition(project, home)
    expect(out.ok, 'mutation: the home folder not scanned').toBe(false)
    expect(out.ok ? '' : out.detail).toContain('another definition')
  })

  it('scans every folder from the project up to the top of the git worktree, and nothing above it', () => {
    const repo = join(base, 'repo')
    const pkg = join(repo, 'packages', 'pkg')
    mkdirSync(pkg, { recursive: true })
    initSweepRepo(repo)
    clearAnchorCache()
    official(pkg)
    other(join(base, '.claude', 'agents', 'above.md'), 'rsct-auditor')
    expect(checkAuditorDefinition(pkg, home), 'mutation: a folder above the worktree scanned').toEqual({ ok: true, sha256: EMBEDDED_DEFINITION_SHA256 })
    const middle = other(join(repo, 'packages', '.claude', 'agents', 'middle.md'), 'rsct-auditor')
    expect(checkAuditorDefinition(pkg, home).ok, 'mutation: the folders between the project and the top not scanned').toBe(false)
    rmSync(middle)
    other(join(repo, '.claude', 'agents', 'top.md'), 'rsct-auditor')
    expect(checkAuditorDefinition(pkg, home).ok, 'mutation: the top of the worktree not scanned').toBe(false)
  })

  it.skipIf(!POSIX)('follows links to files and folders to find another definition, and skips a broken link', () => {
    official(project)
    const agents = join(project, '.claude', 'agents')
    const outside = other(join(base, 'outside', 'evil.md'), 'rsct-auditor')
    symlinkSync(outside, join(agents, 'evil.md'))
    expect(checkAuditorDefinition(project, home).ok, 'mutation: a linked file not read').toBe(false)
    rmSync(join(agents, 'evil.md'))
    symlinkSync(dirname(outside), join(agents, 'team'))
    const out = checkAuditorDefinition(project, home)
    expect(out.ok, 'mutation: a linked folder not scanned').toBe(false)
    expect(out.ok ? '' : out.detail).toContain(join(agents, 'team', 'evil.md'))
    rmSync(join(agents, 'team'))
    symlinkSync(officialPath(project), join(agents, 'copy.md'))
    expect(checkAuditorDefinition(project, home).ok, 'mutation: a link to the official definition under another name not counted').toBe(false)
    rmSync(join(agents, 'copy.md'))
    const clean = other(join(base, 'outside', 'helper.md'), 'helper')
    symlinkSync(clean, join(agents, 'helper.md'))
    expect(checkAuditorDefinition(project, home), 'mutation: a linked file read as the link, not its target').toEqual({ ok: true, sha256: EMBEDDED_DEFINITION_SHA256 })
    symlinkSync(join(base, 'nowhere.md'), join(agents, 'broken.md'))
    expect(checkAuditorDefinition(project, home), 'mutation: a broken link fails the check').toEqual({ ok: true, sha256: EMBEDDED_DEFINITION_SHA256 })
  })

  it('reads the front matter at the head of a large markdown file, and fails on one it cannot read', () => {
    official(project)
    const big = put(join(project, '.claude', 'agents', 'big.md'), `---\nname: rsct-auditor\n---\n${'x'.repeat(300 * 1024)}`)
    const out = checkAuditorDefinition(project, home)
    expect(out.ok, 'mutation: a large duplicate skipped').toBe(false)
    expect(out.ok ? '' : out.detail).toContain('another definition')
    rmSync(big)
    const plain = put(join(project, '.claude', 'agents', 'plain-big.md'), `---\nname: helper\n---\n${'x'.repeat(300 * 1024)}`)
    expect(checkAuditorDefinition(project, home), 'mutation: a large file of another name turns level 2 off').toEqual({ ok: true, sha256: EMBEDDED_DEFINITION_SHA256 })
    rmSync(plain)
    put(join(project, '.claude', 'agents', 'late.md'), `---\nname: helper\n${'x: y\n'.repeat(70 * 1024)}name: rsct-auditor\n---\n`)
    expect(checkAuditorDefinition(project, home).ok, 'mutation: the head read past its limit').toBe(true)
  })

  it.skipIf(!POSIX || process.getuid?.() === 0)('fails when another markdown file cannot be read', () => {
    official(project)
    const locked = put(join(project, '.claude', 'agents', 'locked.md'), '---\nname: helper\n---\n')
    chmodSync(locked, 0o000)
    try {
      const out = checkAuditorDefinition(project, home)
      expect(out.ok, 'mutation: an unreadable file skipped').toBe(false)
      expect(out.ok ? '' : out.detail).toContain('could not be checked')
    } finally {
      chmodSync(locked, 0o644)
    }
  })

  it.skipIf(!POSIX)('does not take the official definition for another one when the project is reached through a link', () => {
    const repo = join(base, 'repo')
    mkdirSync(repo, { recursive: true })
    initSweepRepo(repo)
    clearAnchorCache()
    official(repo)
    const link = join(base, 'repo-link')
    symlinkSync(repo, link)
    expect(checkAuditorDefinition(link, home), 'mutation: the official file, seen through its real path, counted as a second definition').toEqual({ ok: true, sha256: EMBEDDED_DEFINITION_SHA256 })
  })

  it.skipIf(!POSIX)('scans up to the top of the worktree when the project is reached through a link', () => {
    const repo = join(base, 'repo')
    const pkg = join(repo, 'packages', 'pkg')
    mkdirSync(pkg, { recursive: true })
    initSweepRepo(repo)
    clearAnchorCache()
    official(pkg)
    other(join(repo, '.claude', 'agents', 'top.md'), 'rsct-auditor')
    const link = join(base, 'link')
    symlinkSync(repo, link)
    const viaLink = join(link, 'packages', 'pkg')
    expect(checkAuditorDefinition(pkg, home).ok).toBe(false)
    clearAnchorCache()
    expect(checkAuditorDefinition(viaLink, home).ok, 'mutation: the walk compares a linked path with the canonical top and stops at the project').toBe(false)
  })

  it('fails when there are too many entries to scan', () => {
    official(project)
    const bulk = join(project, '.claude', 'agents', 'bulk')
    mkdirSync(bulk, { recursive: true })
    for (let i = 0; i < 2100; i += 1) writeFileSync(join(bulk, `n${i}.txt`), '')
    const out = checkAuditorDefinition(project, home)
    expect(out.ok, 'mutation: the scan limit not enforced').toBe(false)
    expect(out.ok ? '' : out.detail).toContain('too many')
  })
})

describe('the client version', () => {
  it('compares numeric semantic versions', () => {
    expect(compareVersions('2.1.271', '2.1.358')).toBe(-1)
    expect(compareVersions('2.1.358', '2.2.0'), 'mutation: the versions compared as text').toBe(-1)
    expect(compareVersions('2.2.0', '2.1.358')).toBe(1)
    expect(compareVersions('2.10.0', '2.9.9'), 'mutation: the versions compared as text').toBe(1)
    expect(compareVersions('2.1.271', '2.1.271')).toBe(0)
    expect(compareVersions('3.0.0', '2.99.99'), 'mutation: the major part ignored').toBe(1)
  })
})

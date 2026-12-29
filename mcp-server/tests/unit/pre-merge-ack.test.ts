import { describe, it, expect } from 'vitest'
import {
  evaluatePreMergeAck,
  preMergeAckHint,
  PRE_MERGE_ACK_ITEMS,
  MAX_UNSWEPT_LISTED,
  MAX_FILES_SWEPT,
  describeCrossCheck,
  crossCheckBlockedReason,
} from '../../src/lib/pre-merge-ack.js'

const full = () => ({
  plan_complete: true,
  adr_confirmed: true,
  issues_resolved: true,
  hygiene_swept: true,
  note: 'ADR-012 recorded; issue #7 closed; swept 3 files',
})

describe('evaluatePreMergeAck', () => {
  it('missing ack ⇒ pre_merge_ack_missing', () => {
    expect(evaluatePreMergeAck(undefined)).toEqual({ ok: false, kind: 'pre_merge_ack_missing' })
  })

  it('all true + note ⇒ ok', () => {
    expect(evaluatePreMergeAck(full())).toEqual({ ok: true })
  })

  it('a false boolean lands in failing', () => {
    const d = evaluatePreMergeAck({ ...full(), plan_complete: false })
    expect(d.ok).toBe(false)
    if (!d.ok && d.kind === 'pre_merge_ack_incomplete') {
      expect(d.failing).toContain('plan_complete')
    } else {
      throw new Error('expected incomplete')
    }
  })

  it('a MISSING boolean (undefined) is treated as not-attested (graceful, not a throw)', () => {
    const d = evaluatePreMergeAck({ adr_confirmed: true, issues_resolved: true, note: 'x' })
    expect(d.ok).toBe(false)
    if (!d.ok && d.kind === 'pre_merge_ack_incomplete') {
      expect(d.failing).toContain('plan_complete')
    } else {
      throw new Error('expected incomplete')
    }
  })

  it('all four false ⇒ all four in failing (and note NOT required — no positive attestation)', () => {
    const d = evaluatePreMergeAck({
      plan_complete: false,
      adr_confirmed: false,
      issues_resolved: false,
      hygiene_swept: false,
    })
    expect(d.ok).toBe(false)
    if (!d.ok && d.kind === 'pre_merge_ack_incomplete') {
      for (const item of PRE_MERGE_ACK_ITEMS) expect(d.failing).toContain(item)
      expect(d.failing.some((f) => f.startsWith('note'))).toBe(false)
    } else {
      throw new Error('expected incomplete')
    }
  })

  it('note required when adr_confirmed is true and note is blank', () => {
    const d = evaluatePreMergeAck({ ...full(), note: '   ' })
    expect(d.ok).toBe(false)
    if (!d.ok && d.kind === 'pre_merge_ack_incomplete') {
      expect(d.failing.some((f) => f.startsWith('note'))).toBe(true)
    } else {
      throw new Error('expected incomplete')
    }
  })

  it('note required when issues_resolved is true and note is missing', () => {
    const d = evaluatePreMergeAck({ plan_complete: true, adr_confirmed: false, issues_resolved: true })
    expect(d.ok).toBe(false)
    if (!d.ok && d.kind === 'pre_merge_ack_incomplete') {
      expect(d.failing).toContain('adr_confirmed')
      expect(d.failing.some((f) => f.startsWith('note'))).toBe(true)
    } else {
      throw new Error('expected incomplete')
    }
  })
})

describe('evaluatePreMergeAck — hygiene_swept (#62)', () => {
  it('a missing or false hygiene_swept lands in failing', () => {
    for (const v of [undefined, false] as const) {
      const d = evaluatePreMergeAck({ ...full(), hygiene_swept: v })
      expect(d.ok).toBe(false)
      if (!d.ok && d.kind === 'pre_merge_ack_incomplete') {
        expect(d.failing, 'mutation: the hygiene_swept !== true clause deleted').toContain('hygiene_swept')
      } else throw new Error('expected incomplete')
    }
  })

  it('hygiene_swept true with a blank note names the note requirement', () => {
    const d = evaluatePreMergeAck({
      plan_complete: true, adr_confirmed: false, issues_resolved: false,
      hygiene_swept: true, note: '   ',
    })
    expect(d.ok).toBe(false)
    if (!d.ok && d.kind === 'pre_merge_ack_incomplete') {
      const note = d.failing.find((f) => f.startsWith('note'))
      expect(note).toBeDefined()
      expect(note, 'mutation: hygiene_swept dropped from the attestedPositive disjunction').toContain('hygiene_swept')
    } else throw new Error('expected incomplete')
  })

  it('PRE_MERGE_ACK_ITEMS holds the four booleans and NOT files_swept', () => {
    expect([...PRE_MERGE_ACK_ITEMS], 'mutation: files_swept added to PRE_MERGE_ACK_ITEMS').toEqual([
      'plan_complete', 'adr_confirmed', 'issues_resolved', 'hygiene_swept',
    ])
  })
})

describe('evaluatePreMergeAck — files_swept coverage cross-check (#62)', () => {
  const swept = (files: string[], over: Record<string, unknown> = {}) =>
    ({ ...full(), files_swept: files, ...over })

  it('a carried path absent from files_swept rejects a fully-attested ack', () => {
    const d = evaluatePreMergeAck(swept(['a.ts']), { carriedPaths: ['a.ts', 'b.ts'] })
    expect(d.ok).toBe(false)
    if (!d.ok && d.kind === 'pre_merge_ack_incomplete') {
      expect(d.failing.some((f) => f.startsWith('files_swept')), 'mutation: the cross-check skipped when the booleans all pass').toBe(true)
      expect(d.unswept).toEqual(['b.ts'])
    } else throw new Error('expected incomplete')
  })

  it('runs even when hygiene_swept is false — independent of the booleans', () => {
    const d = evaluatePreMergeAck(swept([], { hygiene_swept: false }), {
      carriedPaths: ['a.ts'],
    })
    expect(d.ok).toBe(false)
    if (!d.ok && d.kind === 'pre_merge_ack_incomplete') {
      expect(d.failing).toContain('hygiene_swept')
      expect(d.unswept, 'mutation: the cross-check gated behind the booleans').toEqual(['a.ts'])
    } else throw new Error('expected incomplete')
  })

  it('normalizes separators, ./ prefix, trailing slash and Unicode form', () => {
    const nfd = 'src/café.ts'.normalize('NFD')
    const nfc = 'src/café.ts'.normalize('NFC')
    expect(nfd, 'control: the two Unicode forms really differ').not.toBe(nfc)
    const d = evaluatePreMergeAck(
      swept(['src\\a.ts', './src/b.ts', 'src/dir/', nfd]),
      { carriedPaths: ['src/a.ts', 'src/b.ts', 'src/dir', nfc] },
    )
    expect(d.ok, 'mutation: raw strings compared instead of normalized paths').toBe(true)
  })

  it('does NOT fold case — the same input must behave the same on every OS', () => {
    const d = evaluatePreMergeAck(swept(['src/Widget.ts']), {
      carriedPaths: ['src/widget.ts'],
    })
    expect(d.ok, 'mutation: case folded').toBe(false)
  })

  it('a superset files_swept passes — only missing paths reject', () => {
    expect(evaluatePreMergeAck(swept(['a.ts', 'b.ts', 'extra.ts']), {
      carriedPaths: ['a.ts'],
    }).ok, 'mutation: a superset rejected').toBe(true)
  })

  it('skips the check when the range is unavailable or empty', () => {
    for (const carriedPaths of [undefined, null, []] satisfies Array<string[] | null | undefined>) {
      const d = evaluatePreMergeAck(swept([]), { carriedPaths })
      expect(d.ok, String(carriedPaths)).toBe(true)
    }
  })

  it('caps the listed names but carries the full gap on unswept', () => {
    const carried = Array.from({ length: 25 }, (_, i) => `src/f${i}.ts`)
    const d = evaluatePreMergeAck(swept([]), { carriedPaths: carried })
    expect(d.ok).toBe(false)
    if (!d.ok && d.kind === 'pre_merge_ack_incomplete') {
      expect(d.unswept, 'mutation: unswept dropped').toHaveLength(25)
      const entry = d.failing.find((f) => f.startsWith('files_swept'))!
      expect(entry, 'mutation: the MAX_UNSWEPT_LISTED cap removed').toContain(`and ${25 - MAX_UNSWEPT_LISTED} more`)
      expect(entry).not.toContain('src/f24.ts')
    } else throw new Error('expected incomplete')
  })

  it('an over-long files_swept rejects cleanly rather than throwing', () => {
    const d = evaluatePreMergeAck(
      swept(Array.from({ length: MAX_FILES_SWEPT + 1 }, (_, i) => `f${i}`)),
    )
    expect(d.ok).toBe(false)
    if (!d.ok && d.kind === 'pre_merge_ack_incomplete') {
      expect(d.failing.some((f) => f.startsWith('files_swept') && f.includes('cap')), 'mutation: the cap moved to a Zod .max()').toBe(true)
    } else throw new Error('expected incomplete')
  })
})

describe('preMergeAckHint', () => {
  it('missing hint names the checklist and states no dialog ran', () => {
    const h = preMergeAckHint({ kind: 'pre_merge_ack_missing' })
    expect(h).toContain('pre_merge_ack')
    expect(h).toContain('No OS dialog')
  })

  it('incomplete hint lists the failing items', () => {
    const h = preMergeAckHint({ kind: 'pre_merge_ack_incomplete', failing: ['plan_complete', 'note (…)'] })
    expect(h).toContain('plan_complete')
  })
})

describe('#62 — describeCrossCheck / crossCheckBlockedReason', () => {
  it('labels a readable range with paths as enforced', () => {
    expect(describeCrossCheck({ status: 'ok', paths: ['a.ts'] })).toBe('enforced')
  })
  it('labels a readable but EMPTY range as empty_range, never enforced', () => {
    expect(describeCrossCheck({ status: 'ok', paths: [] }), 'mutation: an empty range labeled enforced').toBe('empty_range')
  })
  it('labels an unreadable range as degraded', () => {
    expect(describeCrossCheck({ status: 'unavailable' }), 'mutation: unavailable mapped to another label').toBe('degraded')
  })
  it('labels a refused revision as rejected_revision, NOT degraded', () => {
    expect(describeCrossCheck({ status: 'unsafe_revision', revision: '--exec=x' }), 'mutation: rejected_revision folded into degraded').toBe(
      'rejected_revision',
    )
  })

  it('names the offending revision in the blocked reason', () => {
    const r = crossCheckBlockedReason({ status: 'unsafe_revision', revision: '--exec=x' }, 'rebase')
    expect(r, 'mutation: the revision dropped from the message').toContain('--exec=x')
    expect(r).toContain('rebase')
    expect(r).toContain('OPTION')
  })
  it('states that an unreadable range fails CLOSED and nothing ran', () => {
    const r = crossCheckBlockedReason({ status: 'unavailable' }, 'merge')
    expect(r).toContain('CLOSED')
    expect(r, 'mutation: the unavailable case worded as if the operation had run').toContain('No OS dialog was shown')
  })
})

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { requestMergeHandler } from '../../src/tools/request-merge.js'
import { requestPushHandler } from '../../src/tools/request-push.js'
import { requestRebaseHandler } from '../../src/tools/request-rebase.js'
import type { AuditAppendResult, AuditEntry } from '../../src/lib/audit-log.js'
import type { GitExecutor, GitState, RangePathsResult } from '../../src/lib/git.js'
import type { DialogOptions, DialogResult } from '../../src/lib/os-dialog.js'
import { withEmptyPrograms } from './fake-git-programs.js'

const NOW = new Date('2026-07-11T12:00:00.000Z')
const TS = '2026-07-11T11:59:45.000Z'
const PINNED = 'c'.repeat(40)
const ITEMS = ['plan_complete', 'adr_confirmed', 'issues_resolved', 'hygiene_swept']

let root: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'rsct-ack-pin-'))
  writeFileSync(join(root, '.rsct.json'), JSON.stringify({ rsct_version: '1.0.0', app: { name: 'a', org: 'o' } }))
})

afterEach(() => {
  if (existsSync(root)) rmSync(root, { recursive: true, force: true })
})

function state(branch: string): GitState {
  return { available: true, branch, head_sha: 'aaaa111', is_clean: true, failure: null }
}

function exec(branch: string): GitExecutor {
  return withEmptyPrograms((_root, args) => {
    const key = args.join(' ')
    if (key === 'remote') return { ok: true, stdout: 'origin\n', stderr: '', exitCode: 0 }
    if (key === 'symbolic-ref -q HEAD') return { ok: true, stdout: `refs/heads/${branch}\n`, stderr: '', exitCode: 0 }
    if (args[0] === 'rev-parse' && args[1] === '--verify' && args[3]?.endsWith('^{commit}')) return { ok: true, stdout: `${PINNED}\n`, stderr: '', exitCode: 0 }
    const url = /^remote get-url (?:--push --all )?(\S+)$/.exec(key)
    if (url) return { ok: true, stdout: `https://example.invalid/${url[1]}.git\n`, stderr: '', exitCode: 0 }
    return { ok: true, stdout: '', stderr: '', exitCode: 0 }
  })
}

function never(): (options: DialogOptions) => Promise<DialogResult> {
  return async () => {
    throw new Error('no dialog is expected before the ack check')
  }
}

function recorder(): { writer: (projectRoot: string, entry: AuditEntry) => AuditAppendResult; entries: AuditEntry[] } {
  const entries: AuditEntry[] = []
  return {
    entries,
    writer: (_projectRoot, entry) => {
      entries.push(entry)
      return { ok: true, path: '<log>' }
    },
  }
}

function approval(action_scope: string) {
  return { timestamp: TS, action_scope, reason: 'pinning the pre_merge_ack audit line' }
}

const SWEPT_ONE = { plan_complete: true, adr_confirmed: true, issues_resolved: true, hygiene_swept: true, files_swept: ['src/a.ts'], note: 'ADR-1; issue #2 closed; swept' }
const PLAN_OPEN = { plan_complete: false, adr_confirmed: true, issues_resolved: true, hygiene_swept: true, note: 'ADR-1; issue #2 closed; swept' }

const CARRIED: RangePathsResult = { status: 'ok', paths: ['src/a.ts', 'src/b.ts'] }
const EMPTY: RangePathsResult = { status: 'ok', paths: [] }

const UNSWEPT_LINE = 'files_swept (1 path(s) this integration carries were not attested: src/b.ts)'

interface Case {
  name: string
  ack: Record<string, unknown> | undefined
  range: RangePathsResult
  payload: Record<string, unknown>
  kind: string
}

const CASES: Case[] = [
  {
    name: 'a missing ack',
    ack: undefined,
    range: EMPTY,
    kind: 'pre_merge_ack_missing',
    payload: { pre_merge_ack: null, pre_merge_ack_self_attested: ITEMS, path_crosscheck: 'empty_range' },
  },
  {
    name: 'an incomplete ack with a carried path left unswept',
    ack: SWEPT_ONE,
    range: CARRIED,
    kind: 'pre_merge_ack_incomplete',
    payload: { pre_merge_ack: SWEPT_ONE, pre_merge_ack_self_attested: ITEMS, path_crosscheck: 'enforced', failing: [UNSWEPT_LINE], files_unswept: ['src/b.ts'] },
  },
  {
    name: 'an incomplete ack with no carried path',
    ack: PLAN_OPEN,
    range: EMPTY,
    kind: 'pre_merge_ack_incomplete',
    payload: { pre_merge_ack: PLAN_OPEN, pre_merge_ack_self_attested: ITEMS, path_crosscheck: 'empty_range', failing: ['plan_complete'] },
  },
]

function rejected(entries: AuditEntry[], event: string): AuditEntry {
  const found = entries.filter((entry) => entry.event === event)
  expect(found.length, `precondition: one ${event} line`).toBe(1)
  return found[0]!
}

function tail(entry: AuditEntry): string {
  const keys = Object.keys(entry)
  return JSON.stringify(Object.fromEntries(Object.entries(entry).slice(keys.indexOf('pre_merge_ack'))))
}

describe('the pre_merge_ack audit line of rsct_request_merge', () => {
  for (const c of CASES) {
    it(`keeps its keys, order and values for ${c.name}`, async () => {
      const log = recorder()
      const out = await requestMergeHandler(
        { project_root: root, source_branch: 'feat/foo', dev_approval: approval('merge:feat/foo->feat/integration'), ...(c.ack !== undefined && { pre_merge_ack: c.ack }) },
        { gitExecutor: exec('feat/integration'), gitStateOverride: state('feat/integration'), rangeReader: () => c.range, promptFn: never(), now: NOW, auditWriter: log.writer },
      )
      expect(out.status === 'rejected' && out.reject_kind, 'precondition: the ack check refused').toBe(c.kind)
      const entry = rejected(log.entries, 'request_merge.rejected')
      expect(Object.keys(entry).join(','), 'mutation: a key of the merge refusal line moved, was added or was dropped').toBe(
        ['event', 'tool', 'reject_kind', 'reason', 'source_branch', 'target_branch', ...Object.keys(c.payload)].join(','),
      )
      expect(tail(entry), 'mutation: the pre_merge_ack payload of the merge changed a key, an order or a value').toBe(JSON.stringify(c.payload))
    })
  }
})

describe('the pre_merge_ack audit line of rsct_request_push (a protected branch)', () => {
  for (const c of CASES) {
    it(`keeps its keys, order and values for ${c.name}`, async () => {
      const log = recorder()
      const out = await requestPushHandler(
        { project_root: root, branch: 'main', dev_approval: approval('push:main'), ...(c.ack !== undefined && { pre_merge_ack: c.ack }) },
        { gitExecutor: exec('main'), gitStateOverride: state('main'), rangeReader: () => c.range, promptFn: never(), now: NOW, auditWriter: log.writer },
      )
      expect(out.status === 'rejected' && out.reject_kind, 'precondition: the ack check refused').toBe(c.kind)
      const entry = rejected(log.entries, 'request_push.rejected')
      expect(Object.keys(entry).join(','), 'mutation: a key of the push refusal line moved, was added or was dropped').toBe(
        ['event', 'tool', 'reject_kind', 'reason', 'branch', 'remote', ...Object.keys(c.payload)].join(','),
      )
      expect(tail(entry), 'mutation: the pre_merge_ack payload of the push changed a key, an order or a value').toBe(JSON.stringify(c.payload))
    })
  }
})

describe('the pre_merge_ack audit line of rsct_request_rebase', () => {
  for (const c of CASES) {
    it(`keeps its keys, order and values for ${c.name}`, async () => {
      const log = recorder()
      const out = await requestRebaseHandler(
        { project_root: root, ref: 'main', dev_approval: approval('rebase:feat/x'), ...(c.ack !== undefined && { pre_merge_ack: c.ack }) },
        { gitExecutor: exec('feat/x'), gitStateOverride: state('feat/x'), rangeReader: () => c.range, promptFn: never(), now: NOW, auditWriter: log.writer },
      )
      expect(out.status === 'rejected' && out.reject_kind, 'precondition: the ack check refused').toBe(c.kind)
      const entry = rejected(log.entries, 'request_rebase.rejected')
      expect(Object.keys(entry).join(','), 'mutation: a key of the rebase refusal line moved, was added or was dropped').toBe(
        ['event', 'tool', 'reject_kind', 'reason', 'mode', 'ref', ...Object.keys(c.payload)].join(','),
      )
      expect(tail(entry), 'mutation: the pre_merge_ack payload of the rebase changed a key, an order or a value').toBe(JSON.stringify(c.payload))
    })
  }
})

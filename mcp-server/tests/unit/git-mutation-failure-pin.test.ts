import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { gitMerge, gitRebase, gitSquash, type GitExecResult, type GitExecutor, type GitMergeResult, type GitState } from '../../src/lib/git.js'
import { requestMergeHandler } from '../../src/tools/request-merge.js'
import { requestRebaseHandler } from '../../src/tools/request-rebase.js'
import type { AuditAppendResult, AuditEntry } from '../../src/lib/audit-log.js'
import type { DialogOptions, DialogResult } from '../../src/lib/os-dialog.js'
import { withEmptyPrograms } from './fake-git-programs.js'

const HEAD = 'aaaa111'
const PINNED = 'c'.repeat(40)
const NOW = new Date('2026-07-11T12:00:00.000Z')
const TS = '2026-07-11T11:59:45.000Z'
const ACK = { plan_complete: true, adr_confirmed: true, issues_resolved: true, hygiene_swept: true, note: 'ADR-1; issue #2 closed; swept' }

interface Mutation {
  name: string
  command: string
  run: (executor: GitExecutor) => GitMergeResult
}

const FUNCTIONS: Mutation[] = [
  { name: 'gitMerge', command: 'merge --no-ff -- feat/x', run: (e) => gitMerge('/r', 'feat/x', { no_ff: true, allow_unrelated_histories: false }, e) },
  { name: 'gitRebase', command: 'rebase -- main', run: (e) => gitRebase('/r', 'main', e) },
  { name: 'gitSquash', command: 'merge --squash -- feat/x', run: (e) => gitSquash('/r', 'feat/x', e) },
]

function failing(command: string, failure: GitExecResult): { executor: GitExecutor; calls: string[] } {
  const calls: string[] = []
  return {
    calls,
    executor: (_root, args) => {
      const key = args.join(' ')
      calls.push(key)
      if (key === 'rev-parse --short HEAD') return { ok: true, stdout: `${HEAD}\n`, stderr: '', exitCode: 0 }
      if (key === command) return failure
      return { ok: true, stdout: 'unexpected', stderr: '', exitCode: 0 }
    },
  }
}

describe('the failure result of gitMerge, gitRebase and gitSquash', () => {
  for (const f of FUNCTIONS) {
    it(`${f.name} keeps every field, its order and its trim when git fills all of them`, () => {
      const { executor, calls } = failing(f.command, {
        ok: false,
        stdout: '  Auto-merging src/a.ts\n',
        stderr: '\nCONFLICT (content): Merge conflict in src/a.ts  \n',
        exitCode: 1,
        error: 'Command failed: git\nCONFLICT\n',
      })
      const result = f.run(executor)
      expect(JSON.stringify(result), 'mutation: the failure result changed a key, an order, a trim or a value').toBe(
        JSON.stringify({
          ok: false,
          sha_before: HEAD,
          sha_after: null,
          stderr: 'CONFLICT (content): Merge conflict in src/a.ts',
          stdout: 'Auto-merging src/a.ts',
          error: 'Command failed: git\nCONFLICT\n',
        }),
      )
      expect(calls.join(' | '), 'mutation: git ran again after the failure').toBe(['rev-parse --short HEAD', f.command].join(' | '))
    })

    it(`${f.name} leaves out every field git left empty`, () => {
      const { executor } = failing(f.command, { ok: false, stdout: '', stderr: '', exitCode: 1 })
      expect(JSON.stringify(f.run(executor)), 'mutation: an empty field now appears in the failure result').toBe(
        JSON.stringify({ ok: false, sha_before: HEAD, sha_after: null }),
      )
    })

    it(`${f.name} keeps a blank stderr and stdout as empty strings`, () => {
      const { executor } = failing(f.command, { ok: false, stdout: ' \t\n', stderr: '\n \n', exitCode: 128 })
      expect(JSON.stringify(f.run(executor)), 'mutation: the presence check now trims first, so a blank stderr or stdout disappears').toBe(
        JSON.stringify({ ok: false, sha_before: HEAD, sha_after: null, stderr: '', stdout: '' }),
      )
    })
  }
})

let root: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'rsct-git-fail-pin-'))
  writeFileSync(join(root, '.rsct.json'), JSON.stringify({ rsct_version: '1.0.0', app: { name: 'a', org: 'o' } }))
})

afterEach(() => {
  if (existsSync(root)) rmSync(root, { recursive: true, force: true })
})

function state(branch: string): GitState {
  return { available: true, branch, head_sha: HEAD, is_clean: true, failure: null }
}

function toolExec(branch: string, isMutation: (args: string[]) => boolean, failure: GitExecResult): GitExecutor {
  return withEmptyPrograms((_root, args) => {
    const key = args.join(' ')
    if (isMutation(args)) return failure
    if (key === 'symbolic-ref -q HEAD') return { ok: true, stdout: `refs/heads/${branch}\n`, stderr: '', exitCode: 0 }
    if (args[0] === 'rev-parse' && args[1] === '--verify' && args[3]?.endsWith('^{commit}')) return { ok: true, stdout: `${PINNED}\n`, stderr: '', exitCode: 0 }
    if (key === 'rev-parse --short HEAD') return { ok: true, stdout: `${HEAD}\n`, stderr: '', exitCode: 0 }
    return { ok: true, stdout: '', stderr: '', exitCode: 0 }
  })
}

function yes(): (options: DialogOptions) => Promise<DialogResult> {
  return async () => ({ response: 'yes', channel: 'windows' })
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

function failedLine(entries: AuditEntry[], event: string): string {
  const found = entries.filter((entry) => entry.event === event)
  expect(found.length, `precondition: one ${event} line`).toBe(1)
  return JSON.stringify(found[0])
}

const CONFLICT = 'CONFLICT (content): Merge conflict in src/a.ts'

interface ReasonCase {
  name: string
  failure: GitExecResult
  reason: string
}

const REASONS: ReasonCase[] = [
  {
    name: 'error wins over stderr',
    failure: { ok: false, stdout: '', stderr: `${CONFLICT}\n`, exitCode: 1, error: 'Command failed: git\n' },
    reason: 'Command failed: git\n',
  },
  {
    name: 'stderr, trimmed, when there is no error',
    failure: { ok: false, stdout: '', stderr: `${CONFLICT}\n`, exitCode: 1 },
    reason: CONFLICT,
  },
]

describe('the mutation_failed reason of rsct_request_merge', () => {
  for (const c of REASONS) {
    it(`takes ${c.name}`, async () => {
      const log = recorder()
      const out = await requestMergeHandler(
        { project_root: root, source_branch: 'feat/foo', dev_approval: { timestamp: TS, action_scope: 'merge:feat/foo->feat/integration', reason: 'pinning the merge failure reason' }, pre_merge_ack: ACK },
        { gitExecutor: toolExec('feat/integration', (args) => args[0] === 'merge', c.failure), gitStateOverride: state('feat/integration'), rangeReader: () => ({ status: 'ok', paths: [] }), promptFn: yes(), now: NOW, auditWriter: log.writer },
      )
      expect(out.status, 'precondition: the merge reached git and git failed').toBe('mutation_failed')
      expect(failedLine(log.entries, 'request_merge.mutation_failed'), 'mutation: the merge failure line changed its reason, a key or an order').toBe(
        JSON.stringify({ event: 'request_merge.mutation_failed', tool: 'rsct_request_merge', reason: c.reason, source_branch: 'feat/foo', target_branch: 'feat/integration', channel: 'windows' }),
      )
      const seen = out as { reason: string | null; sha_before: string | null }
      expect(JSON.stringify({ reason: seen.reason, sha_before: seen.sha_before }), 'mutation: the merge output lost the reason or the sha before').toBe(
        JSON.stringify({ reason: c.reason, sha_before: HEAD }),
      )
    })
  }
})

const MODES: Array<{ mode: 'rebase' | 'squash'; ref: string; isMutation: (args: string[]) => boolean }> = [
  { mode: 'rebase', ref: 'main', isMutation: (args) => args[0] === 'rebase' },
  { mode: 'squash', ref: 'feat/src', isMutation: (args) => args[0] === 'merge' && args[1] === '--squash' },
]

for (const m of MODES) {
  describe(`the mutation_failed reason of rsct_request_rebase in mode ${m.mode}`, () => {
    for (const c of REASONS) {
      it(`takes ${c.name}`, async () => {
        const log = recorder()
        const out = await requestRebaseHandler(
          { project_root: root, mode: m.mode, ref: m.ref, dev_approval: { timestamp: TS, action_scope: `${m.mode}:feat/x`, reason: `pinning the ${m.mode} failure reason` }, pre_merge_ack: ACK },
          { gitExecutor: toolExec('feat/x', m.isMutation, c.failure), gitStateOverride: state('feat/x'), rangeReader: () => ({ status: 'ok', paths: [] }), promptFn: yes(), now: NOW, auditWriter: log.writer },
        )
        expect(out.status, `precondition: the ${m.mode} reached git and git failed`).toBe('mutation_failed')
        expect(failedLine(log.entries, 'request_rebase.mutation_failed'), `mutation: the ${m.mode} failure line changed its reason, a key or an order`).toBe(
          JSON.stringify({ event: 'request_rebase.mutation_failed', tool: 'rsct_request_rebase', reason: c.reason, mode: m.mode, ref: m.ref, channel: 'windows' }),
        )
        const seen = out as { reason: string | null; sha_before: string | null }
        expect(JSON.stringify({ reason: seen.reason, sha_before: seen.sha_before }), `mutation: the ${m.mode} output lost the reason or the sha before`).toBe(
          JSON.stringify({ reason: c.reason, sha_before: HEAD }),
        )
      })
    }
  })
}

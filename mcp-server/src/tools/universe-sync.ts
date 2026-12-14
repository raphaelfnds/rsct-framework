import { z } from 'zod/v3'
import type { Tool } from '@modelcontextprotocol/sdk/types.js'
import { appendAuditEntry, auditFields } from '../lib/audit-log.js'
import { recordConsumedApproval, type FabricationSignal } from '../lib/dev-approval.js'
import { DIALOG_UNCUT, dialogList, specLabel } from '../lib/dialog-text.js'
import { gateDialogFooter } from '../lib/gate-dialog.js'
import { DIALOG_LIST_SHOWN, writeListReport } from '../lib/gate-exceptions.js'
import { defaultGitExecutor, type GitExecutor } from '../lib/git.js'
import type { ProgramEntry } from '../lib/git-programs.js'
import { promptYesNo, type DialogOptions, type DialogResult } from '../lib/os-dialog.js'
import { resolveProjectRoot } from '../lib/project-root.js'
import { maskUrl, repoIdentity } from '../lib/push-target.js'
import { gateRequest, type GateRejectKind } from '../lib/request-gate.js'
import { advanceUniverse, localChanges, type AdvanceResult, type LocalChanges } from '../lib/universe-copy.js'
import {
  listPrograms,
  readSyncRecords,
  saveSync,
  syncLine,
  syncNote,
  syncUniverse,
  syncWayOut,
  viewUniverses,
  withProjects,
  withoutProject,
  type SyncChange,
  type SyncContext,
  type SyncRecord,
  type UniverseFetcher,
  type UniverseSyncReport,
  type UniverseView,
} from '../lib/universe-sync.js'

const ROOT_TEXT =
  'Optional absolute path to override project root detection. The SHARED anchors (audit log, approval anti-reuse store) resolve at the GIT REPOSITORY this path sits in, not at the path itself — a subdirectory cannot present its own budget, lock or history for commits that land in the parent.'
const APPROVAL_TEXT =
  "dev_approval payload, needed only when status is approval_needed: the universe's address or a program git would run for it is new or changed. action_scope starts with universe_sync:."

export const universeSyncInputSchema = z
  .object({
    project_root: z.string().optional().describe(ROOT_TEXT),
    dev_approval: z.unknown().describe(APPROVAL_TEXT),
  })
  .strict()

export type UniverseSyncStatus = 'synced' | 'not_synced' | 'not_needed' | 'no_universe' | 'approval_needed' | 'rejected'

export interface UniverseSyncEntry extends UniverseSyncReport {
  update: AdvanceResult | null
  local_changes: LocalChanges | null
}

export interface UniverseSyncOutput {
  rsct_installed: boolean
  status: UniverseSyncStatus
  reject_kind: GateRejectKind | 'programs_moved' | 'programs_unreadable' | null
  reason: string | null
  fabrication_signals: FabricationSignal[]
  universes: UniverseSyncEntry[]
  audit_path: string | null
  audit_error: string | null
  hints: string[]
}

export interface UniverseSyncInternal {
  gitExecutor?: GitExecutor
  fetcher?: UniverseFetcher
  promptFn?: (options: DialogOptions) => Promise<DialogResult>
  auditWriter?: typeof appendAuditEntry
  approvalRecorder?: typeof recordConsumedApproval
  home?: string
  now?: Date
}

export const universeSyncTool: Tool = {
  name: 'rsct_universe_sync',
  description:
    "Fetches the org universe this project is linked to, so the contract gate reads what the team already sent. Call it at the start of every session, after rsct_load_context. No dialog while the universe's address and the programs git runs to fetch and update it are the ones the developer already approved; when one is new or changed nothing runs and status is approval_needed: call again with dev_approval and the OS dialog lists them (for a universe the project moved away from, what was not approved does not run and a hint says so). The fetch runs none of the universe's hooks, has no terminal to ask in (a password needs a credential helper, a passphrase the ssh agent) and has 20 s. Then the local copy moves forward (fast-forward only) when it has no local changes, no contract is dropped or changed and no submodule moves; otherwise update.reason says why and the developer updates it by hand. local_changes shows what the universe has that its remote does not, with the diff: show it to the developer and suggest sending it — the agent never pushes the universe, and rsct_request_push refuses to. In a multi-repo project rsct_request_commit, rsct_request_push and rsct_request_merge fetch it again by themselves; push and merge are refused (universe_not_synced) when that fails.",
  inputSchema: {
    type: 'object',
    properties: {
      project_root: { type: 'string', description: ROOT_TEXT },
      dev_approval: { type: 'object', description: APPROVAL_TEXT },
    },
    additionalProperties: false,
  },
}

interface Pending {
  view: UniverseView
  entries: ProgramEntry[]
  fresh: ProgramEntry[]
}

function readPending(views: readonly UniverseView[], records: ReadonlyMap<string, SyncRecord>, executor: GitExecutor): { ok: true; pending: Pending[] } | { ok: false; reason: string } {
  const pending: Pending[] = []
  for (const view of views) {
    const listed = listPrograms(view, executor, 'update')
    if (!listed.ok) return listed
    const approved = new Set(records.get(view.key)?.approved ?? [])
    const fresh = listed.entries.filter((e) => !approved.has(e.identity))
    if (fresh.length > 0 || view.blocked?.failure === 'remote_missing') pending.push({ view, entries: listed.entries, fresh })
  }
  return { ok: true, pending }
}

function samePending(a: readonly Pending[], b: readonly Pending[]): boolean {
  const key = (p: readonly Pending[]): string => JSON.stringify(p.map(({ view, entries }) => [view.key, view.blocked?.failure ?? null, entries.map((e) => e.identity).sort()]))
  return key(a) === key(b)
}

function dialogLines(projectRoot: string, { view, entries, fresh }: Pending, record: SyncRecord | undefined, declared: readonly string[]): string[] {
  const head = `Universe: ${specLabel(view.path, DIALOG_UNCUT)}`
  if (view.remote === null) {
    return [head, `⚠ ${specLabel(view.blocked?.reason ?? 'it has no remote now', DIALOG_UNCUT)}. If you approve, RSCT stops fetching it, and push and merge stop waiting for it.`]
  }
  const address = maskUrl(view.remote.url)
  const isFresh = new Set(fresh.map((e) => e.identity))
  const ordered = [...fresh.map((e) => `NEW OR CHANGED: ${e.label}`), ...entries.filter((e) => !isFresh.has(e.identity)).map((e) => e.label)]
  const report = ordered.length > DIALOG_LIST_SHOWN ? writeListReport(projectRoot, 'universe-sync', 'git-programs', 'Address and programs of one universe sync', ordered) : null
  const other = declared.filter((d) => repoIdentity(d) !== repoIdentity(view.remote!.url))
  return [
    head,
    ...(record !== undefined && record.address !== null && record.address !== address ? [`⚠ Its address changed: it was ${specLabel(record.address, DIALOG_UNCUT)}.`] : []),
    ...(declared.length > 0 && other.length === declared.length ? [`⚠ .rsct.json names another address: ${other.map((d) => specLabel(maskUrl(d))).join(', ')}.`] : []),
    `Its address and the programs git runs to fetch and update it: ${entries.length} — ${fresh.length} new or changed since you last approved them:`,
    dialogList(ordered, DIALOG_LIST_SHOWN, DIALOG_UNCUT),
    ...(report !== null ? [`Full list: ${report}`] : []),
  ]
}

function entryHints(entry: UniverseSyncEntry): string[] {
  const hints: string[] = []
  if (entry.status === 'not_synced') hints.push(`${syncLine(entry)} ${syncWayOut([entry])}`)
  const note = syncNote(entry)
  if (note !== null) hints.push(note)
  if (entry.update?.advanced) hints.push(`Universe ${entry.path}: the local copy moved forward ${entry.update.commits_behind} commit(s) — re-read its governance with rsct_get_universe.`)
  if (entry.update !== null && entry.update.reason !== null) {
    const behind = entry.update.commits_behind !== null ? `${entry.update.commits_behind} commit(s) behind and ` : ''
    const lost = entry.update.contracts.length > 0 ? ` (${entry.update.contracts.join(', ')})` : ''
    hints.push(`⚠ Universe ${entry.path}: the local copy is ${behind}not updated: ${entry.update.reason}${lost}. The contract gate reads both versions.`)
  }
  if (entry.local_changes !== null) {
    hints.push(
      `⚠ Universe ${entry.path}: ${entry.local_changes.files.length} changed file(s) not committed and ${entry.local_changes.commits.length} commit(s) that are in no branch of its remote (never sent, or a branch already merged by squash). What was not sent, nobody else on the team sees. Show the developer local_changes and recommend that they review and push the universe themselves; the agent never pushes it.`,
    )
  }
  return hints
}

export async function universeSyncHandler(rawInput: unknown, internal: UniverseSyncInternal = {}): Promise<UniverseSyncOutput> {
  const input = universeSyncInputSchema.parse(rawInput ?? {})
  const resolution = resolveProjectRoot(input.project_root)
  const projectRoot = resolution.root
  const config = resolution.config
  const executor = internal.gitExecutor ?? defaultGitExecutor
  const appendAudit = internal.auditWriter ?? appendAuditEntry
  const now = internal.now ?? new Date()
  const context: SyncContext = {
    projectRoot,
    config,
    executor,
    auditWriter: appendAudit,
    now,
    fetcher: internal.fetcher,
    home: internal.home,
  }
  let records = readSyncRecords(projectRoot, config?.audit)
  const notes: string[] = []
  const { views, declared } = viewUniverses(context, records)
  const done = (status: UniverseSyncStatus, more: Partial<UniverseSyncOutput> = {}): UniverseSyncOutput => ({
    rsct_installed: resolution.rsct_installed,
    status,
    reject_kind: null,
    reason: null,
    fabrication_signals: [],
    universes: [],
    audit_path: null,
    audit_error: null,
    hints: [],
    ...more,
  })
  const reject = (kind: NonNullable<UniverseSyncOutput['reject_kind']>, reason: string, signals: FabricationSignal[] = []): UniverseSyncOutput => {
    const audit = appendAudit(projectRoot, { event: 'universe_sync.rejected', tool: 'rsct_universe_sync', reject_kind: kind, reason, fabrication_signals: signals }, config?.audit)
    return done('rejected', { reject_kind: kind, reason, fabrication_signals: signals, ...auditFields(audit), hints: [`Nothing was fetched: ${reason}`] })
  }

  if (views.length === 0) return done('no_universe', { hints: ['No universe is linked to this project, so there is nothing to sync.'] })
  const read = readPending(views, records, executor)
  if (!read.ok) return reject('programs_unreadable', read.reason)

  if (read.pending.length > 0 && (input.dev_approval !== undefined || read.pending.some((p) => p.view.required))) {
    const shown = read.pending.flatMap((p) => dialogLines(projectRoot, p, records.get(p.view.key), declared))
    if (input.dev_approval === undefined) {
      return done('approval_needed', {
        reason: shown.join('\n'),
        hints: ['Nothing was fetched. Tell the developer what is new or changed (reason), then call rsct_universe_sync again with dev_approval; the OS dialog asks for the approval.'],
      })
    }
    const gate = await gateRequest({
      toolName: 'rsct_universe_sync',
      approval: input.dev_approval,
      forceDialog: true,
      forceDialogReason: 'the address of the universe and the programs git runs to fetch it need the developer in the OS dialog; with no dialog channel, the developer fetches it by hand in their own terminal',
      dialog: {
        title: 'RSCT — universe sync approval',
        message: [
          'Approve what RSCT runs to fetch the universe repository?',
          ...shown,
          'After this, the session start and every commit, push and merge fetch it with no dialog, for as long as this list stays the same.',
        ].join('\n') + gateDialogFooter(projectRoot, config ?? undefined),
      },
      projectRoot,
      ...(config?.approval_modes !== undefined && { approvalModes: config.approval_modes }),
      auditConfig: config?.audit,
      promptFn: internal.promptFn ?? promptYesNo,
      now,
    })
    if (gate.status === 'rejected') return reject(gate.reject_kind, gate.reason, gate.fabrication_signals)
    const again = readPending(viewUniverses(context, records).views, records, executor)
    if (!again.ok) return reject('programs_unreadable', again.reason, gate.fabrication_signals)
    if (!samePending(read.pending, again.pending)) {
      return reject('programs_moved', 'the address or the programs changed while the dialog was open, so the developer did not see what would run — ask again', gate.fabrication_signals)
    }
    const approved = new Map<string, SyncChange>()
    for (const { view, entries } of read.pending) {
      const { remote } = view
      approved.set(view.key, (now) => {
        if (view.absent) return now === undefined ? null : { ...now, projects: withoutProject(now, projectRoot) }
        const address = remote === null ? null : maskUrl(remote.url)
        return {
          path: view.path,
          address,
          approved: entries.map((e) => e.identity),
          projects: withProjects(now, view.namedBy),
          last_good: now !== undefined && now.address === address ? now.last_good : null,
          last_result: 'approved',
        }
      })
      if (remote === null) view.blocked = null
    }
    ;(internal.approvalRecorder ?? recordConsumedApproval)(gate.approval, { projectRoot, now, auditConfig: config?.audit })
    const saved = saveSync(context, approved)
    records = saved.records
    if (saved.error !== null) notes.push(`⚠ The approval could not be written to the audit log (${saved.error}), so the next commit, push or merge asks for it again.`)
  }

  const universes: UniverseSyncEntry[] = []
  const changes = new Map<string, SyncChange>()
  for (const view of views) {
    const { report, change } = syncUniverse(view, records.get(view.key), context)
    if (change !== null) changes.set(view.key, change)
    const usable = view.remote !== null && view.blocked === null
    const programs = usable ? listPrograms(view, executor, 'update') : null
    const approved = new Set(records.get(view.key)?.approved ?? [])
    const cleared = programs?.ok === true && programs.entries.every((e) => approved.has(e.identity))
    const hookNames = programs?.ok ? programs.hookNames : []
    if (report.status === 'synced' && !cleared) {
      notes.push(`⚠ Universe ${view.path}: a program git would run there is new or changed since the last approval, so its local copy was not read or moved. Call rsct_universe_sync with dev_approval: it shows the developer which one.`)
    }
    universes.push({
      ...report,
      update: report.status === 'synced' && cleared ? advanceUniverse(view, hookNames, executor) : null,
      local_changes: cleared ? localChanges(view, hookNames, executor) : null,
    })
  }
  saveSync(context, changes)
  const status: UniverseSyncStatus = universes.some((u) => u.status === 'not_synced' && u.required) ? 'not_synced' : universes.some((u) => u.status === 'synced') ? 'synced' : 'not_needed'
  const audit = appendAudit(
    projectRoot,
    {
      event: 'universe_sync.done',
      tool: 'rsct_universe_sync',
      status,
      universes: universes.map((u) => ({ path: u.path, address: u.address, status: u.status, failure: u.failure, advanced: u.update?.advanced ?? false, from: u.update?.from ?? null, to: u.update?.to ?? null })),
    },
    config?.audit,
  )
  return done(status, {
    universes,
    reason: universes.find((u) => u.status === 'not_synced' && u.required)?.reason ?? null,
    ...auditFields(audit),
    hints: [...notes, ...(status === 'not_needed' ? ['The linked universe has no remote of its own, so there is nothing to fetch.'] : universes.flatMap(entryHints))],
  })
}

import { existsSync, readFileSync } from 'node:fs'

import { auditOrigin, resolveAuditPath } from './audit-log.js'
import { AUDIT_PRUNED_EVENT, AUDIT_RETENTION_DAYS } from './audit-retention.js'
import { DIALOG_UNCUT, specLabel } from './dialog-text.js'
import { safeGitRead } from './git.js'
import { sameDirectory } from './repo-anchor.js'
import type { RsctConfig } from './project-root.js'
import { compileExtraPatterns, holdsSecret, type ExtraPattern } from './secrets.js'

export const SESSION_RECORD_SAVED = 'session_record.saved'

const DAY_MS = 24 * 60 * 60 * 1000
const FIELD = String.fromCharCode(31)
const HIDDEN_TEXT = '(hidden: it looks like a credential)'
const SUBJECT_SHOWN = 72
const NAMES_SHOWN = 10
const PHASE_EVENT = /^(research|spec|verification|code|test|review)\.(start|complete|complete\.deferred)$/
const STOPPED_EVENT = /^(.+)\.(rejected|declined|mutation_failed)$/
const ROUTINE_HEAD_MOVES = /^(?:checkout|clone|Branch|rebase|pull --rebase)\b/
const STAYS_AT_HEAD = 'reset: moving to HEAD'
const ADDRESS_WITH_LOGIN = /:\/\/[^/?#\s@:]*:[^/?#\s@]+@|https?:\/\/[^/?#\s@]+@/i
const REBASE_DONE = /^rebase\b.*\bfinish/

interface LogLine {
  event: string
  at: number
  worktree: string | null
  fields: Record<string, unknown>
}

interface HeadMove {
  sha: string
  at: number
  action: string
  subject: string
}

export interface LostWorktree {
  worktree: string
  summary: string
}

export interface SessionFacts {
  since: string | null
  basis: 'last_record' | 'first_line' | 'none'
  until: string
  lines: string[]
  details: string[]
  agentReasons: string[]
  troubles: number
  gaps: string[]
  lost: LostWorktree[]
  unlisted: string[]
  activity: number
}

export interface SavedRecord {
  path: string
  saved_at: string
  branch: string | null
  head_sha: string | null
  here: boolean
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function readLog(projectRoot: string, config: RsctConfig | null): LogLine[] | null {
  let raw: string
  try {
    const path = resolveAuditPath(projectRoot, config?.audit)
    if (!existsSync(path)) return []
    raw = readFileSync(path, 'utf8')
  } catch {
    return null
  }
  const lines: LogLine[] = []
  for (const line of raw.split('\n')) {
    if (line.trim() === '') continue
    try {
      const fields = JSON.parse(line) as Record<string, unknown>
      const at = Date.parse(text(fields['ts']))
      if (Number.isNaN(at)) continue
      const worktree = text((fields['origin'] as Record<string, unknown> | undefined)?.['worktree'])
      lines.push({ event: text(fields['event']), at, worktree: worktree === '' ? null : worktree, fields })
    } catch {
      continue
    }
  }
  return lines
}

function exceptionOf(line: LogLine): string | null {
  if (line.event.endsWith('.override_invoked')) return `${line.event.slice(0, -'.override_invoked'.length)} ${text(line.fields['override_kind'])}`.trim()
  if (/^code\.start\..+_override$/.test(line.event)) return line.event.slice('code.start.'.length)
  return line.event === 'roadmap.outside' ? 'plan outside the roadmap' : null
}

const PLAIN_FACTS: ReadonlySet<string> = new Set(['phase_abandon.complete', 'request_commit.committed', 'request_push.pushed', 'request_merge.merged', 'request_rebase.done'])

function isFact(line: LogLine): boolean {
  if (line.event === 'session_record.rejected') return false
  return PLAIN_FACTS.has(line.event) || PHASE_EVENT.test(line.event) || STOPPED_EVENT.test(line.event) || exceptionOf(line) !== null
}

function readHeadMoves(projectRoot: string): HeadMove[] | null {
  const raw = safeGitRead(projectRoot, ['log', '-g', '--no-show-signature', '--no-color', '--date=unix', `--format=%H${FIELD}%gd${FIELD}%gs${FIELD}%s`, 'HEAD', '--'])
  if (!raw) {
    const born = safeGitRead(projectRoot, ['rev-parse', '--verify', '-q', 'HEAD']) !== null
    return !born && safeGitRead(projectRoot, ['rev-list', '--all', '-n', '1']) === '' ? [] : null
  }
  return raw.split('\n').flatMap((line) => {
    const [sha = '', selector = '', action = '', subject = ''] = line.split(FIELD)
    const seconds = Number(/@\{(\d+)\}$/.exec(selector)?.[1])
    return sha === '' || Number.isNaN(seconds) ? [] : [{ sha, at: seconds * 1000, action, subject }]
  })
}

function readUncommitted(projectRoot: string): string[] | null {
  const raw = safeGitRead(projectRoot, ['status', '--porcelain', '-z', '--no-renames', '--untracked-files=normal'])
  return raw === null ? null : raw.split('\0').filter((entry) => entry.trim() !== '').map((entry) => entry.replace(/^.{1,2} /, ''))
}

function tally(names: readonly string[]): string {
  const counts = new Map<string, number>()
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1)
  return [...counts].map(([name, count]) => (count > 1 ? `${name} ×${count}` : name)).join(', ')
}

function several(names: readonly string[]): string {
  const more = names.length - NAMES_SHOWN
  return `${names.slice(0, NAMES_SHOWN).join(', ')}${more > 0 ? ` … and ${more} more` : ''}`
}

export function looksSecret(value: string, extra: ReadonlyArray<ExtraPattern>): boolean {
  const both = `${value}\n${specLabel(value, DIALOG_UNCUT)}`
  return ADDRESS_WITH_LOGIN.test(both) || holdsSecret(both, extra)
}

function resetKind(projectRoot: string, move: HeadMove, moves: readonly HeadMove[]): 'stays' | 'onward' | 'leaves' {
  const before = moves[moves.indexOf(move) + 1]
  if (move.action === STAYS_AT_HEAD || before?.sha === move.sha) return 'stays'
  return before !== undefined && safeGitRead(projectRoot, ['merge-base', '--is-ancestor', before.sha, move.sha]) !== null ? 'onward' : 'leaves'
}

function stamp(at: number): string {
  return `${new Date(at).toISOString().slice(0, 16).replace('T', ' ')} UTC`
}

function folderTest(folder: string): (other: string) => boolean {
  const seen = new Map<string, boolean>()
  return (other) => {
    const hit = seen.get(other) ?? sameDirectory(other, folder)
    seen.set(other, hit)
    return hit
  }
}

function recordsCovering(log: readonly LogLine[], worktree: string): LogLine[] {
  const same = folderTest(worktree)
  return log.filter((line) => {
    const covered = line.event === SESSION_RECORD_SAVED ? line.fields['worktrees'] : null
    return Array.isArray(covered) && covered.some((one) => typeof one === 'string' && same(one))
  })
}

function coveredUntil(record: LogLine | undefined): number | null {
  if (record === undefined) return null
  const until = Date.parse(text(record.fields['until']))
  return Number.isNaN(until) ? record.at : until
}

function lostWorktrees(log: readonly LogLine[], here: string, now: number): LostWorktree[] {
  const groups = new Map<string, LogLine[]>()
  const isHere = folderTest(here)
  for (const line of log) {
    if (line.worktree === null || !isFact(line) || now - line.at > AUDIT_RETENTION_DAYS * DAY_MS || isHere(line.worktree)) continue
    groups.set(line.worktree, [...(groups.get(line.worktree) ?? []), line])
  }
  return [...groups].flatMap(([worktree, lines]) => {
    if (existsSync(worktree)) return []
    const until = coveredUntil(recordsCovering(log, worktree).at(-1))
    const left = until === null ? lines : lines.filter((line) => line.at > until)
    if (left.length === 0) return []
    const commits = left.filter((line) => line.event === 'request_commit.committed').length
    const stopped = left.filter((line) => STOPPED_EVENT.test(line.event)).length
    const abandoned = left.filter((line) => line.event === 'phase_abandon.complete').length
    return [{ worktree, summary: `commits ${commits}, refused or failed ${stopped}, phases abandoned ${abandoned}` }]
  })
}

function lastSavedRecord(log: readonly LogLine[], here: string): SavedRecord | null {
  const own = recordsCovering(log, here).at(-1)
  const line = own ?? log.filter((one) => one.event === SESSION_RECORD_SAVED).at(-1)
  if (line === undefined) return null
  return {
    path: text(line.fields['path']),
    saved_at: new Date(line.at).toISOString(),
    branch: text(line.fields['branch']) || null,
    head_sha: text(line.fields['head_sha']) || null,
    here: own !== undefined,
  }
}

function counted(label: string, source: string, known: boolean, items: readonly string[]): string {
  return `${label} [${source}]: ${known ? (items.length === 0 ? 'none on record' : `${items.length} — ${tally(items)}`) : 'not known, the source could not be read'}`
}

export function readSessionFacts(projectRoot: string, config: RsctConfig | null, now: Date): { facts: SessionFacts; last: SavedRecord | null } {
  const here = auditOrigin(projectRoot).worktree
  const log = readLog(projectRoot, config)
  const entries = log ?? []
  const extra = compileExtraPatterns(config?.secrets_extra_patterns ?? []).compiled
  const isHere = folderTest(here)
  const own = entries.filter((line) => line.worktree !== null && isHere(line.worktree))
  const recordedUntil = coveredUntil(recordsCovering(entries, here).at(-1))
  const first = own[0]?.at ?? null
  const start = recordedUntil ?? first
  const inPeriod = (at: number): boolean => start !== null && (recordedUntil === null ? at >= start : at > start)

  const logged = own.filter((line) => isFact(line) && inPeriod(line.at))
  const cutoff = Math.max(0, ...entries.filter((line) => line.event === AUDIT_PRUNED_EVENT).map((line) => Date.parse(text(line.fields['cutoff'])) || 0))
  const unstamped = entries.filter((line) => line.worktree === null && isFact(line) && inPeriod(line.at)).length
  const allMoves = readHeadMoves(projectRoot)
  const moves = (allMoves ?? []).filter((move) => start !== null && move.at >= Math.floor(start / 1000) * 1000)
  const kinds = moves.filter((move) => /^reset\b/.test(move.action)).map((move) => resetKind(projectRoot, move, allMoves ?? []))
  const resets = { left: kinds.filter((kind) => kind === 'leaves').length, stayed: kinds.filter((kind) => kind === 'stays').length }
  const uncommitted = readUncommitted(projectRoot)
  const lost = lostWorktrees(entries, here, now.getTime())

  return {
    facts: describe({ start, recordedUntil, now, logKnown: log !== null, logged, cutoff, unstamped, gitKnown: allMoves !== null, moves, resets, uncommitted, lost, extra, known: knownShas(entries) }),
    last: lastSavedRecord(entries, here),
  }
}

function knownShas(log: readonly LogLine[]): string[] {
  return log
    .filter((line) => ['request_commit.committed', 'request_merge.merged', 'request_rebase.done'].includes(line.event))
    .map((line) => text(line.fields['sha_after']))
    .filter((sha) => sha.length >= 4)
}

interface Gathered {
  start: number | null
  recordedUntil: number | null
  now: Date
  logKnown: boolean
  logged: LogLine[]
  cutoff: number
  unstamped: number
  gitKnown: boolean
  moves: HeadMove[]
  resets: { left: number; stayed: number }
  uncommitted: string[] | null
  lost: LostWorktree[]
  extra: ReadonlyArray<ExtraPattern>
  known: string[]
}

function describe(g: Gathered): SessionFacts {
  const safe = (value: string, limit?: number): string => (looksSecret(value, g.extra) ? HIDDEN_TEXT : specLabel(value, limit))
  const of = (event: string): LogLine[] => g.logged.filter((line) => line.event === event)
  const amended = g.moves.filter((move) => /^commit \(amend\)/.test(move.action))
  const reverted = g.moves.filter((move) => /^revert\b/.test(move.action))
  const commits = g.moves.filter((move) => /^(?:commit(?! \(amend\))|cherry-pick)\b/.test(move.action)).concat(reverted)
  const merges = g.moves.filter((move) => /^merge\b/.test(move.action))
  const rebased = g.moves.filter((move) => REBASE_DONE.test(move.action))
  const outside = [...commits, ...amended, ...merges, ...rebased].filter((move) => move.at >= g.cutoff && !g.known.some((sha) => move.sha.startsWith(sha)))
  const stopped = g.logged.filter((line) => STOPPED_EVENT.test(line.event))
  const abandoned = of('phase_abandon.complete')
  const exceptions = g.logged.filter((line) => exceptionOf(line) !== null)
  const phases = (suffix: string): string[] => g.logged.flatMap((line) => (PHASE_EVENT.exec(line.event)?.[2] === suffix ? [PHASE_EVENT.exec(line.event)![1]!] : []))
  const closed = [...phases('complete'), ...phases('complete.deferred')]
  const listed = (names: readonly string[]): string => (names.length === 0 ? '0' : tally(names))
  const stoppedName = (line: LogLine): string => {
    const [, name = line.event, how = ''] = STOPPED_EVENT.exec(line.event) ?? []
    return `${name} (${how === 'mutation_failed' ? 'git failed' : text(line.fields['reject_kind']) || 'refused'})`
  }
  const gitUnknown = 'not known, git could not read it'
  const inThePeriod = (known: string): string => (!g.logKnown ? 'not known, the log that marks the period could not be read' : g.gitKnown ? known : gitUnknown)
  const uncommitted = (g.uncommitted ?? []).map((path) => safe(path))
  const gone = g.lost.map((one) => `${specLabel(one.worktree)} (${one.summary})`)

  const lines = [
    `Commits [git]: ${inThePeriod(commits.length === 0 ? 'none on record' : `${commits.length} — ${several(commits.map((move) => `${move.sha.slice(0, 7)} "${safe(move.subject, SUBJECT_SHOWN)}"`))}`)}`,
    `Not through RSCT, or undone [git]: ${inThePeriod(`${outside.length} outside, ${amended.length} amended, ${reverted.length} reverted, ${g.resets.left} reset, ${g.resets.stayed} stash or discard`)}`,
    `Sent or joined [log]: ${g.logKnown ? `${of('request_push.pushed').length} push, ${of('request_merge.merged').length} merge, ${of('request_rebase.done').length} rebase or squash` : 'not known, the source could not be read'}`,
    `Phases [log]: ${g.logKnown ? `opened ${listed(phases('start'))}; closed ${listed(closed)}; abandoned ${listed(abandoned.map((line) => text(line.fields['abandoned_phase']) || 'unknown'))}` : 'not known, the source could not be read'}`,
    counted('Refused or failed', 'log', g.logKnown, stopped.map(stoppedName)),
    counted('Exceptions approved', 'log', g.logKnown, exceptions.map((line) => exceptionOf(line)!)),
    `Not committed [git]: ${g.uncommitted === null ? gitUnknown : uncommitted.length === 0 ? 'nothing' : `${uncommitted.length} — ${several(uncommitted)}`}`,
    ...(gone.length > 0 ? [`Folders no longer found [log]: ${several(gone)}`] : []),
  ]

  const details = [
    ...g.moves.filter((move) => !ROUTINE_HEAD_MOVES.test(move.action) || outside.includes(move)).map((move) => ({ at: move.at, line: `${stamp(move.at)} [git] ${move.sha.slice(0, 12)} ${safe(move.action)}${outside.includes(move) ? ' (not through RSCT)' : ''}` })),
    ...g.logged.map((line) => ({ at: line.at, line: `${stamp(line.at)} [log] ${describeLine(line, stoppedName)}` })),
  ]
    .sort((a, b) => a.at - b.at)
    .map((entry) => entry.line)

  const agentReasons = g.logged.flatMap((line) => {
    const reason = exceptionOf(line) !== null ? text(line.fields['override_reason']) || text(line.fields['reason']) : line.event === 'phase_abandon.complete' ? text(line.fields['reason']) : ''
    return reason === '' ? [] : [`${stamp(line.at)} ${exceptionOf(line) ?? `abandoned ${text(line.fields['abandoned_phase'])}`}: "${safe(reason)}"`]
  })

  const gaps = [
    ...(g.start !== null && g.cutoff > g.start ? [`log cut: refusals, phases, pushes, merges and rebases before ${stamp(g.cutoff)} are not known`] : []),
    ...(g.recordedUntil !== null && g.recordedUntil > g.now.getTime() ? [`the last record has a later date (${stamp(g.recordedUntil)}), so the work since it is not known`] : []),
    ...(g.unstamped > 0 ? [`${g.unstamped} log line(s) do not say which folder they came from`] : []),
  ]

  return {
    since: g.start === null ? null : new Date(g.start).toISOString(),
    basis: g.recordedUntil !== null ? 'last_record' : g.start === null ? 'none' : 'first_line',
    until: g.now.toISOString(),
    lines,
    details,
    agentReasons,
    troubles: stopped.length + abandoned.length + reverted.length + g.resets.left,
    gaps,
    lost: g.lost,
    unlisted: [...uncommitted.map((path) => `not committed: ${path}`), ...gone.map((one) => `folder no longer found: ${one}`)],
    activity: [...g.logged, ...outside].filter((one) => g.now.getTime() - one.at <= AUDIT_RETENTION_DAYS * DAY_MS).length + g.lost.length,
  }
}

function describeLine(line: LogLine, stoppedName: (line: LogLine) => string): string {
  if (STOPPED_EVENT.test(line.event)) return stoppedName(line)
  const exception = exceptionOf(line)
  if (exception !== null) return `exception: ${exception}`
  if (line.event === 'phase_abandon.complete') return `abandoned ${text(line.fields['abandoned_phase'])}`
  const sha = text(line.fields['sha_after'])
  const branch = text(line.fields['branch']) || text(line.fields['target_branch']) || text(line.fields['current_branch'])
  return `${line.event}${branch === '' ? '' : ` on ${specLabel(branch)}`}${sha === '' ? '' : ` ${sha}`}`
}

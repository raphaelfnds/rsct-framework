import { readFileSync } from 'node:fs'
import { basename } from 'node:path'

import { blobAt } from './contract-facts.js'
import { DIALOG_PATH_LIMIT, dialogList, specLabel } from './dialog-text.js'
import { agentReasonLine } from './gate-exceptions.js'
import type { GitExecutor } from './git.js'
import { planDocOfBranch } from './plan.js'
import { describeLineProblem } from './roadmap-anchor.js'
import { parseRoadmap, readPlanRoadmapLine, reasonHolds, ROADMAP_FILE, type RoadmapItem, type RoadmapLine } from './roadmap.js'

export type RoadmapCheckRejectKind = 'roadmap_line_invalid' | 'roadmap_not_updated'

export interface RoadmapRefusal {
  kind: RoadmapCheckRejectKind
  what: string
  reason: string
}

export interface RoadmapCheck {
  refusal: RoadmapRefusal | null
  facts: string[]
  note: string[]
  degraded: string | null
}

export interface RoadmapCheckArgs {
  projectRoot: string
  branch: string
  tip: string
  since: string | null
  executor: GitExecutor
}

const TITLE_SHOWN = 80
const MOVES_SHOWN = 5
const COMMIT_ID = /^[0-9a-f]{40,64}$/
const RANK = { planned: 0, 'in progress': 1, done: 2, dropped: 3 } as const

type Items = { state: 'read'; items: RoadmapItem[] } | { state: 'missing' } | { state: 'failed' }

function itemsAt(args: RoadmapCheckArgs, commit: string): Items {
  const blob = blobAt(args.executor, args.projectRoot, commit, ROADMAP_FILE)
  return blob.state === 'present' ? { state: 'read', items: parseRoadmap(blob.text).items } : { state: blob.state }
}

function itemsBefore(args: RoadmapCheckArgs): Items {
  if (args.since === null) return { state: 'failed' }
  const found = args.executor(args.projectRoot, ['merge-base', args.since, args.tip])
  const base = found.ok ? (found.stdout.trim().split('\n')[0] ?? '') : ''
  return COMMIT_ID.test(base) ? itemsAt(args, base) : { state: 'failed' }
}

const listOf = (read: Items): RoadmapItem[] => (read.state === 'read' ? read.items : [])
const shown = (item: RoadmapItem): string => `${item.id} "${specLabel(item.title, TITLE_SHOWN)}"`

function checkLine(line: Exclude<RoadmapLine, { relation: 'outside' }>, tip: Items, before: Items, at: string): { refusal: RoadmapRefusal | null; facts: string[] } {
  const refuse = (what: string, how: string): { refusal: RoadmapRefusal; facts: string[] } => ({
    refusal: { kind: 'roadmap_not_updated', what, reason: `${what}. ${how}` },
    facts: [],
  })
  const says = `the plan ${line.relation} ${line.item}`
  if (tip.state === 'missing') return refuse(`${says} and ${ROADMAP_FILE} is not in ${at}`, 'Commit it, then ask again.')
  const matches = listOf(tip).filter((item) => item.id === line.item)
  const item = matches[0]
  if (item === undefined || matches.length > 1) {
    return refuse(
      `${says} and ${ROADMAP_FILE} at ${at} has ${matches.length === 0 ? 'no such item' : `that id ${matches.length} times`}`,
      'Correct the roadmap or the plan line, then ask again.',
    )
  }
  const status = item.status ?? 'without a readable status'
  if (line.relation === 'completes' && item.status !== 'done') {
    return refuse(
      `${says}, still ${status} at ${at}`,
      `Set its **Status** to done in ${ROADMAP_FILE} and commit it. If this is not the last integration of the plan, its line is \`${line.item} — advances\`.`,
    )
  }
  const doneBefore = before.state === 'failed' || listOf(before).some((old) => old.id === line.item && old.status === 'done')
  if (line.relation === 'advances' && item.status !== 'in progress' && !(item.status === 'done' && doneBefore)) {
    return refuse(
      `${says}, which is ${status} at ${at}`,
      `A plan that advances an item leaves it in progress in ${ROADMAP_FILE}; one that finishes it says \`${line.item} — completes\`.`,
    )
  }
  return { refusal: null, facts: [`Roadmap: ${line.relation} ${shown(item)}, ${status} at this commit.`] }
}

function checkMoves(tip: Items, before: Items): { refusal: RoadmapRefusal | null; facts: string[] } {
  if (tip.state === 'missing') {
    return { refusal: null, facts: before.state === 'read' ? [`⚠ Roadmap: this change removes ${ROADMAP_FILE}.`] : [] }
  }
  const now = new Map(listOf(tip).map((item) => [item.id, item]))
  const old = new Map(listOf(before).map((item) => [item.id, item]))
  for (const item of now.values()) {
    if (item.status !== 'dropped' || old.get(item.id)?.status === 'dropped' || reasonHolds(item.status_note)) continue
    const what = `${item.id} is dropped in ${ROADMAP_FILE} with no reason`
    return { refusal: { kind: 'roadmap_not_updated', what, reason: `${what}. Write it on the same line: **Status**: dropped — <reason, at least ten characters>.` }, facts: [] }
  }
  const back: string[] = []
  for (const was of old.values()) {
    const is = now.get(was.id)
    if (is === undefined) back.push(`${shown(was)}: removed`)
    else if (was.status !== null && (is.status === null || RANK[is.status] < RANK[was.status])) {
      back.push(`${shown(is)}: ${was.status} → ${is.status ?? 'no readable status'}`)
    }
  }
  return { refusal: null, facts: back.length === 0 ? [] : ['⚠ Roadmap items that go BACK with this change:', dialogList(back, MOVES_SHOWN)] }
}

function readPlanLine(args: RoadmapCheckArgs): { file: string; text: string | null } | null {
  const path = planDocOfBranch(args.projectRoot, args.branch)
  if (path === null) return null
  try {
    return { file: basename(path), text: readFileSync(path, 'utf8') }
  } catch {
    return { file: basename(path), text: null }
  }
}

export function checkRoadmap(args: RoadmapCheckArgs): RoadmapCheck {
  const at = args.tip.slice(0, 12)
  const plan = readPlanLine(args)
  const read = plan === null || plan.text === null ? null : readPlanRoadmapLine(plan.text)
  const facts: string[] = []
  const note: string[] = []
  const unread: string[] = []

  if (plan === null) facts.push(`Roadmap line not checked: no plan file here has Branch = '${specLabel(args.branch, DIALOG_PATH_LIMIT)}'.`)
  else if (read === null) unread.push(`${specLabel(plan.file)} could not be read`)
  else if (!read.ok) {
    const what = describeLineProblem(specLabel(plan.file), read.problem)
    return { refusal: { kind: 'roadmap_line_invalid', what, reason: what }, facts, note, degraded: null }
  } else if (read.line.relation === 'outside') {
    facts.push('⚠ Roadmap: this plan is OUTSIDE the roadmap.')
    note.push(...agentReasonLine('staying outside the roadmap', { reason: read.line.reason }))
  }

  const tip = itemsAt(args, args.tip)
  if (tip.state === 'failed') unread.push(`git could not read ${ROADMAP_FILE} at ${at}`)
  const before = itemsBefore(args)
  if (before.state === 'failed') unread.push(`git could not read ${ROADMAP_FILE} from before this change`)

  if (tip.state !== 'failed') {
    if (read?.ok && read.line.relation !== 'outside') {
      const line = checkLine(read.line, tip, before, at)
      if (line.refusal) return { refusal: line.refusal, facts, note, degraded: null }
      facts.push(...line.facts)
    }
    if (before.state !== 'failed') {
      const moves = checkMoves(tip, before)
      if (moves.refusal) return { refusal: moves.refusal, facts, note, degraded: null }
      facts.push(...moves.facts)
    }
  }
  const degraded = unread.length === 0 ? null : unread.join('; ')
  if (degraded !== null) facts.push(`⚠ Roadmap only partly checked: ${degraded}.`)
  return { refusal: null, facts, note, degraded }
}

export function roadmapPushNotice(args: Omit<RoadmapCheckArgs, 'since'>): { facts: string[]; note: string[] } {
  const full: RoadmapCheckArgs = { ...args, since: null }
  const plan = readPlanLine(full)
  if (plan === null || plan.text === null) return { facts: [], note: [] }
  const read = readPlanRoadmapLine(plan.text)
  if (!read.ok) return { facts: [`⚠ Roadmap: ${describeLineProblem(specLabel(plan.file), read.problem)}`], note: [] }
  if (read.line.relation === 'outside') {
    return {
      facts: ['⚠ Roadmap: this plan is OUTSIDE the roadmap.'],
      note: agentReasonLine('staying outside the roadmap', { reason: read.line.reason }),
    }
  }
  const tip = itemsAt(full, args.tip)
  if (tip.state === 'failed') return { facts: [`⚠ Roadmap not checked: git could not read ${ROADMAP_FILE} at this commit.`], note: [] }
  const line = checkLine(read.line, tip, { state: 'failed' }, args.tip.slice(0, 12))
  return { facts: line.refusal === null ? line.facts : [`⚠ Roadmap: ${line.refusal.what}. RSCT does not see a merge done on GitHub: settle it before the pull request is merged.`], note: [] }
}

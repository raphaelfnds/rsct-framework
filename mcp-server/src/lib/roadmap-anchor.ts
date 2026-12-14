import { readFileSync } from 'node:fs'
import { basename } from 'node:path'

import { agentReasonLine } from './gate-exceptions.js'
import { MIN_REASON_LENGTH } from './dev-approval.js'
import { specLabel } from './dialog-text.js'
import { findPlanBySlug, isSafePlanSlug } from './plan.js'
import {
  readPlanRoadmapLine,
  readRoadmap,
  renameAdvice,
  ROADMAP_FILE,
  ROADMAP_STATUSES,
  type RoadmapItem,
  type RoadmapLine,
  type RoadmapLineProblem,
  type RoadmapSnapshot,
} from './roadmap.js'

export type RoadmapAnchorRejectKind =
  | 'plan_not_found'
  | 'roadmap_line_invalid'
  | 'roadmap_item_unknown'
  | 'roadmap_item_closed'
  | 'roadmap_unreadable'

export interface RoadmapAnchor {
  plan_slug: string
  plan_file: string
  line: RoadmapLine
  item: RoadmapItem | null
}

export type RoadmapAnchorResult =
  | { ok: true; anchor: RoadmapAnchor }
  | { ok: false; kind: RoadmapAnchorRejectKind; reason: string }

const TITLE_SHOWN = 80
const IDS_LISTED = 10

const OUTSIDE_FORM = '`outside the roadmap: <reason>`'
export const LINE_FORMS = `\`RM-NNN — advances\`, \`RM-NNN — completes\`, or ${OUTSIDE_FORM} with a reason of at least ${MIN_REASON_LENGTH} characters`
const WAYS_OUT =
  `Ways out, with the developer: add the item to ${ROADMAP_FILE} and name it, or write ${OUTSIDE_FORM} in the plan. ` +
  'To give this phase up, call rsct_phase_abandon.'

const PROBLEM: Record<RoadmapLineProblem, string> = {
  section_missing: 'has no "## Roadmap item" section',
  line_missing: 'has an empty "## Roadmap item" section',
  several_lines: 'names more than one thing under "## Roadmap item" — keep the main one',
  malformed: 'has a line under "## Roadmap item" that could not be read (an item id is RM- and one to twelve digits)',
  reason_too_short: `says it is outside the roadmap without a reason of at least ${MIN_REASON_LENGTH} characters`,
}

export function describeLineProblem(planFile: string, problem: RoadmapLineProblem): string {
  return `${planFile} ${PROBLEM[problem]}. Under that heading write one line: ${LINE_FORMS}.`
}

export function lineText(line: RoadmapLine): string {
  return line.relation === 'outside' ? `outside the roadmap: ${line.reason}` : `${line.item} — ${line.relation}`
}

function unknownItemReason(id: string, roadmap: RoadmapSnapshot): string {
  if (roadmap.state === 'absent') return `the plan names ${id} and ${ROADMAP_FILE} does not exist — /rsct-setup creates it. ${WAYS_OUT}`
  if (roadmap.state === 'wrong_case') return `the plan names ${id} and ${ROADMAP_FILE} is not there: ${renameAdvice(roadmap.found_as, ROADMAP_FILE)}. ${WAYS_OUT}`
  if (roadmap.state === 'ids_unparsed') {
    return `the plan names ${id} and no item of ${ROADMAP_FILE} could be read — an item heading is '### RM-NNN' (one to twelve digits), a separator (one of — – - :) and a title. ${WAYS_OUT}`
  }
  const open = roadmap.items.filter((item) => item.status === 'planned' || item.status === 'in progress').map((item) => item.id)
  const listed = open.slice(0, IDS_LISTED).join(', ')
  const rest = open.length > IDS_LISTED ? `, and ${open.length - IDS_LISTED} more` : ''
  return `${id} is not an item of ${ROADMAP_FILE} (${open.length === 0 ? 'no open item there' : `open items: ${listed}${rest}`}). ${WAYS_OUT}`
}

export function planSlugOf(specRef: string): string {
  const file = specRef.split(/[\\/]/).at(-1) ?? specRef
  return /^plan_(.+)\.md$/.exec(file)?.[1] ?? specRef
}

export function anchorPlan(projectRoot: string, planSlug: string): RoadmapAnchorResult {
  const label = specLabel(planSlug)
  if (!isSafePlanSlug(planSlug)) {
    return {
      ok: false,
      kind: 'plan_not_found',
      reason:
        `'${label}' cannot name a plan file — write the plan to plan_<slug>.md at the project root, with a slug of letters, digits, '.', '_' and '-', ` +
        'and pass it as plan_slug. To give this phase up, call rsct_phase_abandon.',
    }
  }
  const plan = findPlanBySlug(projectRoot, planSlug)
  let text: string | null = null
  try {
    text = plan === null ? null : readFileSync(plan.plan_path, 'utf8')
  } catch {
    text = null
  }
  if (plan === null || text === null) {
    return {
      ok: false,
      kind: 'plan_not_found',
      reason:
        `plan_${label}.md ${plan === null ? 'is not at the project root' : 'could not be read'}. After the developer's OK in the chat, write the approved plan there ` +
        '(template: ~/.rsct/doc-templates/plan_slug.md.template) and call this again; when the plan has another slug, pass plan_slug. ' +
        'To give this phase up, call rsct_phase_abandon.',
    }
  }
  const planFile = basename(plan.plan_path)
  const read = readPlanRoadmapLine(text)
  if (!read.ok) {
    const phaseSpec = planFile.startsWith('spec_') ? ' If this is the spec of one phase, pass plan_slug with the slug of the master plan.' : ''
    return { ok: false, kind: 'roadmap_line_invalid', reason: `${describeLineProblem(planFile, read.problem)}${phaseSpec} ${WAYS_OUT}` }
  }
  const line = read.line
  if (line.relation === 'outside') return { ok: true, anchor: { plan_slug: planSlug, plan_file: planFile, line, item: null } }

  const roadmap = readRoadmap(projectRoot)
  if (roadmap.state === 'unreadable') {
    return { ok: false, kind: 'roadmap_unreadable', reason: `the plan names ${line.item} and ${ROADMAP_FILE} could not be read, so the item cannot be checked. ${WAYS_OUT}` }
  }
  const matches = roadmap.items.filter((item) => item.id === line.item)
  const item = matches[0]
  if (item === undefined) return { ok: false, kind: 'roadmap_item_unknown', reason: unknownItemReason(line.item, roadmap) }
  if (matches.length > 1) {
    return { ok: false, kind: 'roadmap_item_unknown', reason: `${line.item} appears ${matches.length} times in ${ROADMAP_FILE}, so it does not say which item this is — give each item its own number. ${WAYS_OUT}` }
  }
  if (item.status === null) {
    return { ok: false, kind: 'roadmap_item_unknown', reason: `${line.item} has no readable **Status** in ${ROADMAP_FILE} — it is one of ${ROADMAP_STATUSES.join(', ')}. ${WAYS_OUT}` }
  }
  if (item.status === 'done' || item.status === 'dropped') {
    return {
      ok: false,
      kind: 'roadmap_item_closed',
      reason:
        `${line.item} is ${item.status} in ${ROADMAP_FILE}, and a plan names an open item. If this same plan is what closed it, set it back to \`in progress\`: ` +
        `it becomes done in the last commit before the integration. ${WAYS_OUT}`,
    }
  }
  return { ok: true, anchor: { plan_slug: planSlug, plan_file: planFile, line, item } }
}

export function anchorDialog(anchor: RoadmapAnchor): { facts: string; detail: string | null } {
  const plan = `Plan: ${specLabel(anchor.plan_file)}`
  if (anchor.line.relation === 'outside') {
    return {
      facts: `${plan}\n⚠ Roadmap: this plan is OUTSIDE the roadmap.`,
      detail: agentReasonLine('staying outside the roadmap', { reason: anchor.line.reason }).join('\n'),
    }
  }
  const title = anchor.item === null ? '' : ` "${specLabel(anchor.item.title, TITLE_SHOWN)}" (now ${anchor.item.status})`
  return { facts: `${plan}\nRoadmap: ${anchor.line.relation} ${anchor.line.item}${title}.`, detail: null }
}

export function anchorAudit(anchor: RoadmapAnchor): Record<string, unknown> {
  return { plan_slug: anchor.plan_slug, roadmap: anchor.line }
}

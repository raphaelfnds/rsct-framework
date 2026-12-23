import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

import { MIN_REASON_LENGTH } from './dev-approval.js'
import { isUntouchedTemplate } from './generated-marker.js'
import { ENTRY_HEADING_SEPARATOR, makeExcerpt } from './markdown.js'
import { PLACEHOLDER } from './plan.js'

export const ROADMAP_FILE = 'documentation/roadmap.md'
export const REQUIREMENTS_FILE = 'documentation/requirements.md'

export const ROADMAP_STATUSES = ['planned', 'in progress', 'done', 'dropped'] as const
export type RoadmapStatus = (typeof ROADMAP_STATUSES)[number]

export const ROADMAP_HORIZONS = ['now', 'next', 'later'] as const
export type RoadmapHorizon = (typeof ROADMAP_HORIZONS)[number]

export interface RoadmapItem {
  id: string
  title: string
  status: RoadmapStatus | null
  status_note: string
  horizon: RoadmapHorizon | null
}

export interface ParsedRoadmap {
  vision: string | null
  out_of_scope: string[]
  items: RoadmapItem[]
  ids_unparsed: boolean
}

export type DocState = 'absent' | 'wrong_case' | 'unreadable' | 'skeleton' | 'present'
export type RoadmapState = Exclude<DocState, 'present'> | 'no_items' | 'ids_unparsed' | 'ok'

export interface RoadmapSnapshot extends ParsedRoadmap {
  state: RoadmapState
  found_as: string | null
}

export type RoadmapLine =
  | { relation: 'advances' | 'completes'; item: string }
  | { relation: 'outside'; reason: string }

export type RoadmapLineProblem =
  | 'section_missing'
  | 'line_missing'
  | 'several_lines'
  | 'malformed'
  | 'reason_too_short'

export type RoadmapLineRead = { ok: true; line: RoadmapLine } | { ok: false; problem: RoadmapLineProblem }

const FENCE = /^\s*(```|~~~)/
const RULE = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/
const BULLET = /^\s*[-*+]\s+/
const TODO = /^<TODO\b[^>]*>$/i
const ITEM_HEADING = new RegExp(String.raw`^#{2,3}\s+(RM-\d{1,12})` + ENTRY_HEADING_SEPARATOR + String.raw`(.+?)\s*$`)
const ITEM_ID = /\bRM-\d+\b/
const FIELD = /^\s*(?:[-*+]\s+)?\*\*(Status|Horizon)(?:\*\*\s*:|:\*\*)\s*(.*?)\s*$/i
const STATUS = /^(planned|in[ -]progress|done|dropped)(?:\s*[—–:-]\s*(.*)|\s*\((.*)\)\s*)?$/i
const STARTS_A_LINE = /^(?:[-*+]\s+|RM-\d|outside the roadmap\b)/i
const ITEM_LINE = /^(RM-\d{1,12})\s*[—–:-]\s*([A-Za-z]+)\.?$/
const OUTSIDE_LINE = /^outside the roadmap\b\s*(?:[—–:-]\s*)?(.*)$/i
const VISION_CHARS = 600

function visibleLines(text: string): string[] {
  const out: string[] = []
  let inFence = false
  let inComment = false
  for (const raw of text.split(/\r\n?|\n/)) {
    let line = raw
    if (!inFence) {
      let kept = ''
      while (line.length > 0) {
        if (inComment) {
          const end = line.indexOf('-->')
          if (end < 0) break
          inComment = false
          line = line.slice(end + 3)
          continue
        }
        const start = line.indexOf('<!--')
        if (start < 0) {
          kept += line
          break
        }
        kept += line.slice(0, start)
        inComment = true
        line = line.slice(start + 4)
      }
      line = kept
    }
    if (FENCE.test(line)) {
      inFence = !inFence
      continue
    }
    if (!inFence) out.push(line)
  }
  return out
}

function sectionLines(lines: readonly string[], heading: RegExp, end: RegExp): string[] | null {
  const at = lines.findIndex((line) => heading.test(line))
  if (at < 0) return null
  const rest = lines.slice(at + 1)
  const stop = rest.findIndex((line) => end.test(line))
  return stop < 0 ? rest : rest.slice(0, stop)
}

function paragraphs(lines: readonly string[], startsNew: RegExp): string[] {
  const out: string[] = []
  let open = false
  for (const raw of lines) {
    const line = raw.trim()
    if (line === '' || RULE.test(line)) {
      open = false
      continue
    }
    if (open && !startsNew.test(line)) out[out.length - 1] += ` ${line}`
    else out.push(line)
    open = true
  }
  return out.map((entry) => entry.replace(BULLET, '').trim()).filter((entry) => entry !== '' && !TODO.test(entry))
}

function parseStatus(value: string): { status: RoadmapStatus | null; note: string } {
  const match = STATUS.exec(value.replace(/`/g, '').trim())
  if (!match?.[1]) return { status: null, note: '' }
  return {
    status: match[1].toLowerCase().replace('-', ' ') as RoadmapStatus,
    note: (match[2] ?? match[3] ?? '').trim(),
  }
}

function parseHorizon(value: string): RoadmapHorizon | null {
  const word = value.replace(/`/g, '').trim().toLowerCase()
  return ROADMAP_HORIZONS.find((horizon) => horizon === word) ?? null
}

export function reasonHolds(reason: string): boolean {
  const text = reason.replace(/`/g, '').trim()
  return text.length >= MIN_REASON_LENGTH && !PLACEHOLDER.test(text)
}

export function parseRoadmap(text: string): ParsedRoadmap {
  const lines = visibleLines(text)
  const vision = paragraphs(sectionLines(lines, /^##\s+Vision\b/i, /^#{1,2}\s/) ?? [], BULLET)
  const outOfScope = paragraphs(sectionLines(lines, /^##\s+Out of scope\b/i, /^#{1,2}\s/) ?? [], BULLET)
  const items: RoadmapItem[] = []
  let current: RoadmapItem | null = null
  for (const line of lines) {
    const heading = ITEM_HEADING.exec(line)
    if (heading?.[1] && heading[2]) {
      current = { id: heading[1], title: heading[2], status: null, status_note: '', horizon: null }
      items.push(current)
      continue
    }
    if (/^#{1,3}\s/.test(line) || RULE.test(line)) {
      current = null
      continue
    }
    const field = current === null ? null : FIELD.exec(line)
    if (current === null || !field?.[1]) continue
    if (field[1].toLowerCase() === 'horizon') {
      current.horizon ??= parseHorizon(field[2] ?? '')
    } else if (current.status === null) {
      const read = parseStatus(field[2] ?? '')
      current.status = read.status
      current.status_note = read.note
    }
  }
  return {
    vision: vision.length > 0 ? makeExcerpt(vision.join(' '), { maxChars: VISION_CHARS }) : null,
    out_of_scope: outOfScope,
    items,
    ids_unparsed: items.length === 0 && lines.some((line) => ITEM_ID.test(line)),
  }
}

function locate(projectRoot: string, file: string): { state: 'exact' | 'wrong_case' | 'absent'; found_as: string | null } {
  const slash = file.lastIndexOf('/')
  const folder = file.slice(0, slash)
  const name = file.slice(slash + 1)
  let entries: string[]
  try {
    entries = readdirSync(join(projectRoot, folder))
  } catch {
    return { state: 'absent', found_as: null }
  }
  if (entries.includes(name)) return { state: 'exact', found_as: file }
  const twin = entries.find((entry) => entry.toLowerCase() === name)
  return twin === undefined ? { state: 'absent', found_as: null } : { state: 'wrong_case', found_as: `${folder}/${twin}` }
}

function readText(path: string): string | null {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

function readDoc(projectRoot: string, file: string): { state: DocState; found_as: string | null; text: string } {
  const at = locate(projectRoot, file)
  if (at.state !== 'exact') return { state: at.state, found_as: at.found_as, text: '' }
  const path = join(projectRoot, file)
  const text = readText(path)
  if (text === null) return { state: 'unreadable', found_as: file, text: '' }
  return { state: isUntouchedTemplate(path) ? 'skeleton' : 'present', found_as: file, text }
}

export function readRoadmap(projectRoot: string): RoadmapSnapshot {
  const doc = readDoc(projectRoot, ROADMAP_FILE)
  const parsed = parseRoadmap(doc.state === 'present' ? doc.text : '')
  if (doc.state !== 'present') return { ...parsed, state: doc.state, found_as: doc.found_as }
  const state = parsed.ids_unparsed ? 'ids_unparsed' : parsed.items.length === 0 ? 'no_items' : 'ok'
  return { ...parsed, state, found_as: doc.found_as }
}

export function readPlanRoadmapLine(planText: string): RoadmapLineRead {
  const section = sectionLines(visibleLines(planText), /^#{2,3}\s+Roadmap item\b/i, /^#{1,6}\s/)
  if (section === null) return { ok: false, problem: 'section_missing' }
  const found = paragraphs(section.filter((line) => !/^\s*>/.test(line)), STARTS_A_LINE)
  if (found.length === 0) return { ok: false, problem: 'line_missing' }
  if (found.length > 1) return { ok: false, problem: 'several_lines' }
  const outside = OUTSIDE_LINE.exec(found[0]!.replace(/^[`*]+|[`*]+$/g, '').trim())
  if (outside) {
    const reason = (outside[1] ?? '').trim()
    return reasonHolds(reason) ? { ok: true, line: { relation: 'outside', reason } } : { ok: false, problem: 'reason_too_short' }
  }
  const item = ITEM_LINE.exec(found[0]!.replace(/[`*]/g, '').trim())
  const word = item?.[2]?.toLowerCase()
  if (item?.[1] && (word === 'advances' || word === 'completes')) return { ok: true, line: { relation: word, item: item[1] } }
  return { ok: false, problem: 'malformed' }
}

export const PLAN_SECTIONS = ['Original request', 'Acceptance criteria', 'Roadmap item'] as const
export type PlanSectionName = (typeof PLAN_SECTIONS)[number]

export function readPlanSection(planText: string, name: PlanSectionName): string | null {
  const wanted = new RegExp(`^#{2,3}\\s+${name}\\b`, 'i')
  const kept: string[] = []
  let inFence = false
  let open = false
  for (const line of planText.split(/\r\n?|\n/)) {
    const toggles = FENCE.test(line)
    if (!inFence && !toggles && /^#{1,6}\s/.test(line)) {
      if (open) break
      if (wanted.test(line)) {
        open = true
        continue
      }
    }
    if (toggles) inFence = !inFence
    if (open) kept.push(line)
  }
  return open ? kept.join('\n').trim() : null
}

export function renameAdvice(foundAs: string | null, file: string): string {
  return `${foundAs ?? file} differs from ${file} only in letter case — rename it: git mv '${foundAs ?? file}' '${file}'`
}

function docHint(file: string, state: DocState, foundAs: string | null): string | null {
  if (state === 'absent') return `${file} is missing — run /rsct-setup in this project to create it, then fill it with the developer.`
  if (state === 'wrong_case') return `${renameAdvice(foundAs, file)}.`
  if (state === 'unreadable') return `${file} exists but could not be read — check its permissions.`
  if (state === 'skeleton') return `${file} is still the empty template — offer to fill it with the developer.`
  return null
}

export function projectDocHints(projectRoot: string): string[] {
  return [ROADMAP_FILE, REQUIREMENTS_FILE]
    .map((file) => {
      const doc = readDoc(projectRoot, file)
      return docHint(file, doc.state, doc.found_as)
    })
    .filter((hint): hint is string => hint !== null)
}

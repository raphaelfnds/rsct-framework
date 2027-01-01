import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { DIALOG_UNCUT, specLabel } from './dialog-text.js'
import { safeGitRead } from './git.js'
import { writeListReport } from './gate-exceptions.js'
import type { RsctConfig } from './project-root.js'
import { anchorFor, sameDirectory } from './repo-anchor.js'
import { compileExtraPatterns, looksSecret } from './secrets.js'
import { readSessionFacts, type SessionFacts } from './session-facts.js'

export const SESSION_WINDOW_WIDTH = 100
export const SESSION_MEMORY_DIR = '.rsct/memory'
export const SESSION_HISTORY_NOTICE = 'This is history, not a rule: check it against the repository before you rely on it.'
const FACT_LINES = 8
const BRANCH_IN_NAME = 40
const NAME_TRIES = 20

export interface AgentSections {
  developer_said: string[]
  tried_and_failed: string[]
  still_to_do: string[]
}

type SectionKey = keyof AgentSections

const SECTIONS: ReadonlyArray<{ key: SectionKey; title: string; empty: string; lines: number }> = [
  { key: 'developer_said', title: 'You said (quoted by the agent, checked only by you):', empty: '- nothing quoted', lines: 3 },
  { key: 'tried_and_failed', title: 'Tried and failed (told by the agent, checked only by you):', empty: '- the agent declared that nothing failed', lines: 5 },
  { key: 'still_to_do', title: 'Still to do (told by the agent, checked only by you):', empty: '- nothing declared', lines: 3 },
]

function cut(line: string): string {
  return specLabel(line, SESSION_WINDOW_WIDTH)
}

function pathLine(label: string, path: string): string {
  const room = SESSION_WINDOW_WIDTH - label.length
  const points = Array.from(specLabel(path.replace(/\\/g, '/'), DIALOG_UNCUT))
  return `${label}${points.length > room ? `…${points.slice(1 - room).join('')}` : points.join('')}`
}

export function wrapItem(item: string): string[] {
  const lines: string[] = []
  let line = '- '
  let filled = false
  for (const word of specLabel(item, DIALOG_UNCUT).split(' ').filter((part) => part !== '')) {
    let rest = Array.from(word)
    while (rest.length > 0) {
      const room = SESSION_WINDOW_WIDTH - Array.from(line).length - (filled ? 1 : 0)
      if (rest.length > room && filled) {
        lines.push(line)
        line = '  '
        filled = false
        continue
      }
      line += `${filled ? ' ' : ''}${rest.slice(0, room).join('')}`
      rest = rest.slice(room)
      filled = true
    }
  }
  return filled ? [...lines, line] : lines
}

export interface SessionText {
  agent: string[]
  oversized: string | null
}

export function renderAgentSections(sections: AgentSections): SessionText {
  const agent: string[] = []
  const over: string[] = []
  for (const { key, title, empty, lines } of SECTIONS) {
    const body = sections[key].flatMap(wrapItem)
    if (body.length > lines) over.push(`${key} takes ${body.length} lines of ${SESSION_WINDOW_WIDTH} characters and ${lines} fit`)
    agent.push(title, ...(body.length === 0 ? [empty] : body))
  }
  return { agent, oversized: over.length === 0 ? null : over.join('; ') }
}

export function secretSections(sections: AgentSections, config: RsctConfig | null): string[] {
  const extra = compileExtraPatterns(config?.secrets_extra_patterns ?? []).compiled
  return SECTIONS.filter(({ key }) => sections[key].some((item) => looksSecret(item, extra))).map(({ key }) => key)
}

function minute(iso: string): string {
  return `${iso.slice(0, 16).replace('T', ' ')} UTC`
}

function periodTitle(facts: SessionFacts): string {
  if (facts.since === null) return 'Facts by RSCT (no line in the log yet)'
  return `Facts by RSCT since ${minute(facts.since)}`
}

export function contradiction(facts: SessionFacts, sections: AgentSections): string | null {
  return facts.troubles > 0 && sections.tried_and_failed.length === 0
    ? `⚠ The agent declared that nothing failed, but the facts show ${facts.troubles} refused, abandoned or undone.`
    : null
}

export interface SessionDialog {
  message: string
  report: string | null
}

export function sessionDialog(projectRoot: string, facts: SessionFacts, agent: readonly string[], warning: string | null): SessionDialog {
  const reasons = facts.agentReasons.length
  const report = writeListReport(projectRoot, 'session', 'facts', 'Everything behind one session record', [
    ...facts.lines,
    ...facts.details,
    ...facts.unlisted,
    ...facts.agentReasons.map((reason) => `reason given by the agent: ${reason}`),
  ])
  const anchor = anchorFor(projectRoot)
  const message = [
    'Save this session record? It stays on this machine, out of git.',
    cut(`${periodTitle(facts)}${report === null ? ' (the full list could not be written)' : ` (all: ${report})`}:`),
    ...facts.lines.slice(0, FACT_LINES).map((line) => cut(`- ${line}`)),
    ...agent,
    ...(reasons === 0 ? [] : [`Also saved: ${reasons} reason(s) the agent gave before, for an abandoned phase or an exception.`]),
    ...(warning === null ? [] : [cut(warning)]),
    ...facts.gaps.map((gap) => cut(`⚠ ${gap}`)),
    ...(sameDirectory(projectRoot, anchor.root) ? ['', pathLine('', anchor.root)] : [report === null ? '' : pathLine('The list is in: ', projectRoot), pathLine('The record goes to: ', anchor.root)]),
  ].join('\n')
  return { message, report }
}

export function recordText(facts: SessionFacts, agent: readonly string[], branch: string | null, warning: string | null): string {
  return [
    `# Session record — ${specLabel(branch ?? 'no branch')} — ${minute(facts.until)}`,
    '',
    SESSION_HISTORY_NOTICE,
    '',
    '<!-- rsct:facts -->',
    `## ${periodTitle(facts)}`,
    '',
    ...facts.lines.map((line) => `- ${line}`),
    ...facts.gaps.map((gap) => `- Not known: ${gap}`),
    ...(facts.details.length === 0 ? [] : ['', '### Events', '', ...facts.details.map((line) => `- ${line}`)]),
    '<!-- /rsct:facts -->',
    '',
    '<!-- rsct:agent -->',
    '## Told by the agent, checked only by the developer',
    '',
    ...agent,
    ...(facts.agentReasons.length === 0 ? [] : ['Reasons the agent gave at the time:', ...facts.agentReasons.map((reason) => `- ${reason}`)]),
    ...(warning === null ? [] : [warning]),
    '<!-- /rsct:agent -->',
    '',
  ].join('\n')
}

export type MemoryFolder = { ok: true; root: string } | { ok: false; kind: 'not_ignored' | 'anchor_unconfirmed'; reason: string }

export function prepareMemoryFolder(projectRoot: string): MemoryFolder {
  const anchor = anchorFor(projectRoot)
  if (anchor.status === 'not-applicable') return { ok: false, kind: 'not_ignored', reason: 'this folder is not a git repository, so RSCT cannot confirm that git ignores the record' }
  if (anchor.status === 'unavailable') return { ok: false, kind: 'anchor_unconfirmed', reason: `RSCT cannot tell where the record goes nor confirm that git ignores it, because ${anchor.detail}` }
  const folder = join(anchor.root, SESSION_MEMORY_DIR)
  try {
    mkdirSync(join(folder, 'sessions'), { recursive: true })
    try {
      writeFileSync(join(folder, '.gitignore'), '*\n', { encoding: 'utf8', flag: 'wx' })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  } catch (error) {
    return { ok: false, kind: 'not_ignored', reason: `${SESSION_MEMORY_DIR}/ could not be prepared: ${error instanceof Error ? error.message : String(error)}` }
  }
  const ignored = safeGitRead(anchor.root, ['check-ignore', '--', `${SESSION_MEMORY_DIR}/sessions/record.md`]) !== null
  if (ignored || safeGitRead(anchor.root, ['rev-parse', '--is-bare-repository']) === 'true') return { ok: true, root: anchor.root }
  return { ok: false, kind: 'not_ignored', reason: `git does not ignore ${SESSION_MEMORY_DIR}/sessions/, so the record could be committed by mistake; ${SESSION_MEMORY_DIR}/.gitignore must hold a line with *` }
}

export type SavedFile = { ok: true; path: string } | { ok: false; error: string }

function removeHalf(path: string): boolean {
  try {
    rmSync(path, { force: true })
    return true
  } catch {
    return false
  }
}

export function recordPath(root: string, rel: string): string {
  return join(root, rel).replace(/\\/g, '/')
}

export function saveRecord(root: string, branch: string | null, content: string, now: Date, write: typeof writeFileSync = writeFileSync): SavedFile {
  const when = now.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)
  const name = (branch ?? 'no-branch').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, BRANCH_IN_NAME) || 'branch'
  for (let attempt = 1; attempt <= NAME_TRIES; attempt++) {
    const rel = `${SESSION_MEMORY_DIR}/sessions/${when}-${name}${attempt === 1 ? '' : `-${attempt}`}.md`
    try {
      write(join(root, rel), content, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
      return { ok: true, path: rel }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue
      const left = removeHalf(join(root, rel)) ? '' : `; a half-written file may be left at ${rel}`
      return { ok: false, error: `${error instanceof Error ? error.message : String(error)}${left}` }
    }
  }
  return { ok: false, error: `${NAME_TRIES} records already carry this name` }
}

export interface SessionMemorySummary {
  last_record: { path: string | null; saved_at: string; branch: string | null; same_folder: boolean; commits_since: number | null } | null
  unrecorded: { since: string | null; events: number } | null
  notice: string
}

export function summarizeSessionMemory(projectRoot: string, config: RsctConfig | null, now: Date): SessionMemorySummary {
  const { facts, last } = readSessionFacts(projectRoot, config, now)
  const path = last === null || last.path === '' ? null : recordPath(anchorFor(projectRoot).root, last.path)
  const count = last?.head_sha ? safeGitRead(projectRoot, ['rev-list', '--count', `${last.head_sha}..HEAD`, '--']) : null
  return {
    last_record: last === null ? null : { path: path !== null && existsSync(path) ? path : null, saved_at: last.saved_at, branch: last.branch, same_folder: last.here, commits_since: count === null ? null : Number(count) },
    unrecorded: facts.activity === 0 ? null : { since: facts.since, events: facts.activity },
    notice: SESSION_HISTORY_NOTICE,
  }
}

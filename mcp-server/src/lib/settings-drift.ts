import { existsSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'

import { stripBom } from './io-utils.js'
import { headUnreadable, type HeadFile } from './git.js'

export interface SettingsBaseline {
  hash: string
  recorded_at: string
}

export function hashSettingsContent(text: string): string {
  return createHash('sha256').update(stripBom(text).replace(/\r/g, '')).digest('hex')
}

export const SETTINGS_REL_PATH = '.claude/settings.json'

export function readTextOrNull(path: string): string | null {
  try {
    if (!existsSync(path)) return null
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

export function hashSettingsFile(projectRoot: string): string | null {
  const text = readTextOrNull(join(projectRoot, '.claude', 'settings.json'))
  return text === null ? null : hashSettingsContent(text)
}

export function readBaselineFromLog(raw: string): SettingsBaseline | null {
  let found: SettingsBaseline | null = null
  for (const line of raw.split('\n')) {
    const clean = line.replace(/\r/g, '').trim()
    if (!clean) continue
    let entry: Record<string, unknown>
    try {
      const parsed = JSON.parse(clean) as unknown
      if (!parsed || typeof parsed !== 'object') continue
      entry = parsed as Record<string, unknown>
    } catch {
      continue
    }
    if (entry.event !== 'settings.baseline') continue
    const hash = entry.hash
    if (typeof hash !== 'string' || hash.length === 0) continue
    found = { hash, recorded_at: typeof entry.ts === 'string' ? entry.ts : '' }
  }
  return found
}

export type SettingsDriftVerdict =
  | 'silent'
  | 'unchanged'
  | 'drifted'
  | 'staged'

export interface SettingsDrift {
  verdict: SettingsDriftVerdict
  added_entries: string[]
  hint: string | null
}

const SILENT: SettingsDrift = { verdict: 'silent', added_entries: [], hint: null }

export function addedAllowEntries(
  currentText: string | null,
  headText: string | null,
): string[] {
  const allowOf = (text: string | null): string[] => {
    if (text === null) return []
    try {
      const doc = JSON.parse(stripBom(text)) as {
        permissions?: { allow?: unknown[] }
      }
      const allow = doc.permissions?.allow
      return Array.isArray(allow) ? allow.filter((x): x is string => typeof x === 'string') : []
    } catch {
      return []
    }
  }
  const before = new Set(allowOf(headText))
  return allowOf(currentText).filter((e) => !before.has(e))
}

export function evaluateSettingsDrift(args: {
  currentHash: string | null
  baseline: SettingsBaseline | null
  staged: boolean
  currentText: string | null
  head: HeadFile
}): SettingsDrift {
  if (args.baseline === null || args.currentHash === null) return SILENT
  if (args.currentHash === args.baseline.hash) return { ...SILENT, verdict: 'unchanged' }
  if (args.staged) return { ...SILENT, verdict: 'staged' }

  const head = args.head
  const added = head.state === 'failed' ? [] : addedAllowEntries(args.currentText, head.state === 'present' ? head.text : null)
  const list =
    head.state === 'failed'
      ? `  (${headUnreadable(head.said)}, so the new allow[] entries cannot be listed)`
      : added.length > 0
        ? added.map((e) => `  • ${e}`).join('\n')
        : '  (no new allow[] entries — the change is elsewhere in the file)'
  return {
    verdict: 'drifted',
    added_entries: added,
    hint:
      `.claude/settings.json has changed since this session started and is NOT staged. ` +
      `It is a VERSIONED file that the harness appends to on its own, so this is most ` +
      `likely machine-written, not yours:\n${list}\n` +
      `Three ways to resolve it, your call — RSCT will not decide: ` +
      `(1) stage it with this commit if the entries belong to the team; ` +
      `(2) move machine-specific ones to .claude/settings.local.json, which is gitignored; ` +
      `(3) discard them with git checkout -- .claude/settings.json. (report only, never blocks)`,
  }
}

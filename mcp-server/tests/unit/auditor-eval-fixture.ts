import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { EVAL_FINGERPRINT, EVAL_SET_VERSION, evalIdentity, roleCases } from '../../src/lib/auditor-eval.js'
import type { AuditorRole } from '../../src/lib/auditor-provider.js'
import { auditorDir, type AuditorConfig } from '../../src/lib/auditor-store.js'

type Outcome = (c: { id: string; kind: 'violation' | 'clean' }) => string

function evalEntry(config: AuditorConfig, key: string | null, role: AuditorRole, outcome: Outcome, set: string): { identity: string; role: AuditorRole } & Record<string, unknown> {
  const results = Object.fromEntries(roleCases(role).map((c) => [c.id, outcome(c)]))
  return { identity: evalIdentity(config, key), role, set, set_version: EVAL_SET_VERSION, model: config.model, at: '2026-12-22T10:00:00.000Z', results }
}

function writeEntries(home: string, entries: readonly unknown[]): void {
  mkdirSync(auditorDir(home), { recursive: true })
  writeFileSync(join(auditorDir(home), 'eval.json'), `${JSON.stringify({ format: 1, entries })}\n`)
}

export function writeEvalResult(home: string, config: AuditorConfig, key: string | null, role: AuditorRole, outcome: Outcome, set: string = EVAL_FINGERPRINT): void {
  writeEntries(home, [evalEntry(config, key, role, outcome, set)])
}

export function addEvalResult(home: string, config: AuditorConfig, key: string | null, role: AuditorRole, outcome: Outcome, set: string = EVAL_FINGERPRINT): void {
  const path = join(auditorDir(home), 'eval.json')
  const entry = evalEntry(config, key, role, outcome, set)
  const kept = existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as { entries: Array<{ identity: string; role: string }> }).entries.filter((e) => e.identity !== entry.identity || e.role !== role) : []
  writeEntries(home, [...kept, entry])
}

import {
  appendAuditorRecord,
  isolateAuditorRecords,
  placeReason,
  projectIdentity,
  readAuditorRecords,
  restoreAuditorRecord,
  type AuditorDeps,
  type AuditorRecord,
} from './auditor-records.js'
import { addAuditorNotice, auditorHome, readAnchoredRejections, type AnchoredRejection } from './auditor-store.js'

export interface AuditorState {
  records: AuditorRecord[]
  rejections: AnchoredRejection[]
  unreadable: string | null
}

export function noteTampered(projectRoot: string, what: string, specSlug: string | null, deps: AuditorDeps): void {
  addAuditorNotice(
    projectIdentity(projectRoot),
    { at: (deps.now ?? new Date()).toISOString(), spec_slug: specSlug ?? '', role: '', artifact_hash: '', cause: what, model: null, level: 0, kind: 'tampered' },
    deps.home ?? auditorHome(),
  )
}

export function loadAuditorState(projectRoot: string, deps: AuditorDeps = {}): AuditorState {
  let read = readAuditorRecords(projectRoot, deps)
  if (read.invalid.length > 0 || read.misplaced) {
    const isolated = isolateAuditorRecords(projectRoot, deps)
    if (!isolated.ok) return { records: [], rejections: [], unreadable: `the auditor records hold lines RSCT did not sign, and they could not be set aside (${isolated.reason})` }
    if (isolated.isolated_to !== null) noteTampered(projectRoot, 'signature', null, deps)
    read = readAuditorRecords(projectRoot, deps)
  }
  if (read.unreadable !== null) return { records: [], rejections: [], unreadable: read.unreadable }
  const project = projectIdentity(projectRoot)
  if (project === null) return { records: [], rejections: [], unreadable: placeReason(projectRoot) }
  const rejections = readAnchoredRejections(project, deps.home ?? auditorHome())
  const records = [...read.records]
  const known = new Set(records.map((r) => r.sig))
  for (const anchored of rejections) {
    if (known.has(anchored.sig)) continue
    const restored = restoreAuditorRecord(projectRoot, anchored as unknown as AuditorRecord, deps)
    if (!restored.ok) continue
    records.push(anchored as unknown as AuditorRecord)
    known.add(anchored.sig)
    const specSlug = typeof anchored.spec_slug === 'string' ? anchored.spec_slug : null
    const tampered = appendAuditorRecord(projectRoot, 'tampered', specSlug, { what: 'rejection', path: 'records.jsonl', isolated_to: null }, deps)
    if (tampered.ok) records.push(tampered.record)
    noteTampered(projectRoot, 'rejection', specSlug, deps)
  }
  return { records, rejections, unreadable: null }
}

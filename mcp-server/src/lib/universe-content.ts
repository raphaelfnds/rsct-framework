import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'

import { parseSections, type MarkdownSection } from './markdown.js'

export const KNOWN_GOVERNANCE_DOCS = [
  'document-control',
  'canonical-sources-map',
  'dns-governance-survey',
  'lgpd-system-matrix',
  'naming-standards',
] as const

export interface UniverseGovernanceIndex {
  available: boolean
  governance_dir: string | null
  docs: string[]
  has_index: boolean
  source?: GovernanceSourceName
  notion_url?: string | null
  note?: string
}

export type GovernanceSourceName = 'universe' | 'notion' | 'invalid'

export const EMPTY_GOVERNANCE_INDEX: UniverseGovernanceIndex = {
  available: false,
  governance_dir: null,
  docs: [],
  has_index: false,
}

export interface UniverseDocFile {
  slug: string
  exists: boolean
  path: string | null
  sections: MarkdownSection[]
}

function fwd(p: string): string {
  return p.split('\\').join('/')
}

export function isSafeDocSlug(slug: unknown): slug is string {
  if (typeof slug !== 'string' || slug.length === 0) return false
  if (slug.includes('/') || slug.includes('\\')) return false
  if (slug.includes('..')) return false
  if (isAbsolute(slug)) return false
  return true
}

export function readUniverseGovernanceIndex(universeRoot: string): UniverseGovernanceIndex {
  try {
    const dir = join(universeRoot, 'docs', 'governance')
    if (!statSync(dir).isDirectory()) return EMPTY_GOVERNANCE_INDEX
    const has_index = existsSync(join(universeRoot, 'docs', 'INDEX.md'))
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return { available: true, governance_dir: fwd(dir), docs: [], has_index }
    }
    const docs = entries
      .filter((e) => e.isFile() && /\.md$/i.test(e.name) && !/^README\.md$/i.test(e.name))
      .map((e) => e.name.replace(/\.md$/i, ''))
      .sort((a, b) => a.localeCompare(b))
    return { available: true, governance_dir: fwd(dir), docs, has_index }
  } catch {
    return EMPTY_GOVERNANCE_INDEX
  }
}

export function readUniverseDoc(universeRoot: string, slug: string): UniverseDocFile {
  const miss: UniverseDocFile = { slug, exists: false, path: null, sections: [] }
  if (!isSafeDocSlug(slug)) return miss
  const rel = slug === 'INDEX' ? join('docs', 'INDEX.md') : join('docs', 'governance', `${slug}.md`)
  const full = join(universeRoot, rel)
  try {
    if (!existsSync(full)) return miss
    const body = readFileSync(full, 'utf8')
    return { slug, exists: true, path: fwd(rel), sections: parseSections(body) }
  } catch {
    return miss
  }
}

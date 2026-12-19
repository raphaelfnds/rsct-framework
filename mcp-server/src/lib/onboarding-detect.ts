import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import type { RsctConfig } from './project-root.js'
import {
  discoverUniverseCandidate,
  getUniverse,
  isUniverseDir,
  normalizeOrg,
  type UniverseOptions,
} from './universe.js'
import { projectUniverseLink } from './governance-source.js'

const MAX_ENTRIES = 400
const MAX_SIBLINGS = 50
const MAX_GIT_CONFIG_BYTES = 1_000_000

const CASE_INSENSITIVE_FS = process.platform === 'win32' || process.platform === 'darwin'
function caseFold(p: string): string {
  return CASE_INSENSITIVE_FS ? p.toLowerCase() : p
}

export type Situation =
  | 'is-universe'
  | 'has-universe-linked'
  | 'has-universe-unlinked'
  | 'universe-configured-missing'
  | 'offer-register'
  | 'siblings-no-universe'
  | 'solo'

export type Route =
  | 'guard-universe-repo'
  | 'offer-link-existing'
  | 'offer-create-universe'
  | 'fix-universe-link'
  | 'none'

export interface SiblingApp {
  dir: string
  name: string | null
  org: string | null
  matched_by: 'rsct_json' | 'git_remote'
}

export interface OnboardingDetection {
  is_universe_repo: boolean
  app: { name: string | null; org: string | null }
  universe: {
    available: boolean
    this_app_registered: boolean
    local_path: string | null
    linked: boolean
    configured_missing: boolean
  }
  discovered_universe_path: string | null
  siblings: SiblingApp[]
  situation: Situation
  recommended_route: Route
  hints: string[]
}

function matchKey(raw: string | null | undefined): string | null {
  if (!raw) return null
  const n = normalizeOrg(raw.trim())
  return n ? n.toLowerCase() : null
}

export function parseGitRemoteOrg(url: string): string | null {
  const s = url.trim()
  if (s.length === 0) return null

  let path: string | null = null
  const schemeMatch = s.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/(.+)$/)
  if (schemeMatch) {
    const scheme = (schemeMatch[1] ?? '').toLowerCase()
    if (scheme === 'file') return null
    let rest = schemeMatch[2] ?? ''
    const at = rest.indexOf('@')
    const firstSlash = rest.indexOf('/')
    if (at >= 0 && (firstSlash === -1 || at < firstSlash)) rest = rest.slice(at + 1)
    const slash = rest.indexOf('/')
    if (slash === -1) return null
    path = rest.slice(slash + 1)
  } else {
    const colon = s.indexOf(':')
    if (colon === -1) return null
    const before = s.slice(0, colon)
    if (!before.includes('@') && !before.includes('.')) return null
    path = s.slice(colon + 1)
  }

  path = path.replace(/^\/+/, '')
  const segs = path.split('/').filter((seg) => seg.length > 0)
  if (segs.length < 2) return null
  const org = segs[0]
  return org && org.length > 0 ? org : null
}

function readGitRemoteOrg(dir: string): string | null {
  const cfgPath = join(dir, '.git', 'config')
  let text: string
  try {
    if (statSync(cfgPath).size > MAX_GIT_CONFIG_BYTES) return null
    text = readFileSync(cfgPath, 'utf8').replace(/\r/g, '')
  } catch {
    return null
  }
  const url = extractOriginUrl(text)
  return url ? parseGitRemoteOrg(url) : null
}

function extractOriginUrl(text: string): string | null {
  let currentRemote: string | null = null
  let originUrl: string | null = null
  let firstUrl: string | null = null
  for (const line of text.split('\n')) {
    const remoteHeader = line.match(/^\s*\[\s*remote\s+"([^"]+)"\s*\]/i)
    if (remoteHeader) {
      currentRemote = remoteHeader[1] ?? null
      continue
    }
    if (/^\s*\[/.test(line)) {
      currentRemote = null
      continue
    }
    if (currentRemote) {
      const u = line.match(/^\s*url\s*=\s*(.+?)\s*$/i)
      if (u) {
        const val = (u[1] ?? '').trim()
        if (firstUrl === null) firstUrl = val
        if (currentRemote === 'origin' && originUrl === null) originUrl = val
      }
    }
  }
  return originUrl ?? firstUrl
}

interface SiblingMatch {
  name: string | null
  org: string | null
  matched_by: 'rsct_json' | 'git_remote'
}

function readRsctAppIdentity(rsctPath: string): { name: string | null; org: string | null } | null {
  try {
    if (statSync(rsctPath).size > MAX_GIT_CONFIG_BYTES) return null
    const parsed = JSON.parse(readFileSync(rsctPath, 'utf8')) as { app?: { name?: unknown; org?: unknown } }
    const name = typeof parsed.app?.name === 'string' ? parsed.app.name : null
    const org = typeof parsed.app?.org === 'string' ? parsed.app.org : null
    return { name, org }
  } catch {
    return null
  }
}

function matchSibling(full: string, selfKey: string): SiblingMatch | null {
  const rsctPath = join(full, '.rsct.json')
  if (existsSync(rsctPath)) {
    const id = readRsctAppIdentity(rsctPath)
    if (id && id.org) {
      return matchKey(id.org) === selfKey
        ? { name: id.name, org: normalizeOrg(id.org.trim()), matched_by: 'rsct_json' }
        : null
    }
  }
  const gitOrg = readGitRemoteOrg(full)
  if (gitOrg && matchKey(gitOrg) === selfKey) {
    return { name: null, org: normalizeOrg(gitOrg.trim()), matched_by: 'git_remote' }
  }
  return null
}

function scanSiblings(root: string, selfKey: string | null): SiblingApp[] {
  if (!selfKey) return []
  const parent = dirname(root)
  if (caseFold(resolve(parent)) === caseFold(resolve(root))) return []

  let entries
  try {
    entries = readdirSync(parent, { withFileTypes: true })
  } catch {
    return []
  }

  let realParent: string
  try {
    realParent = realpathSync(parent)
  } catch {
    realParent = resolve(parent)
  }

  const out: SiblingApp[] = []
  let scanned = 0
  for (const e of entries) {
    if (scanned >= MAX_ENTRIES) break
    scanned++
    if (e.name.startsWith('.')) continue
    const full = join(parent, e.name)
    if (caseFold(resolve(full)) === caseFold(resolve(root))) continue

    let st
    try {
      st = lstatSync(full)
    } catch {
      continue
    }
    if (st.isSymbolicLink() || !st.isDirectory()) continue
    try {
      if (caseFold(dirname(realpathSync(full))) !== caseFold(realParent)) continue
    } catch {
      continue
    }
    if (isUniverseDir(full)) continue

    const m = matchSibling(full, selfKey)
    if (m) {
      out.push({ dir: e.name, ...m })
      if (out.length >= MAX_SIBLINGS) break
    }
  }
  out.sort((a, b) => a.dir.localeCompare(b.dir))
  return out
}

function buildHints(d: Omit<OnboardingDetection, 'hints'>): string[] {
  const hints: string[] = []
  switch (d.recommended_route) {
    case 'guard-universe-repo':
      hints.push(
        'This repo is a UNIVERSE (governance) repo, not an application — /rsct-setup is for apps. STOP setup; edit the universe files (.universe.json, contracts.json, docs/governance/) and commit them yourself.',
      )
      break
    case 'fix-universe-link':
      hints.push(
        `.rsct.json points at a universe (${d.universe.local_path}) that does not resolve — fix universe.local or re-run /rsct-universe. Do NOT register this app into it.`,
      )
      break
    case 'offer-link-existing': {
      const where = d.discovered_universe_path ?? d.universe.local_path
      hints.push(
        `A universe was found at ${where} but this app is not linked to it — offer to link it (/rsct-universe), then register it.`,
      )
      break
    }
    case 'offer-create-universe': {
      const confirmed = d.siblings.filter((s) => s.matched_by === 'rsct_json').map((s) => s.dir)
      hints.push(
        `Found ${confirmed.length} same-org sibling app(s) (${confirmed.join(', ')}) and no universe — offer the guided flow: /rsct-universe creates the universe and links this app in one pass, then register it. Each step is consent-gated; the dev edits contract content and commits the universe repo themselves.`,
      )
      break
    }
    case 'none':
      if (d.situation === 'offer-register') {
        hints.push(
          'This app is linked to the universe but not registered there — Phase 4.8 of /rsct-setup will offer to register it.',
        )
      } else if (d.situation === 'universe-configured-missing') {
        hints.push(
          'This project is linked to a universe that is not on this machine. Do NOT offer to create another one: to use it here, the dev clones it next to this project and runs /rsct-universe.',
        )
      }
      break
  }
  const advisory = d.siblings.filter((s) => s.matched_by === 'git_remote').map((s) => s.dir)
  if (advisory.length > 0) {
    hints.push(
      `Possible same-org repos without RSCT (advisory only — never counted toward a universe offer): ${advisory.join(', ')}.`,
    )
  }
  return hints
}

function linkedElsewhere(root: string): boolean {
  const link = projectUniverseLink(root)
  return link.remote.length > 0 || link.roots.length > 0 || link.broken
}

export function detectOnboarding(
  config: RsctConfig | null,
  projectRoot: string,
  opts: UniverseOptions = {},
): OnboardingDetection {
  const root = resolve(projectRoot)
  const appName = config?.app?.name ?? null

  const rawSelfOrg = config?.app?.org ?? readGitRemoteOrg(root)
  const selfOrg = normalizeOrg(rawSelfOrg ? rawSelfOrg.trim() : null) || null
  const selfKey = matchKey(rawSelfOrg)

  const isUniverseRepo = existsSync(join(root, '.universe.json'))

  const { block: uni } = getUniverse(config, root, opts)
  const hasLocal = !!(config?.universe?.local && config.universe.local.trim().length > 0)
  const configuredMissing = hasLocal && !uni.available
  const linked = uni.available && hasLocal

  let siblings: SiblingApp[] = []
  let discoveredUniversePath: string | null = null
  let situation: Situation
  let route: Route

  if (isUniverseRepo) {
    situation = 'is-universe'
    route = 'guard-universe-repo'
  } else if (uni.available) {
    if (!linked) {
      situation = 'has-universe-unlinked'
      route = 'offer-link-existing'
    } else if (!uni.this_app_registered) {
      situation = 'offer-register'
      route = 'none'
    } else {
      situation = 'has-universe-linked'
      route = 'none'
    }
  } else if (configuredMissing) {
    situation = 'universe-configured-missing'
    route = 'fix-universe-link'
  } else {
    siblings = scanSiblings(root, selfKey)
    discoveredUniversePath = discoverUniverseCandidate(root, rawSelfOrg, opts)
    const confirmed = siblings.filter((s) => s.matched_by === 'rsct_json')
    if (discoveredUniversePath) {
      situation = 'has-universe-unlinked'
      route = 'offer-link-existing'
    } else if (linkedElsewhere(root)) {
      situation = 'universe-configured-missing'
      route = 'none'
    } else if (confirmed.length >= 1) {
      situation = 'siblings-no-universe'
      route = 'offer-create-universe'
    } else {
      situation = 'solo'
      route = 'none'
    }
  }

  const core: Omit<OnboardingDetection, 'hints'> = {
    is_universe_repo: isUniverseRepo,
    app: { name: appName, org: selfOrg },
    universe: {
      available: uni.available,
      this_app_registered: uni.this_app_registered,
      local_path: uni.local_path,
      linked,
      configured_missing: configuredMissing,
    },
    discovered_universe_path: discoveredUniversePath,
    siblings,
    situation,
    recommended_route: route,
  }
  return { ...core, hints: buildHints(core) }
}

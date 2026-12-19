import { describe, it, expect } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { detectOnboarding, parseGitRemoteOrg } from '../../src/lib/onboarding-detect.js'
import { detectTopology } from '../../src/lib/topology.js'
import {
  detectOnboardingHandler,
  detectOnboardingInputSchema,
} from '../../src/tools/detect-onboarding.js'
import type { RsctConfig } from '../../src/lib/project-root.js'

function tmp(): string {
  return mkdtempSync(join(tmpdir(), 'rsct-onb-'))
}
function cfg(p: Partial<RsctConfig> = {}): RsctConfig {
  return { rsct_version: '1.0.0', app: { name: 'app-a', org: 'acme' }, ...p }
}
function mkApp(parent: string, name: string, org?: string): string {
  const d = join(parent, name)
  mkdirSync(d, { recursive: true })
  if (org) {
    writeFileSync(join(d, '.rsct.json'), JSON.stringify({ rsct_version: '1.0.0', app: { name, org } }))
  }
  return d
}
function mkGitRemote(dir: string, url: string): void {
  mkdirSync(join(dir, '.git'), { recursive: true })
  writeFileSync(join(dir, '.git', 'config'), `[remote "origin"]\n\turl = ${url}\n`)
}
function mkUniverse(parent: string, name: string, registered: string[]): string {
  const uni = join(parent, name)
  for (const app of registered) mkdirSync(join(uni, 'applications', app), { recursive: true })
  if (registered.length === 0) mkdirSync(uni, { recursive: true })
  writeFileSync(
    join(uni, '.universe.json'),
    JSON.stringify({ name, registered_apps: registered }),
  )
  return uni
}
function opts() {
  return { home: tmp() }
}

describe('onboarding-detect — linked to a universe that is not on this machine (#164)', () => {
  it('never offers to create a second one, with a sibling beside it or not', () => {
    for (const universe of [{ remote: 'https://github.com/acme/acme-universe' }, { notion_roots: ['0123456789abcdef0123456789abcdef'] }, { notion_roots: 'a link pasted by hand' }]) {
      for (const sibling of [true, false]) {
        const parent = tmp()
        const root = join(parent, 'acme-web')
        mkdirSync(root)
        const text = { ...cfg({ app: { name: 'acme-web', org: 'acme' } }), universe }
        writeFileSync(join(root, '.rsct.json'), JSON.stringify(text))
        if (sibling) mkApp(parent, 'acme-api', 'acme')
        const d = detectOnboarding(cfg({ app: { name: 'acme-web', org: 'acme' }, universe: 'remote' in universe ? universe : {} }), root, opts())
        expect(d.recommended_route, 'mutation: only universe.local counts as linked').toBe('none')
        expect(d.situation).toBe('universe-configured-missing')
        expect(d.hints.join(' ')).toContain('Do NOT offer to create another one')
      }
    }
  })

  it('counts the link of a .rsct.json that RSCT rejects for an empty local', () => {
    const parent = tmp()
    const root = join(parent, 'acme-web')
    mkdirSync(root)
    mkGitRemote(root, 'git@github.com:acme/acme-web.git')
    writeFileSync(join(root, '.rsct.json'), JSON.stringify({ app: { name: 'acme-web', org: 'acme' }, universe: { local: '', remote: 'https://github.com/acme/acme-universe' } }))
    mkApp(parent, 'acme-api', 'acme')
    const d = detectOnboarding(null, root, opts())
    expect(d.siblings).toHaveLength(1)
    expect(d.recommended_route, 'mutation: the link read only from a config that passed').toBe('none')
  })

  it('a copy found beside the project is still offered', () => {
    const parent = tmp()
    mkUniverse(parent, 'acme-universe', [])
    const root = mkApp(parent, 'acme-web', 'acme')
    mkGitRemote(root, 'git@github.com:acme/acme-web.git')
    writeFileSync(join(root, '.rsct.json'), JSON.stringify({ app: { name: 'acme-web', org: 'acme' }, universe: { remote: 'https://github.com/acme/acme-universe' } }))
    const d = detectOnboarding(null, root, opts())
    expect(d.discovered_universe_path, 'the copy has to be found, or the case proves nothing').not.toBeNull()
    expect(d.recommended_route, 'mutation: the link looked at before the copy').toBe('offer-link-existing')
  })
})

describe('onboarding-detect — universe≠app guard (G3)', () => {
  it('is_universe_repo short-circuits → is-universe/guard, no sibling scan', () => {
    const parent = tmp()
    const root = mkUniverse(parent, 'acme-universe', [])
    mkApp(parent, 'acme-api', 'acme')
    const d = detectOnboarding(cfg({ app: { name: 'acme-universe', org: 'acme' } }), root, opts())
    expect(d.is_universe_repo).toBe(true)
    expect(d.situation).toBe('is-universe')
    expect(d.recommended_route).toBe('guard-universe-repo')
    expect(d.siblings).toEqual([])
    expect(d.hints.some((h) => /UNIVERSE .*not an application/i.test(h))).toBe(true)
  })

  it('dual-marker repo (.universe.json + .rsct.json) still routes to guard', () => {
    const parent = tmp()
    const root = mkUniverse(parent, 'acme-universe', [])
    writeFileSync(join(root, '.rsct.json'), JSON.stringify(cfg({ app: { name: 'x', org: 'acme' } })))
    const d = detectOnboarding(cfg({ app: { name: 'x', org: 'acme' } }), root, opts())
    expect(d.is_universe_repo).toBe(true)
    expect(d.recommended_route).toBe('guard-universe-repo')
  })
})

describe('onboarding-detect — universe discovery before install (#65)', () => {
  it('T1 — the reported field state routes to link, keeping the siblings', () => {
    const parent = tmp()
    mkUniverse(parent, 'acme-universe', ['acme-01', 'acme-02'])
    for (const a of ['acme-01', 'acme-02', 'acme-03']) mkApp(parent, a, 'acme')
    const root = join(parent, 'novo')
    mkdirSync(root, { recursive: true })
    mkGitRemote(root, 'https://github.com/acme/novo.git')

    const d = detectOnboarding(null, root, opts())

    expect(d.situation).toBe('has-universe-unlinked')
    expect(d.recommended_route).toBe('offer-link-existing')
    expect(d.discovered_universe_path).toBe(join(parent, 'acme-universe'))
    expect(d.siblings.map((s) => s.dir)).toEqual(['acme-01', 'acme-02', 'acme-03'])
  })

  it('T8 — the promoted branch reports discovery WITHOUT claiming it resolved', () => {
    const parent = tmp()
    mkUniverse(parent, 'acme-universe', [])
    const root = join(parent, 'novo')
    mkdirSync(root, { recursive: true })
    mkGitRemote(root, 'https://github.com/acme/novo.git')
    const d = detectOnboarding(null, root, opts())
    expect(d.situation).toBe('has-universe-unlinked')
    expect(d.universe.available).toBe(false)
    expect(d.universe.local_path).toBeNull()
    expect(d.discovered_universe_path).not.toBeNull()
  })

  it('T7 — the link hint carries a real path on BOTH branches', () => {
    const p1 = tmp()
    mkUniverse(p1, 'acme-universe', [])
    const preInstall = join(p1, 'novo')
    mkdirSync(preInstall, { recursive: true })
    mkGitRemote(preInstall, 'https://github.com/acme/novo.git')
    const a = detectOnboarding(null, preInstall, opts())

    const p2 = tmp()
    mkUniverse(p2, 'acme-universe', [])
    const postInstall = join(p2, 'app')
    mkdirSync(postInstall, { recursive: true })
    const b = detectOnboarding(cfg(), postInstall, opts())

    for (const d of [a, b]) {
      expect(d.recommended_route).toBe('offer-link-existing')
      const hint = d.hints.find((h) => /universe was found at/.test(h))
      expect(hint, 'the link hint must be emitted').toBeDefined()
      expect(hint).not.toMatch(/at null/)
    }
  })

  it('T2 — discovery survives past the sibling cap', () => {
    const parent = tmp()
    for (let i = 1; i <= 52; i++) mkApp(parent, `acme-${String(i).padStart(2, '0')}`, 'acme')
    mkUniverse(parent, 'acme-universe', [])
    const root = join(parent, 'novo')
    mkdirSync(root, { recursive: true })
    mkGitRemote(root, 'https://github.com/acme/novo.git')
    const d = detectOnboarding(null, root, opts())
    expect(d.recommended_route).toBe('offer-link-existing')
  })

  it('T3 — a universe belonging to another org is not claimed', () => {
    const parent = tmp()
    mkUniverse(parent, 'platform-universe', [])
    mkApp(parent, 'acme-01', 'acme')
    const root = join(parent, 'novo')
    mkdirSync(root, { recursive: true })
    mkGitRemote(root, 'https://github.com/acme/novo.git')
    const d = detectOnboarding(null, root, opts())
    expect(d.recommended_route).toBe('offer-create-universe')
    expect(d.discovered_universe_path).toBeNull()
  })

  it('T10 — a repo that IS a universe short-circuits even when one IS discoverable', () => {
    const parent = tmp()
    const root = mkUniverse(parent, 'acme-governance', [])
    mkUniverse(parent, 'acme-universe', [])
    mkApp(parent, 'acme-01', 'acme')
    const d = detectOnboarding(cfg({ app: { name: 'acme-governance', org: 'acme' } }), root, opts())
    expect(d.recommended_route).toBe('guard-universe-repo')
    expect(d.discovered_universe_path).toBeNull()
  })
})

describe('onboarding-detect — siblings → suggest CREATE (G1)', () => {
  it('≥1 rsct_json sibling, no universe → siblings-no-universe/offer-create (sorted, other-org excluded)', () => {
    const parent = tmp()
    const root = mkApp(parent, 'acme-api')
    mkApp(parent, 'acme-web', 'acme')
    mkApp(parent, 'acme-jobs', 'acme')
    mkApp(parent, 'globex-thing', 'globex')
    const d = detectOnboarding(cfg({ app: { name: 'acme-api', org: 'acme' } }), root, opts())
    expect(d.situation).toBe('siblings-no-universe')
    expect(d.recommended_route).toBe('offer-create-universe')
    expect(d.siblings.map((s) => s.dir)).toEqual(['acme-jobs', 'acme-web'])
    expect(d.siblings.every((s) => s.matched_by === 'rsct_json')).toBe(true)
  })

  it('org normalization: sibling org "acme-23" matches self "acme"', () => {
    const parent = tmp()
    const root = mkApp(parent, 'acme-api')
    mkApp(parent, 'acme-web', 'acme-23')
    const d = detectOnboarding(cfg({ app: { name: 'acme-api', org: 'acme' } }), root, opts())
    expect(d.siblings.map((s) => s.dir)).toEqual(['acme-web'])
    expect(d.situation).toBe('siblings-no-universe')
  })

  it('case-variant org ("Acme" vs "acme") matches after case-fold', () => {
    const parent = tmp()
    const root = mkApp(parent, 'acme-api')
    mkApp(parent, 'acme-web', 'Acme')
    const d = detectOnboarding(cfg({ app: { name: 'acme-api', org: 'acme' } }), root, opts())
    expect(d.siblings.map((s) => s.dir)).toEqual(['acme-web'])
  })

  it('unrelated siblings only → solo', () => {
    const parent = tmp()
    const root = mkApp(parent, 'acme-api')
    mkApp(parent, 'globex-a', 'globex')
    mkApp(parent, 'random-no-rsct')
    const d = detectOnboarding(cfg({ app: { name: 'acme-api', org: 'acme' } }), root, opts())
    expect(d.situation).toBe('solo')
    expect(d.recommended_route).toBe('none')
    expect(d.siblings).toEqual([])
  })
})

describe('onboarding-detect — git_remote fallback is ADVISORY (R5)', () => {
  it('git_remote-only sibling does NOT, alone, trigger create-offer', () => {
    const parent = tmp()
    const root = mkApp(parent, 'acme-api')
    const sib = join(parent, 'acme-mobile')
    mkdirSync(sib, { recursive: true })
    mkGitRemote(sib, 'git@github.com:acme/acme-mobile.git')
    const d = detectOnboarding(cfg({ app: { name: 'acme-api', org: 'acme' } }), root, opts())
    expect(d.situation).toBe('solo')
    expect(d.siblings.map((s) => s.matched_by)).toEqual(['git_remote'])
    expect(d.hints.some((h) => /advisory/i.test(h))).toBe(true)
  })

  it('git_remote sibling alongside a confirmed rsct_json sibling → offer-create, both listed', () => {
    const parent = tmp()
    const root = mkApp(parent, 'acme-api')
    mkApp(parent, 'acme-web', 'acme')
    const sib = join(parent, 'acme-mobile')
    mkdirSync(sib, { recursive: true })
    mkGitRemote(sib, 'https://github.com/acme/acme-mobile.git')
    const d = detectOnboarding(cfg({ app: { name: 'acme-api', org: 'acme' } }), root, opts())
    expect(d.recommended_route).toBe('offer-create-universe')
    expect(d.siblings.map((s) => s.dir).sort()).toEqual(['acme-mobile', 'acme-web'])
  })

  it('git_remote with a DIFFERENT org is excluded', () => {
    const parent = tmp()
    const root = mkApp(parent, 'acme-api')
    mkApp(parent, 'acme-web', 'acme')
    const sib = join(parent, 'foreign')
    mkdirSync(sib, { recursive: true })
    mkGitRemote(sib, 'git@github.com:globex/foreign.git')
    const d = detectOnboarding(cfg({ app: { name: 'acme-api', org: 'acme' } }), root, opts())
    expect(d.siblings.map((s) => s.dir)).toEqual(['acme-web'])
  })

  it('an rsct_json sibling with a DIFFERENT org is NOT rescued by git_remote', () => {
    const parent = tmp()
    const root = mkApp(parent, 'acme-api')
    const sib = mkApp(parent, 'mislabeled', 'globex')
    mkGitRemote(sib, 'git@github.com:acme/mislabeled.git')
    const d = detectOnboarding(cfg({ app: { name: 'acme-api', org: 'acme' } }), root, opts())
    expect(d.siblings).toEqual([])
  })
})

describe('onboarding-detect — fresh install (config=null, org from .git/config)', () => {
  it('detects siblings using self org parsed from ./.git/config', () => {
    const parent = tmp()
    const root = join(parent, 'acme-api')
    mkdirSync(root, { recursive: true })
    mkGitRemote(root, 'https://github.com/acme/acme-api.git')
    mkApp(parent, 'acme-web', 'acme')
    const d = detectOnboarding(null, root, opts())
    expect(d.app.org).toBe('acme')
    expect(d.situation).toBe('siblings-no-universe')
    expect(d.siblings.map((s) => s.dir)).toEqual(['acme-web'])
  })
})

describe('onboarding-detect — universe states', () => {
  it('universe found but app not linked → has-universe-unlinked/offer-link', () => {
    const parent = tmp()
    const root = mkApp(parent, 'acme-api')
    mkUniverse(parent, 'acme-universe', ['app-x'])
    const d = detectOnboarding(cfg({ app: { name: 'acme-api', org: 'acme' } }), root, opts())
    expect(d.universe.available).toBe(true)
    expect(d.universe.linked).toBe(false)
    expect(d.situation).toBe('has-universe-unlinked')
    expect(d.recommended_route).toBe('offer-link-existing')
  })

  it('linked + registered → has-universe-linked/none', () => {
    const parent = tmp()
    const root = mkApp(parent, 'acme-api')
    const uni = mkUniverse(parent, 'acme-universe', ['acme-api'])
    const d = detectOnboarding(
      cfg({ app: { name: 'acme-api', org: 'acme' }, universe: { local: uni } }),
      root,
      opts(),
    )
    expect(d.universe.linked).toBe(true)
    expect(d.universe.this_app_registered).toBe(true)
    expect(d.situation).toBe('has-universe-linked')
    expect(d.recommended_route).toBe('none')
  })

  it('linked but NOT registered → offer-register/none (Phase 4.8 self-guards)', () => {
    const parent = tmp()
    const root = mkApp(parent, 'acme-api')
    const uni = mkUniverse(parent, 'acme-universe', ['app-x'])
    const d = detectOnboarding(
      cfg({ app: { name: 'acme-api', org: 'acme' }, universe: { local: uni } }),
      root,
      opts(),
    )
    expect(d.universe.linked).toBe(true)
    expect(d.universe.this_app_registered).toBe(false)
    expect(d.situation).toBe('offer-register')
    expect(d.recommended_route).toBe('none')
    expect(d.hints.some((h) => /not registered/i.test(h))).toBe(true)
  })

  it('configured-missing universe → fix-universe-link, never register', () => {
    const root = tmp()
    const d = detectOnboarding(
      cfg({ universe: { local: join(tmp(), 'does-not-exist') } }),
      root,
      opts(),
    )
    expect(d.universe.configured_missing).toBe(true)
    expect(d.situation).toBe('universe-configured-missing')
    expect(d.recommended_route).toBe('fix-universe-link')
    expect(d.siblings).toEqual([])
  })
})

describe('onboarding-detect — traversal / fail-graceful', () => {
  it('a universe dir (in-scan) and a symlink sibling are skipped', () => {
    const parent = tmp()
    const root = mkApp(parent, 'acme-api')
    mkApp(parent, 'acme-web', 'acme')
    mkUniverse(parent, 'acme-governance', ['app-x'])
    const realApp = mkApp(tmp(), 'acme-linked', 'acme')
    let symlinkMade = true
    try {
      symlinkSync(realApp, join(parent, 'acme-symlinked'), 'dir')
    } catch {
      symlinkMade = false
    }
    const d = detectOnboarding(cfg({ app: { name: 'acme-api', org: 'acme' } }), root, opts())
    expect(d.situation).toBe('siblings-no-universe')
    expect(d.siblings.map((s) => s.dir)).not.toContain('acme-governance')
    expect(d.siblings.map((s) => s.dir)).toContain('acme-web')
    if (symlinkMade) expect(d.siblings.map((s) => s.dir)).not.toContain('acme-symlinked')
  })

  it('malformed sibling .rsct.json does not throw and is skipped', () => {
    const parent = tmp()
    const root = mkApp(parent, 'acme-api')
    const bad = join(parent, 'broken')
    mkdirSync(bad, { recursive: true })
    writeFileSync(join(bad, '.rsct.json'), 'not json {')
    mkApp(parent, 'acme-web', 'acme')
    const d = detectOnboarding(cfg({ app: { name: 'acme-api', org: 'acme' } }), root, opts())
    expect(d.siblings.map((s) => s.dir)).toEqual(['acme-web'])
  })

  it('CRLF .git/config and origin-vs-upstream resolve the origin org', () => {
    const parent = tmp()
    const root = mkApp(parent, 'acme-api')
    const sib = join(parent, 'acme-web')
    mkdirSync(join(sib, '.git'), { recursive: true })
    const conf =
      '[remote "upstream"]\r\n\turl = git@github.com:globex/acme-web.git\r\n' +
      '[remote "origin"]\r\n\turl = git@github.com:acme/acme-web.git\r\n'
    writeFileSync(join(sib, '.git', 'config'), conf)
    const d = detectOnboarding(cfg({ app: { name: 'acme-api', org: 'acme' } }), root, opts())
    expect(d.siblings.map((s) => `${s.dir}:${s.matched_by}`)).toEqual(['acme-web:git_remote'])
  })

  it('case-INSENSITIVE git config keywords (URL=, [REMOTE "origin"]) still resolve', () => {
    const parent = tmp()
    const root = mkApp(parent, 'acme-api')
    const sib = join(parent, 'acme-web')
    mkdirSync(join(sib, '.git'), { recursive: true })
    writeFileSync(join(sib, '.git', 'config'), '[REMOTE "origin"]\n  URL = git@github.com:acme/acme-web.git\n')
    const d = detectOnboarding(cfg({ app: { name: 'acme-api', org: 'acme' } }), root, opts())
    expect(d.siblings.map((s) => s.dir)).toEqual(['acme-web'])
  })
})

describe('onboarding-detect — accepted false-positive + guards', () => {
  it('org-2024 vs org-2025 collapse to the same key (documented accepted FP)', () => {
    const parent = tmp()
    const root = mkApp(parent, 'acme-api')
    mkApp(parent, 'acme-web', 'acme-2025')
    const d = detectOnboarding(cfg({ app: { name: 'acme-api', org: 'acme-2024' } }), root, opts())
    expect(d.app.org).toBe('acme')
    expect(d.siblings.map((s) => s.dir)).toEqual(['acme-web'])
  })

  it('no derivable org (config=null, no .git remote) → no sibling scan', () => {
    const parent = tmp()
    const root = join(parent, 'orphan')
    mkdirSync(root, { recursive: true })
    mkApp(parent, 'acme-web', 'acme')
    const d = detectOnboarding(null, root, opts())
    expect(d.app.org).toBeNull()
    expect(d.siblings).toEqual([])
    expect(d.situation).toBe('solo')
  })

  it('digits/dash-only org surfaces app.org as null, not empty string', () => {
    const d = detectOnboarding(cfg({ app: { name: 'x', org: '-9' } }), tmp(), opts())
    expect(d.app.org).toBeNull()
    expect(d.siblings).toEqual([])
  })
})

describe('onboarding-detect — parseGitRemoteOrg (documented scope)', () => {
  it('parses the supported shapes; rejects out-of-scope', () => {
    expect(parseGitRemoteOrg('git@github.com:acme/repo.git')).toBe('acme')
    expect(parseGitRemoteOrg('https://github.com/acme/repo.git')).toBe('acme')
    expect(parseGitRemoteOrg('https://user:tok@github.com/acme/repo')).toBe('acme')
    expect(parseGitRemoteOrg('ssh://git@host.com:2222/acme/repo.git')).toBe('acme')
    expect(parseGitRemoteOrg('git://github.com/acme/repo.git')).toBe('acme')
    expect(parseGitRemoteOrg('git@gitlab.com:group/subgroup/repo.git')).toBe('group')
    expect(parseGitRemoteOrg('https://github.com/acme/repo/')).toBe('acme')
    expect(parseGitRemoteOrg('git@github.com:acme/repo')).toBe('acme')
    expect(parseGitRemoteOrg('file:///home/x/repo')).toBeNull()
    expect(parseGitRemoteOrg('C:\\Users\\x\\repo')).toBeNull()
    expect(parseGitRemoteOrg('git@host:onlyrepo')).toBeNull()
    expect(parseGitRemoteOrg('')).toBeNull()
  })
})

describe('onboarding-detect — tool handler + schema + shared-primitive parity', () => {
  it('handler returns rsct_installed + a situation', async () => {
    const root = tmp()
    writeFileSync(
      join(root, '.rsct.json'),
      JSON.stringify(cfg({ app: { name: 'lonely', org: 'zzznoorghere' } })),
    )
    const out = await detectOnboardingHandler({ project_root: root })
    expect(out.rsct_installed).toBe(true)
    expect(typeof out.situation).toBe('string')
    expect(out).toHaveProperty('recommended_route')
  })

  it('input schema is strict (rejects unknown keys)', () => {
    expect(() => detectOnboardingInputSchema.parse({ bogus: 1 })).toThrow()
    expect(detectOnboardingInputSchema.parse({})).toEqual({})
  })

  it('detector and topology agree on universe availability (shared getUniverse)', () => {
    const parent = tmp()
    const root = mkApp(parent, 'acme-api')
    const uni = mkUniverse(parent, 'acme-universe', ['acme-api', 'app-b'])
    const c = cfg({ app: { name: 'acme-api', org: 'acme' }, universe: { local: uni } })
    const d = detectOnboarding(c, root, opts())
    const t = detectTopology(c, root, opts())
    expect(d.universe.available).toBe(t.block.signals.universe_available)
    expect(d.universe.available).toBe(true)
  })
})

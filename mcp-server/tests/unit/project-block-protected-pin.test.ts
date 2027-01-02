import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { statusHandler } from '../../src/tools/status.js'
import { loadContextHandler } from '../../src/tools/load-context.js'
import type { GitState } from '../../src/lib/git.js'

const NO_GIT: GitState = { available: false, branch: null, head_sha: null, is_clean: null, failure: null }

let root: string

beforeEach(() => {
  root = resolve(mkdtempSync(join(tmpdir(), 'rsct-project-protected-')))
  writeFileSync(
    join(root, '.rsct.json'),
    JSON.stringify({ rsct_version: '1.0.0', app: { name: 'a', org: 'o' }, protected_branches: ['main', 'release'], protected_patterns_extra: ['hotfix/*', 'main'] }),
  )
})

afterEach(() => {
  if (existsSync(root)) rmSync(root, { recursive: true, force: true })
})

function expected(): string {
  return JSON.stringify({ root, app_name: 'a', org_slug: 'o', rsct_version: '1.0.0', protected_branches: ['main', 'release', 'hotfix/*'], test_framework: null })
}

describe('the protected branches of the project block', () => {
  it('rsct_status adds the extra patterns once, after the configured list', async () => {
    const out = await statusHandler({ project_root: root, update_check: 'off' }, { gitStateOverride: NO_GIT })
    expect(out.rsct_installed, 'precondition: the config was accepted').toBe(true)
    expect(JSON.stringify(out.project), 'mutation: the project block of rsct_status no longer takes the effective protected list').toBe(expected())
  })

  it('rsct_load_context adds the extra patterns once, after the configured list', async () => {
    const out = await loadContextHandler({ project_root: root })
    expect(out.rsct_installed, 'precondition: the config was accepted').toBe(true)
    expect(JSON.stringify(out.project), 'mutation: the project block of rsct_load_context no longer takes the effective protected list').toBe(expected())
  })
})

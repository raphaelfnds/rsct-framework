import { describe, expect, it } from 'vitest'
import { resolve } from 'node:path'
import { statusHandler } from '../../src/tools/status.js'
import { loadContextHandler } from '../../src/tools/load-context.js'
import type { GitState } from '../../src/lib/git.js'
import { fixtureCopy } from '../sandbox.js'

const FIXTURES = fixtureCopy()
const NO_GIT: GitState = { available: false, branch: null, head_sha: null, is_clean: null, failure: null }

interface Case {
  fixture: string
  project: (root: string) => Record<string, unknown>
}

const CASES: Case[] = [
  {
    fixture: 'sample-rsct',
    project: (root) => ({ root, app_name: 'sample-app', org_slug: 'sample-org', rsct_version: '1.0.0', protected_branches: ['main', 'test'], test_framework: 'JUnit 5' }),
  },
  {
    fixture: 'no-rsct',
    project: (root) => ({ root, app_name: null, org_slug: null, rsct_version: null, protected_branches: [], test_framework: null }),
  },
  {
    fixture: 'sample-rsct-universe',
    project: (root) => ({ root, app_name: 'registered-app', org_slug: 'acme', rsct_version: '1.0.0', protected_branches: ['main', 'master', 'test', 'dev'], test_framework: null }),
  },
]

describe('the project block of rsct_status', () => {
  for (const c of CASES) {
    it(`keeps its keys, order, values and place for ${c.fixture}`, async () => {
      const root = resolve(FIXTURES, c.fixture)
      const out = await statusHandler({ project_root: root, update_check: 'off' }, { gitStateOverride: NO_GIT })
      expect(JSON.stringify(out.project), 'mutation: the project block of rsct_status changed a key, an order or a value').toBe(JSON.stringify(c.project(root)))
      expect(Object.keys(out).slice(0, 4).join(','), 'mutation: the project block of rsct_status moved in the output').toBe('mcp_server,rsct_installed,project,git')
    })
  }
})

describe('the project block of rsct_load_context', () => {
  for (const c of CASES) {
    it(`keeps its keys, order, values and place for ${c.fixture}`, async () => {
      const root = resolve(FIXTURES, c.fixture)
      const out = await loadContextHandler({ project_root: root })
      expect(JSON.stringify(out.project), 'mutation: the project block of rsct_load_context changed a key, an order or a value').toBe(JSON.stringify(c.project(root)))
      expect(Object.keys(out).slice(0, 4).join(','), 'mutation: the project block of rsct_load_context moved in the output').toBe('mcp_server,rsct_installed,project,git')
    })
  }
})

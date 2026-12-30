import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll } from 'vitest'

import { CHECKOUT, ceilingFor, describeChanges, guardMessage, guardedRoots, scrubEnv, snapshot } from './sandbox.js'

process.env.RSCT_UPDATE_CHECK = 'off'

export const TEST_GIT_CONFIG_FIXTURE = fileURLToPath(
  new URL(process.platform === 'win32' ? './fixtures/gitconfig-win32' : './fixtures/gitconfig', import.meta.url),
)
export const TEST_XDG_CONFIG_HOME = fileURLToPath(new URL('./fixtures/xdg-config-home-absent', import.meta.url))

process.env.GIT_CONFIG_GLOBAL = TEST_GIT_CONFIG_FIXTURE
process.env.GIT_CONFIG_NOSYSTEM = '1'
process.env.XDG_CONFIG_HOME = TEST_XDG_CONFIG_HOME

scrubEnv(process.env)

const run = process.env.RSCT_TEST_RUN
const base = run ?? tmpdir()
if (run === undefined) process.env.GIT_CEILING_DIRECTORIES = ceilingFor(base, process.env.GIT_CEILING_DIRECTORIES)
const fileRoot = mkdtempSync(join(base, 't'))
process.env.TMPDIR = fileRoot
const nodeTemp = process.platform === 'win32' ? base : fileRoot
for (const name of ['TEMP', 'TMP']) process.env[name] = nodeTemp

function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string')
}

const passed: unknown = JSON.parse(process.env.RSCT_TEST_GUARDED_ROOTS ?? 'null')
const roots = isStringList(passed) ? passed : guardedRoots(CHECKOUT)
const before = snapshot(roots)

afterAll(({}, suite) => {
  try {
    const changes = describeChanges(before, snapshot(roots))
    if (changes.length > 0) {
      const file = 'filepath' in suite ? suite.filepath : suite.file.filepath
      throw new Error(guardMessage(changes, `this test file (${relative(CHECKOUT, file).replace(/\\/g, '/')})`))
    }
  } finally {
    try {
      rmSync(fileRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch (error) {
      console.warn(`Could not remove the test file's temporary folder ${fileRoot}: ${String(error)}`)
    }
  }
})

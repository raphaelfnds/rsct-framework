import { tmpdir } from 'node:os'
import { delimiter, dirname } from 'node:path'
import { describe, it, expect } from 'vitest'

import config from '../../vitest.config.js'

const EXPECTED_TEST_TIMEOUT_MS = 60_000

describe('vitest.config.ts — the configured timeout is actually applied', () => {
  it('resolves the configured default onto a test that declares none', (ctx) => {
    expect(ctx.task.timeout, 'mutation: testTimeout deleted, misspelled or nested outside the test block').toBe(EXPECTED_TEST_TIMEOUT_MS)
  })

  it('declares that same default in the config file itself', () => {
    expect(config.test?.testTimeout, 'mutation: the same three, with the test above given its own timeout').toBe(EXPECTED_TEST_TIMEOUT_MS)
  })
})

describe('vitest.config.ts — the run sandbox is wired in', () => {
  it('declares the global setup, the per-file setup, and the default hook order', () => {
    expect(config.test?.globalSetup, 'mutation: globalSetup removed from vitest.config.ts').toEqual(['tests/global-setup.ts'])
    expect(config.test?.setupFiles, 'mutation: tests/setup.ts dropped from setupFiles').toEqual(['tests/setup.ts'])
    expect(config.test?.sequence?.hooks, 'mutation: sequence.hooks set, so the setup afterAll no longer runs last').toBeUndefined()
  })

  it("gives this file its own TMPDIR in the run folder, TEMP and TMP for its platform, and the run folder's parent as the first ceiling", () => {
    const run = process.env.RSCT_TEST_RUN
    expect(run, 'mutation: the global setup never ran').toBeTruthy()
    expect(dirname(process.env.TMPDIR ?? ''), 'mutation: the per-file folder is not inside the run folder').toBe(run)
    expect(tmpdir(), 'mutation: TEMP and TMP set per file on Windows').toBe(process.platform === 'win32' ? run : process.env.TMPDIR)
    expect(process.env.GIT_CEILING_DIRECTORIES?.split(delimiter)[0], 'mutation: the ceiling is the run folder, where git still climbs, instead of its parent').toBe(dirname(run ?? ''))
  })
})

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { resolveRepositoryAnchor } from '../src/lib/repo-anchor.js'
import { CHECKOUT, ceilingFor, describeChanges, guardedRoots, runGuardMessage, scrubEnv, snapshot, visibleRepository } from './sandbox.js'

export default function globalSetup(): () => void {
  scrubEnv(process.env)
  const run = mkdtempSync(join(tmpdir(), 'r'))
  process.env.GIT_CEILING_DIRECTORIES = ceilingFor(dirname(run), process.env.GIT_CEILING_DIRECTORIES)
  process.env.RSCT_TEST_RUN = run

  const escaped = visibleRepository(run)
  if (escaped !== null) {
    rmSync(run, { recursive: true, force: true })
    throw new Error(
      `A git repository (${escaped}) is visible from the test run folder ${run}: GIT_CEILING_DIRECTORIES did not stop the search, so a test could commit into it.`,
    )
  }

  const anchor = resolveRepositoryAnchor(CHECKOUT)
  if (anchor.status === 'unavailable') {
    rmSync(run, { recursive: true, force: true })
    throw new Error(`${anchor.detail}. The run guard cannot tell which repository to protect, so the tests do not run: fix git for ${CHECKOUT} first.`)
  }
  const roots = guardedRoots(anchor.root)
  process.env.RSCT_TEST_GUARDED_ROOTS = JSON.stringify(roots)
  const before = snapshot(roots)

  return () => {
    const changes = describeChanges(before, snapshot(roots))
    try {
      rmSync(run, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    } catch (error) {
      console.warn(`Could not remove the test run folder ${run}: ${String(error)}`)
    }
    if (changes.length > 0) {
      console.error(runGuardMessage(changes))
      process.exitCode = 1
    }
  }
}

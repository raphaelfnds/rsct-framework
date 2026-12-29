import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { resolveRepositoryAnchor } from '../src/lib/repo-anchor.js'
import { CHECKOUT, ceilingFor, describeChanges, guardedRoots, runGuardMessage, scrubEnv, snapshot, visibleRepository } from './sandbox.js'

export default function globalSetup(): () => void {
  scrubEnv(process.env)
  const run = mkdtempSync(join(tmpdir(), 'r'))
  process.env.GIT_CEILING_DIRECTORIES = ceilingFor(run, process.env.GIT_CEILING_DIRECTORIES)
  process.env.RSCT_TEST_RUN = run

  const probe = join(run, 'ceiling-probe')
  mkdirSync(probe)
  const escaped = visibleRepository(probe)
  rmSync(probe, { recursive: true, force: true })
  if (escaped !== null) {
    rmSync(run, { recursive: true, force: true })
    throw new Error(
      `A git repository (${escaped}) is visible from the test run folder ${run}: GIT_CEILING_DIRECTORIES did not stop the search, so a test could commit into it.`,
    )
  }

  const roots = guardedRoots(resolveRepositoryAnchor(CHECKOUT).root)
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

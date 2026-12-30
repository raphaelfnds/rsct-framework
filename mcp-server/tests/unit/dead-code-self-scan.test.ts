import { readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

import { findDeadSymbols } from '../../src/lib/dead-code/references.js'

const ROOT = join(import.meta.dirname, '..', '..')

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) {
      if (entry === 'node_modules' || entry === 'dist' || entry === 'grammars') continue
      walk(full, out)
    } else if (/\.tsx?$/.test(entry)) {
      out.push(relative(ROOT, full).replace(/\\/g, '/'))
    }
  }
  return out
}

const UNREADABLE_TESTS = [
  'tests/unit/auditor-approval.test.ts',
  'tests/unit/auditor-cli.test.ts',
  'tests/unit/auditor-eval.test.ts',
  'tests/unit/auditor-level-two.test.ts',
  'tests/unit/auditor-records.test.ts',
  'tests/unit/auditor-run.test.ts',
  'tests/unit/auditor-store.test.ts',
  'tests/unit/cmd-reading.test.ts',
  'tests/unit/governance-cli.test.ts',
  'tests/unit/take-lock-race.test.ts',
  'tests/unit/terminal-guard-cmd.test.ts',
  'tests/unit/terminal-guard-keys.test.ts',
]

describe('the detector against this repository', () => {
  it('finds no dead value symbol in src, and names any it does', async () => {
    const corpus = [...walk(join(ROOT, 'src')), ...walk(join(ROOT, 'tests'))]
    const targets = corpus.filter((f) => f.startsWith('src/'))
    const result = await findDeadSymbols({ projectRoot: ROOT, corpus, targets })
    const reported = result.dead.map((s) => `${s.path}:${s.name}`).sort()
    expect(reported).toEqual([])
    const unreadable = [...result.unreadable].sort()
    expect(
      unreadable.filter((path) => path.startsWith('src/')),
      'mutation: the ; before an in_ member dropped. A src file the grammar cannot parse withholds verdicts on the symbols it references: see the tree-sitter limit in docs/decisions.md',
    ).toEqual([])
    expect(unreadable, 'the test files the grammar cannot parse changed: update the list and its causes in docs/decisions.md').toEqual(UNREADABLE_TESTS)
  }, 60_000)
})

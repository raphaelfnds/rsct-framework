import { afterEach, describe, expect, it } from 'vitest'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { isUntouchedTemplate } from '../../src/lib/generated-marker.js'
import { bashAvailable, repoRoot } from './lib/bash-lint.js'
import { extractBlockByAnchor } from './lib/block-harness.js'
import { chainDir, cleanChains, runBlockIn, type BlockOutcome } from './lib/chain-harness.js'

const ROOT = repoRoot(__dirname)
const ANCHOR = 'CHECKPOINT: Phase 4.5 executing canonical documentation/* writer'
const NEW_DOCS = ['documentation/roadmap.md', 'documentation/requirements.md']

afterEach(cleanChains)

function project(): string {
  const dir = chainDir()
  cpSync(join(ROOT, 'doc-templates'), join(dir, '.rsct', 'doc-templates'), { recursive: true })
  return dir
}

function write(dir: string): BlockOutcome {
  const helper = extractBlockByAnchor(ROOT, '01-setup.md', 'elif command -v shasum >/dev/null 2>&1; then\n    shasum -a 256 | awk').code
  return runBlockIn(
    ROOT,
    dir,
    { prompt: '01-setup.md', anchor: ANCHOR, preamble: helper },
    { APP_NAME: 'demo', APPLIED_AT: '2026-12-13T10:00:00Z', APPLIED_AT_DATE: '2026-12-13' },
  )
}

const line = (out: BlockOutcome, rel: string): string => out.out.split('\n').find((l) => l.includes(` ${rel}`)) ?? ''
const read = (dir: string, rel: string): string => readFileSync(join(dir, rel), 'utf8')

describe.skipIf(!bashAvailable())('setup phase 4.5 — the canonical documents (#163)', () => {
  it('creates the roadmap and the requirements, as templates nobody has edited, and skips them on a second run', () => {
    const dir = project()
    const first = write(dir)
    expect(first.exit, first.out).toBe(0)
    for (const rel of NEW_DOCS) {
      expect(line(first, rel)).toContain('CREATE')
      expect(read(dir, rel)).toContain('— demo')
      expect(isUntouchedTemplate(join(dir, rel)), rel).toBe(true)
    }
    const before = NEW_DOCS.map((rel) => read(dir, rel))
    const second = write(dir)
    expect(NEW_DOCS.map((rel) => line(second, rel).includes('SKIP'))).toEqual([true, true])
    expect(NEW_DOCS.map((rel) => read(dir, rel))).toEqual(before)
  }, 60_000)

  it('adds them to a project that already has the other documents, and keeps what the developer wrote', () => {
    const dir = project()
    mkdirSync(join(dir, 'documentation'))
    writeFileSync(join(dir, 'documentation', 'roadmap.md'), '# Our roadmap\n\nQ1: login\n')
    writeFileSync(join(dir, 'documentation', 'decisions.md'), '# Ours\n')
    const out = write(dir)
    expect(line(out, 'documentation/roadmap.md')).toContain('PRESERVE')
    expect(read(dir, 'documentation/roadmap.md')).toBe('# Our roadmap\n\nQ1: login\n')
    expect(read(dir, 'documentation/decisions.md')).toBe('# Ours\n')
    expect(line(out, 'documentation/requirements.md')).toContain('CREATE')
    expect(out.out).toContain('Canonical PRESERVE: 2')
  }, 60_000)

  it('never creates beside a name that differs only in letter case, and says how to rename it', () => {
    const dir = project()
    mkdirSync(join(dir, 'documentation'))
    writeFileSync(join(dir, 'documentation', 'ROADMAP.md'), '# Ours\n')
    const out = write(dir)
    expect(out.exit, out.out).toBe(0)
    expect(readdirSync(join(dir, 'documentation')).filter((name) => name.toLowerCase() === 'roadmap.md')).toEqual(['ROADMAP.md'])
    expect(read(dir, 'documentation/ROADMAP.md')).toBe('# Ours\n')
    expect(line(out, 'documentation/roadmap.md')).toContain("git mv 'documentation/ROADMAP.md' 'documentation/roadmap.md'")
    expect(line(out, 'documentation/requirements.md')).toContain('CREATE')
    expect(out.out).toContain('Canonical PRESERVE: 1')
    renameSync(join(dir, 'documentation', 'ROADMAP.md'), join(dir, 'documentation', 'roadmap.md'))
    expect(line(write(dir), 'documentation/roadmap.md')).toContain('PRESERVE')
    expect(existsSync(join(dir, 'documentation', 'roadmap.md'))).toBe(true)
  }, 60_000)
})

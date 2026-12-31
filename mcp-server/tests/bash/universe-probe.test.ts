import { mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { basename, join, relative } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { normalizeOrg, universeCandidates } from '../../src/lib/universe.js'
import { bashAvailable, repoRoot } from './lib/bash-lint.js'
import { chainDir, cleanChains, runBlockIn } from './lib/chain-harness.js'

const BASH = bashAvailable()
const ROOT = repoRoot(__dirname)
const CWD = 'ws/p'
const ORG = 'acme-23'
const MARKER = '{"name":"acme","registered_apps":[]}\n'

const BLOCKS: readonly (readonly [string, string])[] = [
  ['01-setup.md', 'CHECKPOINT: Phase 1.9 executing canonical universe local-path probe'],
  ['02-canonical-source.md', 'CHECKPOINT: Phase 1.2 executing canonical universe local-path probe'],
]

const OUTSIDE = ['acme-universe', 'projetos/acme/universe', 'projetos/acme', 'code/acme-universe', 'ws/acme']

const DERIVED: readonly string[] = ['acme', 'acme-', 'acme-23', 'acme-corp', 'acme-2-3']

afterEach(() => cleanChains())

const slash = (p: string): string => p.replace(/\\/g, '/')

function candidates(dir: string, org: string): string[] {
  const names = [...new Set([normalizeOrg(org), org].filter((x): x is string => !!x))]
  return universeCandidates(join(dir, CWD), names, dir, true).map((c) => slash(relative(dir, c)))
}

function seed(dir: string, rel: string, marker = true): void {
  mkdirSync(join(dir, rel), { recursive: true })
  if (marker) writeFileSync(join(dir, rel, '.universe.json'), MARKER)
}

function files(dir: string): string[] {
  return (readdirSync(dir, { recursive: true }) as string[]).map(slash).sort()
}

function probe(dir: string, prompt: string, anchor: string, org: string): string[] {
  const out = runBlockIn(ROOT, dir, { prompt, anchor, cwd: CWD, preamble: `ORG_SLUG=${org}` }).out
  const mark = `${basename(dir)}/`
  return out
    .split(/\r?\n/)
    .filter((l) => l.startsWith('FOUND: '))
    .map((l) => l.slice('FOUND: '.length))
    .map((p) => {
      if (p.startsWith('../')) return `ws/${p.slice(3)}`
      const at = slash(p).lastIndexOf(mark)
      return at < 0 ? p : slash(p).slice(at + mark.length)
    })
}

for (const [prompt, anchor] of BLOCKS) {
  describe.skipIf(!BASH)(`the universe probe of ${prompt} follows rsct-mcp's universeCandidates`, () => {
    it('finds each candidate, takes the first in rsct-mcp order, and stops there', () => {
      const list = candidates(chainDir(), ORG)
      expect(list).toHaveLength(11)
      for (let i = 0; i < list.length; i++) {
        const dir = chainDir()
        seed(dir, list[i]!)
        if (i + 1 < list.length) seed(dir, list[i + 1]!)
        expect(
          probe(dir, prompt, anchor, ORG),
          `mutation: ${list[i]} missing from the prompt, placed after ${list[i + 1] ?? 'nothing'}, or the loop going on after a FOUND`,
        ).toEqual([list[i]])
      }
    })

    it('takes no folder without .universe.json, and writes nothing', () => {
      const dir = chainDir()
      for (const c of candidates(dir, ORG)) seed(dir, c, false)
      mkdirSync(join(dir, CWD), { recursive: true })
      const before = files(dir)
      expect(probe(dir, prompt, anchor, ORG), 'mutation: the .universe.json check removed').toEqual([])
      expect(files(dir), 'mutation: the probe writes a file').toEqual(before)
    })

    it('probes no folder outside the list', () => {
      const dir = chainDir()
      for (const o of OUTSIDE) {
        expect(candidates(dir, ORG)).not.toContain(o)
        seed(dir, o)
      }
      expect(probe(dir, prompt, anchor, ORG), 'mutation: a folder shape rsct-mcp does not probe added to the prompt').toEqual([])
    })

    it('derives the universe name as normalizeOrg does', () => {
      for (const org of DERIVED) {
        const dir = chainDir()
        seed(dir, 'projetos/acme-universe')
        const expected = candidates(dir, org).includes('projetos/acme-universe') ? ['projetos/acme-universe'] : []
        expect(probe(dir, prompt, anchor, org), `mutation: the -<digits> strip differs from normalizeOrg for ${org}`).toEqual(expected)
      }
    })
  })
}

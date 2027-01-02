import { describe, it, expect, afterEach } from 'vitest'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { bashAvailable, repoRoot } from './lib/bash-lint.js'
import { extractBlockByAnchor, nodeAvailable } from './lib/block-harness.js'
import { bashBin } from './lib/resolve-bash.js'
import { chainDir, cleanChains, runBlockIn, runBlocks, type BlockStep, type ChainStep } from './lib/chain-harness.js'
import { SHARED_STATE_IGNORE, anchorFor, canonicalPath, clearAnchorCache } from '../../src/lib/repo-anchor.js'
import { PASSED_OVER_CASES } from './lib/passed-over-cases.js'

const ROOT = repoRoot(__dirname)
const BASH = bashAvailable()
const NODE = nodeAvailable()
const READY = BASH && NODE
const S = String.fromCharCode(167)
const BOM = String.fromCharCode(0xfeff)
const P01 = '01-setup.md'
const P03 = '03-uninstall.md'
const TEMPLATE = readFileSync(join(ROOT, 'doc-templates', 'CLAUDE.md.template'), 'utf8')
const A = {
  sections: `Phase 4.2 executing canonical RSCT-${S}X block excision`,
  placeholder: 'Phase 4.2 removing the unfilled canonical-source placeholder',
  canonical: 'Phase 4.3 excising the filled canonical-source section',
  header: 'Phase 4.3b removing the CLAUDE.md header lines and the CONVENTIONS-REF pointer',
  decide: 'Phase 4.3c deciding whether CLAUDE.md itself goes',
  splice: 'Phase 4.6 marking the canonical section as removed in a kept .rsct.json',
  gitignore: 'Phase 4.4b excising the RSCT .gitignore block',
  protect: 'Phase 4.V.c protecting a kept audit log from git',
  prune: 'Phase 4.8 removing .rsct/scripts/ and pruning .rsct/ and .claude/ when nothing is left in them',
  leftovers: 'Phase 1.1 listing what an earlier RSCT install left here (read-only)',
  scan: 'Phase 1.3 scanning CLAUDE.md for RSCT text (read-only)',
  shared: 'Phase 1.6 locating the RSCT state this project shares with its repository (read-only)',
  create: 'Phase 4.3 executing canonical CLAUDE.md CREATE writer',
  stepD: 'Phase 4.2 Step D executing canonical RSCT_APP header date update',
  stepE: 'Phase 4.2 Step E executing canonical CONVENTIONS-REF pointer backfill',
}

afterEach(() => cleanChains())

const posix = (p: string) => p.replace(/\\/g, '/')
const read = (dir: string, rel = 'CLAUDE.md') => readFileSync(join(dir, rel), 'utf8')
const put = (dir: string, rel: string, content: string) => {
  mkdirSync(dirname(join(dir, rel)), { recursive: true })
  writeFileSync(join(dir, rel), content)
}
const sec = (id: string, body: string, src: string | null = 'inserted', sha?: string) =>
  `<!-- RSCT-${S}${id}-BEGIN v=1.0.0${src === null ? '' : ` source=${src}`}${sha ? ` sha256-body=${sha}` : ''} -->\n${body}\n<!-- RSCT-${S}${id}-END -->\n`
const REF_BLOCK = (() => {
  const lines = TEMPLATE.replace(/\r/g, '').split('\n')
  const a = lines.findIndex((l) => l.startsWith('<!-- RSCT-CONVENTIONS-REF'))
  const b = lines.findIndex((l) => l.startsWith('<!-- /RSCT-CONVENTIONS-REF'))
  return `${lines.slice(a, b + 1).join('\n')}\n`
})()

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}
function repo(dir: string): void {
  mkdirSync(dir, { recursive: true })
  git(dir, 'init', '-q')
  git(dir, 'config', 'user.email', 't@t.t')
  git(dir, 'config', 'user.name', 't')
  git(dir, 'config', 'core.autocrlf', 'false')
  git(dir, 'config', 'commit.gpgsign', 'false')
  git(dir, 'config', 'core.hooksPath', '.no-hooks')
}
function commit(dir: string, message = 'c'): string {
  git(dir, 'add', '-A')
  git(dir, 'commit', '-q', '--allow-empty', '-m', message)
  return git(dir, 'rev-parse', 'HEAD')
}

function homeWithTemplate(): string {
  const home = chainDir()
  put(home, '.rsct/doc-templates/CLAUDE.md.template', TEMPLATE)
  return home
}

const fillSections = (cwd: string) => {
  const text = read(cwd)
  writeFileSync(join(cwd, 'CLAUDE.md'), text.replace(new RegExp(`^\\[${S}([0A-M]) — [^\\n]* inserted here\\]$`, 'gm'), (_m, id: string) => sec(id, `rule ${id} body`).trimEnd()))
}

const block = (anchor: string, env: Record<string, string> = {}, cwd?: string): BlockStep => ({ prompt: P03, anchor, env, ...(cwd !== undefined && { cwd }) })

function uninstallChain(env: Record<string, string>, cwd?: string): ChainStep[] {
  return [
    ...[A.sections, A.placeholder, A.canonical, A.header].map((a) => block(a, env, cwd)),
    block(A.decide, { ...env, CLAUDE_MD_APPLY: '1' }, cwd),
  ]
}

function createSteps(home: string, cwd?: string): ChainStep[] {
  return [
    { prompt: P01, anchor: A.create, preamble: 'APP_NAME=demo', env: { HOME: posix(home) }, ...(cwd !== undefined && { cwd }) },
    { node: (dir) => fillSections(cwd ? join(dir, cwd) : dir) },
  ]
}

const decision = (out: string) => (out.replace(/\r/g, '').match(/^CLAUDE_MD_DECISION=(.*)$/m) ?? [])[1] ?? ''

function sh(cwd: string, script: string): string {
  return execFileSync(bashBin(), ['-c', script], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, MSYS: 'winsymlinks:sys' },
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}
const link = (cwd: string, target: string, name: string) => sh(cwd, `ln -s '${target}' '${name}'`)
const isLink = (cwd: string, name: string) => sh(cwd, `if [ -L '${name}' ]; then echo yes; else echo no; fi`) === 'yes'

describe.skipIf(!READY)('Phase 4.2 excises sections by column-1 marker pairs', () => {
  const excise = (content: string, env: Record<string, string> = {}) => {
    const dir = chainDir()
    put(dir, 'CLAUDE.md', content)
    const r = runBlockIn(ROOT, dir, block(A.sections, env))
    return { dir, r }
  }

  it('framework sections go whole, hashed or not, and the text around them stays', () => {
    const { dir, r } = excise(`# Mine\n\nbefore\n\n${sec('A', 'rule a')}\n${sec('B', 'rule b', 'migrated-from-ptbr', 'a'.repeat(64))}\nafter\n`)
    expect(r.exit, r.out).toBe(0)
    expect(read(dir)).toBe('# Mine\n\nbefore\n\n\n\nafter\n')
  })

  it('a body that is the developer text keeps its lines, only the markers go', () => {
    const body = `${sec('C', 'kept c', 'migrated-from-ptbr-preserved')}${sec('D', 'kept d', 'hand-merged')}${sec('E', 'kept e', null)}${sec('F', 'kept f', 'future-kind')}`
    const { dir, r } = excise(`# Mine\n${body}`)
    expect(r.exit, r.out).toBe(0)
    expect(read(dir)).toBe('# Mine\nkept c\nkept d\nkept e\nkept f\n')
    expect(r.out).toContain(`KEPT_BODY ${S}C (source=migrated-from-ptbr-preserved`)
    expect(r.out).toContain(`KEPT_BODY ${S}E (source=<none>`)
  })

  it('a narrowed scope leaves the other sections with their markers', () => {
    const original = `# Mine\n${sec('F', 'f')}${sec('G', 'g')}`
    const { dir } = excise(original, { SECTIONS_TO_REMOVE: 'F' })
    expect(read(dir)).toBe(`# Mine\n${sec('G', 'g')}`)
  })

  it.each([
    ['a BEGIN inside another section', `x\n<!-- RSCT-${S}A-BEGIN v=1.0.0 source=inserted -->\n<!-- RSCT-${S}B-BEGIN v=1.0.0 source=inserted -->\nb\n<!-- RSCT-${S}B-END -->\n<!-- RSCT-${S}A-END -->\nDEV TAIL\n`],
    ['an END with no BEGIN', `x\n<!-- RSCT-${S}A-END -->\nDEV TAIL\n`],
    ['a BEGIN never closed', `x\n<!-- RSCT-${S}A-BEGIN v=1.0.0 source=inserted -->\nDEV TAIL\nMORE DEV\n`],
  ])('%s stops the block and leaves the file byte for byte', (_name, content) => {
    const { dir, r } = excise(content)
    expect(r.exit).not.toBe(0)
    expect(r.out).toContain('NOT touched')
    expect(read(dir)).toBe(content)
  })

  it('a CLAUDE.md that is not valid UTF-8 text is left byte for byte', () => {
    const dir = chainDir()
    const bytes = Buffer.concat([Buffer.from(`# Mine\n${sec('A', 'rule a')}`, 'utf8'), Buffer.from([0x43, 0x6f, 0x72, 0x61, 0xe7, 0xe3, 0x0a])])
    writeFileSync(join(dir, 'CLAUDE.md'), bytes)
    const r = runBlockIn(ROOT, dir, block(A.sections))
    expect(r.exit).not.toBe(0)
    expect(r.out).toContain('is not valid UTF-8 text')
    expect(readFileSync(join(dir, 'CLAUDE.md')).equals(bytes)).toBe(true)
  })

  it('a marker quoted mid-line is the developer text', () => {
    const content = `# Mine\nWe once saw <!-- RSCT-${S}A-BEGIN v=1.0.0 source=inserted --> in a diff.\n`
    const { dir, r } = excise(content)
    expect(r.exit, r.out).toBe(0)
    expect(read(dir)).toBe(content)
  })

  it('keeps CRLF line endings and a byte-order mark, and a second run changes nothing', () => {
    const content = `${BOM}# Mine\r\n${sec('A', 'rule a').replace(/\n/g, '\r\n')}tail\r\n`
    const dir = chainDir()
    put(dir, 'CLAUDE.md', content)
    runBlocks(ROOT, [block(A.sections), block(A.sections)], { dir })
    expect(read(dir)).toBe(`${BOM}# Mine\r\ntail\r\n`)
  })

  it('leaves a symlinked CLAUDE.md and the file it points to as they are', () => {
    const dir = chainDir()
    const target = `# Shared\n${sec('A', 'rule a')}`
    put(dir, 'shared.md', target)
    link(dir, 'shared.md', 'CLAUDE.md')
    expect(isLink(dir, 'CLAUDE.md')).toBe(true)
    const r = runBlockIn(ROOT, dir, block(A.sections))
    expect(r.out).toContain('is a symbolic link')
    expect(isLink(dir, 'CLAUDE.md')).toBe(true)
    expect(read(dir, 'shared.md')).toBe(target)
  })
})

describe.skipIf(!READY)('Phase 4.2 removes the legacy placeholder of a pre-#66 install that was linked and refreshed', () => {
  it('the heading inside the filled section no longer hides the orphan placeholder below it', () => {
    const filled = '<!-- RSCT-CANONICAL-SOURCE-BEGIN v=1.0.0 -->\n## 0. Canonical architectural source\n\nlinked text\n<!-- RSCT-CANONICAL-SOURCE-END -->\n'
    const legacy = '## 0. Canonical architectural source\n\n<!-- Populated by prompts/02-canonical-source.md -->\n\n<TODO: run 02-canonical-source.md to generate this section>\n'
    const dir = chainDir()
    put(dir, 'CLAUDE.md', `# CLAUDE.md — demo\n\n${REF_BLOCK}\n${filled}\n---\n\n${legacy}\n---\n\nDEV TAIL\n`)
    runBlockIn(ROOT, dir, block(A.placeholder))
    const text = read(dir)
    expect(text).not.toContain('<TODO')
    expect(text).not.toContain('Populated by')
    expect(text).toContain('linked text')
    expect(text.match(/^## 0\. Canonical architectural source$/gm)).toHaveLength(1)
    expect(text).toContain('DEV TAIL')
  })

  it('slot and canonical markers quoted mid-line are the developer text', () => {
    const content = '# Mine\n\nWe write `<!-- RSCT-CANONICAL-SOURCE-SLOT-BEGIN` and\nmy own line\n`<!-- RSCT-CANONICAL-SOURCE-SLOT-END -->` here, and `<!-- RSCT-CANONICAL-SOURCE-BEGIN`\nmore of mine\n`<!-- RSCT-CANONICAL-SOURCE-END -->` too.\n'
    const dir = chainDir()
    put(dir, 'CLAUDE.md', content)
    runBlocks(ROOT, [block(A.placeholder), block(A.canonical)], { dir })
    expect(read(dir)).toBe(content)
  })
})

describe.skipIf(!READY)('Phase 4.3b removes the header lines and the CONVENTIONS-REF pointer', () => {
  const header = (content: string, env: Record<string, string> = {}) => {
    const dir = chainDir()
    put(dir, 'CLAUDE.md', content)
    const r = runBlockIn(ROOT, dir, block(A.header, env))
    return { dir, r }
  }
  const HEAD = '<!-- RSCT_VERSION: 2.20.0 -->\n<!-- RSCT_APP: demo | updated: 2026-10-22 -->\n<!-- Generated by RSCT Framework v1.0.0 -->\n\n'

  it('a CREATE file loses its header and pointer and starts at its heading', () => {
    const { dir, r } = header(`${HEAD}# CLAUDE.md — demo\n\nAI agent operational protocol for this repository.\n\n${REF_BLOCK}\n---\n`)
    expect(r.out).toContain('removed 3 header line(s) and 1 CONVENTIONS-REF pointer(s)')
    expect(read(dir)).toBe('# CLAUDE.md — demo\n\nAI agent operational protocol for this repository.\n\n---\n')
  })

  it.each([
    ['LF', '# Acme API\n\nOur rules.\n'],
    ['CRLF', '# Acme API\r\n\r\nOur rules.\r\n'],
    ['BOM', `${BOM}# Acme API\n\nOur rules.\n`],
    ['no heading', 'just our text\n'],
  ])('undoes the setup pointer byte for byte (%s)', (_name, original) => {
    const dir = chainDir()
    put(dir, 'CLAUDE.md', original)
    runBlocks(ROOT, [{ prompt: P01, anchor: A.stepE }], { dir })
    expect(read(dir)).toContain('<!-- RSCT-CONVENTIONS-REF')
    runBlockIn(ROOT, dir, block(A.header))
    expect(read(dir)).toBe(original)
  })

  it('leaves both while an RSCT section is still in the file', () => {
    const content = `${HEAD}# CLAUDE.md — demo\n\n${REF_BLOCK}${sec('C', 'kept')}`
    const { dir, r } = header(content)
    expect(read(dir)).toBe(content)
    expect(r.out).toContain('kept with them')
  })

  it('keeps a pointer whose text was edited, and says so', () => {
    const edited = REF_BLOCK.replace('consult it before writing new code', 'read it first')
    const { dir, r } = header(`# Mine\n\n${edited}`)
    expect(read(dir)).toBe(`# Mine\n\n${edited}`)
    expect(r.out).toContain('REF_KEPT 1')
  })

  it('a header line quoted later in the file is the developer text', () => {
    const content = '# Mine\n\n<!-- RSCT_VERSION: 2.20.0 -->\n'
    const { dir } = header(content)
    expect(read(dir)).toBe(content)
  })

  it('leaves a symlinked CLAUDE.md and its target as they are, even with no section left', () => {
    const dir = chainDir()
    const target = `${HEAD}# CLAUDE.md — demo\n\n${REF_BLOCK}`
    put(dir, 'shared.md', target)
    link(dir, 'shared.md', 'CLAUDE.md')
    const r = runBlockIn(ROOT, dir, block(A.header))
    expect(r.out).toContain('is a symbolic link')
    expect(isLink(dir, 'CLAUDE.md')).toBe(true)
    expect(read(dir, 'shared.md')).toBe(target)
  })

  it('does nothing when the CLAUDE.md sections are out of scope', () => {
    const content = `${HEAD}# CLAUDE.md — demo\n`
    const { dir } = header(content, { CLAUDE_MD_IN_SCOPE: 'no' })
    expect(read(dir)).toBe(content)
  })
})

describe.skipIf(!READY)('Phase 4.3c decides by git whether CLAUDE.md itself goes', () => {
  function created(mode = 'CREATE', cwd?: string) {
    const dir = chainDir()
    repo(dir)
    if (cwd) put(dir, join(cwd, '.keep'), '')
    put(dir, 'README.md', '# app\n')
    const sha = commit(dir)
    const home = homeWithTemplate()
    runBlocks(ROOT, createSteps(home, cwd), { dir })
    return { dir, sha, env: { SETUP_COMMIT_SHA_BEFORE: sha, MODE_AT_INSTALL: mode } }
  }

  it('a CLAUDE.md that setup created is deleted once only framework text is left', () => {
    const { dir, env } = created()
    const r = runBlocks(ROOT, uninstallChain(env), { dir })
    expect(decision(r.last.out)).toMatch(/^delete \(setup created it/)
    expect(existsSync(join(dir, 'CLAUDE.md'))).toBe(false)
  })

  it('with the conduct sections switched on, the dry run still names the deletion and the uninstall deletes it', () => {
    const dir = chainDir()
    repo(dir)
    put(dir, 'README.md', '# app\n')
    const sha = commit(dir)
    const home = homeWithTemplate()
    for (const f of readdirSync(join(ROOT, 'rules'))) put(home, `.rsct/rules/${f}`, read(join(ROOT, 'rules'), f))
    put(dir, '.rsct.json', '{}\n')
    runBlocks(ROOT, [
      ...createSteps(home),
      { prompt: P01, anchor: 'Phase 4.4c executing canonical conduct-rules switch', env: { HOME: posix(home), CONDUCT_APPLY: '1' } },
    ], { dir })
    for (const id of ['I', 'J', 'K', 'L', 'M']) expect(read(dir), id).toContain(`<!-- RSCT-${S}${id}-BEGIN`)
    const env = { SETUP_COMMIT_SHA_BEFORE: sha, MODE_AT_INSTALL: 'CREATE' }
    expect(decision(runBlockIn(ROOT, dir, block(A.decide, env)).out)).toMatch(/^delete \(setup created it/)
    const r = runBlocks(ROOT, uninstallChain(env), { dir })
    expect(decision(r.last.out)).toMatch(/^delete \(setup created it/)
    expect(existsSync(join(dir, 'CLAUDE.md'))).toBe(false)
  })

  it('the Phase 1 dry run names the deletion and changes nothing', () => {
    const { dir, env } = created()
    const before = read(dir)
    const r = runBlockIn(ROOT, dir, block(A.decide, env))
    expect(decision(r.out)).toMatch(/^delete /)
    expect(read(dir)).toBe(before)
  })

  it('keeps the file while a section the developer kept is still in it', () => {
    const { dir, env } = created()
    const r = runBlocks(ROOT, uninstallChain({ ...env, SECTIONS_TO_REMOVE: '0 A B D E F G H' }), { dir })
    expect(decision(r.last.out)).toMatch(/^keep \(RSCT text you kept/)
    expect(read(dir)).toContain(`<!-- RSCT-${S}C-BEGIN`)
  })

  it('keeps the file when setup_commit_sha_before is not a readable commit', () => {
    for (const sha of ['INITIAL', 'not-a-hash', 'f'.repeat(40)]) {
      const { dir, env } = created()
      const r = runBlocks(ROOT, uninstallChain({ ...env, SETUP_COMMIT_SHA_BEFORE: sha }), { dir })
      expect(decision(r.last.out), sha).toMatch(/^keep \(git cannot prove/)
      expect(existsSync(join(dir, 'CLAUDE.md')), sha).toBe(true)
    }
  })

  it('keeps the text a developer added after setup', () => {
    const { dir, env } = created()
    writeFileSync(join(dir, 'CLAUDE.md'), `${read(dir)}\nOur own rule.\n`)
    const r = runBlocks(ROOT, uninstallChain(env), { dir })
    expect(decision(r.last.out)).toMatch(/^keep \(your text is in it\)/)
    expect(read(dir)).toContain('Our own rule.')
    expect(read(dir)).not.toContain('RSCT')
  })

  it('in UPDATE mode a heading the developer wrote is the developer text', () => {
    const dir = chainDir()
    repo(dir)
    const sha = commit(dir)
    put(dir, 'CLAUDE.md', `# CLAUDE.md\n\n${sec('A', 'rule a')}`)
    const r = runBlocks(ROOT, uninstallChain({ SETUP_COMMIT_SHA_BEFORE: sha, MODE_AT_INSTALL: 'UPDATE' }), { dir })
    expect(decision(r.last.out)).toMatch(/^keep /)
    expect(read(dir)).toBe('# CLAUDE.md\n\n')
  })

  it('offers to restore a CLAUDE.md that an older CREATE replaced, and restores it on request', () => {
    const mine = '# Our project\n\nOur rules, written before RSCT.\n'
    for (const choice of ['keep', 'restore']) {
      const dir = chainDir()
      repo(dir)
      put(dir, 'CLAUDE.md', mine)
      const sha = commit(dir)
      rmSync(join(dir, 'CLAUDE.md'))
      runBlocks(ROOT, createSteps(homeWithTemplate()), { dir })
      const r = runBlocks(ROOT, uninstallChain({ SETUP_COMMIT_SHA_BEFORE: sha, MODE_AT_INSTALL: 'CREATE', CLAUDE_MD_RESTORE: choice }), { dir })
      expect(decision(r.last.out), choice).toMatch(/^restore-offer /)
      if (choice === 'restore') expect(read(dir)).toBe(mine)
      else expect(read(dir)).not.toContain('Our rules')
    }
  })

  it('a CLAUDE.md the developer had, made of template-like lines only, is not mistaken for leftovers', () => {
    const dir = chainDir()
    repo(dir)
    put(dir, 'CLAUDE.md', '# CLAUDE.md\n\n---\n')
    const sha = commit(dir)
    writeFileSync(join(dir, 'CLAUDE.md'), `# CLAUDE.md\n\n---\n${sec('A', 'rule a')}`)
    const r = runBlocks(ROOT, uninstallChain({ SETUP_COMMIT_SHA_BEFORE: sha, MODE_AT_INSTALL: 'UPDATE' }), { dir })
    expect(decision(r.last.out)).toMatch(/^keep \(you had a CLAUDE.md before setup\)/)
    expect(read(dir)).toBe('# CLAUDE.md\n\n---\n')
  })

  it('never deletes a CLAUDE.md that existed before an UPDATE setup', () => {
    const dir = chainDir()
    repo(dir)
    put(dir, 'CLAUDE.md', '# Ours\n')
    const sha = commit(dir)
    writeFileSync(join(dir, 'CLAUDE.md'), `# Ours\n${sec('A', 'rule a')}`)
    const r = runBlocks(ROOT, uninstallChain({ SETUP_COMMIT_SHA_BEFORE: sha, MODE_AT_INSTALL: 'UPDATE' }), { dir })
    expect(decision(r.last.out)).toMatch(/^keep \(/)
    expect(read(dir)).toBe('# Ours\n')
  })

  it('in a monorepo package it reads the package CLAUDE.md at that commit, never the root one', () => {
    const dir = chainDir()
    repo(dir)
    put(dir, 'CLAUDE.md', '# Root rules of the monorepo\n')
    put(dir, 'packages/api/package.json', '{}\n')
    const sha = commit(dir)
    runBlocks(ROOT, createSteps(homeWithTemplate(), 'packages/api'), { dir })
    const r = runBlocks(ROOT, uninstallChain({ SETUP_COMMIT_SHA_BEFORE: sha, MODE_AT_INSTALL: 'CREATE' }, 'packages/api'), { dir })
    expect(decision(r.last.out)).toMatch(/^delete \(setup created it/)
    expect(existsSync(join(dir, 'packages/api/CLAUDE.md'))).toBe(false)
    expect(read(dir)).toBe('# Root rules of the monorepo\n')
  })

  it('in a monorepo package it judges the package leftovers at that commit, not the root file of the same name', () => {
    const dir = chainDir()
    repo(dir)
    put(dir, 'CLAUDE.md', '# Root rules of the monorepo\n')
    put(dir, 'packages/api/CLAUDE.md', `<!-- RSCT_VERSION: 2.0.0 -->\n<!-- RSCT_APP: demo | updated: 2026-01-01 -->\n<!-- Generated by RSCT Framework v1.0.0 -->\n\n# CLAUDE.md — demo\n\n${REF_BLOCK}\n---\n`)
    const sha = commit(dir)
    writeFileSync(join(dir, 'packages/api/CLAUDE.md'), `${read(dir, 'packages/api/CLAUDE.md')}\n${sec('A', 'rule a')}`)
    const r = runBlocks(ROOT, uninstallChain({ SETUP_COMMIT_SHA_BEFORE: sha, MODE_AT_INSTALL: 'UPDATE' }, 'packages/api'), { dir })
    expect(decision(r.last.out)).toMatch(/^delete \(it held only framework text before setup/)
    expect(existsSync(join(dir, 'packages/api/CLAUDE.md'))).toBe(false)
    expect(read(dir)).toBe('# Root rules of the monorepo\n')
  })

  it('in a linked worktree it reads the commit through the shared repository', () => {
    const main = chainDir()
    repo(main)
    put(main, 'README.md', '# app\n')
    const sha = commit(main)
    const linked = join(chainDir(), 'linked')
    git(main, 'worktree', 'add', '-q', '-b', 'side', linked)
    runBlocks(ROOT, createSteps(homeWithTemplate()), { dir: linked })
    const r = runBlocks(ROOT, uninstallChain({ SETUP_COMMIT_SHA_BEFORE: sha, MODE_AT_INSTALL: 'CREATE' }), { dir: linked })
    expect(decision(r.last.out)).toMatch(/^delete /)
    expect(existsSync(join(linked, 'CLAUDE.md'))).toBe(false)
  })

  it('no block of the chain changes, replaces or deletes a symlinked CLAUDE.md', () => {
    const { dir, env } = created()
    const target = `${read(dir)}\n<!-- RSCT-CANONICAL-SOURCE-BEGIN v=1.0.0 -->\n## 0. Canonical architectural source\n\nlinked\n<!-- RSCT-CANONICAL-SOURCE-END -->\n`
    writeFileSync(join(dir, 'real.md'), target)
    rmSync(join(dir, 'CLAUDE.md'))
    link(dir, 'real.md', 'CLAUDE.md')
    const r = runBlocks(ROOT, uninstallChain(env), { dir })
    expect(decision(r.last.out)).toMatch(/^keep \(a symbolic link/)
    expect(isLink(dir, 'CLAUDE.md')).toBe(true)
    expect(read(dir, 'real.md')).toBe(target)
  })

  it('keeps the file when git cannot hand over the CLAUDE.md it has at that commit', () => {
    const dir = chainDir()
    repo(dir)
    put(dir, 'CLAUDE.md', '# Ours\nour rules\n')
    const sha = commit(dir)
    const blob = git(dir, 'rev-parse', `${sha}:CLAUDE.md`)
    const object = join(dir, '.git', 'objects', blob.slice(0, 2), blob.slice(2))
    chmodSync(object, 0o644)
    rmSync(object)
    rmSync(join(dir, 'CLAUDE.md'))
    runBlocks(ROOT, createSteps(homeWithTemplate()), { dir })
    const env = { SETUP_COMMIT_SHA_BEFORE: sha, MODE_AT_INSTALL: 'CREATE' }
    const r = runBlocks(ROOT, uninstallChain(env), { dir })
    expect(decision(r.last.out)).toMatch(/^keep \(git cannot prove/)
    expect(existsSync(join(dir, 'CLAUDE.md'))).toBe(true)
  })
})

describe.skipIf(!READY)('an upgrade cleans what an older uninstall left behind', () => {
  function leftovers(extra = '') {
    const dir = chainDir()
    repo(dir)
    runBlocks(ROOT, [...createSteps(homeWithTemplate()), block(A.sections), block(A.placeholder), block(A.canonical)], { dir })
    if (extra) writeFileSync(join(dir, 'CLAUDE.md'), `${read(dir)}${extra}`)
    const sha = commit(dir, 'left by an older uninstall')
    expect(read(dir)).toContain('<!-- RSCT_VERSION:')
    expect(read(dir)).toContain('<!-- RSCT-CONVENTIONS-REF')
    runBlocks(ROOT, [
      { prompt: P01, anchor: A.stepD, preamble: 'APP_NAME=demo' },
      { prompt: P01, anchor: A.stepE },
      { node: (d) => writeFileSync(join(d, 'CLAUDE.md'), `${read(d)}\n${sec('A', 'rule a')}${sec('B', 'rule b')}`) },
    ], { dir })
    return { dir, env: { SETUP_COMMIT_SHA_BEFORE: sha, MODE_AT_INSTALL: 'UPDATE' } }
  }

  it('a file that held only those leftovers goes once the new setup is uninstalled', () => {
    const { dir, env } = leftovers()
    const r = runBlocks(ROOT, uninstallChain(env), { dir })
    expect(decision(r.last.out)).toMatch(/^delete \(it held only framework text before setup/)
    expect(existsSync(join(dir, 'CLAUDE.md'))).toBe(false)
  })

  it('the developer text written into those leftovers stays, and every RSCT line goes', () => {
    const { dir, env } = leftovers('\nOur own rule.\n')
    const r = runBlocks(ROOT, uninstallChain(env), { dir })
    expect(decision(r.last.out)).toMatch(/^keep /)
    const text = read(dir)
    expect(text).toContain('Our own rule.')
    expect(text).not.toMatch(/RSCT/)
  })
})

describe.skipIf(!READY)('Phase 4.6 turns canonical_source_added off in a kept .rsct.json', () => {
  const splice = (content: string) => {
    const dir = chainDir()
    put(dir, '.rsct.json', content)
    const r = runBlockIn(ROOT, dir, block(A.splice))
    return { dir, r }
  }

  it('changes that one value and keeps every other byte, CRLF and BOM included', () => {
    const content = `${BOM}{\r\n  "install": {\r\n    "mode":   "CREATE",\r\n    "canonical_source_added" :  true,\r\n    "x": 1\r\n  }\r\n}\r\n`
    const { dir, r } = splice(content)
    expect(r.out).toContain('set to false')
    expect(read(dir, '.rsct.json')).toBe(content.replace('"canonical_source_added" :  true', '"canonical_source_added" :  false'))
  })

  it.each([
    ['absent', '{ "install": { "canonical_source_added": false } }\n'],
    ['twice', '{ "a": { "canonical_source_added": true }, "b": { "canonical_source_added": true } }\n'],
  ])('refuses when the true value is %s', (_name, content) => {
    const { dir, r } = splice(content)
    expect(read(dir, '.rsct.json')).toBe(content)
    expect(r.out).toContain('NOT changed')
  })
})

describe.skipIf(!READY)('a kept audit log stays out of git after the .gitignore block goes', () => {
  const INSTALLED_BLOCK = '# RSCT-BEGIN v=1.0.0 source=01-setup.md/4.4b\nplan_*.md\n.rsct/audit.log\n# RSCT-END\n'

  it('writes the same ignore file the server writes, and git then sees nothing under .rsct/', () => {
    const dir = chainDir()
    repo(dir)
    put(dir, '.gitignore', `node_modules/\n\n${INSTALLED_BLOCK}`)
    put(dir, '.rsct/audit.log', '{"event":"x"}\n')
    commit(dir)
    expect(git(dir, 'ls-files', '.rsct')).toBe('')
    runBlocks(ROOT, [block(A.gitignore), block(A.protect)], { dir })
    expect(read(dir, '.gitignore')).toBe('node_modules/\n')
    expect(read(dir, '.rsct/.gitignore')).toBe(SHARED_STATE_IGNORE)
    const status = git(dir, 'status', '--porcelain', '--untracked-files=all')
    expect(status).not.toContain('.rsct')
  })

  it('never replaces an ignore file that is already there, and writes none without a log', () => {
    const dir = chainDir()
    put(dir, '.rsct/audit.log', 'x\n')
    put(dir, '.rsct/.gitignore', 'mine\n')
    runBlockIn(ROOT, dir, block(A.protect))
    expect(read(dir, '.rsct/.gitignore')).toBe('mine\n')
    const empty = chainDir()
    mkdirSync(join(empty, '.rsct'))
    runBlockIn(ROOT, empty, block(A.protect))
    expect(existsSync(join(empty, '.rsct', '.gitignore'))).toBe(false)
  })
})

describe.skipIf(!READY)('Phase 4.8 prunes only what is empty', () => {
  it('removes the RSCT ignore file when it is the last file, then .rsct/ and an empty .claude/', () => {
    const dir = chainDir()
    put(dir, '.rsct/.gitignore', SHARED_STATE_IGNORE)
    mkdirSync(join(dir, '.claude'))
    runBlockIn(ROOT, dir, block(A.prune))
    expect(existsSync(join(dir, '.rsct'))).toBe(false)
    expect(existsSync(join(dir, '.claude'))).toBe(false)
  })

  it('keeps the ignore file next to a kept log, an edited ignore file, and a .claude/ with files', () => {
    const dir = chainDir()
    put(dir, '.rsct/.gitignore', SHARED_STATE_IGNORE)
    put(dir, '.rsct/audit.log', 'x\n')
    put(dir, '.claude/commands/mine.md', 'x\n')
    runBlockIn(ROOT, dir, block(A.prune))
    expect(read(dir, '.rsct/.gitignore')).toBe(SHARED_STATE_IGNORE)
    expect(existsSync(join(dir, '.claude/commands/mine.md'))).toBe(true)
    const edited = chainDir()
    put(edited, '.rsct/.gitignore', `${SHARED_STATE_IGNORE}mine\n`)
    runBlockIn(ROOT, edited, block(A.prune))
    expect(read(edited, '.rsct/.gitignore')).toBe(`${SHARED_STATE_IGNORE}mine\n`)
  })

  it('keeps the session records and the ignore file that hides them from git (#165)', () => {
    const dir = chainDir()
    repo(dir)
    commit(dir)
    put(dir, '.rsct/memory/.gitignore', '*\n')
    put(dir, '.rsct/memory/sessions/20261219-172005-main.md', 'a record\n')
    const r = runBlockIn(ROOT, dir, block(A.prune))
    expect(r.out).toContain('kept .rsct/memory/ and what is in it, still out of git')
    expect(read(dir, '.rsct/memory/sessions/20261219-172005-main.md')).toBe('a record\n')
    expect(git(dir, 'status', '--porcelain', '--untracked-files=all')).toBe('')
    put(dir, '.rsct/memory/.gitignore', '!*.md\n')
    const open = runBlockIn(ROOT, dir, { ...block(A.prune), preamble: 'exec 2>&1' })
    expect(open.out).toContain('git does not confirm that it ignores the folder')
    expect(open.out).not.toContain('still out of git')
  })

  it('removes a memory folder that holds no record, and leaves one with a file of the developer (#165)', () => {
    const dir = chainDir()
    put(dir, '.rsct/memory/.gitignore', '*\r\n')
    mkdirSync(join(dir, '.rsct/memory/sessions'))
    runBlockIn(ROOT, dir, block(A.prune))
    expect(existsSync(join(dir, '.rsct'))).toBe(false)
    const bare = chainDir()
    mkdirSync(join(bare, '.rsct/memory/sessions'), { recursive: true })
    put(bare, '.rsct/.gitignore', SHARED_STATE_IGNORE)
    const r = runBlockIn(ROOT, bare, { ...block(A.prune), preamble: 'exec 2>&1' })
    expect(existsSync(join(bare, '.rsct'))).toBe(false)
    expect(r.out).not.toContain('memory/.gitignore:')
    const own = chainDir()
    repo(own)
    commit(own)
    put(own, '.rsct/memory/.gitignore', '*\n')
    put(own, '.rsct/memory/notes.md', 'mine\n')
    mkdirSync(join(own, '.rsct/memory/sessions'))
    runBlockIn(ROOT, own, block(A.prune))
    expect(read(own, '.rsct/memory/notes.md')).toBe('mine\n')
    expect(git(own, 'status', '--porcelain', '--untracked-files=all')).toBe('')
    const edited = chainDir()
    put(edited, '.rsct/memory/.gitignore', 'mine\n')
    runBlockIn(ROOT, edited, block(A.prune))
    expect(read(edited, '.rsct/memory/.gitignore')).toBe('mine\n')
  })

  it.skipIf(process.platform === 'win32')('leaves a memory folder that is a link, and what it points to (#165)', () => {
    const dir = chainDir()
    const target = chainDir()
    put(target, '.gitignore', '*\n')
    mkdirSync(join(target, 'sessions'))
    mkdirSync(join(dir, '.rsct'))
    symlinkSync(target, join(dir, '.rsct/memory'))
    runBlockIn(ROOT, dir, block(A.prune))
    expect(read(target, '.gitignore')).toBe('*\n')
    expect(existsSync(join(target, 'sessions'))).toBe(true)
    expect(existsSync(join(dir, '.rsct/memory'))).toBe(true)
  })
})

describe.skipIf(!READY)('Phase 4.4b of the uninstall removes only the RSCT block', () => {
  it('keeps the developer lines of a CRLF .gitignore', () => {
    const dir = chainDir()
    put(dir, '.gitignore', 'dist/\r\n\r\n# RSCT-BEGIN v=1.0.0 source=01-setup.md/4.4b\r\nplan_*.md\r\n# RSCT-END\r\nmine.txt\r\n')
    runBlockIn(ROOT, dir, block(A.gitignore))
    expect(read(dir, '.gitignore')).toBe('dist/\nmine.txt\n')
  })
})

describe.skipIf(!READY)('Phase 1.1 lists what an earlier install left, and writes nothing', () => {
  it('counts each leftover and leaves every file as it was', () => {
    const dir = chainDir()
    put(dir, 'CLAUDE.md', `<!-- RSCT_VERSION: 2.0.0 -->\n# CLAUDE.md — demo\n${REF_BLOCK}`)
    put(dir, 'documentation/decisions.md', '<!-- RSCT-GENERATED v=1.0.0 -->\nbody\n')
    put(dir, 'documentation/mine.md', 'mine\n')
    put(dir, '.rsct/audit.log', 'x\n')
    put(dir, '.gitignore', '# RSCT-BEGIN v=1.0.0 source=01-setup.md/4.4b\n# RSCT-END\n')
    const snapshot = () => readdirSync(dir, { recursive: true }).map(String).sort().map((f) => {
      const p = join(dir, f)
      return lstatSync(p).isFile() ? `${f}:${readFileSync(p, 'utf8')}` : f
    })
    const before = snapshot()
    const r = runBlockIn(ROOT, dir, block(A.leftovers))
    expect(r.out).toMatch(/^LEFTOVERS=4$/m)
    expect(r.out).toContain('LEFT CLAUDE.md: 1 RSCT marker line(s), 1 RSCT header line(s)')
    expect(r.out).not.toContain('mine.md')
    expect(snapshot()).toEqual(before)
  })

  it('reports nothing in a project with no leftovers', () => {
    const dir = chainDir()
    put(dir, 'CLAUDE.md', '# Mine\n')
    expect(runBlockIn(ROOT, dir, block(A.leftovers)).out).toMatch(/^LEFTOVERS=0$/m)
  })
})

describe.skipIf(!READY)('Phase 1.3 says whether git keeps a copy of what goes', () => {
  const scan = (dir: string, env: Record<string, string> = {}) =>
    (runBlockIn(ROOT, dir, block(A.scan, env)).out.match(/^CLAUDE_MD_GIT=(\S+)/m) ?? [])[1]

  it('committed, uncommitted, untracked, ignored and no git', () => {
    const dir = chainDir()
    repo(dir)
    put(dir, 'CLAUDE.md', `# Mine\n${sec('C', 'c', 'hand-merged')}`)
    expect(scan(dir)).toBe('untracked')
    commit(dir)
    expect(scan(dir)).toBe('committed')
    writeFileSync(join(dir, 'CLAUDE.md'), '# Mine, edited\n')
    expect(scan(dir)).toBe('uncommitted')
    const ignored = chainDir()
    repo(ignored)
    put(ignored, '.gitignore', 'CLAUDE.md\n')
    put(ignored, 'CLAUDE.md', '# Mine\n')
    expect(scan(ignored)).toBe('ignored')
    const plain = chainDir()
    put(plain, 'CLAUDE.md', '# Mine\n')
    expect(scan(plain, { GIT_CEILING_DIRECTORIES: posix(dirname(plain)) })).toBe('no-git')
  })

  it('names the sections whose body is the developer text', () => {
    const dir = chainDir()
    put(dir, 'CLAUDE.md', `${sec('A', 'a')}${sec('C', 'c', 'hand-merged')}`)
    const out = runBlockIn(ROOT, dir, block(A.scan)).out
    expect(out).toContain(`SECTION ${S}A source=inserted — framework text, removed whole`)
    expect(out).toContain(`SECTION ${S}C source=hand-merged — your text: markers removed, body kept`)
  })
})

describe.skipIf(!READY)('Phase 1.6 finds the shared state where the server puts it', () => {
  function bashAnchor(project: string, preamble = '', env: Record<string, string> = {}) {
    const r = runBlockIn(ROOT, chainDir(), { ...block(A.shared, env), preamble: `${preamble}\ncd '${posix(project)}' || exit 9` })
    const out = r.out
    const m = out.replace(/\r/g, '').match(/^SHARED_STATE=(\S+)(?: (.+))?$/m)
    if (!m) throw new Error(`no SHARED_STATE line in:\n${out}`)
    expect(r.exit, out).toBe(0)
    return { status: m[1]!, root: m[2] ?? null }
  }
  function expectSame(project: string, env: Record<string, string> = {}) {
    clearAnchorCache()
    const saved = process.env.GIT_CEILING_DIRECTORIES
    if (env.GIT_CEILING_DIRECTORIES) process.env.GIT_CEILING_DIRECTORIES = env.GIT_CEILING_DIRECTORIES
    try {
      const server = anchorFor(project)
      const shell = bashAnchor(project, '', env)
      expect(shell.status, project).toBe(server.status)
      if (server.status === 'relocated') expect(canonicalPath(shell.root!)).toBe(canonicalPath(server.root))
      return server.status
    } finally {
      if (saved === undefined) delete process.env.GIT_CEILING_DIRECTORIES
      else process.env.GIT_CEILING_DIRECTORIES = saved
      clearAnchorCache()
    }
  }

  function expectSameUnavailable(project: string): string {
    clearAnchorCache()
    const server = anchorFor(project)
    clearAnchorCache()
    const shell = bashAnchor(project)
    expect(shell.status, project).toBe(server.status)
    return shell.status
  }

  it('agrees with lib/repo-anchor.ts on every layout', () => {
    const box = chainDir()
    const plain = join(box, 'plain')
    repo(plain)
    commit(plain)
    expect(expectSame(plain)).toBe('same')

    const mono = join(box, 'mono')
    repo(mono)
    put(mono, 'packages/api/package.json', '{}\n')
    commit(mono)
    expect(expectSame(join(mono, 'packages/api'))).toBe('relocated')

    const host = join(box, 'host')
    repo(host)
    put(host, 'tools/proj/.rsct.json', '{}\n')
    commit(host)
    expect(expectSame(join(host, 'tools/proj'))).toBe('relocated')

    const inner = join(host, 'vendor', 'own')
    repo(inner)
    commit(inner)
    expect(expectSame(inner)).toBe('same')

    const linked = join(box, 'linked')
    git(plain, 'worktree', 'add', '-q', '-b', 'side', linked)
    expect(expectSame(linked)).toBe('relocated')

    const loose = join(box, 'loose')
    mkdirSync(loose)
    expect(expectSame(loose, { GIT_CEILING_DIRECTORIES: posix(box) })).toBe('not-applicable')

    const named = join(box, 'worktrees', 'app')
    repo(named)
    commit(named)
    expect(expectSame(named)).toBe('same')
  })

  function withServerEnv<T>(env: Record<string, string>, run: () => T): T {
    const saved: Record<string, string | undefined> = {}
    for (const key of Object.keys(env)) {
      saved[key] = process.env[key]
      process.env[key] = env[key]
    }
    clearAnchorCache()
    try {
      return run()
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
      clearAnchorCache()
    }
  }
  const stopLine = /^\s*STOP: git could not confirm which repository this folder belongs to, .* Nothing was changed\. Fix git and run \/rsct-uninstall again\.$/m
  const trustLine = /^\s*git refuses a folder that another user owns: add the folder git names to git's safe\.directory only if you trust its owner\.$/m

  it('stops with the words of git when git refuses the repository, like the server', () => {
    const dir = chainDir()
    repo(dir)
    commit(dir)
    put(dir, '.rsct/audit.log', 'x\n')
    const env = { GIT_TEST_ASSUME_DIFFERENT_OWNER: '1' }
    const probe = spawnSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: dir, encoding: 'utf8', env: { ...process.env, ...env } })
    expect(probe.status, 'the fixture itself: git did not refuse the repository').not.toBe(0)
    expect(probe.stderr).toContain('detected dubious ownership')
    const server = withServerEnv(env, () => anchorFor(dir))
    expect(server.status).toBe('unavailable')
    const r = runBlockIn(ROOT, dir, block(A.shared, env))
    const out = r.out.replace(/\r/g, '')
    expect(r.exit, out).toBe(0)
    expect(out, 'mutation: a refused repository read as outside git').toMatch(/^SHARED_STATE=unavailable$/m)
    expect(out, 'mutation: the words of git left out').toMatch(/^\s*GIT_SAID fatal: detected dubious ownership in repository at /m)
    expect(out, 'mutation: the uninstall told to go on').toMatch(stopLine)
    expect(out, 'mutation: the safe.directory hint left out').toMatch(trustLine)
    expect(out).not.toContain("'*'")
    expect(out, 'mutation: the shared files listed while git fails').not.toMatch(/SHARED_FILE|OLD_COPY|UNCONFIRMED_ENTRIES|SHARED_WITH_WORKTREES/)
    expect(read(dir, '.rsct/audit.log')).toBe('x\n')
  })

  it('stops without the safe.directory hint when git finds no work tree, like the server', () => {
    const dir = chainDir()
    repo(dir)
    commit(dir)
    const inside = join(dir, '.git')
    expect(expectSameUnavailable(inside), 'mutation: a folder without a work tree read as outside git').toBe('unavailable')
    const out = runBlockIn(ROOT, inside, block(A.shared)).out.replace(/\r/g, '')
    expect(out).toMatch(stopLine)
    expect(out, 'mutation: the safe.directory hint shown for every failure').not.toMatch(trustLine)
  })

  it('stops when the .git file of a worktree points to a folder that is gone, like the server', () => {
    const dir = chainDir()
    writeFileSync(join(dir, '.git'), `gitdir: ${posix(join(chainDir(), 'gone'))}\n`)
    expect(expectSameUnavailable(dir), 'mutation: a git failure other than the discovery message read as outside git').toBe('unavailable')
  })

  it('stops when git names a GIT_DIR that is gone, in words that start like the discovery message, like the server', () => {
    const dir = chainDir()
    const env = { GIT_DIR: posix(join(chainDir(), 'gone')) }
    const server = withServerEnv(env, () => anchorFor(dir))
    expect(server.status, 'the fixture itself is not a failure for the server').toBe('unavailable')
    const r = runBlockIn(ROOT, dir, block(A.shared, env))
    const out = r.out.replace(/\r/g, '')
    expect(out, 'the fixture itself: git did not name the missing GIT_DIR').toMatch(/^\s*GIT_SAID fatal: not a git repository: /m)
    expect(out, 'mutation: any "not a git repository" read as outside git').toMatch(/^SHARED_STATE=unavailable$/m)
  })

  it('reads the discovery message on any line of git, and only with exit 128', () => {
    const dir = chainDir()
    const discovery = "printf 'warning: a note first\\nfatal: not a git repository (or any of the parent directories): .git\\n' >&2"
    const later = bashAnchor(dir, `git() { ${discovery}; return 128; }`)
    expect(later.status, 'mutation: only the first line of git read for the discovery message').toBe('not-applicable')
    const other = bashAnchor(dir, `git() { ${discovery}; return 1; }`)
    expect(other.status, 'mutation: the exit code of git not checked').toBe('unavailable')
  })

  it('stops when git answers in a form it cannot read', () => {
    const dir = chainDir()
    repo(dir)
    commit(dir)
    const three = bashAnchor(dir, 'git() { case "$*" in *--show-toplevel*) printf \'true\\n.git\\n.git\\n\' ;; *) command git "$@" ;; esac; }')
    expect(three.status, 'mutation: a missing top line accepted').toBe('unavailable')
    const word = bashAnchor(dir, `git() { case "$*" in *--show-toplevel*) printf 'yes\\n.git\\n.git\\n%s\\n' '${posix(dir)}' ;; *) command git "$@" ;; esac; }`)
    expect(word.status, 'mutation: a first line other than true accepted').toBe('unavailable')
    const gone = bashAnchor(dir, `git() { case "$*" in *--show-toplevel*) printf 'true\\n.git\\ngone-common\\n%s\\n' '${posix(dir)}' ;; *) command git "$@" ;; esac; }`)
    expect(gone.status, 'mutation: a common folder that does not exist accepted').toBe('unavailable')
    const noDir = bashAnchor(dir, `git() { case "$*" in *--show-toplevel*) printf 'true\\ngone-dir\\n.git\\n%s\\n' '${posix(dir)}' ;; *) command git "$@" ;; esac; }`)
    expect(noDir.status, 'mutation: a git folder that does not exist accepted').toBe('unavailable')
    const blank = bashAnchor(dir, `git() { case "$*" in *--show-toplevel*) printf 'true\\n\\n.git\\n%s\\n' '${posix(dir)}' ;; *) command git "$@" ;; esac; }`)
    expect(blank.status, 'mutation: an empty line from git read as the project folder').toBe('unavailable')
    const five = bashAnchor(dir, `git() { case "$*" in *--show-toplevel*) printf 'true\\n.git\\n.git\\n%s\\nmore\\n' '${posix(dir)}' ;; *) command git "$@" ;; esac; }`)
    expect(five.status, 'mutation: the number of lines git printed not checked').toBe('unavailable')
    const noTree = bashAnchor(dir, `git() { case "$*" in *--show-toplevel*) printf 'false\\n.git\\n.git\\n%s\\n' '${posix(dir)}' ;; *) command git "$@" ;; esac; }`)
    expect(noTree.status, 'mutation: a folder without a work tree read as outside git').toBe('unavailable')
  })

  it('stops when git cannot list the worktrees, in a linked worktree and in the main one', () => {
    const main = chainDir()
    repo(main)
    commit(main)
    const linked = join(chainDir(), 'linked')
    git(main, 'worktree', 'add', '-q', '-b', 'side', linked)
    const failing = 'git() { case "$1" in worktree) echo "fatal: cannot list" >&2; return 128 ;; esac; command git "$@"; }'
    const fromLinked = runBlockIn(ROOT, chainDir(), { ...block(A.shared), preamble: `${failing}\ncd '${posix(linked)}' || exit 9` })
    const linkedOut = fromLinked.out.replace(/\r/g, '')
    expect(linkedOut, 'mutation: the main worktree guessed from the common folder').toMatch(/^SHARED_STATE=unavailable$/m)
    expect(linkedOut).toMatch(/^\s*GIT_SAID fatal: cannot list$/m)
    expect(linkedOut).toMatch(stopLine)
    const fromMain = bashAnchor(main, failing)
    expect(fromMain.status, 'mutation: the worktree count read as zero when git fails').toBe('unavailable')
  })

  const passedLine = /^\s*git passed over the \.git named above: check whether that folder should be a repository and whether git can read it\.$/m
  function expectSameFolder(project: string, env: Record<string, string> = {}): { status: string; at: string | null; out: string } {
    const server = withServerEnv(env, () => anchorFor(project))
    const r = runBlockIn(ROOT, chainDir(), { ...block(A.shared, env), preamble: `cd '${posix(project)}' || exit 9` })
    const out = r.out.replace(/\r/g, '')
    expect(r.exit, out).toBe(0)
    const status = out.match(/^SHARED_STATE=(\S+)/m)?.[1]
    expect(status, out).toBe(server.status)
    const at = out.match(/^\s*UNUSED_GIT (.+)$/m)?.[1] ?? null
    if (server.status === 'unavailable' && server.cause === 'unused_git') {
      expect(at, out).not.toBeNull()
      expect(server.detail, 'mutation: another folder named than the one the server names').toContain(`a .git at ${at} that git did not use`)
      expect(out, 'mutation: the folder named as words of git').not.toMatch(/GIT_SAID/)
      expect(out, 'mutation: the uninstall told to go on').toMatch(stopLine)
      expect(out, 'mutation: the hint for a .git git passed over left out').toMatch(passedLine)
    } else {
      expect(at, out).toBeNull()
      expect(out).not.toMatch(passedLine)
    }
    return { status: status!, at, out }
  }

  it.each(PASSED_OVER_CASES.filter((c) => c.when).map((c) => [c.name, c] as const))('gives the server answer for %s, and names the same folder', (_name, c) => {
    const fixture = c.build(chainDir())
    try {
      const shell = expectSameFolder(fixture.project, fixture.env)
      if (fixture.gitRefused !== undefined) {
        expect(shell.status, `mutation: the refusal of git for ${c.name} read as an answer`).toBe('unavailable')
        expect(shell.out, 'mutation: the words of git left out of the failure').toContain(`GIT_SAID ${fixture.gitRefused}`)
      }
      expect(shell.at, `mutation: ${c.mutation}`).toBe(fixture.unusedAt)
      if (fixture.unusedAt === null && fixture.gitRefused === undefined) expect(shell.status, `mutation: ${c.mutation}`).not.toBe('unavailable')
    } finally {
      fixture.restore?.()
    }
  })

  it.skipIf(process.platform === 'win32')('names a .git FIFO passed over by a git that answers for the repository around it', () => {
    const box = chainDir()
    const outer = join(box, 'outer')
    repo(outer)
    const fifo = join(outer, 'fifo')
    mkdirSync(fifo)
    execFileSync('mkfifo', [join(fifo, '.git')])
    const around = `git() { GIT_DIR='${posix(outer)}/.git' GIT_WORK_TREE='${posix(outer)}' command git "$@"; }`
    const out = runBlockIn(ROOT, chainDir(), { ...block(A.shared), preamble: `${around}\ncd '${posix(fifo)}' || exit 9` }).out.replace(/\r/g, '')
    expect(out, 'mutation: a FIFO not counted as a .git on the way').toMatch(/^SHARED_STATE=unavailable$/m)
    expect(out, 'mutation: a FIFO not counted as a .git on the way').toContain(`UNUSED_GIT ${posix(fifo)}`)
  })

  it('looks at a .git above with git from that folder, and reads a refusal about it as git stopping there', () => {
    const box = chainDir()
    const discovery = "git() { printf 'fatal: not a git repository (or any of the parent directories): .git\\n' >&2; return 128; }"
    const valid = join(box, 'valid')
    repo(valid)
    commit(valid)
    mkdirSync(join(valid, 'sub'))
    expect(bashAnchor(join(valid, 'sub'), discovery).status, 'mutation: the answer of git from the folder above not compared with its .git').toBe('not-applicable')
    const broken = join(box, 'broken')
    put(broken, '.git', 'not a gitfile\n')
    mkdirSync(join(broken, 'sub'))
    expect(bashAnchor(join(broken, 'sub'), discovery).status, 'mutation: git refusing the .git above read as a failure').toBe('not-applicable')
    const empty = join(box, 'empty')
    mkdirSync(join(empty, '.git'), { recursive: true })
    mkdirSync(join(empty, 'sub'))
    const passed = runBlockIn(ROOT, chainDir(), { ...block(A.shared), preamble: `${discovery}\ncd '${posix(join(empty, 'sub'))}' || exit 9` }).out.replace(/\r/g, '')
    expect(passed, 'mutation: git passing over the .git above read as git stopping there').toMatch(/^SHARED_STATE=unavailable$/m)
    expect(passed).toContain(`UNUSED_GIT ${posix(empty)}`)
  })

  it('stops at the mount point git names, without looking at the folder it names', () => {
    const box = chainDir()
    const x = join(box, 'x')
    mkdirSync(join(x, '.git'), { recursive: true })
    const mount = join(x, 'mount')
    const here = join(mount, 'p')
    mkdirSync(here, { recursive: true })
    const fake = `git() { printf 'fatal: not a git repository (or any parent up to mount point %s)\\nStopping at filesystem boundary (GIT_DISCOVERY_ACROSS_FILESYSTEM not set).\\n' '${posix(x)}' >&2; return 128; }`
    expect(bashAnchor(here, fake).status, 'mutation: the folder git names as the mount point looked at').toBe('not-applicable')
    mkdirSync(join(mount, '.git'))
    const below = runBlockIn(ROOT, chainDir(), { ...block(A.shared), preamble: `${fake}\ncd '${posix(here)}' || exit 9` }).out.replace(/\r/g, '')
    expect(below, 'mutation: the walk stops before the folders below the mount point').toContain(`UNUSED_GIT ${posix(mount)}`)
  })

  it.skipIf(process.platform === 'win32')('stops with the words of git when git cannot look at the .git above', () => {
    const box = chainDir()
    const bin = join(box, 'fake-bin')
    mkdirSync(bin)
    writeFileSync(join(bin, 'git'), `#!/bin/sh\ncase "$*" in\n  *--show-toplevel*) printf 'fatal: not a git repository (or any of the parent directories): .git\\n' >&2; exit 128 ;;\n  *) printf 'fatal: something else\\n' >&2; exit 2 ;;\nesac\n`)
    chmodSync(join(bin, 'git'), 0o755)
    const parent = join(box, 'parent')
    mkdirSync(join(parent, '.git'), { recursive: true })
    mkdirSync(join(parent, 'sub'))
    const r = runBlockIn(ROOT, chainDir(), { ...block(A.shared, { PATH: `${bin}:${process.env.PATH ?? ''}` }), preamble: `cd '${posix(join(parent, 'sub'))}' || exit 9` })
    const out = r.out.replace(/\r/g, '')
    expect(out, 'mutation: a probe git could not run read as outside git').toMatch(/^SHARED_STATE=unavailable$/m)
    expect(out, 'mutation: the words of git about the .git above left out').toContain(`GIT_SAID git could not look at the .git at ${posix(parent)}: git said "fatal: something else"`)
    expect(out).toMatch(stopLine)
    expect(out).not.toMatch(passedLine)
  })

  it('stops when node gives no answer it can read, and never keeps what the shell found', () => {
    const dir = chainDir()
    repo(dir)
    commit(dir)
    const missing = runBlockIn(ROOT, chainDir(), { ...block(A.shared), preamble: `node() { return 127; }\ncd '${posix(dir)}' || exit 9` }).out.replace(/\r/g, '')
    expect(missing, 'mutation: the answer of the shell kept without node').toMatch(/^SHARED_STATE=unavailable$/m)
    expect(missing).toContain('GIT_SAID node could not look for a .git that git passed over')
    expect(missing).toMatch(stopLine)
    expect(bashAnchor(dir, 'node() { printf CLEARED; }').status, 'mutation: an answer that only starts like one accepted').toBe('unavailable')
    expect(bashAnchor(dir, 'node() { printf CLEAR; return 1; }').status, 'mutation: the exit code of node not checked').toBe('unavailable')
    for (const bare of ['FOUND ', 'FAILED ']) {
      const out = runBlockIn(ROOT, chainDir(), { ...block(A.shared), preamble: `node() { printf '${bare}'; }\ncd '${posix(dir)}' || exit 9` }).out.replace(/\r/g, '')
      expect(out, `mutation: "${bare}" with nothing after it read as an answer`).toContain('GIT_SAID node could not look for a .git that git passed over')
    }
    expect(bashAnchor(dir, 'node() { printf CLEAR; }').status, 'the fixture itself: a node that answers clear does not keep the shell answer').toBe('same')
  })

  it.skipIf(process.platform === 'win32')('gives the server answer under sh, line for line like bash, for a project reached through a link in the middle', () => {
    const box = chainDir()
    const mono = join(box, 'real')
    repo(mono)
    put(mono, 'packages/api/package.json', '{}\n')
    put(mono, '.rsct/audit.log', 'shared\n')
    commit(mono)
    put(mono, 'packages/api/.rsct/audit.log', '{"event":"old"}\n{"anchor_unconfirmed":true}\n')
    const link = join(box, 'link')
    symlinkSync(mono, link)
    const project = join(link, 'packages', 'api')
    clearAnchorCache()
    const server = anchorFor(project)
    clearAnchorCache()
    expect(server.status).toBe('relocated')
    const preamble = `cd '${posix(project)}' || exit 9`
    const runner = join(chainDir(), 'phase-1-6.sh')
    writeFileSync(runner, `${preamble}\n${extractBlockByAnchor(ROOT, P03, A.shared).code}\n`)
    const shOut = execFileSync('sh', [runner], { cwd: box, encoding: 'utf8', env: { ...process.env, HOME: posix(box) }, stdio: ['ignore', 'pipe', 'pipe'] })
    const m = shOut.match(/^SHARED_STATE=(\S+)(?: (.+))?$/m)
    expect(m?.[1], shOut).toBe('relocated')
    expect(canonicalPath(m![2]!)).toBe(canonicalPath(server.root))
    const bashOut = runBlockIn(ROOT, chainDir(), { ...block(A.shared), preamble }).out
    expect(bashOut).toContain('UNCONFIRMED_ENTRIES 1 ')
    expect(shOut, 'mutation: a construct only bash understands in the copy').toBe(bashOut)
  })

  it('names the unconfirmed entries of the project copy apart, and calls it an old copy only with other lines', () => {
    const mono = chainDir()
    repo(mono)
    put(mono, 'packages/api/package.json', '{}\n')
    put(mono, '.rsct/audit.log', 'shared\n')
    commit(mono)
    const marked = '{"event":"gate","anchor_unconfirmed":true}\n'
    put(mono, 'packages/api/.rsct/audit.log', `${marked}${marked}`)
    const only = runBlockIn(ROOT, mono, block(A.shared, {}, 'packages/api')).out.replace(/\r/g, '')
    expect(only, 'mutation: the unconfirmed entries not named').toMatch(/^\s*UNCONFIRMED_ENTRIES 2 \S*packages\/api\/\.rsct\/audit\.log$/m)
    expect(only, 'mutation: a file of unconfirmed entries only called an old copy').not.toContain('OLD_COPY')
    put(mono, 'packages/api/.rsct/audit.log', `{"event":"old"}\r\n${marked}`)
    const mixed = runBlockIn(ROOT, mono, block(A.shared, {}, 'packages/api')).out.replace(/\r/g, '')
    expect(mixed, 'mutation: the old copy left out when it holds other lines').toMatch(/^\s*OLD_COPY \S*packages\/api\/\.rsct\/audit\.log$/m)
    expect(mixed).toMatch(/^\s*UNCONFIRMED_ENTRIES 1 /m)
    put(mono, 'packages/api/.rsct/audit.log', '{"event":"old"}\n')
    const plain = runBlockIn(ROOT, mono, block(A.shared, {}, 'packages/api')).out.replace(/\r/g, '')
    expect(plain).toMatch(/^\s*OLD_COPY /m)
    expect(plain, 'mutation: unconfirmed entries counted in a file without the mark').not.toContain('UNCONFIRMED_ENTRIES')
  })

  it('names the shared files and the old project copy, and removes nothing', () => {
    const mono = chainDir()
    repo(mono)
    put(mono, 'packages/api/.rsct/audit.log', 'old\n')
    put(mono, '.rsct/audit.log', 'shared\n')
    put(mono, '.rsct/approvals-seen.json', '{}\n')
    commit(mono)
    put(mono, '.rsct/memory/sessions/20261219-172005-main.md', 'a record\n')
    put(mono, '.rsct/auditor/records.jsonl', '{}\n')
    const r = runBlockIn(ROOT, mono, block(A.shared, {}, 'packages/api'))
    const out = r.out.replace(/\r/g, '')
    expect(r.exit, out).toBe(0)
    expect(out).toMatch(/^\s*SHARED_FILE \S*\/\.rsct\/audit\.log$/m)
    expect(out).toMatch(/^\s*SHARED_FILE \S*\/\.rsct\/approvals-seen\.json$/m)
    expect(out).toMatch(/^\s*SHARED_FILE \S*\/\.rsct\/memory\/sessions$/m)
    expect(out, 'mutation: the auditor records left out of the shared list').toMatch(/^\s*SHARED_FILE \S*\/\.rsct\/auditor$/m)
    expect(read(mono, '.rsct/auditor/records.jsonl')).toBe('{}\n')
    expect(out).toMatch(/^\s*OLD_COPY .*packages\/api\/\.rsct\/audit\.log$/m)
    expect(read(mono, '.rsct/audit.log')).toBe('shared\n')
    expect(read(mono, '.rsct/approvals-seen.json')).toBe('{}\n')
    expect(read(mono, 'packages/api/.rsct/audit.log')).toBe('old\n')
  })

  it('in the main worktree of a repository with linked worktrees it says the folder is shared', () => {
    const main = chainDir()
    repo(main)
    commit(main)
    git(main, 'worktree', 'add', '-q', '-b', 'side', join(chainDir(), 'linked'))
    const r = runBlockIn(ROOT, main, block(A.shared))
    expect(r.exit).toBe(0)
    expect(r.out).toMatch(/^SHARED_STATE=same$/m)
    expect(r.out).toMatch(/^\s*SHARED_WITH_WORKTREES=1 /m)
    const alone = chainDir()
    repo(alone)
    commit(alone)
    expect(runBlockIn(ROOT, alone, block(A.shared)).out).not.toContain('SHARED_WITH_WORKTREES')
  })
})

describe.skipIf(!READY)('Phase 4.V.c removes the auditor records only when no linked worktree uses them', () => {
  const AUDITOR = 'Phase 4.V.c removing the auditor records unless linked worktrees use them'

  it('keeps them in a main worktree with a linked worktree, removes them elsewhere, and never follows a link', () => {
    const main = chainDir()
    repo(main)
    commit(main)
    git(main, 'worktree', 'add', '-q', '-b', 'side', join(chainDir(), 'linked'))
    put(main, '.rsct/auditor/records.jsonl', '{}\n')
    const kept = runBlockIn(ROOT, main, block(AUDITOR))
    expect(kept.out, 'mutation: the shared records removed under the linked worktrees').toContain('kept .rsct/auditor/')
    expect(existsSync(join(main, '.rsct/auditor/records.jsonl'))).toBe(true)
    const alone = chainDir()
    repo(alone)
    commit(alone)
    put(alone, '.rsct/auditor/records.jsonl', '{}\n')
    put(alone, '.rsct/auditor/plans/a.md', 'plan\n')
    const removed = runBlockIn(ROOT, alone, block(AUDITOR))
    expect(removed.out).toContain('removed .rsct/auditor/')
    expect(existsSync(join(alone, '.rsct/auditor')), 'mutation: the folder left behind').toBe(false)
    expect(runBlockIn(ROOT, alone, block(AUDITOR)).out).toContain('.rsct/auditor/ absent')
  })

  it.runIf(process.platform !== 'win32')('leaves a link in place of the folder, and what it points to', () => {
    const alone = chainDir()
    repo(alone)
    commit(alone)
    const elsewhere = chainDir()
    put(elsewhere, 'keep.txt', 'x\n')
    mkdirSync(join(alone, '.rsct'), { recursive: true })
    symlinkSync(elsewhere, join(alone, '.rsct', 'auditor'))
    expect(runBlockIn(ROOT, alone, block(AUDITOR)).out).toContain('.rsct/auditor is a link')
    expect(existsSync(join(elsewhere, 'keep.txt')), 'mutation: a link followed by rm -rf').toBe(true)
  })
})

describe.skipIf(!READY)('Phase 4.V.c removes the approval store only when no linked worktree uses it', () => {
  const STORE = 'Phase 4.V.c removing the approval store unless linked worktrees use it'

  it('keeps it in a main worktree with a linked worktree, removes it (and its temporary file) elsewhere', () => {
    const main = chainDir()
    repo(main)
    commit(main)
    git(main, 'worktree', 'add', '-q', '-b', 'side', join(chainDir(), 'linked'))
    put(main, '.rsct/approvals-seen.json', '{}\n')
    const kept = runBlockIn(ROOT, main, block(STORE))
    expect(kept.out).toContain('kept .rsct/approvals-seen.json')
    expect(existsSync(join(main, '.rsct/approvals-seen.json'))).toBe(true)
    const alone = chainDir()
    repo(alone)
    commit(alone)
    put(alone, '.rsct/approvals-seen.json', '{}\n')
    put(alone, '.rsct/approvals-seen.json.tmp', '{}\n')
    runBlockIn(ROOT, alone, block(STORE))
    expect(existsSync(join(alone, '.rsct/approvals-seen.json'))).toBe(false)
    expect(existsSync(join(alone, '.rsct/approvals-seen.json.tmp'))).toBe(false)
  })
})

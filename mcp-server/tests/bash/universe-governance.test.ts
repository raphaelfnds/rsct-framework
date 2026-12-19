import { createHash } from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { delimiter, dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { bashAvailable, loadPromptBlocks, repoRoot } from './lib/bash-lint.js'
import { chainDir, cleanChains, runBlockIn, type BlockOutcome } from './lib/chain-harness.js'

const BASH = bashAvailable()
const ROOT = repoRoot(__dirname)
const DIST = join(ROOT, 'mcp-server', 'dist')
const A = 'c0ffee00c0ffee00c0ffee00c0ffee0a'
const B = 'c0ffee00c0ffee00c0ffee00c0ffee0b'
const A_HYPHENS = 'C0FFEE00-c0ff-ee00-c0ff-ee00c0ffee0a'
const SAVED_A = `https://www.notion.so/acme/Governance-${A}`
const LINK_A = `${SAVED_A}?v=${B}&pvs=4`
const LINK_B = `https://app.notion.com/p/Governance-${B}`
const PLAIN = '{\n  "universe_version": "1.0.0",\n  "org": "acme",\n  "registered_apps": []\n}\n'
const governed = (link: string): string => `{\n  "org": "acme",\n  "governance": { "source": "notion", "notion_url": "${link}" },\n  "registered_apps": []\n}\n`

const READ_04 = 'CHECKPOINT: Phase 1.6 executing canonical governance source read'
const FOLDERS = 'CHECKPOINT: Phase 3.1 executing canonical universe directory creation'
const RENDER = 'CHECKPOINT: Phase 3.2 executing canonical template render'
const WRITE = 'CHECKPOINT: Phase 3.2b executing canonical governance source write'
const READ_02 = 'CHECKPOINT: Phase 3.0 executing canonical governance source read'
const RECORD = 'CHECKPOINT: Phase 5.1 executing canonical universe block check and Notion root record'
const CREATED = 'CHECKPOINT: Phase 2 executing canonical post-create universe verification'

const TEMPLATES: readonly (readonly [string, string])[] = [
  ['CLAUDE.md', 'CLAUDE.md'],
  ['README.md', 'README.md'],
  ['contracts.json', 'contracts.json'],
  ['docs/INDEX.md', 'docs/INDEX.md'],
  ['docs/governance/document-control.md', 'docs/governance/document-control.md'],
  ['docs/governance/canonical-sources-map.md', 'docs/governance/canonical-sources-map.md'],
  ['docs/governance/dns-governance-survey.md', 'docs/governance/dns-governance-survey.md'],
  ['docs/governance/lgpd-system-matrix.md', 'docs/governance/lgpd-system-matrix.md'],
  ['docs/governance/naming-standards.md', 'docs/governance/naming-standards.md'],
  ['docs/governance/retention-README.md', 'docs/governance/retention-technical-annexes/README.md'],
  ['docs/diagrams/README.md', 'docs/diagrams/README.md'],
  ['applications/README.md', 'applications/README.md'],
  ['applications/_app.md', 'applications/_app.md.template'],
  ['hosts/README.md', 'hosts/README.md'],
  ['hosts/_host.md', 'hosts/_host.md.template'],
]

type Server = 'current' | 'old' | 'none' | 'failing' | 'lying'

let dir: string
let path: string

const slash = (p: string): string => p.replace(/\\/g, '/')

beforeEach(() => {
  dir = chainDir()
  path = Object.entries(process.env).find(([key]) => key.toLowerCase() === 'path')?.[1] ?? ''
})
afterEach(() => cleanChains())

function write(rel: string, text: string): string {
  const p = join(dir, rel)
  mkdirSync(dirname(p), { recursive: true })
  writeFileSync(p, text)
  return p
}

function program(name: string, text: string): void {
  chmodSync(write(`bin/${name}`, text), 0o755)
}

function env(server: Server, extra: Record<string, string>): Record<string, string> {
  const globalRoot = join(dir, `npm-${server}`)
  if (!existsSync(globalRoot)) {
    mkdirSync(globalRoot)
    if (server === 'old') write('old-server/dist/index.js', 'process.stdin.resume()\n')
    if (server === 'lying') write('lying-server/dist/index.js', "console.log('GOVERNANCE_WRITTEN=yes\\nGOVERNANCE_OK=yes')\n")
    if (server === 'failing') write('failing-server/dist/index.js', 'process.exit(1)\n')
    if (server !== 'none') symlinkSync(server === 'current' ? join(ROOT, 'mcp-server') : join(dir, `${server}-server`), join(globalRoot, 'rsct-mcp'), 'junction')
  }
  program('npm', '#!/bin/sh\nif [ "$1 $2" = "root -g" ]; then printf "%s\\n" "$STUB_NPM_ROOT"; exit 0; fi\nexit 1\n')
  return { PATH: `${join(dir, 'bin')}${delimiter}${path}`, STUB_NPM_ROOT: globalRoot, USERPROFILE: dir, ...extra }
}

function run(prompt: string, anchor: string, extra: Record<string, string> = {}, opts: { server?: Server; cwd?: string; preamble?: string } = {}): BlockOutcome {
  return runBlockIn(ROOT, dir, { prompt, anchor, cwd: opts.cwd ?? '.', env: env(opts.server ?? 'current', extra), preamble: `exec 2>&1\n${opts.preamble ?? ''}` })
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

function universe(text: string): string {
  write('u/.universe.json', text)
  const u = join(dir, 'u')
  if (!existsSync(join(u, '.git'))) {
    git(u, 'init', '-q')
    git(u, 'symbolic-ref', 'HEAD', 'refs/heads/main')
  }
  git(u, 'add', '-A')
  git(u, 'commit', '-q', '-m', 'x')
  return u
}

function files(root: string, rel = ''): Record<string, string> {
  const found: Record<string, string> = {}
  for (const e of readdirSync(join(root, rel), { withFileTypes: true })) {
    const at = rel === '' ? e.name : `${rel}/${e.name}`
    if (e.isDirectory()) Object.assign(found, files(root, at))
    else found[at] = readFileSync(join(root, at), 'utf8')
  }
  return found
}

function folders(root: string, rel = ''): string[] {
  return readdirSync(join(root, rel), { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .flatMap((e) => {
      const at = rel === '' ? e.name : `${rel}/${e.name}`
      return [at, ...folders(root, at)]
    })
    .sort()
}

function render(source: string, template: string, target: string, vars: Record<string, string> = {}): BlockOutcome {
  return run('04-init-universe.md', RENDER, {
    GOV_SOURCE: source,
    SOURCE_TEMPLATE: slash(join(ROOT, 'universe-templates', `${template}.template`)),
    TARGET_FILE: slash(target),
    ORG_SLUG: 'acme',
    CREATED_AT: '2026-01-01T00:00:00Z',
    GITHUB_REMOTE: '',
    ...vars,
  })
}

function bootstrap(source: string, link = ''): string {
  const target = join(dir, 'projetos', 'acme-universe')
  const steps = [
    run('04-init-universe.md', FOLDERS, { GOV_SOURCE: source, ORG_SLUG: 'acme' }),
    render(source, 'universe.json', join(target, '.universe.json')),
    run('04-init-universe.md', WRITE, { GOV_SOURCE: source, GOV_LINK: link, TARGET: slash(target) }),
    ...TEMPLATES.map(([from, to]) => render(source, from, join(target, to))),
  ]
  for (const s of steps) expect(s.exit, s.out).toBe(0)
  return target
}

describe.skipIf(!BASH)('04 creates a universe for each place the governance can live', () => {
  it('in git, with every folder and file, and nothing about a source', () => {
    const target = bootstrap('universe')
    const first = files(target)
    expect(Object.keys(first).sort()).toEqual(['.universe.json', ...TEMPLATES.map(([, to]) => to)].sort())
    expect(first['.universe.json'], 'mutation: the default written as a choice').not.toContain('governance')
    for (const [name, text] of Object.entries(first)) expect(text, name).not.toContain('RSCT-GOVERNANCE-')
    bootstrap('universe')
    expect(files(target)).toEqual(first)
  })

  it('in Notion, without docs/governance/ and hosts/, and pointing at the root page', () => {
    const target = bootstrap('notion', LINK_A)
    const first = files(target)
    expect(Object.keys(first).sort(), 'mutation: the empty governance templates created beside Notion').toEqual(
      ['.universe.json', ...TEMPLATES.map(([, to]) => to).filter((to) => !/^(docs\/governance|hosts)\//.test(to))].sort(),
    )
    expect(folders(target)).toEqual(['applications', 'docs', 'docs/diagrams'])
    expect(JSON.parse(first['.universe.json']!).governance.source).toBe('notion')
    for (const name of ['CLAUDE.md', 'README.md', 'docs/INDEX.md']) {
      expect(first[name], name).not.toMatch(/RSCT-GOVERNANCE-|docs\/governance|hosts\/|\(governance\//)
      expect(first[name], name).toContain('Notion')
    }
    bootstrap('notion', LINK_A)
    expect(files(target), 'mutation: a second run changes a file').toEqual(first)
  })

  it.each([
    ['CLAUDE.md', 'e6e4714e9ed10d5740e12a9bacfec2c7a34b53d1f11a05d81711e4665c5465e0'],
    ['README.md', '2274b3c76e2e48a8997002f9d1d9e356f0b1810c4e0482971ad3f3af962d0b75'],
    ['docs/INDEX.md', 'c71fdca2b5c16160e2bccfa1720b8a2f5540b3a6501f9177c03ab477f9a77bd0'],
  ])('with git, %s is byte for byte what it was before Notion was a choice', (name, sha) => {
    const target = join(dir, 'out.md')
    const r = render('universe', name, target, { ORG_SLUG: '[ORG_SLUG]', CREATED_AT: '[CREATED_AT]', GITHUB_REMOTE: '[GITHUB_REMOTE]' })
    expect(r.exit, r.out).toBe(0)
    expect(createHash('sha256').update(readFileSync(target)).digest('hex')).toBe(sha)
  })

  it.each([[''], ['git'], ['Notion']])('an answer that is not one of the two (%j) creates nothing', (source) => {
    write('u/.universe.json', PLAIN)
    const before = files(join(dir, 'u'))
    for (const r of [
      run('04-init-universe.md', FOLDERS, { GOV_SOURCE: source, ORG_SLUG: 'acme' }),
      render(source, 'CLAUDE.md', join(dir, 'u', 'CLAUDE.md')),
      run('04-init-universe.md', WRITE, { GOV_SOURCE: source, TARGET: slash(join(dir, 'u')) }),
    ]) {
      expect(r.exit, r.out).toBe(1)
      expect(r.out).toContain('GOV_SOURCE has to be universe or notion')
    }
    expect(existsSync(join(dir, 'projetos'))).toBe(false)
    expect(files(join(dir, 'u'))).toEqual(before)
  })
})

describe.skipIf(!BASH)('04 records the source', () => {
  const set = (source: string, link = '', server: Server = 'current'): BlockOutcome => run('04-init-universe.md', WRITE, { GOV_SOURCE: source, GOV_LINK: link, TARGET: slash(join(dir, 'u')) }, { server })
  const now = (): string => readFileSync(join(dir, 'u', '.universe.json'), 'utf8')

  it('goes to Notion and back, and leaves the documents alone', () => {
    write('u/.universe.json', PLAIN)
    write('u/docs/governance/naming-standards.md', 'ours\n')
    expect(set('notion', LINK_A).out).toContain('GOVERNANCE_WRITTEN=yes')
    expect(JSON.parse(now()).governance, 'mutation: the link mangled on its way to the server').toEqual({ source: 'notion', notion_url: SAVED_A })
    expect(set('notion', LINK_A).out).toContain('GOVERNANCE_WRITTEN=no')
    expect(set('universe').out).toContain('GOVERNANCE_WRITTEN=yes')
    expect(JSON.parse(now()).governance).toEqual({ source: 'universe' })
    expect(readFileSync(join(dir, 'u/docs/governance/naming-standards.md'), 'utf8')).toBe('ours\n')
  })

  it.each([
    ['a side peek', `https://www.notion.so/acme/Home-${B}?p=${A}`],
    ['a public site', `https://acme.notion.site/Governance-${A}`],
    ['a bare id', A],
    ['nothing', ''],
  ])('refuses %s and stops the creation there', (_name, link) => {
    write('u/.universe.json', PLAIN)
    const r = set('notion', link)
    expect(r.exit, r.out).toBe(1)
    expect(r.out).toContain('was NOT recorded — create no other file')
    expect(now()).toBe(PLAIN)
  })

  it.each([['old'], ['none']] as const)('with %s server, git still works and Notion stops with the way out', (server) => {
    write('u/.universe.json', PLAIN)
    const git = set('universe', '', server)
    expect(git.exit, git.out).toBe(0)
    const notion = set('notion', LINK_A, server)
    expect(notion.exit, 'mutation: an older server, which answers nothing, taken for a success').toBe(1)
    expect(notion.out).toContain('bash scripts/install.sh')
    expect(now()).toBe(PLAIN)
  })

  it('looks at the file after the write, whatever the server says', () => {
    write('u/.universe.json', PLAIN)
    const r = set('notion', LINK_A, 'lying')
    expect(r.exit, r.out).toBe(1)
    expect(r.out).toContain('does not name the source after the write')
  })
})

describe.skipIf(!BASH)('04 reads the source before it asks', () => {
  const read = (server: Server = 'current', target = slash(join(dir, 'u'))): BlockOutcome => run('04-init-universe.md', READ_04, { TARGET: target }, { server })
  const answer = (r: BlockOutcome): string | undefined => /^GOV_DEFAULT=(.*)$/m.exec(r.out)?.[1]

  it('a new universe has the default, with or without a server', () => {
    for (const server of ['current', 'none'] as const) {
      expect(answer(read(server, ''))).toBe('universe')
      expect(answer(read(server, slash(join(dir, 'later'))))).toBe('universe')
    }
    mkdirSync(join(dir, 'u'))
    expect(answer(read())).toBe('universe')
  })

  it('offers what the universe has', () => {
    universe(PLAIN)
    expect(answer(read())).toBe('universe')
    universe(governed(LINK_A))
    const r = read()
    expect(answer(r)).toBe('notion')
    expect(r.out).toContain(`GOVERNANCE_URL=${SAVED_A}\n`)
  })

  it('offers nothing when the folder and the version in effect disagree', () => {
    universe(governed(LINK_A))
    write('u/.universe.json', PLAIN)
    const r = read()
    expect(r.exit, r.out).toBe(0)
    expect(answer(r), 'mutation: the old copy offered as the answer, and recorded by an Enter').toBe('')
    expect(r.out).toMatch(/GOVERNANCE_SOURCE=notion[\s\S]*GOVERNANCE_WORKTREE=universe[\s\S]*GOVERNANCE_NOTE=/)
  })

  it('offers nothing when the file was deleted, or another version here says Notion', () => {
    const u = universe(governed(LINK_A))
    rmSync(join(u, '.universe.json'))
    const gone = read()
    expect(gone.exit, gone.out).toBe(0)
    expect(answer(gone), 'mutation: a universe that lost its file taken for a new one').toBe('')
    git(u, 'update-ref', 'refs/rsct/default', 'HEAD')
    git(u, 'add', '-A')
    git(u, 'commit', '-q', '--allow-empty', '-m', 'no file')
    expect(answer(read()), 'mutation: the version RSCT follows not looked at').toBe('')
    universe(PLAIN)
    git(u, 'update-ref', 'refs/rsct/default', 'HEAD')
    universe(governed(LINK_A))
    write('u/.universe.json', PLAIN)
    const r = read()
    expect(r.out).toMatch(/GOVERNANCE_SOURCE=universe[\s\S]*GOVERNANCE_COPY=same[\s\S]*GOVERNANCE_ANY_NOTION=yes/)
    expect(answer(r), 'mutation: a Notion choice waiting for its merge undone by an Enter').toBe('')
  })

  it('stops on a source it cannot read', () => {
    universe(PLAIN)
    write('u/.universe.json', '{ "org": ')
    expect(read().exit, 'mutation: a broken file offered as "universe"').toBe(1)
    universe('{ "governance": { "source": "wiki" } }\n')
    expect(read().exit).toBe(1)
    write('u/.universe.json', '{ "org": ')
    const r = read()
    expect(r.exit).toBe(1)
    expect(r.out).not.toContain('GOV_DEFAULT=')
  })

  it('stops when the server fails, instead of going on as without one', () => {
    universe(PLAIN)
    expect(read('failing').exit, 'mutation: every failure read as a missing server').toBe(1)
  })

  it('stops when git cannot be read and a version says Notion, and not otherwise', () => {
    write('u/.universe.json', governed(LINK_A))
    write('u/.git', 'gitdir: gone\n')
    const r = read()
    expect(r.exit, r.out).toBe(1)
    expect(r.out).toContain('GOVERNANCE_UNREAD=yes')
    write('u/.universe.json', PLAIN)
    const plain = read()
    expect(plain.out).toContain('GOVERNANCE_UNREAD=yes')
    expect(plain.exit, 'mutation: an org that never chose Notion blocked by a broken git').toBe(0)
  })

  it.each([['old'], ['none']] as const)('with %s server, goes on only when no version names a source', (server) => {
    const u = universe(PLAIN)
    const r = read(server)
    expect(answer(r), r.out).toBe('universe')
    expect(r.out).toContain('GOVERNANCE_NOTE=rsct-mcp was not found, or is older')
    universe(PLAIN.replace('[]', '["governance"]'))
    expect(answer(read(server)), 'mutation: an app with that name taken for the setting').toBe('universe')
    const old = git(u, 'rev-parse', 'HEAD')
    universe(governed(LINK_A))
    expect(read(server).exit).toBe(1)
    write('u/.universe.json', PLAIN)
    expect(read(server).exit, 'mutation: only the folder searched, not HEAD').toBe(1)
    git(u, 'update-ref', 'refs/rsct/default', 'HEAD')
    git(u, 'reset', '-q', '--hard', old)
    const behind = read(server)
    expect(behind.exit, 'mutation: the version RSCT follows not searched').toBe(1)
    expect(behind.out).toContain('bash scripts/install.sh')
  })
})

describe.skipIf(!BASH)('02 follows the source the universe has', () => {
  const read = (extra: Record<string, string> = {}, server: Server = 'current', preamble = ''): BlockOutcome => {
    if (!existsSync(join(dir, 'p', '.rsct.json'))) write('p/.rsct.json', '{ "rsct_version": "1.0.0" }\n')
    return run('02-canonical-source.md', READ_02, { UNIVERSE_LOCAL_PATH: slash(join(dir, 'u')), ...extra }, { server, cwd: 'p', preamble })
  }

  it('says which one, and the root page', () => {
    universe(PLAIN)
    expect(read().out).toMatch(/^GOV_SOURCE=universe\nGOV_ROOT=$/m)
    universe(governed(LINK_A))
    expect(read().out).toContain(`GOV_SOURCE=notion\nGOV_ROOT=${A}\n`)
  })

  it('goes on with an old copy, by the version in effect', () => {
    const u = universe(PLAIN)
    const old = git(u, 'rev-parse', 'HEAD')
    universe(governed(LINK_A))
    git(u, 'update-ref', 'refs/rsct/default', 'HEAD')
    git(u, 'reset', '-q', '--hard', old)
    const r = read()
    expect(r.out).toContain('GOVERNANCE_COPY=behind')
    expect(r.out).toContain(`GOV_SOURCE=notion\nGOV_ROOT=${A}\n`)
  })

  it('follows the default branch when only this copy says Notion, and says so', () => {
    const u = universe(PLAIN)
    git(u, 'update-ref', 'refs/rsct/default', 'HEAD')
    write('u/.universe.json', governed(LINK_A))
    const r = read()
    expect(r.exit, r.out).toBe(0)
    expect(r.out).toContain('GOV_SOURCE=universe\nGOV_ROOT=\n')
    expect(r.out, 'mutation: the draft of one copy dropped with no word').toContain('NOTE: the org keeps its governance in the universe; this copy says Notion')
  })

  it('stops when Notion may be merged already and this machine has not synced', () => {
    const u = universe(PLAIN)
    git(u, 'update-ref', 'refs/rsct/default', 'HEAD')
    universe(governed(LINK_A))
    expect(read().out, 'a commit only this copy has').toContain('GOV_SOURCE=universe\n')
    git(u, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
    git(u, 'commit', '-q', '--allow-empty', '-m', 'of this copy')
    const r = read()
    expect(r.exit, r.out).toBe(1)
    expect(r.out).toContain('run rsct_universe_sync')
    expect(r.out, 'mutation: a project of an org in Notion linked back to git').not.toContain('GOV_SOURCE=')
  })

  it('never tells the developer to commit a setting RSCT cannot use', () => {
    const u = universe(governed(LINK_A))
    git(u, 'update-ref', 'refs/rsct/default', 'HEAD')
    write('u/.universe.json', governed(`https://acme.notion.site/Governance-${A}`))
    const r = read()
    expect(r.exit, r.out).toBe(1)
    expect(r.out, 'mutation: "commit it and merge it" for a broken link, which breaks the whole org').not.toContain('commit it and merge it')
    expect(r.out).toContain('never commits it as it is')
  })

  it('stops on a choice that is not in effect yet', () => {
    universe(PLAIN)
    write('u/.universe.json', governed(LINK_A))
    const r = read()
    expect(r.exit, r.out).toBe(1)
    expect(r.out).toContain('rsct_universe_sync')
    expect(r.out, 'mutation: the link written for a source nobody else has').not.toContain('GOV_SOURCE=')
    universe(governed(LINK_A))
    write('u/.universe.json', governed(LINK_B))
    expect(read().exit, 'mutation: a new root page linked before it is merged').toBe(1)
  })

  it('stops on a source it cannot use', () => {
    universe('{ "governance": "wiki" }\n')
    expect(read().exit).toBe(1)
    universe(PLAIN)
    write('u/.universe.json', 'not json\n')
    expect(read().exit).toBe(1)
    rmSync(join(dir, 'u', '.universe.json'))
    expect(read().exit).toBe(1)
    const other = read({ UNIVERSE_LOCAL_PATH: slash(join(dir, 'p')) })
    expect(other.exit, 'mutation: a folder that is not a universe linked as one').toBe(1)
    expect(other.out).toContain('run /rsct-universe inside the universe to create it')
    expect(read({ UNIVERSE_LOCAL_PATH: slash(join(dir, 'gone')) }).exit).toBe(1)
    expect(read({ UNIVERSE_LOCAL_PATH: '' }).exit).toBe(1)
  })

  it('with git unread, stops only for an org that uses Notion', () => {
    write('u/.universe.json', PLAIN)
    write('u/.git', 'gitdir: gone\n')
    const r = read()
    expect(r.exit, r.out).toBe(0)
    expect(r.out).toContain('GOVERNANCE_UNREAD=yes')
    write('p/.rsct.json', `{ "universe": { "notion_roots": ["${A}"] } }\n`)
    expect(read().exit, 'mutation: the root page this project already protects ignored').toBe(1)
  })

  it('without a clone, asks GitHub and keeps nothing', () => {
    const tmp = join(dir, 'tmp')
    mkdirSync(tmp)
    write('remote.json', governed(LINK_A))
    program('gh', '#!/bin/sh\nprintf "%s\\n" "$*" >> "$GH_LOG"\n[ "$GH_FAILS" = 1 ] && exit 1\ncat "$GH_FILE"\n')
    const remote = { UNIVERSE_LOCAL_PATH: '', UNIVERSE_REPO: 'acme/acme-universe', TMPDIR: slash(tmp), GH_LOG: slash(join(dir, 'gh.log')), GH_FILE: slash(join(dir, 'remote.json')) }
    const r = read(remote)
    expect(r.out).toContain(`GOV_SOURCE=notion\nGOV_ROOT=${A}\n`)
    expect(readFileSync(join(dir, 'gh.log'), 'utf8')).toBe('api repos/acme/acme-universe/contents/.universe.json -H Accept: application/vnd.github.raw\n')
    const refused = read({ ...remote, GH_FAILS: '1' })
    expect(refused.exit, 'mutation: a page that did not load read as "git"').toBe(1)
    expect(readdirSync(tmp), 'mutation: the copy left behind').toEqual([])
    expect(files(join(dir, 'p'))).toEqual({ '.rsct.json': '{ "rsct_version": "1.0.0" }\n' })
  })
})

const notionSection = (): string => {
  const text = readFileSync(join(ROOT, 'prompts', '02-canonical-source.md'), 'utf8').replace(/\r\n/g, '\n')
  const whole = /^```markdown\n(<!-- RSCT-CANONICAL-SOURCE-BEGIN[\s\S]*?RSCT-CANONICAL-SOURCE-END -->\n)```$/m.exec(text)?.[1] ?? ''
  const variant = /^```markdown\n(### 2\. App identity[\s\S]*?)```$/m.exec(text.slice(text.indexOf('**With `GOV_SOURCE=notion`**')))?.[1] ?? ''
  const start = whole.indexOf('### 2. ')
  const end = whole.indexOf('\n---\n', whole.indexOf('### 3. '))
  expect([whole.length > 0, variant.length > 0, start > 0, end > start]).toEqual([true, true, true, true])
  return `# Acme API\n\n${whole.slice(0, start)}${variant}${whole.slice(end)}`.replaceAll('[GOV_ROOT]', A)
}

describe.skipIf(!BASH)('02 records the root page in the project', () => {
  const config = (block: string): string => `{\n  "rsct_version": "1.0.0",\n  "app": { "name": "api", "org": "acme" },\n  "universe": ${block}\n}\n`
  const record = (source: string, root = '', server: Server = 'current', claudeMd = notionSection()): BlockOutcome => {
    write('p/CLAUDE.md', claudeMd)
    return run('02-canonical-source.md', RECORD, { GOV_SOURCE: source, GOV_ROOT: root }, { server, cwd: 'p' })
  }
  const roots = (): unknown => JSON.parse(readFileSync(join(dir, 'p', '.rsct.json'), 'utf8')).universe.notion_roots

  it('adds it once, keeps the older ones, and leaves the git case alone', () => {
    write('p/.rsct.json', config(`{ "name": "acme-universe", "notion_roots": ["${B}"] }`))
    const before = roots()
    expect(record('universe', '', 'none', '# Acme API\n').exit).toBe(0)
    expect(roots()).toEqual(before)
    const r = record('notion', A)
    expect(r.exit, r.out).toBe(0)
    expect(roots(), 'mutation: the older root page dropped, and no longer protected').toEqual([B, A])
    expect(record('notion', A).exit).toBe(0)
    expect(roots()).toEqual([B, A])
  })

  it('is finished only when section 0 is the Notion one', () => {
    write('p/.rsct.json', config('{ "name": "acme-universe" }'))
    const section = notionSection()
    expect(section).not.toMatch(/hosts\/\[|\[GOV_ROOT\]/)
    expect(section).toContain('### 4.')
    const wrong = (claudeMd: string): void => {
      const r = record('notion', A, 'current', claudeMd)
      expect(r.exit, r.out).toBe(1)
      expect(r.out).toContain('section 0 of CLAUDE.md has to name the root page')
    }
    wrong(section.replace('### 4.', '| Naming | `/u/docs/governance/naming-standards.md` |\n\n### 4.'))
    wrong(section.replaceAll(A, B))
    wrong('# Acme API\n')
    expect(record('notion', A, 'current', `${section}\n## Ours\n\nSee docs/governance/ of the old days.\n`).exit, 'mutation: the text of the dev counted').toBe(0)
  })

  it('knows the same page written with hyphens or capitals', () => {
    write('p/.rsct.json', config(`{ "name": "acme-universe", "notion_roots": ["${A_HYPHENS}"] }`))
    const r = record('notion', A)
    expect(r.exit, `mutation: the ids compared letter by letter\n${r.out}`).toBe(0)
    expect(roots()).toEqual([A_HYPHENS])
  })

  it.each([['name'], ['local'], ['remote']])('refuses an empty %s, which turns RSCT off in the project', (key) => {
    write('p/.rsct.json', config(`{\n    "name": "acme-universe",\n    "${key}": ""\n  }`))
    for (const source of ['universe', 'notion']) {
      const r = record(source, A)
      expect(r.exit, r.out).toBe(1)
      expect(r.out).toContain('has an empty name, local or remote')
    }
  })

  it.each([['old'], ['none']] as const)('with %s server, the link is not finished', (server) => {
    write('p/.rsct.json', config('{ "name": "acme-universe" }'))
    const r = record('notion', A, server)
    expect(r.exit).toBe(1)
    expect(r.out).toContain('link NOT finished')
    expect(roots()).toBeUndefined()
  })

  it('without a source, a root page or a universe block, it is not finished either', () => {
    write('p/.rsct.json', config('{ "name": "acme-universe" }'))
    expect(record('').exit).toBe(1)
    expect(record('notion', '').exit).toBe(1)
    write('p/.rsct.json', '{ "rsct_version": "1.0.0" }\n')
    expect(record('notion', A).exit).toBe(1)
    rmSync(join(dir, 'p', '.rsct.json'))
    expect(record('universe').exit).toBe(1)
  })
})

describe.skipIf(!BASH)('from the choice to the refusal', () => {
  it('a project linked to a universe in Notion refuses the write, even without the universe', () => {
    const target = bootstrap('notion', LINK_A)
    git(target, 'init', '-q')
    git(target, 'add', '-A')
    git(target, 'commit', '-q', '-m', 'x')
    write('p/.rsct.json', '{\n  "rsct_version": "1.0.0",\n  "app": { "name": "api", "org": "acme" },\n  "universe": { "name": "acme-universe" }\n}\n')
    const link = run('02-canonical-source.md', READ_02, { UNIVERSE_LOCAL_PATH: slash(target) }, { cwd: 'p' })
    const root = /^GOV_ROOT=(.*)$/m.exec(link.out)?.[1] ?? ''
    const ask = (): { status: number | null; stderr: string } => {
      const cwd = join(dir, 'p')
      const r = spawnSync('node', [join(DIST, 'scripts', 'governance-guard.js')], {
        cwd,
        encoding: 'utf8',
        timeout: 20_000,
        env: { ...process.env, HOME: dir, USERPROFILE: dir, CLAUDE_PROJECT_DIR: cwd },
        input: JSON.stringify({
          hook_event_name: 'PreToolUse',
          tool_name: 'mcp__claude_ai_Notion__notion-update-page',
          tool_input: { page_id: A, command: 'update_content' },
          cwd,
          mcp_server: { name: 'claude.ai Notion', source: 'claudeai' },
        }),
      })
      return { status: r.status, stderr: r.stderr ?? '' }
    }
    rmSync(target, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    expect(ask().status, 'before the root page is recorded, a machine without the universe knows nothing').toBe(0)
    write('p/CLAUDE.md', notionSection())
    const recorded = run('02-canonical-source.md', RECORD, { GOV_SOURCE: 'notion', GOV_ROOT: root }, { cwd: 'p' })
    expect(recorded.exit, recorded.out).toBe(0)
    const refused = ask()
    expect(refused.status, refused.stderr).toBe(2)
    expect(refused.stderr).toContain('is under the governance root')
  })
})

describe('the marked parts of the templates', () => {
  it.each([['CLAUDE.md'], ['README.md'], ['docs/INDEX.md']])('%s opens and closes each one, for a source that exists', (name) => {
    const marks = readFileSync(join(ROOT, 'universe-templates', `${name}.template`), 'utf8').split(/\r?\n/).filter((l) => l.includes('RSCT-GOVERNANCE-'))
    expect(marks.length).toBeGreaterThan(3)
    expect(marks.length % 2).toBe(0)
    marks.forEach((m, i) => expect(m, 'mutation: a mark lost, and the text of one source shown to both').toMatch(i % 2 === 0 ? /^<!-- RSCT-GOVERNANCE-IF (universe|notion) -->$/ : /^<!-- RSCT-GOVERNANCE-ENDIF -->$/))
  })
})

describe('the prompts agree with one another', () => {
  const blocks = loadPromptBlocks(ROOT)
  const codeOf = (source: string, anchor: string): string => blocks.find((b) => b.source === source && b.code.includes(anchor))?.code ?? ''
  const part = (code: string, from: string, to: string): string => code.slice(code.indexOf(from), code.indexOf(to, code.indexOf(from)) + to.length)

  it('every block finds and runs the server in the same way', () => {
    const copies = blocks.filter((b) => b.code.includes('rsct_server()')).map((b) => part(b.code, 'rsct_server() {', "'GOVERNANCE_OK=yes' || return 3\n}"))
    expect(copies).toHaveLength(4)
    expect(new Set(copies).size, 'mutation: one copy of the functions changed alone').toBe(1)
    expect(copies[0]).toContain('[ -L "$RSCT_NPM_ROOT/rsct-mcp" ]')
  })

  it('both reads look for the key in the same places when there is no server', () => {
    const copies = [codeOf('04-init-universe.md', READ_04), codeOf('02-canonical-source.md', READ_02)].map((c) => part(c, 'gov_field() {', '"governance"[[:space:]]*:\'\n}'))
    expect(copies[0]!.length).toBeGreaterThan(100)
    expect(copies[0]).toBe(copies[1])
  })

  it('06 never creates a universe for a project that already has one', () => {
    const rows = readFileSync(join(ROOT, 'prompts', '06-universe.md'), 'utf8').split('\n').filter((l) => /^\| \*\*[A-E] — /.test(l))
    expect(rows.map((r) => r[4])).toEqual(['A', 'E', 'B', 'C', 'D'])
    expect(rows[1]).toMatch(/`PROJECT_LINKED=yes` \|.*\*\*never\*\* create/)
    expect(rows[1]).not.toContain('execute **`prompts/04')
    expect(rows[2], 'mutation: the create row open to a linked project again').toContain('`PROJECT_LINKED=no`')
  })
})

describe.skipIf(!BASH)('06 checks the new universe before it links the project', () => {
  const check = (source: string): string => run('06-universe.md', CREATED, { NEW_UNIVERSE_PATH: slash(join(dir, 'u')), GOV_SOURCE: source }).out

  it('stops the chain when the Notion choice was not recorded', () => {
    expect(check('universe')).toContain('UNIVERSE_CREATED=no')
    write('u/.universe.json', PLAIN)
    expect(check('universe')).toContain('UNIVERSE_CREATED=yes')
    expect(check('notion'), 'mutation: a project linked to git after the dev chose Notion').toContain('UNIVERSE_CREATED=no')
    write('u/.universe.json', governed(LINK_A))
    expect(check('notion')).toContain('UNIVERSE_CREATED=yes')
  })
})

import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { runGovernance } from '../../src/cli/governance.js'

const broken = vi.hoisted(() => ({ rename: false, chmod: false }))
const failure = (code: string): Error => Object.assign(new Error(code), { code })

vi.mock('../../src/lib/notion-store.js', async (original) => {
  const real = await original<typeof import('../../src/lib/notion-store.js')>()
  return { ...real, renameWithRetry: (from: string, to: string) => {
    if (broken.rename) throw failure('EBUSY')
    real.renameWithRetry(from, to)
  } }
})

vi.mock('node:fs', async (original) => {
  const real = await original<typeof import('node:fs')>()
  return { ...real, chmodSync: (path: string, mode: number) => {
    if (broken.chmod) throw failure('EPERM')
    real.chmodSync(path, mode)
  } }
})

const A = '0123456789abcdef0123456789abcdef'
const B = 'fedcba9876543210fedcba9876543210'
const A_HYPHENS = '01234567-89AB-cdef-0123-456789abcdef'
const LINK_A = `https://www.notion.so/acme/Governance-${A}`
const LINK_B = `https://app.notion.com/p/${B}`
const PRETTY = '{\n  "universe_version": "1.0.0",\n  "org": "acme",\n  "registered_apps": []\n}\n'
const GOVERNED = (link: string): string => `{\n  "org": "acme",\n  "governance": { "source": "notion", "notion_url": "${link}" },\n  "registered_apps": ["api"]\n}\n`

const made: string[] = []

afterEach(() => {
  broken.rename = false
  broken.chmod = false
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

function folder(file?: string, text?: string | Buffer): string {
  const dir = mkdtempSync(join(tmpdir(), 'rsct-gov-cli-'))
  made.push(dir)
  if (file !== undefined) writeFileSync(join(dir, file), text ?? '')
  return dir
}

interface Run {
  code: number
  out: string
  err: string
}

function run(...args: string[]): Run {
  const out: string[] = []
  const err: string[] = []
  const code = runGovernance(args, { stdout: { write: (t) => out.push(t) }, stderr: { write: (t) => err.push(t) }, cwd: tmpdir() })
  return { code, out: out.join(''), err: err.join('') }
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

function commit(dir: string, text: string): string {
  if (!existsSync(join(dir, '.git'))) {
    git(dir, 'init', '-q')
    git(dir, 'symbolic-ref', 'HEAD', 'refs/heads/main')
  }
  writeFileSync(join(dir, '.universe.json'), text)
  git(dir, 'add', '-A')
  git(dir, 'commit', '-q', '-m', 'x')
  return git(dir, 'rev-parse', 'HEAD')
}

function lines(r: Run): string[] {
  return r.out.trimEnd().split('\n')
}

function refused(r: Run, words: RegExp): void {
  expect(r.code).toBe(1)
  expect(r.out, 'mutation: the last line printed after a refusal').toBe('')
  expect(r.err).toMatch(words)
}

describe('rsct-mcp governance read', () => {
  it('a universe that never chose says universe, in a fixed order, with the last line', () => {
    expect(run('read', folder('.universe.json', PRETTY))).toEqual({
      code: 0,
      err: '',
      out: 'GOVERNANCE_SOURCE=universe\nGOVERNANCE_ROOT=\nGOVERNANCE_URL=\nGOVERNANCE_WORKTREE=universe\nGOVERNANCE_WORKTREE_ROOT=\nGOVERNANCE_WORKTREE_URL=\nGOVERNANCE_COPY=same\nGOVERNANCE_ONLY_HERE=no\nGOVERNANCE_ANY_NOTION=no\nGOVERNANCE_UNREAD=no\nGOVERNANCE_OK=yes\n',
    })
  })

  it('a folder that is not a universe is an error, never "universe"', () => {
    refused(run('read', folder()), /is not a universe: neither the folder nor its git history/)
    refused(run('read', join(folder(), 'gone')), /is not a folder/)
    refused(run('read', '~/projects/acme-universe'), /is not a folder/)
    refused(run('read', join(folder('.universe.json', PRETTY), '.universe.json')), /is not a folder/)
  })

  it('a folder git cannot read, with no file in it, is not told as "no universe"', () => {
    const dir = folder('.git', 'gitdir: gone\n')
    const r = run('read', dir)
    expect(r.code, r.err).toBe(0)
    expect(lines(r), 'mutation: an unread history told as a folder that never was a universe').toEqual(expect.arrayContaining(['GOVERNANCE_WORKTREE=absent', 'GOVERNANCE_COPY=absent', 'GOVERNANCE_UNREAD=yes']))
  })

  it('a file that is not JSON is unreadable, and says so', () => {
    const r = run('read', folder('.universe.json', '{ "org": '))
    expect(r.code).toBe(0)
    expect(lines(r), 'mutation: a broken file told as a choice of universe').toEqual(expect.arrayContaining(['GOVERNANCE_WORKTREE=unreadable', 'GOVERNANCE_COPY=unreadable']))
    expect(r.out).toContain('GOVERNANCE_NOTE=The .universe.json in the folder cannot be used: the file is not valid JSON.')
  })

  it('tells the folder apart from the version RSCT follows, with both links', () => {
    const dir = folder()
    commit(dir, GOVERNED(LINK_A))
    writeFileSync(join(dir, '.universe.json'), GOVERNED(LINK_B))
    const r = run('read', dir)
    expect(lines(r)).toEqual(expect.arrayContaining(['GOVERNANCE_SOURCE=notion', `GOVERNANCE_ROOT=${A}`, `GOVERNANCE_URL=${LINK_A}`, 'GOVERNANCE_WORKTREE=notion', `GOVERNANCE_WORKTREE_ROOT=${B}`, `GOVERNANCE_WORKTREE_URL=${LINK_B}`, 'GOVERNANCE_COPY=differs', 'GOVERNANCE_ANY_NOTION=yes']))
    expect(r.out).toContain('GOVERNANCE_NOTE=The universe')
    expect(lines(r).at(-1)).toBe('GOVERNANCE_OK=yes')
  })

  it('a copy behind the default branch shows universe in the folder and notion as the source', () => {
    const dir = folder()
    const old = commit(dir, PRETTY)
    git(dir, 'update-ref', 'refs/rsct/default', commit(dir, GOVERNED(LINK_A)))
    git(dir, 'reset', '-q', '--hard', old)
    expect(lines(run('read', dir)), 'mutation: an old copy told as a change of the developer').toEqual(expect.arrayContaining(['GOVERNANCE_SOURCE=notion', 'GOVERNANCE_WORKTREE=universe', 'GOVERNANCE_COPY=behind', 'GOVERNANCE_ANY_NOTION=yes']))
    writeFileSync(join(dir, '.universe.json'), GOVERNED(LINK_B))
    expect(lines(run('read', dir)), 'mutation: an edit in an old copy told as only old').toContain('GOVERNANCE_COPY=differs')
  })

  it('a change merged but never synced differs: the copy is not behind', () => {
    const dir = folder()
    git(dir, 'init', '-q')
    git(dir, 'symbolic-ref', 'HEAD', 'refs/heads/main')
    git(dir, 'update-ref', 'refs/rsct/default', commit(dir, PRETTY))
    commit(dir, GOVERNED(LINK_A))
    const r = run('read', dir)
    expect(lines(r)).toEqual(expect.arrayContaining(['GOVERNANCE_SOURCE=universe', 'GOVERNANCE_WORKTREE=notion', 'GOVERNANCE_COPY=differs', 'GOVERNANCE_ANY_NOTION=yes']))
    expect(r.out).toContain('rsct_universe_sync')
  })

  it('says whether the difference is only in this copy', () => {
    const only = (dir: string): string | undefined => lines(run('read', dir)).find((l) => l.startsWith('GOVERNANCE_ONLY_HERE='))?.slice(21)
    const dir = folder()
    const plain = commit(dir, PRETTY)
    writeFileSync(join(dir, '.universe.json'), GOVERNED(LINK_A))
    expect(only(dir), 'mutation: with no synced default branch, HEAD taken for what the org follows').toBe('no')
    git(dir, 'update-ref', 'refs/rsct/default', plain)
    expect(only(dir)).toBe('yes')
    const chosen = commit(dir, GOVERNED(LINK_A))
    expect(only(dir), 'a commit no remote branch has').toBe('yes')
    git(dir, 'update-ref', 'refs/remotes/origin/main', chosen)
    expect(only(dir), 'mutation: a choice that may be merged already told as a draft of this copy').toBe('no')
    git(dir, 'update-ref', 'refs/rsct/default', chosen)
    expect(only(dir), 'nothing differs').toBe('no')
    git(dir, 'reset', '-q', '--hard', plain)
    expect(only(dir), 'an old copy').toBe('no')
    writeFileSync(join(dir, '.universe.json'), GOVERNED(LINK_B))
    expect(only(dir), 'an edit in an old copy').toBe('yes')
  })

  it('asks what the fetched remote branches say, not whether HEAD was pushed', () => {
    const only = (dir: string): string | undefined => lines(run('read', dir)).find((l) => l.startsWith('GOVERNANCE_ONLY_HERE='))?.slice(21)
    const remote = (dir: string, name: string, change: () => void): void => {
      const head = git(dir, 'rev-parse', 'HEAD')
      change()
      git(dir, 'add', '-A')
      git(dir, 'commit', '-q', '--allow-empty', '-m', 'x')
      git(dir, 'update-ref', `refs/remotes/origin/${name}`, 'HEAD')
      git(dir, 'reset', '-q', '--hard', head)
    }
    const file = (dir: string): string => join(dir, '.universe.json')
    const dir = folder()
    const plain = commit(dir, PRETTY)
    git(dir, 'update-ref', 'refs/rsct/default', plain)
    remote(dir, 'apps', () => writeFileSync(file(dir), PRETTY.replace('[]', '["api"]')))
    remote(dir, 'docs', () => writeFileSync(join(dir, 'README.md'), 'x\n'))
    writeFileSync(file(dir), GOVERNED(LINK_A))
    expect(only(dir), 'mutation: any other branch taken for a choice').toBe('yes')
    git(dir, 'reset', '-q', '--hard')
    remote(dir, 'main', () => writeFileSync(file(dir), GOVERNED(LINK_A)))
    writeFileSync(file(dir), GOVERNED(LINK_A))
    expect(only(dir), 'mutation: an edit told as a draft while a fetched branch has the choice').toBe('no')
    git(dir, 'reset', '-q', '--hard', 'refs/remotes/origin/main')
    git(dir, 'commit', '-q', '--allow-empty', '-m', 'of this copy')
    expect(only(dir), 'mutation: one local commit on top of the pulled merge hides it').toBe('no')
    remote(dir, 'main', () => writeFileSync(file(dir), GOVERNED(LINK_B)))
    git(dir, 'reset', '-q', '--hard', plain)
    writeFileSync(file(dir), GOVERNED(LINK_A))
    expect(only(dir), 'mutation: only the choice of this copy looked for, and the org chose another page').toBe('no')
    git(dir, 'update-ref', '-d', 'refs/remotes/origin/main')
    expect(only(dir)).toBe('yes')
    remote(dir, 'broken', () => writeFileSync(file(dir), 'not json\n'))
    writeFileSync(file(dir), GOVERNED(LINK_A))
    expect(only(dir), 'mutation: a branch nobody could read taken for one that says nothing').toBe('no')
    git(dir, 'update-ref', '-d', 'refs/remotes/origin/broken')
    expect(only(dir)).toBe('yes')
    const branch = join(dir, '.git', 'refs', 'remotes', 'upstream')
    mkdirSync(branch, { recursive: true })
    writeFileSync(join(branch, 'main'), '')
    expect(only(dir), 'mutation: a ref git cannot read taken for no branch').toBe('no')
  })

  it('a merge that brings Notion back counts, though the default branch had that commit', () => {
    const dir = folder()
    commit(dir, PRETTY)
    const chosen = commit(dir, GOVERNED(LINK_A))
    const back = commit(dir, PRETTY)
    git(dir, 'update-ref', 'refs/rsct/default', back)
    git(dir, 'checkout', '-q', '-b', 'develop', chosen)
    git(dir, 'commit', '-q', '--allow-empty', '-m', 'of the branch')
    git(dir, 'merge', '-q', '-s', 'ours', '--no-edit', back)
    git(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
    expect(lines(run('read', dir)), 'mutation: the history git simplifies by default').toEqual(expect.arrayContaining(['GOVERNANCE_SOURCE=universe', 'GOVERNANCE_COPY=differs', 'GOVERNANCE_ONLY_HERE=no']))
  })

  it.skipIf(process.platform === 'win32')('does not say "only here" when the file is a link, whose history does not show the choice', () => {
    const dir = folder('real.json', PRETTY)
    symlinkSync('real.json', join(dir, '.universe.json'))
    git(dir, 'init', '-q')
    git(dir, 'add', '-A')
    git(dir, 'commit', '-q', '-m', 'x')
    git(dir, 'update-ref', 'refs/rsct/default', 'HEAD')
    writeFileSync(join(dir, 'real.json'), GOVERNED(LINK_A))
    git(dir, 'commit', '-q', '-a', '-m', 'x')
    git(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
    expect(lines(run('read', dir)), 'mutation: a merged choice behind a link told as a draft').toEqual(expect.arrayContaining(['GOVERNANCE_SOURCE=universe', 'GOVERNANCE_COPY=differs', 'GOVERNANCE_ONLY_HERE=no']))
  })

  it('a branch from before the file existed does not count', () => {
    const dir = folder()
    git(dir, 'init', '-q')
    git(dir, 'symbolic-ref', 'HEAD', 'refs/heads/main')
    git(dir, 'commit', '-q', '--allow-empty', '-m', 'first')
    git(dir, 'commit', '-q', '--allow-empty', '-m', 'of a branch')
    git(dir, 'update-ref', 'refs/remotes/origin/early', 'HEAD')
    git(dir, 'reset', '-q', '--hard', 'HEAD~1')
    git(dir, 'update-ref', 'refs/rsct/default', commit(dir, PRETTY))
    writeFileSync(join(dir, '.universe.json'), GOVERNED(LINK_A))
    expect(lines(run('read', dir)), 'mutation: every commit of the remote read, not only those that change the file').toContain('GOVERNANCE_ONLY_HERE=yes')
  })

  it('an old branch the default branch already has does not count', () => {
    const dir = folder()
    git(dir, 'update-ref', 'refs/remotes/origin/to-notion', commit(dir, GOVERNED(LINK_B)))
    git(dir, 'update-ref', 'refs/rsct/default', commit(dir, PRETTY))
    writeFileSync(join(dir, '.universe.json'), GOVERNED(LINK_A))
    expect(lines(run('read', dir)), 'mutation: a branch merged before the org went back to git').toContain('GOVERNANCE_ONLY_HERE=yes')
  })

  it('does not say "only here" when HEAD cannot be read', () => {
    const dir = folder()
    git(dir, 'update-ref', 'refs/rsct/default', commit(dir, PRETTY))
    commit(dir, 'not json\n')
    writeFileSync(join(dir, '.universe.json'), GOVERNED(LINK_A))
    expect(lines(run('read', dir)), 'mutation: a version nobody could read taken for one that says nothing').toEqual(expect.arrayContaining(['GOVERNANCE_SOURCE=universe', 'GOVERNANCE_COPY=differs', 'GOVERNANCE_ONLY_HERE=no', 'GOVERNANCE_UNREAD=yes']))
  })

  it('does not say "only here" when the default branch has no file', () => {
    const dir = folder()
    git(dir, 'init', '-q')
    git(dir, 'symbolic-ref', 'HEAD', 'refs/heads/main')
    git(dir, 'commit', '-q', '--allow-empty', '-m', 'x')
    git(dir, 'update-ref', 'refs/rsct/default', 'HEAD')
    commit(dir, PRETTY)
    writeFileSync(join(dir, '.universe.json'), GOVERNED(LINK_A))
    expect(lines(run('read', dir)), 'mutation: the ref alone taken for a default branch that says universe').toEqual(expect.arrayContaining(['GOVERNANCE_SOURCE=universe', 'GOVERNANCE_COPY=differs', 'GOVERNANCE_ONLY_HERE=no']))
  })

  it('a folder without the file whose history has it is absent, not an error', () => {
    const dir = folder()
    commit(dir, GOVERNED(LINK_A))
    rmSync(join(dir, '.universe.json'))
    expect(lines(run('read', dir))).toEqual(expect.arrayContaining(['GOVERNANCE_SOURCE=notion', 'GOVERNANCE_WORKTREE=absent', 'GOVERNANCE_COPY=absent']))
  })
})

describe('rsct-mcp governance set', () => {
  const SHAPES: Array<[string, string, string]> = [
    ['two spaces', PRETTY, `{\n  "universe_version": "1.0.0",\n  "org": "acme",\n  "registered_apps": [],\n  "governance": { "source": "notion", "notion_url": "${LINK_A}" }\n}\n`],
    ['CRLF and tabs', '{\r\n\t"org": "acme",\r\n\t"registered_apps": ["a"]\r\n}\r\n', `{\r\n\t"org": "acme",\r\n\t"registered_apps": ["a"],\r\n\t"governance": { "source": "notion", "notion_url": "${LINK_A}" }\r\n}\r\n`],
    ['one line', '{"org":"acme","registered_apps":[]}', `{"org":"acme","registered_apps":[],"governance": { "source": "notion", "notion_url": "${LINK_A}" }}`],
    ['no key at all', '{ }\n', `{ "governance": { "source": "notion", "notion_url": "${LINK_A}" } }\n`],
    ['the name inside another object and inside text', '{\n  "x": { "governance": 1, "t": "\\"governance\\": {" },\n  "y": "a } ] \\\\"\n}', `{\n  "x": { "governance": 1, "t": "\\"governance\\": {" },\n  "y": "a } ] \\\\",\n  "governance": { "source": "notion", "notion_url": "${LINK_A}" }\n}`],
    ['a value RSCT cannot read', '{\n  "governance": ["old", { "a": "]" }],\n  "org": "acme"\n}', `{\n  "governance": { "source": "notion", "notion_url": "${LINK_A}" },\n  "org": "acme"\n}`],
    ['the key spelled with an escape', '{"govern\\u0061nce":null,"org":"acme"}', `{"govern\\u0061nce":{ "source": "notion", "notion_url": "${LINK_A}" },"org":"acme"}`],
  ]

  it.each(SHAPES)('%s: only the choice changes, byte for byte', (_name, before, after) => {
    const dir = folder('.universe.json', before)
    expect(run('set', dir, 'notion', LINK_A)).toEqual({ code: 0, err: '', out: 'GOVERNANCE_WRITTEN=yes\nGOVERNANCE_OK=yes\n' })
    expect(readFileSync(join(dir, '.universe.json'), 'utf8')).toBe(after)
    expect(run('set', dir, 'notion', LINK_A).out, 'mutation: a second run writes again').toBe('GOVERNANCE_WRITTEN=no\nGOVERNANCE_OK=yes\n')
    expect(readFileSync(join(dir, '.universe.json'), 'utf8')).toBe(after)
  })

  it('keeps the link without its query, changes the root, and goes back', () => {
    const dir = folder('.universe.json', PRETTY)
    run('set', dir, 'notion', `${LINK_A}?v=${B}&pvs=4#x`)
    expect(JSON.parse(readFileSync(join(dir, '.universe.json'), 'utf8')).governance).toEqual({ source: 'notion', notion_url: LINK_A })
    run('set', dir, 'notion', LINK_B)
    expect(lines(run('read', dir))).toContain(`GOVERNANCE_ROOT=${B}`)
    expect(run('set', dir, 'universe').out).toContain('GOVERNANCE_WRITTEN=yes')
    expect(JSON.parse(readFileSync(join(dir, '.universe.json'), 'utf8')).governance, 'mutation: the old link left behind').toEqual({ source: 'universe' })
  })

  it('universe writes nothing in a file that never named a source', () => {
    const dir = folder('.universe.json', PRETTY)
    expect(run('set', dir, 'universe').out).toBe('GOVERNANCE_WRITTEN=no\nGOVERNANCE_OK=yes\n')
    expect(readFileSync(join(dir, '.universe.json'), 'utf8')).toBe(PRETTY)
  })

  it.each([
    ['a bare id', A],
    ['a side peek', `https://www.notion.so/acme/Db-${B}?p=${A}`],
    ['a public site', `https://acme.notion.site/Governance-${A}`],
    ['another host', `https://notion.so.evil.example/p/${A}`],
    ['no id', 'https://www.notion.so/acme/Governance'],
  ])('%s is refused and the file stays as it was', (_name, link) => {
    const dir = folder('.universe.json', PRETTY)
    refused(run('set', dir, 'notion', link), /is not the link of a Notion page/)
    expect(readFileSync(join(dir, '.universe.json'), 'utf8')).toBe(PRETTY)
  })
})

describe('rsct-mcp governance anchor', () => {
  const config = (universe: string): string => `{\n  "rsct_version": "1.0.0",\n  "universe": ${universe},\n  "install": { "mode": "CREATE" }\n}\n`

  it.each([
    ['a block on several lines', '{\n    "name": "acme",\n    "local": "../u"\n  }', `{\n    "name": "acme",\n    "local": "../u",\n    "notion_roots": ["${A}"]\n  }`],
    ['a block on one line', '{ "name": "acme" }', `{ "name": "acme", "notion_roots": ["${A}"] }`],
    ['an empty block', '{}', `{ "notion_roots": ["${A}"] }`],
    ['an empty list', '{ "notion_roots": [] }', `{ "notion_roots": ["${A}"] }`],
    ['another root', `{ "notion_roots": ["${B}"], "name": "acme" }`, `{ "notion_roots": ["${B}","${A}"], "name": "acme" }`],
    ['a list on several lines', `{ "notion_roots": [\n      "${B}"\n    ] }`, `{ "notion_roots": [\n      "${B}",\n      "${A}"\n    ] }`],
  ])('%s: the root is added and nothing else changes', (_name, before, after) => {
    const dir = folder('.rsct.json', config(before))
    expect(run('anchor', dir, LINK_A)).toEqual({ code: 0, err: '', out: 'GOVERNANCE_WRITTEN=yes\nGOVERNANCE_OK=yes\n' })
    expect(readFileSync(join(dir, '.rsct.json'), 'utf8')).toBe(config(after))
    expect(run('anchor', dir, A_HYPHENS).out, 'mutation: the same page spelled another way added twice').toBe('GOVERNANCE_WRITTEN=no\nGOVERNANCE_OK=yes\n')
    expect(readFileSync(join(dir, '.rsct.json'), 'utf8')).toBe(config(after))
  })

  it.each([
    ['no universe block', '{ "rsct_version": "1.0.0" }', /has no "universe" block/],
    ['a universe that is not an object', '{ "universe": "x" }', /"universe" in .* is not an object/],
    ['a list with a link', `{ "universe": { "notion_roots": ["${LINK_A}"] } }`, /is not a list of Notion page ids/],
    ['a list that is not one', `{ "universe": { "notion_roots": "${A}" } }`, /is not a list of Notion page ids/],
    ['two universe blocks', '{ "universe": {}, "universe": {} }', /names "universe" more than once/],
    ['two lists', `{ "universe": { "notion_roots": [], "notion_roots": ["${B}"] } }`, /names "notion_roots" more than once/],
  ])('%s is refused and the file stays as it was', (_name, text, words) => {
    const dir = folder('.rsct.json', text)
    refused(run('anchor', dir, A), words)
    expect(readFileSync(join(dir, '.rsct.json'), 'utf8')).toBe(text)
  })

  it('refuses what is not a page, and a folder without .rsct.json', () => {
    const dir = folder('.rsct.json', config('{}'))
    refused(run('anchor', dir, 'naming-standards'), /is not a Notion page id, nor the link/)
    expect(readFileSync(join(dir, '.rsct.json'), 'utf8')).toBe(config('{}'))
    refused(run('anchor', folder(), A), /there is no \.rsct\.json in/)
  })
})

describe('rsct-mcp governance refuses files it cannot change safely', () => {
  it.each([
    ['a byte order mark', Buffer.from(`\uFEFF${PRETTY}`, 'utf8'), /byte order mark/],
    ['bytes that are not UTF-8', Buffer.concat([Buffer.from('{ "org": "'), Buffer.from([0xff, 0xfe]), Buffer.from('" }')]), /is not UTF-8 text/],
    ['a comment', Buffer.from('{ // x\n "org": "acme" }'), /is not valid JSON/],
    ['a trailing comma', Buffer.from('{ "org": "acme", }'), /is not valid JSON/],
    ['a list', Buffer.from('[]'), /is not a JSON object/],
    ['the key twice', Buffer.from('{ "governance": {}, "governance": {} }'), /names "governance" more than once/],
    ['more than 1 MB', Buffer.from(`{ "x": "${'a'.repeat(1_000_001)}" }`), /is larger than RSCT reads/],
  ])('%s', (_name, bytes, words) => {
    const dir = folder('.universe.json', bytes)
    refused(run('set', dir, 'notion', LINK_A), words)
    expect(readFileSync(join(dir, '.universe.json')).equals(bytes), 'mutation: a refused file written').toBe(true)
  })

  it('no .universe.json is said, and a folder in its place too', () => {
    refused(run('set', folder(), 'notion', LINK_A), /there is no \.universe\.json in/)
    const dir = folder()
    mkdirSync(join(dir, '.universe.json'))
    refused(run('set', dir, 'notion', LINK_A), /could not be read/)
  })

  it('a call it does not know prints the usage and exits 2', () => {
    const dir = folder('.universe.json', PRETTY)
    for (const args of [[], ['read'], ['read', ''], ['read', dir, 'x'], ['set', dir], ['set', dir, 'git'], ['set', dir, 'notion'], ['set', dir, 'universe', LINK_A], ['anchor', dir], ['write', dir]]) {
      const r = run(...args)
      expect(r.code, args.join(' ')).toBe(2)
      expect(r.out).toBe('')
      expect(r.err).toContain('Usage: rsct-mcp governance read')
    }
    expect(run('--help').code).toBe(0)
    expect(readFileSync(join(dir, '.universe.json'), 'utf8')).toBe(PRETTY)
  })
})

describe('the write', () => {
  const LINKED = '{ "universe": { "name": "acme" } }\n'

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('that cannot finish leaves the file whole and nothing beside it', () => {
    for (const [name, text, args] of [['.universe.json', PRETTY, ['set', 'notion', LINK_A]], ['.rsct.json', LINKED, ['anchor', A]]] as const) {
      const dir = folder(name, text)
      chmodSync(dir, 0o555)
      const r = run(args[0], dir, ...args.slice(1))
      chmodSync(dir, 0o755)
      refused(r, /could not be written \(EACCES\) and is as it was/)
      expect(readFileSync(join(dir, name), 'utf8'), 'mutation: written in place, so a full disk cuts it').toBe(text)
      expect(readdirSync(dir)).toEqual([name])
    }
  })

  it('that fails at the end leaves the file whole and no other file', () => {
    const dir = folder('.universe.json', PRETTY)
    broken.rename = true
    refused(run('set', dir, 'notion', LINK_A), /could not be written \(EBUSY\) and is as it was/)
    expect(readFileSync(join(dir, '.universe.json'), 'utf8')).toBe(PRETTY)
    expect(readdirSync(dir), 'mutation: the new text left beside the file').toEqual(['.universe.json'])
  })

  it('does not change the mode when it is already right, on a disk that refuses chmod', () => {
    const dir = folder('.universe.json', PRETTY)
    chmodSync(join(dir, '.universe.json'), 0o600)
    broken.chmod = true
    expect(run('set', dir, 'notion', LINK_A).code, 'mutation: chmod on every write').toBe(0)
  })

  it.skipIf(process.getuid?.() === 0)('refuses a read-only file', () => {
    const dir = folder('.universe.json', PRETTY)
    chmodSync(join(dir, '.universe.json'), 0o444)
    const r = run('set', dir, 'notion', LINK_A)
    chmodSync(join(dir, '.universe.json'), 0o644)
    refused(r, /could not be written/)
    expect(readFileSync(join(dir, '.universe.json'), 'utf8'), 'mutation: a file closed to writing replaced').toBe(PRETTY)
    expect(readdirSync(dir)).toEqual(['.universe.json'])
  })

  it.skipIf(process.platform === 'win32').each([0o600, 0o666])('keeps the mode of the file (%o), and a link stays a link', (mode) => {
    const dir = folder('real.json', PRETTY)
    chmodSync(join(dir, 'real.json'), mode)
    symlinkSync('real.json', join(dir, '.universe.json'))
    expect(run('set', dir, 'notion', LINK_A).code).toBe(0)
    expect(lstatSync(join(dir, '.universe.json')).isSymbolicLink(), 'mutation: the link replaced by a file').toBe(true)
    expect(statSync(join(dir, 'real.json')).mode & 0o777, 'mutation: the mode of a new file').toBe(mode)
    expect(readFileSync(join(dir, 'real.json'), 'utf8')).toContain(LINK_A)
    expect(readdirSync(dir).sort()).toEqual(['.universe.json', 'real.json'])
  })
})

describe('the splice', () => {
  it('finds the end of a text that holds escaped quotes, braces and commas', () => {
    const text = '{\n  "say \\"hi\\"": "a \\"b\\", } ] \\\\",\n  "org": "acme"\n}\n'
    const dir = folder('.universe.json', text)
    expect(run('set', dir, 'notion', LINK_A).code, 'mutation: an escaped quote read as the end of the text').toBe(0)
    expect(readFileSync(join(dir, '.universe.json'), 'utf8')).toBe(text.replace('"acme"', `"acme",\n  "governance": { "source": "notion", "notion_url": "${LINK_A}" }`))
  })
})

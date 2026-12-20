import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

import { knowledgePieces, searchMemory, searchWords, type FoundPiece, type MemorySearch } from '../../src/lib/memory-search.js'
import { canonicalPath, clearAnchorCache } from '../../src/lib/repo-anchor.js'
import { memorySearchHandler, memorySearchInputSchema, memorySearchTool, type MemorySearchOutput } from '../../src/tools/memory-search.js'

const TEMPLATES = resolve(__dirname, '..', '..', '..', 'doc-templates', 'knowledge')
const KNOWLEDGE = 'documentation/knowledge'

let box: string
let repo: string

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

function put(path: string, text: string, root = repo): void {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), text)
}

function save(message: string): void {
  git(repo, 'add', '-A')
  git(repo, 'commit', '-q', '-m', message)
}

function configure(memory: unknown): void {
  put('.rsct.json', JSON.stringify({ rsct_version: '2.31.0', app: { name: 'a', org: 'o' }, ...(memory === undefined ? {} : { memory }) }))
}

const call = (input: Record<string, unknown>): Promise<MemorySearchOutput> => memorySearchHandler({ project_root: repo, ...input })
const headings = (found: MemorySearch): string[] => found.results.map(({ heading }) => heading)
const entry = (heading: string, text: string): string => `### ${heading}\n\n${text}\n\n`
const record = (name: string, facts: string, told: string): string =>
  `# Session record ${name}\n\n<!-- rsct:facts -->\n${facts}\n<!-- /rsct:facts -->\n\n<!-- rsct:agent -->\n${told}\n<!-- /rsct:agent -->\n`

function tree(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true, recursive: true }).map((found) => join(found.parentPath, found.name)).filter((path) => !path.includes(`${join(repo, '.git')}`)).sort()
}

beforeEach(() => {
  clearAnchorCache()
  box = canonicalPath(mkdtempSync(join(tmpdir(), 'rsct-search-')))
  repo = join(box, 'app')
  mkdirSync(repo)
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'config', 'user.email', 't@example.com')
  git(repo, 'config', 'user.name', 't')
  git(repo, 'config', 'core.autocrlf', 'false')
  configure({ enabled: true })
  put('.gitignore', '.rsct/\n')
  put('src/payments.ts', 'export const pay = 1\n')
  save('first')
})

afterEach(() => {
  clearAnchorCache()
  rmSync(box, { recursive: true, force: true })
})

describe('with the memory off nothing is read', () => {
  for (const memory of [undefined, { enabled: false }, { enabled: 'true' }, {}, true, null]) {
    it(`memory ${JSON.stringify(memory)}: disabled, with no result, no file and no log`, async () => {
      configure(memory)
      put(`${KNOWLEDGE}/incident-log.md`, entry('INC-001 — Queue', 'The queue stopped.'))
      const before = tree(repo)
      expect(await call({ query: 'queue', include_change: true })).toMatchObject({ status: 'disabled', results: [], searched: { files: 0 }, always_whole: [], change: null })
      expect(tree(repo)).toEqual(before)
    })
  }

  it('a folder RSCT does not manage answers disabled too', async () => {
    rmSync(join(repo, '.rsct.json'))
    expect((await call({ query: 'queue' })).status).toBe('disabled')
  })
})

describe('what is searched', () => {
  it('the files setup creates hold no entry: the invented examples never come back', async () => {
    const names = readdirSync(TEMPLATES)
    expect(names.length).toBeGreaterThan(10)
    for (const name of names) put(`${KNOWLEDGE}/${name.replace('.template', '')}`, readFileSync(join(TEMPLATES, name), 'utf8'))
    const found = await call({ query: 'vendor incident capacity checkout refund deploy entry example TODO' })
    expect(found).toMatchObject({ status: 'nothing_found', results: [], searched: { pieces: 0 }, always_whole: [`${KNOWLEDGE}/anti-decisions.md`, `${KNOWLEDGE}/business-rules.md`] })
    expect(found.hints[0]).toContain('no entry yet')
  })

  it('an entry added to a file setup created is found, and its neighbours stay out', async () => {
    const template = readFileSync(join(TEMPLATES, 'incident-log.md.template'), 'utf8').replace(/<TODO[^\n]*/, entry('INC-001 — Checkout queue', 'The checkout queue stopped when the broker restarted.'))
    put(`${KNOWLEDGE}/incident-log.md`, template)
    const found = await call({ query: 'checkout' })
    expect(headings(found)).toEqual(['INC-001 — Checkout queue'])
    expect(found.results[0]!.text).toBe('The checkout queue stopped when the broker restarted.')
  })

  it('an entry named like a template section is kept when it is not one: only a level-2 title opens a template section', () => {
    const page = `## Entry schema\n\n### INC-NNN\n\nfilled by hand\n\n## Entries\n\n### Example entry point of the API\n\nkept\n`
    expect(knowledgePieces('a.md', page)).toEqual([{ heading: 'Example entry point of the API', under: 'Entries', text: 'kept' }])
  })

  it('README, business rules and anti-decisions are named, never searched; every other page is, in any folder', async () => {
    for (const path of [`${KNOWLEDGE}/README.md`, `${KNOWLEDGE}/business-rules.md`, `${KNOWLEDGE}/anti-decisions.md`, `${KNOWLEDGE}/nested/readme.md`]) put(path, entry('Left', 'the broker word'))
    put('documentation/decisions.md', entry('ADR-001', 'the broker word'))
    put('CONVENTIONS.md', 'the broker word')
    put(`${KNOWLEDGE}/notes.txt`, 'the broker word')
    put(`${KNOWLEDGE}/nested/deep/runbook.md`, '# Runbook of the broker\n\nIntro text.\n\n## Restart\n\nRestart the broker first.\n')
    const found = await call({ query: 'broker' })
    expect(headings(found).sort()).toEqual(['Restart', 'Runbook of the broker'])
    expect(found.results.map(({ path }) => path)).toEqual([`${KNOWLEDGE}/nested/deep/runbook.md`, `${KNOWLEDGE}/nested/deep/runbook.md`])
    expect(found.always_whole).toEqual(['documentation/decisions.md', `${KNOWLEDGE}/anti-decisions.md`, `${KNOWLEDGE}/business-rules.md`, 'CONVENTIONS.md'])
    expect(found.hints.join(' ')).toContain('read them whole: documentation/decisions.md')
  })

  it('a section is found by the title of its page and by the one above it', async () => {
    put(`${KNOWLEDGE}/runbook.md`, '# Stripe webhooks\n\n## Retry\n\nThe event is sent again.\n\n## Datadog\n\n### Contract\n\nEnds in march.\n')
    expect((await call({ query: 'stripe' })).results.map(({ heading, under }) => [heading, under]).sort()).toEqual([['Contract', 'Stripe webhooks > Datadog'], ['Retry', 'Stripe webhooks']])
    expect(headings(await call({ query: 'datadog' }))).toEqual(['Contract'])
  })

  it('a section belongs to the last title before it, and a comment in a code block is not a title', async () => {
    put(`${KNOWLEDGE}/vendors.md`, '# Stripe\n\n## Contract\n\nEnds in march.\n\n# Datadog\n\nMonitoring.\n\n## Contract\n\n```bash\n# not a title\ncurl\n```\n\n## Price\n\nEnds in june.\n')
    const found = await call({ query: 'datadog' })
    expect(found.results.map(({ heading, under }) => [heading, under]).sort()).toEqual([['Contract', 'Datadog'], ['Datadog', ''], ['Price', 'Datadog']])
    expect((await call({ query: 'stripe' })).results.map(({ heading, under, text }) => [heading, under, text])).toEqual([['Contract', 'Stripe', 'Ends in march.']])
  })

  it('a fence closes only with one like it, and backticks on one line are not a fence', () => {
    const under = (page: string): string[] => knowledgePieces('a.md', page).map(({ heading, under: above }) => `${above} | ${heading}`)
    expect(under('# One\n\n```npm install```\n\n## A\n\nx\n\n# Two\n\n## B\n\nx\n')).toContain('Two | B')
    expect(under('# One\n\n## A\n\n````md\n```bash\n# inner\n```\n````\n\n## B\n\nx\n')).toEqual(['One | A', 'One | B'])
    expect(under('# One\n\n## A\n\n~~~\n```\n# inner\n~~~\n\n# Two\n\n## B\n\nx\n')).toEqual(['One | A', 'Two | B'])
    expect(under('# One\n\n## A\n\n```\n```js\n# inner\n```\n\n# Two\n\n## B\n\nx\n')).toEqual(['One | A', 'Two | B'])
  })

  it('a file setup created and left empty, with the waiting line taken out, has no entry', async () => {
    for (const name of readdirSync(TEMPLATES)) put(`${KNOWLEDGE}/${name.replace('.template', '')}`, readFileSync(join(TEMPLATES, name), 'utf8').replace(/^<TODO.*$/gm, ''))
    expect((await call({ query: 'entries incident skills capacity snapshots inventory' })).searched.pieces).toBe(0)
    put(`${KNOWLEDGE}/incident-log.md`, readFileSync(join(TEMPLATES, 'incident-log.md.template'), 'utf8').replace(/^<TODO.*$/gm, '### Never restart the broker\n'))
    expect(headings(await call({ query: 'broker' }))).toEqual(['Never restart the broker'])
    put(`${KNOWLEDGE}/vendor-relationships.md`, `${readFileSync(join(TEMPLATES, 'vendor-relationships.md.template'), 'utf8')}\n# Our own notes\n\nThe zeppelin is late.\n`)
    expect(headings(await call({ query: 'zeppelin' }))).toEqual(['Our own notes'])
  })

  it('a title with nothing under it is an entry; one that only opens others, or waits to be filled, is not', async () => {
    put(`${KNOWLEDGE}/a.md`, '# Page\n\n## Never run pnpm here\n\n## Entries\n\n### Never force push\n\n---\n\n## Skills\n\n<TODO: list them>\n')
    put(`${KNOWLEDGE}/b.md`, '# Only a title about pnpm\n')
    expect(headings(await call({ query: 'pnpm' })).sort()).toEqual(['Never run pnpm here', 'Only a title about pnpm'])
    expect(headings(await call({ query: 'push' }))).toEqual(['Never force push'])
    expect(headings(await call({ query: 'entries skills' }))).toEqual(['Never force push'])
  })

  it('a folder that cannot be listed, a linked folder and a file in another encoding are named, and the rest is searched', async () => {
    put(`${KNOWLEDGE}/a.md`, entry('A', 'broker'))
    put('shared/team.md', entry('Team', 'broker'), box)
    symlinkSync(join(box, 'shared'), join(repo, KNOWLEDGE, 'shared'), 'junction')
    writeFileSync(join(repo, KNOWLEDGE, 'latin1.md'), Buffer.from(entry('Cobrança', 'broker'), 'latin1'))
    writeFileSync(join(repo, KNOWLEDGE, 'utf16.md'), Buffer.from(entry('Wide', 'broker'), 'utf16le'))
    const found = await call({ query: 'broker' })
    expect(headings(found)).toEqual(['A'])
    expect(found.not_read).toEqual([
      { path: `${KNOWLEDGE}/shared`, reason: expect.stringContaining('link') },
      { path: `${KNOWLEDGE}/latin1.md`, reason: expect.stringContaining('UTF-8') },
      { path: `${KNOWLEDGE}/utf16.md`, reason: expect.stringContaining('UTF-8') },
    ])
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a folder without permission hides only itself', async () => {
    put(`${KNOWLEDGE}/a.md`, entry('A', 'broker'))
    put(`${KNOWLEDGE}/locked/b.md`, entry('B', 'broker'))
    chmodSync(join(repo, KNOWLEDGE, 'locked'), 0)
    try {
      const found = await call({ query: 'broker' })
      expect(headings(found)).toEqual(['A'])
      expect(found.not_read.map(({ path }) => path)).toEqual([`${KNOWLEDGE}/locked`])
    } finally {
      chmodSync(join(repo, KNOWLEDGE, 'locked'), 0o755)
    }
  })

  it('a memory that could not be read is not told as empty', async () => {
    put(KNOWLEDGE, 'a file in place of the folder')
    const found = await call({ query: 'broker' })
    expect(found.not_read).toHaveLength(1)
    expect(found.hints.join(' ')).not.toContain('no entry yet')
  })

  it('a comment is left out, and one that never closes hides nothing', () => {
    expect(knowledgePieces('a.md', '## A\n\nkept <!-- gone\nstill gone --> also kept\n')).toEqual([{ heading: 'A', under: '', text: 'kept  also kept' }])
    expect(knowledgePieces('a.md', '## A\n\nwrite `<!--` first\n\n## B\n\nlast\n').map(({ heading }) => heading)).toEqual(['A', 'B'])
  })

  it('a file with CRLF reads the same as one with LF', () => {
    const page = '# Page\n\nIntro\n\n## When to capture\n\nno\n\n## Entries\n\n### A\n\none\ntwo\n\n---\n'
    expect(knowledgePieces('a.md', page.replace(/\n/g, '\r\n'))).toEqual(knowledgePieces('a.md', page))
    expect(knowledgePieces('a.md', page)).toEqual([{ heading: 'Page', under: '', text: 'Intro' }, { heading: 'A', under: 'Page > Entries', text: 'one\ntwo' }])
  })

  it('a file that cannot be read is named', async () => {
    put(`${KNOWLEDGE}/huge.md`, entry('Huge', 'broker '.repeat(200_000)))
    put(`${KNOWLEDGE}/small.md`, entry('Small', 'broker'))
    const found = await call({ query: 'broker' })
    expect(headings(found)).toEqual(['Small'])
    expect(found.not_read).toEqual([{ path: `${KNOWLEDGE}/huge.md`, reason: expect.stringContaining('larger than') }])
    expect(found.hints.join(' ')).toContain('could not be read')
  })

  it('searching writes nothing', async () => {
    put(`${KNOWLEDGE}/a.md`, entry('A', 'broker'))
    const before = [tree(repo), git(repo, 'status', '--porcelain')]
    await call({ query: 'broker', include_change: true })
    expect([tree(repo), git(repo, 'status', '--porcelain')]).toEqual(before)
  })
})

describe('the session records', () => {
  const sessions = '.rsct/memory/sessions'

  it('are searched from every worktree, with what the agent told apart from the facts', async () => {
    const other = join(box, 'other')
    git(repo, 'worktree', 'add', '-q', '-b', 'side', other)
    put(`${sessions}/2026-12-19-main.md`, record('one', 'commits: fix the broker', 'the broker test failed twice'))
    clearAnchorCache()
    for (const root of [repo, other]) {
      const found = await memorySearchHandler({ project_root: root, query: 'broker' })
      expect(found.results.map(({ source, text }) => [source, text]).sort()).toEqual([['session_agent', 'the broker test failed twice'], ['session_facts', 'commits: fix the broker']])
      expect(found.results.every(({ uncommitted }) => uncommitted === true)).toBe(true)
      expect(found.results[0]!.path).toContain('2026-12-19-main.md')
    }
  })

  it('a caller that asks for the facts never receives what the agent told', () => {
    put(`${sessions}/a.md`, record('one', 'commits: fix the broker', 'the broker test failed twice'))
    put(`${sessions}/b.md`, '# Session record two\n\nthe marks were removed and the broker is fine\n')
    const all = searchMemory({ projectRoot: repo, query: 'broker' })
    expect(all.results.map(({ source }) => source).sort()).toEqual(['session_agent', 'session_agent', 'session_facts'])
    const facts = searchMemory({ projectRoot: repo, query: 'broker', factsOnly: true })
    expect(facts.results.map(({ source, text }) => [source, text])).toEqual([['session_facts', 'commits: fix the broker']])
  })
})

describe('the order', () => {
  const found = (query: string, more: Partial<Parameters<typeof searchMemory>[0]> = {}): MemorySearch => searchMemory({ projectRoot: repo, query, ...more })

  it('words match without accents, case, plural or the form of an identifier', () => {
    expect(searchWords('Cobrança e COBRANÇAS')).toEqual(['cobranca', 'cobranca'])
    expect(searchWords('as decisões e as configurações')).toEqual(searchWords('decisão configuração'))
    expect(searchWords('retryVendorCall retry_vendor')).toEqual(['retryvendorcall', 'retry', 'vendor', 'call', 'retry_vendor', 'retry', 'vendor'])
    expect(searchWords('the of a x')).toEqual([])
    expect(searchWords('оплата 支払い')).toHaveLength(2)
  })

  it('the singular finds the plural, and the plural the singular', () => {
    const pairs = 'cliente clientes, chave chaves, limite limites, table tables, service services, queue queues, cache caches, release released, file files, type types, class classes, setting settings, process processes, entry entries, id ids, vendedor vendedores, regra regras, decisão decisões, retry retries, deploying deploys, exceed exceeded, stop stopped, set settings, configuração configurações, mês meses, país países, vez vezes, cor cores, gás gases, bus buses, lens lenses, status statuses, case cases, base bases, fase fases, size sizes, use uses, box boxes, match matches, node nodes, page pages, type typed, name named, save saving, code coding, log logged, fix fixed, closes closed, closes closing, causes caused, pauses paused, raises raised, phases phased, parse parsed'
    for (const pair of pairs.split(', ')) {
      const [one, other] = pair.split(' ').map((word) => searchWords(word))
      expect(one, pair).toEqual(other)
    }
    for (const apart of [['string', 'str'], ['need', 'ne'], ['class', 'clas'], ['pode', 'pod'], ['use', 'US'], ['mês', 'me'], ['rate', 'rat'], ['nest', 'neste'], ['theme', 'them']]) expect(searchWords(apart[0]!), apart[0]).not.toEqual(searchWords(apart[1]!))
  })

  it('a rare word beats a common one, a title beats a body, and a short entry beats a long one', () => {
    put(`${KNOWLEDGE}/a.md`, [
      entry('Common', 'deploy deploy deploy deploy'),
      entry('Other', 'deploy on friday'),
      entry('Another', 'deploy by hand'),
      entry('Rare', 'the zeppelin'),
      entry('Broker', 'what it is'),
      entry('Mentions', 'a broker here'),
      entry('Long', `cron ${'unrelated words about nothing '.repeat(60)}`),
      entry('Short', 'cron at night'),
    ].join(''))
    expect(headings(found('deploy zeppelin'))[0]).toBe('Rare')
    expect(headings(found('broker'))).toEqual(['Broker', 'Mentions'])
    expect(headings(found('cron'))).toEqual(['Short', 'Long'])
  })

  it('the name of the page counts', () => {
    put(`${KNOWLEDGE}/vendor-relationships.md`, entry('VR-001 — Acme', 'contract ends in march'))
    put(`${KNOWLEDGE}/b.md`, entry('Other', 'nothing here'))
    expect(headings(found('vendor'))).toEqual(['VR-001 — Acme'])
  })

  it('a page that names a file of the task is found with no word in common, and only for that very name', () => {
    put(`${KNOWLEDGE}/a.md`, entry('Names it', 'not mypayments.ts: see `src/payments.ts:12`.') + entry('Title of payments.ts', 'x') + entry('Near', 'mypayments.ts and payments.tsx and payments.ts-old') + entry('None', 'nothing'))
    const result = found('zeppelin', { paths: ['src/payments.ts'] })
    expect(result.results.map(({ heading, signals }) => [heading, signals])).toEqual([['Names it', ['files']], ['Title of payments.ts', ['files']]])
    expect(headings(found('zeppelin', { paths: ['src\\payments.ts'] }))).toEqual(['Names it', 'Title of payments.ts'])
  })

  it('a page found by two signals comes before a page found by one', () => {
    put(`${KNOWLEDGE}/a.md`, entry('Word only', 'retry retry retry') + entry('Both', 'retry in payments.ts, among many other words that make it longer'))
    expect(headings(found('retry'))[0]).toBe('Word only')
    const both = found('retry', { paths: ['payments.ts'] })
    expect(both.results.map(({ heading, signals }) => [heading, signals])).toEqual([['Both', ['query', 'files']], ['Word only', ['query']]])
  })
})

describe('the change', () => {
  const change = (more: Partial<Parameters<typeof searchMemory>[0]> = {}): MemorySearch => searchMemory({ projectRoot: repo, query: 'zeppelin', includeChange: true, protectedBranches: ['main'], ...more })

  it('what was committed on the branch, edited and created counts, and the base is told', () => {
    put(`${KNOWLEDGE}/a.md`, entry('Committed', 'about refundWindow') + entry('Edited', 'about throttling') + entry('Created', 'about carrier.ts') + entry('None', 'nothing'))
    save('knowledge')
    const base = git(repo, 'rev-parse', 'HEAD')
    git(repo, 'checkout', '-q', '-b', 'work')
    put('src/refund.ts', 'export const refundWindow = 30\n')
    save('refund')
    put('src/payments.ts', 'export const throttling = 1\n')
    put('src/carrier.ts', 'export {}\n')
    const found = change()
    expect(headings(found).sort()).toEqual(['Committed', 'Created', 'Edited'])
    expect(found.change).toEqual({ base, files: 3, notes: [] })
    expect(found.results.find(({ heading }) => heading === 'Created')!.signals).toContain('files')
    expect(found.results.find(({ heading }) => heading === 'Edited')!.signals).toEqual(['change'])
    expect(searchMemory({ projectRoot: repo, query: 'zeppelin' })).toMatchObject({ results: [], change: null })
  })

  it('the lines of a file git does not know yet count, up to a limit, and a binary one does not', () => {
    put(`${KNOWLEDGE}/a.md`, entry('New', 'about throttling') + entry('Far', 'about zebras') + entry('Binary', 'about walrus'))
    put('src/new.ts', `export const throttling = 1\n${'q '.repeat(3_000)}\nzebras\n`)
    put('src/image.bin', 'walrus\0walrus')
    expect(headings(change())).toEqual(['New'])
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a new file that cannot be read is told', () => {
    put('src/secret.ts', 'throttling')
    chmodSync(join(repo, 'src/secret.ts'), 0)
    expect(change().change).toMatchObject({ files: 1, notes: ['1 new file(s) could not be read, so only their names were used'] })
  })

  it('the new files are read up to a limit in all', () => {
    put(`${KNOWLEDGE}/a.md`, entry('Last', 'about zebras'))
    put('src/zz.ts', 'zebras')
    for (let i = 0; i < 10; i++) put(`src/n${i}.ts`, 'q '.repeat(2_000))
    expect(headings(change())).toEqual(['Last'])
    for (let i = 10; i < 20; i++) put(`src/n${i}.ts`, 'q '.repeat(2_000))
    expect(headings(change())).toEqual([])
  })

  it('the pages themselves are not the change', () => {
    put(`${KNOWLEDGE}/a.md`, entry('Self', 'about throttling'))
    expect(change()).toMatchObject({ results: [], change: { files: 0 } })
  })

  it('a default branch that is not found is told, and the work not committed still counts', () => {
    put(`${KNOWLEDGE}/a.md`, entry('Edited', 'about throttling'))
    put('src/payments.ts', 'export const throttling = 1\n')
    const found = change({ protectedBranches: ['trunk', 'release/*'] })
    expect(headings(found)).toEqual(['Edited'])
    expect(found.change).toEqual({ base: null, files: 1, notes: [expect.stringContaining('default branch was not found')] })
  })

  it('the base comes from origin first, its default branch or the protected one', () => {
    const origin = join(box, 'origin.git')
    git(box, 'init', '-q', '--bare', '-b', 'trunk', origin)
    git(repo, 'remote', 'add', 'origin', origin)
    git(repo, 'push', '-q', 'origin', 'main:trunk')
    const pushed = git(repo, 'rev-parse', 'HEAD')
    put('src/payments.ts', 'export const pay = 2\n')
    save('only in the local main')
    git(repo, 'branch', 'trunk')
    expect(change({ protectedBranches: ['trunk', 'main'] }).change!.base).toBe(pushed)
    expect(change({ protectedBranches: ['main'] }).change!.base).toBe(git(repo, 'rev-parse', 'HEAD'))
    git(repo, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/trunk')
    expect(change({ protectedBranches: ['main'] }).change!.base).toBe(pushed)
  })

  it('a huge file does not push the others out, and the whole reading has an end', () => {
    const names = ['early', 'late', 'second', 'last']
    put(`${KNOWLEDGE}/a.md`, names.map((name) => entry(`The ${name}`, `about ${name}word`)).join(''))
    const file = (...lines: string[]): string => `diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@ contextword\n${lines.map((line) => `+${line}`).join('\n')}\n`
    const filler = Array.from({ length: 60 }, () => 'q '.repeat(50))
    const reading = (diff: string): string[] => {
      const executor = (_cwd: string, args: string[]) => ({ ok: true, stdout: args.includes('-U0') ? diff : args.includes('merge-base') ? 'abc\n' : '', stderr: '', exitCode: 0 })
      return headings(change({ executor })).sort()
    }
    expect(reading(file('earlyword', ...filler, 'lateword') + file('secondword'))).toEqual(['The early', 'The second'])
    expect(reading(file('earlyword') + file(...filler).repeat(20) + file('lastword'))).toEqual(['The early'])
    expect(reading(file('earlyword') + file(...filler).repeat(10) + file('lastword'))).toEqual(['The early', 'The last'])
  })

  it('the words of the change bring ten pages at most, so they do not bury the rest', () => {
    put(`${KNOWLEDGE}/a.md`, Array.from({ length: 15 }, (_, i) => entry(`E${i}`, 'about throttling')).join(''))
    put('src/payments.ts', 'export const throttling = 1\n')
    expect(change()).toMatchObject({ searched: { pieces: 15, without_match: 5 } })
  })

  it('the tool passes the files, the change and the protected branches of the project', async () => {
    put('.rsct.json', JSON.stringify({ rsct_version: '2.31.0', app: { name: 'a', org: 'o' }, memory: { enabled: true }, protected_branches: ['stable'] }))
    put(`${KNOWLEDGE}/a.md`, entry('By name', 'see carrier.ts') + entry('By change', 'about throttling'))
    save('pages')
    git(repo, 'branch', 'stable')
    git(repo, 'checkout', '-q', '-b', 'work')
    put('src/payments.ts', 'export const throttling = 1\n')
    save('work')
    expect(headings(await call({ query: 'zeppelin', paths: ['src/carrier.ts'] }))).toEqual(['By name'])
    const found = await call({ query: 'zeppelin', include_change: true })
    expect(headings(found)[0]).toBe('By change')
    expect(found.change).toEqual({ base: git(repo, 'rev-parse', 'stable'), files: 1, notes: [] })
  })

  it('in a repository with no commit the new files still count', () => {
    const fresh = join(box, 'fresh')
    put(`${KNOWLEDGE}/a.md`, entry('New', 'about throttling'), fresh)
    put('src/new.ts', 'export const throttling = 1\n', fresh)
    git(fresh, 'init', '-q')
    expect(headings(change({ projectRoot: fresh }))).toEqual(['New'])
  })

  it('git that does not answer is told, and the words still work', () => {
    put(`${KNOWLEDGE}/a.md`, entry('A', 'zeppelin'))
    const broken = () => ({ ok: false, stdout: '', stderr: '', exitCode: -1 })
    const found = change({ executor: broken })
    expect(found.results.map(({ heading, uncommitted }) => [heading, uncommitted])).toEqual([['A', null]])
    expect(found.change!.notes).toHaveLength(3)
  })
})

describe('whether a page is committed', () => {
  const uncommitted = (): Record<string, boolean | null> =>
    Object.fromEntries(searchMemory({ projectRoot: repo, query: 'broker' }).results.map((piece: FoundPiece) => [piece.heading, piece.uncommitted]))

  it('edited, created, ignored and renamed pages are not; the others are', () => {
    for (const name of ['kept', 'edited', 'old']) put(`${KNOWLEDGE}/${name}.md`, entry(name, 'broker'))
    put('.gitignore', '.rsct/\nprivate/\n')
    save('pages')
    put(`${KNOWLEDGE}/edited.md`, entry('edited', 'broker again'))
    put(`${KNOWLEDGE}/new folder/created.md`, entry('created', 'broker'))
    put(`${KNOWLEDGE}/private/ignored.md`, entry('ignored', 'broker'))
    git(repo, 'mv', `${KNOWLEDGE}/old.md`, `${KNOWLEDGE}/renamed.md`)
    expect(uncommitted()).toEqual({ kept: false, edited: true, created: true, ignored: true, old: true })
  })

  it('a setting of git that hides new files does not make them look committed', () => {
    git(repo, 'config', 'status.showUntrackedFiles', 'no')
    put(`${KNOWLEDGE}/created.md`, entry('created', 'broker'))
    expect(uncommitted()).toEqual({ created: true })
  })

  it('a repository kept inside the folder is not committed here', () => {
    const inner = join(repo, KNOWLEDGE, 'notes')
    put('a.md', entry('inner', 'broker'), inner)
    git(inner, 'init', '-q')
    expect(uncommitted()).toEqual({ inner: true })
  })

  it('a package of a monorepo is read from its own folder', () => {
    const root = join(repo, 'packages', 'api')
    put(`${KNOWLEDGE}/kept.md`, entry('kept', 'broker'), root)
    put(`${KNOWLEDGE}/edited.md`, entry('edited', 'broker'), root)
    save('pages')
    put(`${KNOWLEDGE}/edited.md`, entry('edited', 'broker again'), root)
    const found = searchMemory({ projectRoot: root, query: 'broker' })
    expect(Object.fromEntries(found.results.map((piece) => [piece.heading, piece.uncommitted]))).toEqual({ kept: false, edited: true })
  })
})

describe('the size of the answer', () => {
  it('what does not fit is listed with its size, and a smaller page still comes', async () => {
    const long = 'broker '.repeat(128).trim()
    put(`${KNOWLEDGE}/a.md`, entry('First', long) + entry('Second', long) + entry('Third', long) + entry('Small', 'broker and a few words') + entry('None', 'nothing'))
    const found = await call({ query: 'broker', max_chars: 4_000 })
    expect(headings(found)).toEqual(['First', 'Second', 'Small'])
    expect(found.left_out).toEqual([{ path: `${KNOWLEDGE}/a.md`, heading: 'Third', chars: long.length }])
    expect(found.left_out_total).toEqual({ pieces: 1, chars: long.length })
    expect(found.searched).toEqual({ files: 1, pieces: 5, without_match: 1 })
    expect(found.hints.join(' ')).toContain('did not fit')
    expect((await call({ query: 'broker' })).left_out).toEqual([])
  })

  it('a long entry is cut at a line, and says its whole size', async () => {
    const line = `${'broker and more words '.repeat(5).trim()}\n`
    put(`${KNOWLEDGE}/a.md`, entry('Long', line.repeat(80)) + entry('One line', 'carrier/broker '.repeat(200)))
    const [long, one] = (await call({ query: 'broker' })).results.sort((a, b) => a.heading.localeCompare(b.heading))
    expect(long).toMatchObject({ cut: true, chars: line.repeat(80).trim().length })
    expect(long!.text.length).toBeLessThanOrEqual(1_000)
    expect(long!.text.length).toBeGreaterThan(850)
    expect(new Set(long!.text.split('\n'))).toEqual(new Set([line.trim()]))
    expect(one!.text.endsWith('broker')).toBe(true)
    expect(one!.text.length).toBeGreaterThan(950)
  })

  it('a paragraph on one line after a short one is still shown', async () => {
    put(`${KNOWLEDGE}/a.md`, entry('Carrier', `**Status**: active\n${'broker and more words '.repeat(90)}`))
    const [piece] = (await call({ query: 'broker' })).results
    expect(piece!.text.length).toBeGreaterThan(900)
    expect(piece!.text.endsWith(' ')).toBe(false)
  })

  it('results and the list of what was left out stay within max_chars, and the total counts everything', async () => {
    const pages = Array.from({ length: 60 }, (_, i) => entry(`E${i} ${'título "longo" '.repeat(i % 7)}`, `broker "${'x "y"\n'.repeat(90)}"`))
    put(`${KNOWLEDGE}/deep/a.md`, pages.join(''))
    for (const size of [4_000, 12_000, 30_000]) {
      const found = await call({ query: 'broker', max_chars: size })
      expect(JSON.stringify(found.results).length + JSON.stringify(found.left_out).length).toBeLessThanOrEqual(size + 100)
      expect(found.results.length).toBeGreaterThan(0)
      expect(found.left_out.length).toBeGreaterThan(0)
      expect(JSON.stringify(found.left_out).length).toBeLessThanOrEqual(1_500)
      expect(found.results.length + found.left_out_total.pieces).toBe(60)
      expect(found.results.length + found.left_out.length).toBeLessThan(60)
    }
  })
})

describe('the input', () => {
  it('a match too big for the answer is found, not missing', async () => {
    put(`${KNOWLEDGE}/a.md`, entry(`broker ${'x'.repeat(3_000)}`, 'text'))
    const found = await call({ query: 'broker', max_chars: 4_000 })
    expect(found).toMatchObject({ status: 'found', results: [], left_out: [], left_out_total: { pieces: 1, chars: 4 } })
  })

  it('the published schema and the one that checks agree', () => {
    const published = memorySearchTool.inputSchema.properties as Record<string, { minimum?: number; maximum?: number; maxLength?: number; maxItems?: number }>
    const accepts = (input: Record<string, unknown>): boolean => memorySearchInputSchema.safeParse({ query: 'a', ...input }).success
    expect([accepts({ query: 'a'.repeat(published['query']!.maxLength!) }), accepts({ query: 'a'.repeat(published['query']!.maxLength! + 1) })]).toEqual([true, false])
    expect([accepts({ max_chars: published['max_chars']!.minimum! }), accepts({ max_chars: published['max_chars']!.minimum! - 1 })]).toEqual([true, false])
    expect([accepts({ max_chars: published['max_chars']!.maximum! }), accepts({ max_chars: published['max_chars']!.maximum! + 1 })]).toEqual([true, false])
    const paths = Array.from({ length: published['paths']!.maxItems! }, () => 'a.ts')
    expect([accepts({ paths }), accepts({ paths: [...paths, 'a.ts'] })]).toEqual([true, false])
    expect([accepts({ query: ' ' }), accepts({ other: 1 })]).toEqual([false, false])
    expect(memorySearchInputSchema.parse({ query: 'a' })).toEqual({ query: 'a', paths: [], include_change: false, max_chars: 12_000 })
    expect(published['max_chars']!.maximum).toBe(30_000)
  })

  it('words that are nowhere are told as that', async () => {
    put(`${KNOWLEDGE}/a.md`, entry('A', 'broker'))
    const found = await call({ query: 'zeppelin' })
    expect(found.status).toBe('nothing_found')
    expect(found.hints.join(' ')).toContain('does not mean nothing known')
  })
})

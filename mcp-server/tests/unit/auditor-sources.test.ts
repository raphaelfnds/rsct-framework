import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { changeHash, changeManifest, NESTED_REPOSITORY } from '../../src/lib/auditor-hash.js'
import { readUniverseAtRef } from '../../src/lib/auditor-sources.js'
import { openSweepRepo, readWorkingDiff } from '../../src/lib/comment-sweep/git-reads.js'
import { readNotionGovernance } from '../../src/lib/notion-read.js'
import { writeNotionKey } from '../../src/lib/notion-store.js'
import { readPlanSection } from '../../src/lib/roadmap.js'
import { KEY_VALUE_REGEX, maskSecretText, MASK_PLACEHOLDER } from '../../src/lib/secrets.js'
import { CHILD, KEY, ROOT, fakeClock, fakeNotion, hyphenated, markdown, page, pageTag } from './notion-fixture.js'

let base: string

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', ...args], { cwd, stdio: 'pipe' }).toString('utf8').trim()
}

function put(dir: string, rel: string, text: string | Buffer): void {
  const path = join(dir, rel)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}

function repo(name: string): string {
  const dir = join(base, name)
  mkdirSync(dir, { recursive: true })
  git(dir, 'init', '-q')
  return dir
}

beforeEach(() => {
  base = realpathSync.native(mkdtempSync(join(tmpdir(), 'rsct-auditor-sources-')))
})

afterEach(() => {
  rmSync(base, { recursive: true, force: true })
})

describe('masking secrets in free text', () => {
  it('masks the secret part of a line and keeps the rest', () => {
    const text = ['const ok = 1', `const k = "sk-${'a'.repeat(24)}" // key`, 'password: hunter2', 'token=a; other a a', 'url = https://bob:pw@example.test/x'].join('\n')
    const out = maskSecretText(text)
    expect(out.text.split('\n')).toEqual([
      'const ok = 1',
      `const k = "${MASK_PLACEHOLDER}" // key`,
      `password: ${MASK_PLACEHOLDER}`,
      `token=${MASK_PLACEHOLDER}; other a a`,
      `url = https://${MASK_PLACEHOLDER}@example.test/x`,
    ])
    expect(out.lines, 'mutation: the masked lines not reported').toEqual([2, 3, 4, 5])
  })

  it('masks every line of a private key block and the project\'s own patterns', () => {
    const text = ['a', '-----BEGIN RSA PRIVATE KEY-----', 'MIIBOgIBAAJBAK', 'xyz', '-----END RSA PRIVATE KEY-----', 'internal-ABC123 here'].join('\n')
    const out = maskSecretText(text, [{ id: 'extra-0', pattern: /internal-[A-Z0-9]+/ }])
    expect(out.text.split('\n'), 'mutation: only the BEGIN line of a key masked').toEqual(['a', MASK_PLACEHOLDER, MASK_PLACEHOLDER, MASK_PLACEHOLDER, MASK_PLACEHOLDER, `${MASK_PLACEHOLDER} here`])
    expect(out.lines).toEqual([2, 3, 4, 5, 6])
  })

  it('masks names joined by _ or written in camelCase, quoted values with spaces, and PGP key blocks', () => {
    const text = [
      'DB_PASSWORD=hunter2value',
      'GITHUB_TOKEN=ghx_abcdef123',
      'STRIPE_API_KEY=xyz123abc',
      'api_key: abc123',
      'const dbPassword = "pw value here"',
      'password = "correct horse battery staple"',
      'const maxTokens = countTokens(x)',
      'const tokenizer = new Tokenizer()',
      '-----BEGIN PGP PRIVATE KEY BLOCK-----',
      'lQOYBF',
      '-----END PGP PRIVATE KEY BLOCK-----',
      'after = 1',
    ].join('\n')
    const out = maskSecretText(text).text.split('\n')
    expect(out.slice(0, 4), 'mutation: a name joined by _ not read as a secret').toEqual([`DB_PASSWORD=${MASK_PLACEHOLDER}`, `GITHUB_TOKEN=${MASK_PLACEHOLDER}`, `STRIPE_API_KEY=${MASK_PLACEHOLDER}`, `api_key: ${MASK_PLACEHOLDER}`])
    expect(out[4], 'mutation: a camelCase name not read as a secret').toBe(`const dbPassword = "${MASK_PLACEHOLDER}"`)
    expect(out[5], 'mutation: a quoted value masked only to its first space').toBe(`password = "${MASK_PLACEHOLDER}"`)
    expect(out.slice(6, 8)).toEqual(['const maxTokens = countTokens(x)', 'const tokenizer = new Tokenizer()'])
    expect(out.slice(8), 'mutation: a PGP key block sent').toEqual([MASK_PLACEHOLDER, MASK_PLACEHOLDER, MASK_PLACEHOLDER, 'after = 1'])
  })

  it('masks acronyms in camelCase, named keys, an authorization scheme, and quotes with escapes or backticks', () => {
    const text = [
      'DBPassword: hunter2value',
      'APIToken=abc123',
      'PRIVATE_KEY=abc123',
      'privateKey: abc123',
      'Authorization: Bearer abc.def.ghi',
      'token = `one two`',
      'secret = "abc\\"def ghi"',
      'primaryKey: id',
    ].join('\n')
    expect(maskSecretText(text).text.split('\n'), 'mutation: a common form of secret sent').toEqual([
      `DBPassword: ${MASK_PLACEHOLDER}`,
      `APIToken=${MASK_PLACEHOLDER}`,
      `PRIVATE_KEY=${MASK_PLACEHOLDER}`,
      `privateKey: ${MASK_PLACEHOLDER}`,
      `Authorization: ${MASK_PLACEHOLDER}`,
      `token = \`${MASK_PLACEHOLDER}\``,
      `secret = "${MASK_PLACEHOLDER}"`,
      'primaryKey: id',
    ])
  })

  it('masks the value of each assignment form, a quoted literal compared with a secret name, and a password in a URL', () => {
    const text = [
      'password := "hunter2"',
      "'password' => 'hunter2'",
      'const password: string = "hunter2"',
      'password: str = "hunter2"',
      'if (token === "hardcodedSecret123") {',
      'if (token == expected) {',
      'url=jdbc:mysql://db/app?user=u&password=hunter2&ssl=1',
      'os.environ["TOKEN"] = "abc"',
      "password: 'ab''cdsecret'",
      'function f(password: string) {',
    ].join('\n')
    const out = maskSecretText(text).text.split('\n')
    expect(out, 'mutation: the mask lands on the operator, the type or the URL instead of the value').toEqual([
      `password := "${MASK_PLACEHOLDER}"`,
      `'password' => '${MASK_PLACEHOLDER}'`,
      `const password: string = "${MASK_PLACEHOLDER}"`,
      `password: str = "${MASK_PLACEHOLDER}"`,
      `if (token === "${MASK_PLACEHOLDER}") {`,
      'if (token == expected) {',
      `url=jdbc:mysql://db/app?user=u&password=${MASK_PLACEHOLDER}&ssl=1`,
      `os.environ["TOKEN"] = "${MASK_PLACEHOLDER}"`,
      `password: '${MASK_PLACEHOLDER}'`,
      'function f(password: string) {',
    ])
  })

  it('masks an indented key body and armor headers, and stays linear on a long line full of secrets', () => {
    const text = ['tls.key: |', '  -----BEGIN RSA PRIVATE KEY-----', '  MIIEpAIBAAKCAQEA', '\tMIIEvQIBADANBgkq', '-----BEGIN PGP PRIVATE KEY BLOCK-----', 'MessageID: abc', '', 'lQOYBF', '-----END PGP PRIVATE KEY BLOCK-----', 'kind: Secret'].join('\n')
    expect(maskSecretText(text).text.split('\n'), 'mutation: an indented key body sent').toEqual(['tls.key: |', ...Array.from({ length: 8 }, () => MASK_PLACEHOLDER), 'kind: Secret'])
    const long = 'token="x" '.repeat(40_000)
    const began = Date.now()
    const masked = maskSecretText(long).text
    expect(Date.now() - began, 'mutation: the line rebuilt once per masked value').toBeLessThan(3_000)
    expect(masked).not.toContain('"x"')
  })

  it('keeps masking after another scan left the shared pattern midway, and ends a key block at the first line that is not key', () => {
    KEY_VALUE_REGEX.lastIndex = 40
    expect(maskSecretText('DB_PASSWORD=hunter2value').text, 'mutation: the shared pattern carries its position into the mask').toBe(`DB_PASSWORD=${MASK_PLACEHOLDER}`)
    KEY_VALUE_REGEX.lastIndex = 0
    const text = ["  expect(scan('-----BEGIN PRIVATE KEY-----')).toBe(true)", '+MIIBOgIBAAJBAK', "  const next = compute('x')", 'more()'].join('\n')
    expect(maskSecretText(text).text.split('\n'), 'mutation: a BEGIN with no END masks the rest of the text').toEqual([MASK_PLACEHOLDER, MASK_PLACEHOLDER, "  const next = compute('x')", 'more()'])
  })

  it('masks a value holding an equals sign, a prefixed string, a project pattern written for the line without its diff sign, and a password holding an @', () => {
    const text = [
      '+    password: cGFzc3dvcmQxMjM=',
      'Authorization: Basic YWRtaW46c2VjcmV0MTI=',
      'token: abc=def',
      "SECRET_KEY = b'_5#y2L\"F4Q8z'",
      'password = r"hunter2"',
      'var password = @"hunter2";',
      '"start": "DB_PASSWORD=\\"hunter2\\" node app.js",',
      'DATABASE_URL=postgres://user:p@ss@host/db',
      '+corp_ABCDEFGHIJKLMNOP\r',
    ].join('\n')
    const out = maskSecretText(text, [{ id: 'extra-0', pattern: /^corp_[A-Za-z0-9]{16}$/ }]).text.split('\n')
    expect(out, 'mutation: a value holding = read as a type, a string prefix taken as the value, a project pattern tried only on the whole diff line, or the login cut at its first @').toEqual([
      `+    password: ${MASK_PLACEHOLDER}`,
      `Authorization: ${MASK_PLACEHOLDER}`,
      `token: ${MASK_PLACEHOLDER}`,
      `SECRET_KEY = b'${MASK_PLACEHOLDER}'`,
      `password = r"${MASK_PLACEHOLDER}"`,
      `var password = @"${MASK_PLACEHOLDER}";`,
      `"start": "DB_PASSWORD=\\"${MASK_PLACEHOLDER}",`,
      `DATABASE_URL=postgres://${MASK_PLACEHOLDER}@host/db`,
      `+${MASK_PLACEHOLDER}\r`,
    ])
  })

  it('reads a name past a string read as a value, the types of Rust, Kotlin, TypeScript and Go, escaped JSON and more string prefixes', () => {
    const text = [
      "x = 'api_key=' + y; secret = 'hunter2'",
      'read -p "Password: " pw; DB_PASSWORD="hunter2" ./run',
      'const API_KEY: &str = "sk_live_abcdef";',
      "const TOKEN: &'static str = \"abc123\";",
      'val password: String? = "hunter2"',
      'class A { password?: string = "hunter2" }',
      'var password string = "hunter2"',
      'body := "{\\"username\\": \\"u\\", \\"password\\": \\"hunter2\\"}"',
      'const wchar_t* password = L"hunter2";',
      'password = u8"hunter2"',
      'password = $@"hunter2"',
    ].join('\n')
    const out = maskSecretText(text).text.split('\n')
    expect(out.filter((l) => /hunter2|sk_live|abc123/.test(l)), 'mutation: a name inside a masked stretch skipped, a type with & or ? or no colon, an escaped quote before the operator, or a prefix such as L or u8').toEqual([])
    expect(out[2]).toBe(`const API_KEY: &str = "${MASK_PLACEHOLDER}";`)
    expect(out[6]).toBe(`var password string = "${MASK_PLACEHOLDER}"`)
    expect(out[8]).toBe(`const wchar_t* password = L"${MASK_PLACEHOLDER}";`)
  })

  it('stays linear on lines built to make a pattern backtrack', () => {
    const lines: Array<[string, string]> = [
      ['mutation: a type read lazily before the equals sign', `token: a${' '.repeat(160_000)}x`],
      ['mutation: a key line read with two runs of spaces', `-----BEGIN RSA PRIVATE KEY-----\n${' '.repeat(160_000)}!`],
      ['mutation: an unquoted value read again for every name inside it', 'token='.repeat(80_000)],
      ['mutation: a key marker read with two open runs', `-----BEGIN ${'PRIVATE KEY '.repeat(50_000)}x`],
      ['mutation: an acronym split with a backtracking pattern', 'A'.repeat(160_000)],
      ['mutation: the names inside a quote left open read to the end again', "token=\\'".repeat(30_000)],
      ['mutation: no limit on the reading inside quotes', `password="${'token=\\"'.repeat(30_000)}"`],
    ]
    for (const [label, line] of lines) {
      const began = Date.now()
      maskSecretText(line)
      expect(Date.now() - began, label).toBeLessThan(1_500)
    }
    expect(() => maskSecretText('token=x;'.repeat(150_000)), 'mutation: every span passed as one argument').not.toThrow()
  })
})

describe('the fixed sections of a plan', () => {
  it('reads one section to the next heading, ignoring headings inside code', () => {
    const plan = ['# Plan', '## Original request', 'Add a clock.', '```bash', '# not a heading', '```', 'More.', '### Acceptance criteria', '- [ ] works', '## Roadmap item', 'RM-001 — advances'].join('\n')
    expect(readPlanSection(plan, 'Original request'), 'mutation: a comment in a code block ends the section').toBe('Add a clock.\n```bash\n# not a heading\n```\nMore.')
    expect(readPlanSection(plan, 'Acceptance criteria')).toBe('- [ ] works')
    expect(readPlanSection(plan, 'Roadmap item')).toBe('RM-001 — advances')
    expect(readPlanSection('# Plan\n', 'Original request')).toBeNull()
  })
})

describe('the diff of the change', () => {
  it('shows new, changed and deleted files, lists binaries by name, and never runs a diff program', () => {
    const dir = repo('p')
    put(dir, 'a.txt', 'one\n')
    put(dir, 'gone.txt', 'bye\n')
    git(dir, 'add', '-A')
    git(dir, 'commit', '-q', '-m', 'c')
    const marker = join(base, 'ran')
    put(base, 'tool.sh', `#!/bin/sh\necho ran > "${marker.replace(/\\/g, '/')}"\n`)
    chmodSync(join(base, 'tool.sh'), 0o755)
    git(dir, 'config', 'diff.external', join(base, 'tool.sh').replace(/\\/g, '/'))
    git(dir, 'config', 'diff.conv.textconv', join(base, 'tool.sh').replace(/\\/g, '/'))
    put(dir, '.gitattributes', '*.txt diff=conv\n')
    put(dir, 'a.txt', 'one\ntwo\n')
    rmSync(join(dir, 'gone.txt'))
    put(dir, 'new.txt', 'fresh\n')
    put(dir, 'img.bin', Buffer.from([0, 1, 2, 0, 255]))
    const r = openSweepRepo(dir)!
    const out = readWorkingDiff(r, ['.gitattributes', 'a.txt', 'gone.txt', 'img.bin', 'new.txt'])!
    expect(existsSync(marker), 'mutation: --no-ext-diff or --no-textconv dropped').toBe(false)
    expect(out.diff).toContain('+two')
    expect(out.diff, 'mutation: an untracked file left out').toContain('+fresh')
    expect(out.diff).toContain('deleted file mode')
    expect(out.binary, 'mutation: a binary file sent as text').toEqual(['img.bin'])
    expect(out.diff).not.toContain('img.bin')
    expect(out.failed).toEqual([])
  })

  it('never shows the files under a folder that took the place of a file, or of a file that took the place of a folder, unless asked', () => {
    const dir = repo('p')
    put(dir, 'cfg', 'old\n')
    put(dir, 'conf/.env', 'SECRET_IN_HEAD=1\n')
    git(dir, 'add', '-A')
    git(dir, 'commit', '-q', '-m', 'c')
    rmSync(join(dir, 'cfg'))
    put(dir, 'cfg/.env', 'SECRET_IN_FOLDER=1\n')
    put(dir, 'cfg/x.txt', 'kept\n')
    rmSync(join(dir, 'conf'), { recursive: true })
    put(dir, 'conf', 'now a file\n')
    git(dir, 'add', '-A')
    const out = readWorkingDiff(openSweepRepo(dir)!, ['cfg/x.txt', 'conf'], ['cfg'])!
    expect(out.diff, 'mutation: a path that names a folder brings the whole folder').not.toContain('SECRET_IN_FOLDER')
    expect(out.diff).not.toContain('SECRET_IN_HEAD')
    expect(out.diff).toContain('+kept')
    expect(out.diff).toContain('+now a file')
    expect(out.diff).toContain('-old')
  })

  it.skipIf(process.platform === 'win32')('keeps a file whose name git quotes in the diff header', () => {
    const dir = repo('p')
    put(dir, 'cfg', 'old\n')
    git(dir, 'add', '-A')
    git(dir, 'commit', '-q', '-m', 'c')
    rmSync(join(dir, 'cfg'))
    put(dir, 'cfg/a"b.txt', 'quoted name\n')
    put(dir, 'cfg/c"d\u{1F600}.txt', 'emoji name\n')
    put(dir, 'cfg/.env', 'SECRET_IN_FOLDER=1\n')
    git(dir, 'add', '-A')
    const out = readWorkingDiff(openSweepRepo(dir)!, ['cfg/a"b.txt', 'cfg/c"d\u{1F600}.txt'], ['cfg'])!
    expect(out.diff, 'mutation: a quoted path in a diff header never kept').toContain('+quoted name')
    expect(out.diff, 'mutation: a quoted path read by UTF-16 unit').toContain('+emoji name')
    expect(out.diff).not.toContain('SECRET_IN_FOLDER')
  })

  it('shows a file that became a folder as deleted, never the ignored files inside the folder', () => {
    const dir = repo('p')
    put(dir, '.gitignore', 'debug.log\n')
    put(dir, 'cfg', 'old\n')
    git(dir, 'add', '-A')
    git(dir, 'commit', '-q', '-m', 'c')
    rmSync(join(dir, 'cfg'))
    put(dir, 'cfg/debug.log', 'ignored content\n')
    put(dir, 'cfg/x.txt', 'kept\n')
    const out = readWorkingDiff(openSweepRepo(dir)!, ['cfg/x.txt'], ['cfg'])!
    expect(out.diff, 'mutation: a deleted path added back with -f').not.toContain('ignored content')
    expect(out.diff).toContain('-old')
    expect(out.diff).toContain('+kept')
    expect(out.failed).toEqual([])
  })

  it('reads files removed or moved with git rm and git mv, and gives the blob of each file it read', () => {
    const dir = repo('p')
    put(dir, 'old.txt', 'old\n')
    put(dir, 'gone.txt', 'bye\n')
    git(dir, 'add', '-A')
    git(dir, 'commit', '-q', '-m', 'c')
    git(dir, 'mv', 'old.txt', 'new.txt')
    git(dir, 'rm', '-q', 'gone.txt')
    const out = readWorkingDiff(openSweepRepo(dir)!, ['gone.txt', 'new.txt', 'old.txt'])!
    expect(out.failed, 'mutation: a path git rm took out of the index counted as unreadable').toEqual([])
    expect(out.diff).toContain('deleted file mode')
    expect(out.diff).toContain('+old')
    expect([...out.blobs], 'mutation: the blobs not read from the index of the diff').toEqual([['new.txt', git(dir, 'rev-parse', 'HEAD:old.txt')]])
  })
})

describe('the change-set hash', () => {
  function committed(): string {
    const dir = repo('p')
    put(dir, '.gitignore', 'ignored.txt\n')
    put(dir, 'a.txt', 'one\n')
    put(dir, 'b.txt', 'two\n')
    git(dir, 'add', '-A')
    git(dir, 'commit', '-q', '-m', 'c')
    return dir
  }

  it('lists changed, new and deleted files, the deleted one by its blob at HEAD, and leaves out .rsct/ and ignored files', () => {
    const dir = committed()
    const headB = git(dir, 'rev-parse', 'HEAD:b.txt')
    put(dir, 'a.txt', 'one!\n')
    rmSync(join(dir, 'b.txt'))
    put(dir, 'c.txt', 'three\n')
    put(dir, '.rsct/phase-state.json', '{}')
    put(dir, 'ignored.txt', 'x')
    const m = changeManifest(dir, null)
    expect(m.ok).toBe(true)
    if (!m.ok) return
    expect(m.entries.map((e) => [e.status, e.path])).toEqual([['modified', 'a.txt'], ['deleted', 'b.txt'], ['added', 'c.txt']])
    expect(m.entries[1]!.blob, 'mutation: a deleted file left without its blob').toBe(headB)
    expect(m.hash).toBe(changeHash(null, m.entries))
  })

  it('moves with the content, the deletions and the frozen plan', () => {
    const dir = committed()
    put(dir, 'a.txt', 'one!\n')
    const first = changeManifest(dir, null)
    put(dir, 'a.txt', 'one!!\n')
    const second = changeManifest(dir, null)
    rmSync(join(dir, 'b.txt'))
    const third = changeManifest(dir, null)
    const withPlan = changeManifest(dir, 'f'.repeat(64))
    const hashes = [first, second, third, withPlan].map((m) => (m.ok ? m.hash : 'failed'))
    expect(new Set(hashes).size, 'mutation: content, deletion or plan left out of the hash').toBe(4)
    expect(changeHash(null, [{ status: 'added', path: 'a', blob: '1' }])).not.toBe(changeHash(null, [{ status: 'modified', path: 'a', blob: '1' }]))
  })

  it('keeps the RSCT scripts, leaves out only the state RSCT writes, and names a nested repository without reading it', () => {
    const dir = committed()
    put(dir, '.rsct/scripts/guard.js', 'x\n')
    put(dir, '.rsct/auditor/records.jsonl', 'x\n')
    put(dir, '.rsct/memory/sessions/s.md', 'x\n')
    put(dir, 'pkg/.rsct/reports/r.md', 'x\n')
    put(dir, 'pkg/.rsct/phase-state.json', '{}')
    const nested = join(dir, 'vendor', 'lib')
    mkdirSync(nested, { recursive: true })
    git(nested, 'init', '-q')
    put(nested, 'f.txt', 'x\n')
    put(dir, '.rsct/audit.log.ts', 'x\n')
    const m = changeManifest(dir, null)
    expect(m.ok, 'mutation: a nested repository makes the change unreadable').toBe(true)
    if (!m.ok) return
    expect(m.entries.map((e) => e.path), 'mutation: every path under .rsct/ left out, or a name that only starts like RSCT state').toEqual(['.rsct/audit.log.ts', '.rsct/scripts/guard.js', 'pkg/.rsct/phase-state.json', 'pkg/.rsct/reports/r.md', 'vendor/lib/'])
    expect(m.entries[4]!.blob).toBe(NESTED_REPOSITORY)
    const inPkg = changeManifest(join(dir, 'pkg'), null)
    expect(inPkg.ok && inPkg.entries.map((e) => e.path), 'mutation: the state of the project folder counted').not.toContain('pkg/.rsct/reports/r.md')
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('refuses a present file git cannot read, instead of leaving it out', () => {
    const dir = committed()
    put(dir, 'locked.txt', 'x\n')
    chmodSync(join(dir, 'locked.txt'), 0)
    try {
      expect(changeManifest(dir, null), 'mutation: a file without a blob dropped from the hash').toEqual({ ok: false, reason: 'git could not read locked.txt' })
    } finally {
      chmodSync(join(dir, 'locked.txt'), 0o644)
    }
  })
})

describe('the universe read at its fetched default branch', () => {
  function universe(dir: string): void {
    put(dir, 'docs/governance/naming.md', 'Use kebab-case.\n')
    put(dir, 'docs/governance/README.md', 'index\n')
    put(dir, 'docs/governance/notes.txt', 'x\n')
    put(dir, 'docs/governance/deep/inner.md', 'x\n')
    put(dir, 'contracts.json', '{"contracts":[]}\n')
  }

  it('reads the governance files and the contracts of refs/rsct/default, not later commits or the working tree', () => {
    const dir = repo('u')
    universe(dir)
    git(dir, 'add', '-A')
    git(dir, 'commit', '-q', '-m', 'u')
    git(dir, 'update-ref', 'refs/rsct/default', 'HEAD')
    const fetched = git(dir, 'rev-parse', 'HEAD')
    put(dir, 'docs/governance/naming.md', 'Use snake_case.\n')
    git(dir, 'commit', '-q', '-am', 'later')
    put(dir, 'docs/governance/naming.md', 'working tree\n')
    const out = readUniverseAtRef(dir)
    expect(out).toEqual({
      ok: true,
      label: "the universe's default branch, as last fetched",
      commit: fetched,
      docs: [{ name: 'docs/governance/naming.md', text: 'Use kebab-case.\n' }],
      contracts: '{"contracts":[]}\n',
    })
  })

  it('falls back to HEAD, labelled, and respects a universe inside a bigger repository', () => {
    const top = repo('mono')
    const dir = join(top, 'universe')
    universe(dir)
    put(top, 'docs/governance/outside.md', 'not the universe\n')
    git(top, 'add', '-A')
    git(top, 'commit', '-q', '-m', 'm')
    const out = readUniverseAtRef(dir)
    expect(out.ok && out.label, 'mutation: HEAD not labelled as such').toBe("the universe's HEAD (its default branch was never fetched)")
    expect(out.ok && out.docs.map((d) => d.name), 'mutation: the governance of the outer repository read').toEqual(['docs/governance/naming.md'])
  })

  it('fails when the universe is not in git', () => {
    const dir = join(base, 'plain')
    universe(dir)
    expect(readUniverseAtRef(dir).ok).toBe(false)
  })
})

describe('Notion governance read whole for the auditor', () => {
  it('reads past the 30,000-character cap only when asked', async () => {
    const home = join(base, 'home')
    mkdirSync(home, { recursive: true })
    writeNotionKey(ROOT, KEY, home)
    const routes = {
      [`GET /pages/${ROOT}`]: page(ROOT, 'Governance'),
      [`GET /pages/${ROOT}/markdown`]: markdown(`${'rule. '.repeat(6_000)}\n${pageTag(CHILD, 'Child rules')}`),
      [`GET /pages/${CHILD}`]: page(CHILD, 'Child rules', { parent: { type: 'page_id', page_id: hyphenated(ROOT) } }),
      [`GET /pages/${CHILD}/markdown`]: markdown('Child body.'),
    }
    const deps = () => {
      const clock = fakeClock()
      return { home, transport: fakeNotion(routes).transport, env: {}, now: clock.now, sleep: clock.sleep, random: () => 0 }
    }
    const capped = await readNotionGovernance({ rootId: ROOT, scope: 'governance' }, deps())
    expect(capped.view.text_complete).toBe(false)
    const whole = await readNotionGovernance({ rootId: ROOT, scope: 'governance', wholeText: true }, deps())
    expect(whole.view.text_complete, 'mutation: wholeText ignored').toBe(true)
    expect(whole.view.documents!.map((d) => d.title)).toEqual(['Governance', 'Child rules'])
  })
})

import { describe, it, expect } from 'vitest'
import {
  KEY_VALUE_REGEX,
  SECRET_KEY_PATTERN,
  createDiffScanner,
  holdsSecret,
  looksSecret,
  maskSecretText,
  normalizeDiffLine,
  scanDiffForSecrets,
  unquoteGitPath,
  type ExtraPattern,
} from '../../src/lib/secrets.js'
import { FAKE_KEYS, keyBody } from './fake-keys.js'

const PREVIOUS_KEY_VALUE_REGEX =
  /["']?([a-zA-Z][a-zA-Z0-9_.-]{1,})["']?\s*[:=]\s*["']?([^\s"',;}]+)["']?/g

function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const ALPHABET = ['a', 'b', 'k', 'Z', 't', '1', '9', '_', '.', '-', '"', "'", ' ', '\t', ':', '=', ',', ';', '}', '{', '/', 'x']

function randomLine(next: () => number, maxLength: number): string {
  const length = Math.floor(next() * maxLength)
  let out = ''
  for (let i = 0; i < length; i++) out += ALPHABET[Math.floor(next() * ALPHABET.length)]!
  return out
}

function pairs(regex: RegExp, valueGroup: number, text: string): string[] {
  regex.lastIndex = 0
  const out: string[] = []
  let m: RegExpExecArray | null
  while ((m = regex.exec(text)) !== null) out.push(`${m.index}|${m[0]}|${m[1]}|${m[valueGroup]}`)
  return out
}

function bestOf(runs: number, work: () => void): number {
  let best = Number.POSITIVE_INFINITY
  for (let i = 0; i < runs; i++) {
    const start = performance.now()
    work()
    best = Math.min(best, performance.now() - start)
  }
  return best
}

function diffFor(file: string, added: string[]): string {
  return [
    `diff --git a/${file} b/${file}`,
    'new file mode 100644',
    '--- /dev/null',
    `+++ b/${file}`,
    `@@ -0,0 +1,${added.length} @@`,
    ...added.map((line) => `+${line}`),
  ].join('\n')
}

describe('KEY_VALUE_REGEX keeps the previous matches exactly', () => {
  it('matches the previous pattern on 60,000 seeded random lines', () => {
    const next = mulberry32(0x5eed79)
    let compared = 0
    let withMatches = 0
    for (let i = 0; i < 60_000; i++) {
      const line = randomLine(next, 48)
      const previous = pairs(PREVIOUS_KEY_VALUE_REGEX, 2, line)
      const current = pairs(KEY_VALUE_REGEX, 3, line)
      expect(current, line).toEqual(previous)
      compared++
      if (previous.length > 0) withMatches++
    }
    expect(compared).toBe(60_000)
    expect(withMatches).toBeGreaterThan(5_000)
  })

  it('matches the previous pattern on hand-written edge shapes', () => {
    const shapes = [
      '9abc=x',
      'x"ab=1',
      'ab"cd=1',
      'a1b=c',
      'k=v"abc=1',
      'API_KEY = "sk-short"',
      "password: 'p'",
      'token=a=b=c',
      '"jwt_secret":"s"',
      'a=b, c=d; e=f}',
      '_.-ab-c.d=1',
    ]
    for (const shape of shapes) expect(pairs(KEY_VALUE_REGEX, 3, shape), shape).toEqual(pairs(PREVIOUS_KEY_VALUE_REGEX, 2, shape))
  })
})

describe('KEY_VALUE_REGEX runs in linear time', () => {
  const shapes: Array<[string, (n: number) => string]> = [
    ['one identifier run', (n) => 'a'.repeat(n)],
    ['a run before a word', (n) => `${'a'.repeat(n)} b`],
    ['letters between digits', (n) => 'a1'.repeat(n / 2)],
  ]
  for (const [name, make] of shapes) {
    it(`grows about linearly on ${name}`, () => {
      const small = make(20_000)
      const large = make(80_000)
      const t1 = Math.max(bestOf(3, () => pairs(KEY_VALUE_REGEX, 3, small)), 2)
      const t4 = bestOf(3, () => pairs(KEY_VALUE_REGEX, 3, large))
      expect(t4 / t1).toBeLessThan(10)
    })
  }
})

describe('the diff scanner reads every added line of every file', () => {
  it('keeps scanning a file after an added line that starts with ++', () => {
    const diff = diffFor('notes.txt', ['++x', 'API_KEY=sk-AAAAAAAAAAAAAAAAAAAAAAAA'])
    const findings = scanDiffForSecrets(diff)
    expect(findings.map((f) => [f.file, f.line_number, f.reason])).toEqual([['notes.txt', 2, 'value-shape']])
  })

  it('does not take an added line shaped like a file header for a new file', () => {
    const diff = diffFor('real.txt', ['++ b/fake.txt', 'password=hunter2'])
    const findings = scanDiffForSecrets(diff)
    expect(findings.map((f) => f.file)).toEqual(['real.txt'])
  })

  it('attributes findings per file when two files follow each other without a diff line', () => {
    const diff = [
      '--- a/one.txt',
      '+++ b/one.txt',
      '@@ -1 +1 @@',
      '-old',
      '+token=abc',
      '--- a/two.txt',
      '+++ b/two.txt',
      '@@ -0,0 +1 @@',
      '+password=def',
    ].join('\n')
    expect(scanDiffForSecrets(diff).map((f) => [f.file, f.line_number])).toEqual([
      ['one.txt', 1],
      ['two.txt', 1],
    ])
  })

  it('finds a secret written as UTF-16LE text', () => {
    const utf16 = Buffer.from('API_KEY=sk-AAAAAAAAAAAAAAAAAAAAAAAA', 'utf16le').toString('latin1')
    const asUtf8 = Buffer.from(utf16, 'latin1').toString('utf8')
    const findings = scanDiffForSecrets(diffFor('ps.txt', [asUtf8]))
    expect(findings.map((f) => f.reason)).toEqual(['value-shape'])
  })

  it('lets an end-anchored extra pattern match a line stored with CRLF', () => {
    const findings = scanDiffForSecrets(diffFor('crlf.txt', ['internal-ref-42\r']), [{ id: 'extra-0', pattern: /ref-\d+$/ }])
    expect(findings.map((f) => [f.reason, f.pattern_id])).toEqual([['extra-pattern', 'extra-0']])
  })

  it('reads a quoted file name', () => {
    const diff = ['diff --git "a/caf\\303\\251 x.txt" "b/caf\\303\\251 x.txt"', '+++ "b/caf\\303\\251 x.txt"', '@@ -0,0 +1 @@', '+token=abc'].join('\n')
    expect(scanDiffForSecrets(diff).map((f) => f.file)).toEqual(['café x.txt'])
  })

  it('gives the same findings fed line by line as fed whole', () => {
    const diff = diffFor('a.env', ['token=abc', 'x', 'secret: "s"'])
    const scanner = createDiffScanner()
    for (const raw of diff.split('\n')) scanner.line(raw)
    expect(scanner.findings).toEqual(scanDiffForSecrets(diff))
    expect(scanner.findings).toHaveLength(2)
  })
})

describe('the excerpt of a finding shows no credential of its line', () => {
  const value = ['hunter', '2xyz', 'Q'].join('')
  const aws = ['AK', 'IA', 'ABCDEFGHIJKLMNOP'].join('')
  const openai = ['sk', '-', 'b'.repeat(25)].join('')
  const excerpts = (line: string, extra: ExtraPattern[] = []): string[] => scanDiffForSecrets(diffFor('a.txt', [line]), extra).map((f) => f.excerpt)

  it('masks every value shape on the line, not only the first one found', () => {
    const [excerpt] = excerpts(`first ${openai} then ${aws}`)
    expect(excerpt).not.toContain(openai)
    expect(excerpt).not.toContain(aws)
  })

  it('masks the value of a secret name each time it appears', () => {
    const [excerpt] = excerpts(`password=${value} # was ${value}`)
    expect(excerpt).not.toContain(value)
  })

  it('masks the token that follows a scheme word', () => {
    const [excerpt] = excerpts(`"token": "Bearer ${value}"`)
    expect(excerpt).not.toContain(value)
  })

  it('masks the value of a typed declaration, not the type', () => {
    const [excerpt] = excerpts(`const token: string = "${value}"`)
    expect(excerpt).not.toContain(value)
  })

  it('masks a login inside an address on a line it reports', () => {
    const login = ['pw9', 'word'].join('')
    const [excerpt] = excerpts(`token=abc url=https://user:${login}@h.example`)
    expect(excerpt).not.toContain(login)
  })

  it('gives every finding of a line the same excerpt, so one does not show what another hides', () => {
    const extra = 'INTERNAL-XYZ-123'
    const found = scanDiffForSecrets(diffFor('a.txt', [`password=${value} ref ${extra}`]), [{ id: 'extra-0', pattern: /INTERNAL-[A-Z]+-\d+/ }])
    expect(found.map((f) => f.reason)).toEqual(['key-name', 'extra-pattern'])
    for (const f of found) {
      expect(f.excerpt).not.toContain(value)
      expect(f.excerpt).not.toContain('XYZ-123')
    }
  })
})

describe('a secret name is read word by word', () => {
  const value = ['hunter', '2xyz', 'Q'].join('')
  const reasons = (file: string, line: string): string[] => scanDiffForSecrets(diffFor(file, [line])).map((f) => f.reason)

  it('finds a value under a compound name, in configuration and in code', () => {
    const lines: Array<[string, string]> = [
      ['.env', `GITHUB_TOKEN=${value}`],
      ['.env', `OPENAI_API_KEY=${value}`],
      ['.env', `DB_PASSWORD=${value}`],
      ['ci.yml', `  github-token: ${value}`],
      ['app.json', `  "githubToken": "${value}",`],
      ['deploy.sh', `export AWS_SECRET_ACCESS_KEY=${value}`],
      ['.npmrc', `//registry.npmjs.org/:_authToken=${value}`],
      ['app.ts', `const githubToken = '${value}'`],
      ['app.ts', `const dbPassword: string = "${value}"`],
      ['app.py', `db_password: str = "${value}"`],
      ['app.py', `os.environ["DB_PASSWORD"] = "${value}"`],
      ['main.go', `githubToken := "${value}"`],
      ['app.ts', `headers.Authorization = 'Bearer ${value}'`],
      ['req.http', `Authorization: Bearer ${value}`],
      ['req.http', `Authorization: Basic ${value}`],
      ['.env', `CLIENT_SECRET=${value}`],
      ['.env', `SERVICE_CREDENTIAL=${value}`],
      ['app.ts', `const defaultBearer = '${value}'`],
    ]
    for (const [file, line] of lines) expect(reasons(file, line), `${file}: ${line}`).toEqual(['key-name'])
  })

  it('leaves code that only names a secret, a reference, a type or prose without a finding', () => {
    const lines: Array<[string, string]> = [
      ['app.ts', 'const CHARS_PER_TOKEN = 4'],
      ['app.ts', 'const githubToken = readToken()'],
      ['app.ts', 'const dbPassword = process.env.DB_PASSWORD'],
      ['app.ts', "if (typeof v.secret !== 'string') return null"],
      ['app.ts', 'const header = `${githubToken}`'],
      ['ci.yml', '  GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}'],
      ['compose.yml', '  DB_PASSWORD: ${DB_PASSWORD}'],
      ['run.sh', 'GITHUB_TOKEN=$(cat token.txt)'],
      ['notes.md', 'Without explicit reconfirmed authorization: commit, push, merge, rebase, reset,'],
      ['a.txt', 'max_tokens: 1000'],
      ['a.txt', 'tokenizer=bert'],
      ['a.txt', 'secretary=Ana'],
    ]
    for (const [file, line] of lines) expect(reasons(file, line), `${file}: ${line}`).toEqual([])
  })

  it('reaches the memory and dialog checks', () => {
    expect(holdsSecret(`GITHUB_TOKEN=${value}`)).toBe(true)
    expect(holdsSecret('Without explicit reconfirmed authorization: commit, push, merge, rebase, reset,')).toBe(false)
    expect(looksSecret(`set OPENAI_API_KEY: ${value} first`, [])).toBe(true)
  })

  it('reads a long minified line of code in about linear time', () => {
    const line = (n: number): string => 'a_token=e,'.repeat(n / 10)
    const small = diffFor('bundle.js', [line(20_000)])
    const large = diffFor('bundle.js', [line(80_000)])
    const t1 = Math.max(bestOf(3, () => scanDiffForSecrets(small)), 2)
    const t4 = bestOf(3, () => scanDiffForSecrets(large))
    expect(t4 / t1).toBeLessThan(10)
  })

  it('still finds every line the rule before word reading found', () => {
    const before = [/\bsk-[a-zA-Z0-9]{20,}\b/, /\bAKIA[0-9A-Z]{16}\b/, /\bntn_[A-Za-z0-9]{40,}\b/, /\bsecret_[A-Za-z0-9]{40,}\b/, /-----BEGIN [A-Z ]*PRIVATE KEY-----/]
    const foundBefore = (line: string): boolean =>
      before.some((p) => p.test(line)) || [...line.matchAll(new RegExp(KEY_VALUE_REGEX.source, 'g'))].some((m) => m[1] !== undefined && m[3] !== undefined && SECRET_KEY_PATTERN.test(m[1]))
    const pieces = ['token', 'TOKEN', 'api_key', 'apiKey', 'password', 'DB_', 'GITHUB_', 'secret', 'auth', 'Bearer ', 'string', 'true', '${', '$(', '_', ' ', '=', ':', '"', "'", '`', 'x', '1', '-', '.', ',', ';', '(', ')', '[', ']', '#']
    const next = mulberry32(20261228)
    let checked = 0
    for (let i = 0; i < 20_000; i++) {
      let line = ''
      const count = 1 + Math.floor(next() * 12)
      for (let j = 0; j < count; j++) line += pieces[Math.floor(next() * pieces.length)]!
      if (!foundBefore(line)) continue
      checked++
      for (const file of ['a.ts', 'a.env']) expect(scanDiffForSecrets(diffFor(file, [line])).length, `${file}: ${line}`).toBeGreaterThan(0)
    }
    expect(checked).toBeGreaterThan(500)
  })
})

describe('common key shapes are found on their own', () => {
  const reasons = (line: string): string[] => scanDiffForSecrets(diffFor('notes.txt', [line])).map((f) => f.reason)

  for (const [name, key] of Object.entries(FAKE_KEYS)) {
    it(`finds a ${name} key with no name around it and masks it`, () => {
      const found = scanDiffForSecrets(diffFor('notes.txt', [`use ${key} here`]))
      expect(found.map((f) => f.reason)).toEqual(['value-shape'])
      expect(found[0]!.excerpt).not.toContain(key)
      expect(maskSecretText(`use ${key} here`).text).not.toContain(key)
    })
  }

  it('reports one value-shape finding when a shape sits under a secret name', () => {
    expect(reasons(`token: ${FAKE_KEYS['github classic']}`)).toEqual(['value-shape'])
  })

  it('leaves near misses without a finding', () => {
    const misses = [
      `x${FAKE_KEYS['github classic']}`,
      ['gh', 'p_', keyBody(35)].join(''),
      ['gh', 'p_', keyBody(36), '_suffix'].join(''),
      ['github', '_pat_expiration_warning_days_default'].join(''),
      ['sk', '-ant-', keyBody(19)].join(''),
      ['xsk', '-ant-', keyBody(40)].join(''),
      '.sk-loading-spinner-container-large { color: red }',
      'npm_config_registry=https://registry.example',
      'hf_hub_download(repo_id)',
      ['ey', 'J', keyBody(30), '.ey', 'J', keyBody(40)].join(''),
      ['ey', 'J', keyBody(30), '.ey', 'J', keyBody(40), '.', keyBody(10)].join(''),
      ['s', 'k_test_', keyBody(24)].join(''),
      ['AI', 'za', keyBody(34)].join(''),
    ]
    for (const line of misses) expect(reasons(line), line).toEqual([])
  })

  const growth: Array<[string, (n: number) => string]> = [
    ['repeated jwt starts', (n) => '-eyJ'.repeat(n / 4)],
    ['repeated installation token starts', (n) => '-ghs_1_eyJ'.repeat(n / 10)],
    ['repeated anthropic prefixes', (n) => 'sk-ant-'.repeat(n / 7)],
    ['repeated slack prefixes', (n) => 'xoxb-.'.repeat(n / 6)],
  ]
  for (const [name, make] of growth) {
    it(`grows about linearly on ${name}`, () => {
      const small = diffFor('a.txt', [make(20_000)])
      const large = diffFor('a.txt', [make(80_000)])
      const t1 = Math.max(bestOf(3, () => scanDiffForSecrets(small)), 2)
      const t4 = bestOf(3, () => scanDiffForSecrets(large))
      expect(t4 / t1).toBeLessThan(10)
    })
  }
})

describe('normalizeDiffLine and unquoteGitPath', () => {
  it('drops NULs and one trailing carriage return only', () => {
    expect(normalizeDiffLine('a\0b\r')).toBe('ab')
    expect(normalizeDiffLine('ab\r\r')).toBe('ab\r')
    expect(normalizeDiffLine('plain')).toBe('plain')
  })

  it('decodes git C-style quoting and leaves unquoted paths alone', () => {
    expect(unquoteGitPath('"b/a\\tb"')).toBe('b/a\tb')
    expect(unquoteGitPath('"b/q\\"x"')).toBe('b/q"x')
    expect(unquoteGitPath('b/plain.txt')).toBe('b/plain.txt')
  })
})

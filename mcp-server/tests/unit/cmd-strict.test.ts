import { describe, it, expect } from 'vitest'
import { MAX_BUILTIN_WORDS, PUSHD_UNKNOWN, STRICT_PREFIX, hostFolder, quoteVariants, rootedLine, slashCut, strictConstruct, strictReadings, type StrictQuote } from '../../src/lib/cmd-strict.js'

const r = String.raw
const bashOf = (text: string, quote: StrictQuote = 'none'): string[] => strictReadings(text, quote).flatMap((x) => ('bash' in x ? [x.bash] : []))
const denyOf = (text: string, quote: StrictQuote = 'none'): string[] => strictReadings(text, quote).flatMap((x) => ('deny' in x ? [x.deny] : []))
const refusal = (what: string): string => `${STRICT_PREFIX} (${what}), so the command was refused — write the command plainly, without it`
const anyHas = (text: string, needle: string, quote: StrictQuote = 'none'): boolean => bashOf(text, quote).some((b) => b.includes(needle))
const UNKNOWN = 'cd -- $RSCT_CMD_VALUE'

describe('strictConstruct — what the strict reading refuses before it reads', () => {
  it('lets plain text through, with one % or one ! at most', () => {
    for (const t of ['git status', 'echo 100%', 'echo hi!', 'a\tb', 'a\r\nb']) expect(strictConstruct(t)).toBeNull()
  })

  it('refuses an invisible or control character (reddens if the strict reading stops refusing an invisible character)', () => {
    for (const code of [0x00, 0x1b, 0xa0, 0x200b, 0x2028, 0xfeff, 0xe000]) {
      expect(strictConstruct(`git${String.fromCharCode(code)}push`)).toBe('an invisible or control character')
    }
  })

  it('refuses a caret (reddens if the strict reading stops refusing a caret)', () => {
    expect(strictConstruct('g^it push')).toBe('a caret `^`')
  })

  it('refuses two or more % (reddens if the strict reading stops refusing two or more %)', () => {
    expect(strictConstruct('%P% -c x')).toMatch(/^two or more `%`/)
  })

  it('refuses two or more ! (reddens if the strict reading stops refusing two or more !)', () => {
    expect(strictConstruct('!P! -c x')).toMatch(/^two or more `!`/)
  })

  it('refuses a backslash before a quote (reddens if the strict reading stops refusing a backslash before a quote)', () => {
    expect(strictConstruct(r`git -c x=\"y push`)).toBe('a backslash before a quote')
  })
})

describe("quoteVariants — cmd's /c quote rule", () => {
  it('reads stdin text as written, only without leading blanks', () => {
    expect(quoteVariants('  "a b" c', 'none')).toEqual(['"a b" c'])
  })

  it('keeps the quotes as one reading only with two quotes, whitespace and no special character between them (reddens if the /c quote rule never keeps or never strips the quotes)', () => {
    expect(quoteVariants('"a b" c', 'switch')).toEqual(['"a b" c', 'a b c'])
    expect(quoteVariants('"ab" c', 'switch')).toEqual(['ab c'])
    expect(quoteVariants('"a & b" c', 'switch')).toEqual(['a & b c'])
    expect(quoteVariants('"a" "b"', 'switch')).toEqual(['a" "b'])
  })

  it('reads text whose wrapping is unknown both ways', () => {
    expect(quoteVariants('"ab" c', 'both')).toEqual(['"ab" c', 'ab c'])
  })

  it('leaves text that does not start with a quote alone', () => {
    for (const quote of ['none', 'switch', 'both'] as const) expect(quoteVariants('a "b c"', quote)).toEqual(['a "b c"'])
  })
})

describe('slashCut — a program glued to /', () => {
  it('reads the program cut at its first /, with and without the rest as an argument (reddens if a program glued to / is no longer also read cut there)', () => {
    expect(slashCut('gh/x', ["'pr'"], '')).toEqual(["'gh' 'pr'", "'gh' '/x' 'pr'"])
  })

  it('does not cut a path', () => {
    for (const p of ['/x', 'C:/tools/x.exe', r`a\b/c`, '../x', './x']) expect(slashCut(p, [], '')).toEqual([])
  })
})

describe('strictReadings — text that is certainly cmd', () => {
  it('spends the bytes of the text each reading reads and of the lines it builds, and refuses with the reason the budget gives, also when the budget runs out in the loose reading', () => {
    let read = 0
    strictReadings('echo abc', 'none', (b, kind) => {
      if (kind === 'read') read += b
      return null
    })
    expect(read).toBe(2 * (Buffer.byteLength('echo abc') + Buffer.byteLength("'echo' 'abc'")))
    let calls = 0
    expect(strictReadings('echo abc', 'none', () => (++calls === 4 ? 'over the budget' : null))).toEqual([{ deny: 'over the budget' }])
    let text = 0
    expect(strictReadings('echo abc', 'none', () => (++text === 3 ? 'over the budget' : null))).toEqual([{ deny: 'over the budget' }])
    let more = 0
    expect(strictReadings('call a b c', 'none', () => (++more === 3 ? 'over the budget' : null))).toEqual([{ deny: 'over the budget' }])
  })

  it('splits commands at & && || and newlines, and keeps a pipe and redirections', () => {
    expect(bashOf('a & b && c || d')).toEqual(["'a'\n'b'\n'c'\n'd'"])
    expect(bashOf('a | b')).toEqual(["'a' | 'b'"])
    expect(bashOf('x > package.json')).toEqual(["'x' > 'package.json'"])
    expect(bashOf('x 2>&1')).toEqual(["'x'"])
    expect(bashOf('> f')).toEqual(["':' > 'f'"])
  })

  it('refuses an unpaired quote (reddens if the strict reading stops refusing an unpaired quote)', () => {
    expect(denyOf('echo "x')).toEqual([refusal('an unpaired quote')])
  })

  it('refuses two quotes inside a word, and allows an empty quoted word (reddens if the strict reading stops refusing two quotes inside a word)', () => {
    expect(denyOf('echo a""b')).toEqual([refusal('two quotes inside a word')])
    expect(denyOf('echo "" x')).toEqual([])
  })

  it('refuses a builtin glued to a symbol (reddens if the strict reading stops refusing a builtin glued to a symbol)', () => {
    for (const t of ['start/b x', 'call:label', 'if/i a==a x', 'do(x)']) expect(denyOf(t)).toEqual([refusal('a cmd builtin glued to a symbol')])
  })

  it('reads ( as part of a word unless a command starts there (reddens if the strict reading treats every ( as an operator)', () => {
    expect(denyOf('start(x')).toEqual([refusal('a cmd builtin glued to a symbol')])
    expect(bashOf('(git push)')).toContain("'git' 'push'")
  })

  it('also reads every ( and ) as an operator, without refusing what only that reading shows (reddens if the strict reading drops its split-at-parentheses mode)', () => {
    expect(anyHas('echo x(git push)', "'git' 'push'")).toBe(true)
    expect(denyOf('echo x(for y)')).toEqual([])
  })

  it('also reads operators inside quotes as operators (reddens if the strict reading drops its loose mode)', () => {
    expect(anyHas('echo "x & git push"', "'git' 'push'")).toBe(true)
  })

  it('refuses for, at the start or after a builtin (reddens if the strict reading stops refusing for)', () => {
    expect(denyOf('for x in (a) do y')).toEqual([refusal('`for`')])
    expect(denyOf('if 1==1 for x in (a) do y')).toEqual([refusal('`for`')])
  })

  it(`refuses an if, else, call, start or do line longer than ${MAX_BUILTIN_WORDS} words (reddens if the strict reading stops refusing a long builtin line)`, () => {
    const words = (n: number): string => Array.from({ length: n }, () => 'x').join(' ')
    expect(denyOf(`if a==a ${words(MAX_BUILTIN_WORDS)}`)).toHaveLength(1)
    expect(denyOf(`call ${words(MAX_BUILTIN_WORDS)}`)).toEqual([])
  })

  it('reads every later word of a builtin line as a possible command (reddens if the strict reading reads only the first word after a builtin)', () => {
    expect(anyHas('call echo git push', "\n'git' 'push'")).toBe(true)
    expect(anyHas('start /b /wait psql -c q', "'psql' '-c' 'q'")).toBe(true)
  })

  it('cuts the program word at , ; = and splits builtin operands there (reddens if the strict reading stops cutting the program word or the operands at , ; =)', () => {
    expect(bashOf('psql;-c x')).toContain("'psql' '-c' 'x'")
    expect(bashOf('@,;=psql')).toContain("'psql'")
    expect(anyHas('if 1==1,git commit -m x', "\n'git' 'commit' '-m' 'x'")).toBe(true)
  })

  it('reads a ! variable also without the first ! (reddens if the strict reading drops the reading without the first !)', () => {
    expect(bashOf('git pu!sh')).toContain("'git' 'push'")
  })

  it('reads a program glued to / also cut there', () => {
    expect(anyHas('gh/x pr merge 1', "'gh' 'pr' 'merge' '1'")).toBe(true)
    expect(bashOf('"gh/x" pr')[0]).toBe("'gh/x' 'pr'")
  })
})

describe('strictReadings — folder changes', () => {
  it('turns a cd it can follow into a folder change', () => {
    expect(bashOf('cd sub & x')).toEqual(["cd -- 'sub'\n'x'"])
    expect(bashOf(r`cd /d C:\w & x`)).toEqual([(process.platform === 'win32' ? r`cd -- 'C:\w'` : UNKNOWN) + "\n'x'"])
    expect(bashOf(r`cd sub\w & x`)).toEqual([(process.platform === 'win32' ? r`cd -- 'sub\w'` : "cd -- 'sub/w'") + "\n'x'"])
    expect(anyHas('call cd sub & x', "cd -- 'sub'")).toBe(true)
    expect(bashOf('pushd sub & popd')).toEqual(["pushd -- 'sub'\npopd"])
    expect(bashOf('cd')).toEqual([])
  })

  it.each([
    [r`cd \\s\h & x`, 'the strict reading trusts a cd to a network path'],
    ['cd //s/h & x', 'the strict reading trusts a cd to a network path'],
    [r`cd /dC:\w & x`, 'the strict reading trusts cd /dX'],
    ['cd a b & x', 'more than one target'],
    [r`cd D:\w & x`, 'a drive without /d'],
    ['cd D:foo & x', 'a drive-relative target'],
    ['D: & x', 'the strict reading trusts a drive change'],
    ['cd.. & x', 'the strict reading trusts a cd glued to its target'],
    [r`cd\w & x`, 'the strict reading trusts a cd glued to its target'],
    ['"cd" sub & x', 'the strict reading trusts a quoted cd'],
    ['call echo cd sub & x', 'the strict reading trusts a cd after call, do or a later word'],
    ['if 1==1 cd sub & x', 'the strict reading trusts a cd after call, do or a later word'],
    ['pushd a b & x', 'more than one target'],
    ['pushd D:sub & x', 'a drive-relative target'],
    [r`pushd \\s\h & x`, 'a network path'],
  ])('loses the folder after %s (reddens if %s)', (text) => {
    expect(anyHas(text, UNKNOWN)).toBe(true)
  })

  it.each([
    ['cd //s/h & x', 'a network path written with slashes is followed'],
    [r`cd /dC:\w & x`, 'a target starting with /d is followed'],
  ])('reads %s only as a folder it does not know, on every OS (reddens if %s)', (text) => {
    expect(bashOf(text)).toEqual([`${UNKNOWN}\n'x'`])
  })

  it('names the folder of a cd to a drive without /d after the folder it does not know, for the keys check (reddens if the strict reading drops it)', () => {
    expect(bashOf(r`cd D:\w & x`)).toEqual([`${UNKNOWN} 'D:\\w'\n'x'`])
    expect(anyHas('cd D:foo & x', `${UNKNOWN} '`)).toBe(false)
  })

  it('names the folder of a glued cd.. or cd\\ after the folder it does not know, for the keys check (reddens if the strict reading drops it)', () => {
    expect(anyHas('cd.. & x', `${UNKNOWN} '..'\n'x'`)).toBe(true)
    expect(anyHas(r`cd\ & x`, `${UNKNOWN} '\\'\n'x'`)).toBe(true)
    expect(anyHas('CHDIR.. & x', `${UNKNOWN} '..'\n'x'`)).toBe(true)
    expect(anyHas(r`cd\Users & x`, `${UNKNOWN} '`)).toBe(false)
    expect(anyHas('if 1==1 cd.. & x', `${UNKNOWN} '`)).toBe(false)
    expect(anyHas('cd.. y & x', `${UNKNOWN} '`)).toBe(false)
  })

  it('runs a command started with start /d in a folder it does not know (reddens if the strict reading drops the folder of start /d)', () => {
    expect(anyHas(r`start /d C:\w x`, `( ${UNKNOWN} && 'x' )`)).toBe(true)
  })
})

describe('hostFolder — a cmd folder on the machine that runs the guard', () => {
  it('keeps every target on Windows', () => {
    for (const t of [r`C:\w`, r`\w`, r`sub\w`, 'sub']) expect(hostFolder(t, 'win32')).toBe(t)
  })

  it('does not follow a drive or a backslash root elsewhere (reddens if a Linux or macOS guard follows a cmd folder on a drive)', () => {
    for (const t of [r`C:\w`, 'c:', r`D:foo`, r`\w`, r`\\srv\share`]) expect(hostFolder(t, 'linux')).toBeNull()
    expect(hostFolder(r`C:\w`, 'darwin')).toBeNull()
  })

  it('reads a backslash as a separator elsewhere (reddens if a Linux or macOS guard keeps backslashes in a cmd folder)', () => {
    expect(hostFolder(r`sub\w`, 'linux')).toBe('sub/w')
    expect(hostFolder(r`..\real`, 'darwin')).toBe('../real')
    expect(hostFolder('/tmp/x', 'linux')).toBe('/tmp/x')
  })
})

describe('rootedLine — a cmd folder rooted at / on a guard outside Windows', () => {
  it('keeps the folder line on Windows, where cmd and the guard read / against the same drive', () => {
    const rooted = { unknown: true, seen: false }
    expect(rootedLine("cd -- '/w'", UNKNOWN, '/w', rooted, 'win32')).toBe("cd -- '/w'")
    expect(rooted.seen).toBe(false)
  })

  it('marks the folder and gives the line of the guard\'s own disk in the first reading (reddens if that reading is dropped)', () => {
    const rooted = { unknown: false, seen: false }
    expect(rootedLine("cd -- '/w'", UNKNOWN, '/w', rooted, 'linux')).toBe("cd -- '/w'")
    expect(rooted.seen).toBe(true)
  })

  it('gives a folder it does not know in the second reading (reddens if a Linux or macOS guard only follows / on its own disk)', () => {
    for (const platform of ['linux', 'darwin']) {
      expect(rootedLine("cd -- '/w'", UNKNOWN, '/w', { unknown: true, seen: false }, platform)).toBe(UNKNOWN)
      expect(rootedLine("pushd -- '/w'", PUSHD_UNKNOWN, '/w', { unknown: true, seen: false }, platform)).toBe(PUSHD_UNKNOWN)
    }
  })

  it('leaves a folder that is not rooted at / alone', () => {
    const rooted = { unknown: true, seen: false }
    expect(rootedLine("cd -- 'sub/w'", UNKNOWN, 'sub/w', rooted, 'linux')).toBe("cd -- 'sub/w'")
    expect(rooted.seen).toBe(false)
  })

  it.skipIf(process.platform === 'win32')('reads cd and pushd to a folder rooted at / both ways, a pushd still keeping the folder it leaves (reddens if either reading is dropped or the second one loses the folder stack)', () => {
    for (const quote of ['switch', 'none', 'both'] as StrictQuote[]) {
      expect(bashOf('cd /w & x', quote)).toEqual(["cd -- '/w'\n'x'", `${UNKNOWN}\n'x'`])
      expect(bashOf('cd /d /w & x', quote)).toEqual(["cd -- '/w'\n'x'", `${UNKNOWN}\n'x'`])
      expect(bashOf('pushd /w & x', quote)).toEqual(["pushd -- '/w'\n'x'", `${PUSHD_UNKNOWN}\n'x'`])
    }
  })

  it.runIf(process.platform === 'win32')('reads a folder rooted at / one way on Windows', () => {
    expect(bashOf('cd /w & x')).toEqual(["cd -- '/w'\n'x'"])
  })
})

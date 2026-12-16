import { describe, it, expect } from 'vitest'
import { cmdCommandText, cmdLines, cmdReadings, splitWindowsCommandLine, DENY_CMD_FOR_F, DENY_SLOW, type CmdSource } from '../../src/lib/cmd-reading.js'
import { STRICT_PREFIX } from '../../src/lib/cmd-strict.js'

const r = String.raw
const VALUE = '$RSCT_CMD_VALUE'
const UNKNOWN = `cd -- ${VALUE}`
const bashOf = (text: string, source: CmdSource = 'uncertain'): string[] => cmdReadings(text, source).flatMap((x) => ('bash' in x ? [x.bash] : []))
const deniesOf = (text: string, source: CmdSource = 'uncertain'): string[] => cmdReadings(text, source).flatMap((x) => ('deny' in x ? [x.deny] : []))
const anyHas = (text: string, needle: string, source: CmdSource = 'uncertain'): boolean => bashOf(text, source).some((b) => b.includes(needle))

describe('cmdCommandText — where cmd finds its command', () => {
  it('takes the text after /c, /k or /r', () => {
    expect(cmdCommandText(['/c', 'git', 'commit']).afterSwitch).toEqual(['git', 'commit'])
    expect(cmdCommandText(['/C', 'x']).afterSwitch).toEqual(['x'])
    expect(cmdCommandText(['/r', 'x']).afterSwitch).toEqual(['x'])
    expect(cmdCommandText(['//c', 'x']).afterSwitch).toEqual(['x'])
  })

  it('reads a switch glued to the command or to other switches', () => {
    expect(cmdCommandText(['/cgit', 'commit']).afterSwitch).toEqual(['git', 'commit'])
    expect(cmdCommandText(['/q/c', 'x']).afterSwitch).toEqual(['x'])
    expect(cmdCommandText(['/d/s/cpsql']).afterSwitch).toEqual(['psql'])
  })

  it('does not take a colour or option value for a switch', () => {
    expect(cmdCommandText(['/t:0c', 'x']).afterSwitch).toBeNull()
    expect(cmdCommandText(['/e:on', '/v:off']).afterSwitch).toBeNull()
  })

  it('reads the words from the first non-switch one when they come before the switch, or when there is no switch', () => {
    expect(cmdCommandText(['psql', '-c', 'x']).plain).toEqual(['psql', '-c', 'x'])
    expect(cmdCommandText(['/d', 'dir', '/c', 'x']).plain).toEqual(['dir', '/c', 'x'])
    expect(cmdCommandText(['/d', '/c', 'x']).plain).toBeNull()
  })

  it('also starts the command at a switch inside a word that comes before the switch word (reddens if a switch inside a word before the switch word is ignored)', () => {
    expect(cmdCommandText(['x/c', 'psql', '-c', 'q', '/k']).innerSwitch).toEqual(['psql', '-c', 'q', '/k'])
    expect(cmdCommandText(['x/cpsql', '-c', 'q']).innerSwitch).toEqual(['psql', '-c', 'q'])
    expect(cmdCommandText(['/c', 'x/c', 'y']).innerSwitch).toBeNull()
    expect(cmdCommandText(['vendor/bin/phpunit']).innerSwitch).toBeNull()
  })

  it('reads stdin as commands without a switch or with /k, not with /c', () => {
    expect(cmdCommandText([]).bodiesAreCommands).toBe(true)
    expect(cmdCommandText(['/k', 'x']).bodiesAreCommands).toBe(true)
    expect(cmdCommandText(['/c', 'x']).bodiesAreCommands).toBe(false)
  })
})

describe('cmdLines — how the line may reach cmd', () => {
  it('reads the plain join and the join that wraps words holding spaces or quotes', () => {
    expect(cmdLines(['a b', 'c'])).toEqual(['a b c', '"a b" c'])
    expect(cmdLines(['a"b'])).toEqual(['a"b', '"a"b"'])
    expect(cmdLines(['a', 'b'])).toEqual(['a b'])
  })
})

describe('cmdReadings — the reading depends on where the text comes from', () => {
  it("reads switch text strictly, with cmd's /c quote rule", () => {
    expect(bashOf('"a b" c', 'switch')).toEqual(expect.arrayContaining(["'a b' 'c'", "'a' 'b' 'c'"]))
    expect(deniesOf('g^it push', 'switch')[0]).toMatch(new RegExp(`^${STRICT_PREFIX}`))
  })

  it('reads stdin text strictly and as written', () => {
    expect(bashOf(r`"C:\P F\psql.exe" -c "q r"`, 'stdin')).toContain(r`'C:\P F\psql.exe' '-c' 'q r'`)
    expect(bashOf(r`"C:\P F\psql.exe" -c "q r"`, 'switch')).not.toContain(r`'C:\P F\psql.exe' '-c' 'q r'`)
  })

  it('reads package scripts strictly, both with and without the quote rule (reddens if package scripts get the imitation instead of the strict reading)', () => {
    expect(deniesOf('g^it push', 'script')[0]).toMatch(new RegExp(`^${STRICT_PREFIX}`))
    expect(bashOf('"a & b" c', 'script')).toContain("'a & b' 'c'")
    expect(bashOf('"a & b" c', 'switch')).not.toContain("'a & b' 'c'")
  })

  it('imitates cmd for text whose shell is not known, without refusing what it cannot model', () => {
    expect(deniesOf('g^it push %X% !Y!')).toEqual([])
    expect(anyHas('g^it push', "'git' 'push'")).toBe(true)
  })

  it('reads every source also without its CR characters (reddens if the reading without CR characters is dropped)', () => {
    for (const source of ['switch', 'stdin', 'script', 'uncertain'] as const) expect(anyHas('gi\rt push', "'git' 'push'", source)).toBe(true)
  })

  it('checks the time budget also in the reading without CR characters (reddens if that reading ignores the budget)', () => {
    let checks = 0
    cmdReadings('echo a b', 'uncertain', () => {
      checks++
      return false
    })
    let calls = 0
    expect(cmdReadings('echo a\r b', 'uncertain', () => calls++ >= checks)).toContainEqual({ deny: DENY_SLOW })
  })

  it('spends what filling a for item adds to the text from the budget the caller gives, and no filling for a line without for', () => {
    const fill = (text: string): number[] => {
      const spent: number[] = []
      cmdReadings(text, 'uncertain', undefined, (b, kind) => {
        if (kind === 'fill') spent.push(b)
        return null
      })
      return spent
    }
    expect(fill('for %i in (abc) do echo %i').reduce((a, b) => a + b, 0)).toBe(2)
    expect(fill('for %i in (a) do echo %i')).toEqual([1])
    expect(fill('echo %i abc')).toEqual([])
  })

  it('refuses with the reason the budget gives once filling a for item passes it, and spends nothing after that', () => {
    let total = 0
    let after = 0
    let over = false
    const spend = (b: number): string | null => {
      if (over) after++
      total += b
      over = total > 1000
      return over ? 'over the budget' : null
    }
    expect(cmdReadings(`for %i in (${'A'.repeat(500)}) do echo ${'%i'.repeat(500)}`, 'uncertain', undefined, spend)).toEqual([{ deny: 'over the budget' }])
    expect(after).toBe(0)
  })

  it('spends the bytes of the lines each reading builds, and refuses with the reason the budget gives once they pass it', () => {
    let read = 0
    cmdReadings('echo abc', 'uncertain', undefined, (b, kind) => {
      if (kind === 'read') read += b
      return null
    })
    expect(read).toBeGreaterThanOrEqual(Buffer.byteLength("'echo' 'abc'"))
    expect(cmdReadings('echo abc', 'uncertain', undefined, (_b, kind) => (kind === 'read' ? 'over the budget' : null))).toEqual([{ deny: 'over the budget' }])
    const words = Array.from({ length: 60 }, (_, i) => `w${i}`).join(' ')
    let calls = 0
    expect(cmdReadings(`call ${words}`, 'uncertain', undefined, (_b, kind) => (kind === 'read' && ++calls > 3 ? 'over the budget' : null))).toEqual([{ deny: 'over the budget' }])
  })

  it('skips the reading without CR characters once the first reading refuses (reddens if it still runs)', () => {
    expect(deniesOf("for /f %i in ('x') do y\r")).toEqual([DENY_CMD_FOR_F])
  })
})

describe('cmdReadings — the imitation of cmd', () => {
  it('keeps backslashes literal', () => {
    expect(anyHas(r`C:\pgsql\bin\psql.exe -c "q"`, r`'C:\pgsql\bin\psql.exe' '-c' 'q'`)).toBe(true)
  })

  it('removes the caret escape outside quotes, and reads a caret inside quotes both ways', () => {
    expect(anyHas('g^it commit', "'git' 'commit'")).toBe(true)
    expect(anyHas('p^s^q^l', "'psql'")).toBe(true)
    expect(anyHas('"g^it" commit', "'git' 'commit'")).toBe(true)
    expect(anyHas('"g^it" commit', "'g^it' 'commit'")).toBe(true)
  })

  it('adds a caret pass per pipe and for delayed expansion (reddens if the imitation drops the extra caret passes or the delayed-expansion pass)', () => {
    expect(anyHas('g^^it push | more', "'git' 'push'")).toBe(true)
    expect(anyHas('g^^it push !x', "'git' 'push'")).toBe(true)
  })

  it('splits commands at & && || and parentheses, and keeps a pipe', () => {
    expect(anyHas('a & b', "'a'\n'b'")).toBe(true)
    expect(anyHas('a && b || c', "'a'\n'b'\n'c'")).toBe(true)
    expect(anyHas('(a)', "'a'")).toBe(true)
    expect(anyHas('a | b', "'a' | 'b'")).toBe(true)
  })

  it('also splits at an operator inside quotes', () => {
    expect(anyHas('echo "x & psql -c q"', "'psql' '-c' 'q'")).toBe(true)
  })

  it('reads %VAR% and !VAR! both as values it cannot read and as literal text (reddens if the imitation stops reading % or ! variables)', () => {
    expect(anyHas('%P% -c x', `${VALUE} '-c' 'x'`)).toBe(true)
    expect(anyHas('%P% -c x', "'%P%' '-c' 'x'")).toBe(true)
    expect(anyHas('!P! -c x', `${VALUE} '-c' 'x'`)).toBe(true)
    expect(anyHas('%A B% -c x', `${VALUE} '-c' 'x'`)).toBe(true)
  })

  it('also pairs the % signs from the second one (reddens if the imitation drops the % pairing from the second %)', () => {
    expect(anyHas('echo %& call g%X%t commit -m x & echo %', `\n${VALUE} 'commit' '-m' 'x'`)).toBe(true)
  })

  it('reads a for variable as a value it cannot read and as each set item (reddens if the imitation stops reading for variables or substituting the set items)', () => {
    expect(anyHas('for %i in (push) do git %i', "'git' 'push'")).toBe(true)
    expect(anyHas('for %i in (push) do git %i', `'git' ${VALUE}`)).toBe(true)
    expect(anyHas('for %# in (push) do git %#', "'git' 'push'")).toBe(true)
  })

  it('reads a cmd variable as a command only where cmd starts one (reddens if a cmd variable outside a command position is read as a command)', () => {
    expect(bashOf('if %E%==0 echo ok').some((b) => b.split('\n').some((l) => l.startsWith(VALUE)))).toBe(false)
    expect(bashOf('for %i in (a b) do echo %i').some((b) => b.split('\n').some((l) => l.startsWith(VALUE)))).toBe(false)
    expect(anyHas('call %P% -c x', `${VALUE} '-c' 'x'`)).toBe(true)
    expect(anyHas('if 1==1 %P% -c x', `${VALUE} '-c' 'x'`)).toBe(true)
  })

  it('unwraps call, do and @, strips @ , ; = before a quoted program, and cuts the program word at , ; = (reddens if the imitation stops stripping or cutting there)', () => {
    expect(anyHas('call psql -c x', "'psql' '-c' 'x'")).toBe(true)
    expect(anyHas('@psql', "'psql'")).toBe(true)
    expect(anyHas('@"psql" -c x', "'psql' '-c' 'x'")).toBe(true)
    expect(anyHas('psql;-c x', "'psql' '-c' 'x'")).toBe(true)
    expect(anyHas(',;=psql', "'psql'")).toBe(true)
  })

  it('cuts a builtin glued to a symbol (reddens if the imitation stops cutting a glued builtin or keeps + [ ] after it)', () => {
    expect(anyHas('start/b psql -c x', "'psql' '-c' 'x'")).toBe(true)
    expect(anyHas('start+psql -c x', "'psql' '-c' 'x'")).toBe(true)
  })

  it('splits builtin operands at , ; = and reads every later word (reddens if the imitation stops splitting the operands or reads only the first word)', () => {
    expect(anyHas('if 1==1,git commit -m x', "'git' 'commit' '-m' 'x'")).toBe(true)
    expect(anyHas('call echo git push', "\n'git' 'push'")).toBe(true)
  })

  it('reads the program runtime split of a command that holds quotes (reddens if the imitation drops the program runtime split)', () => {
    expect(anyHas('git ^"push^"', "'git' 'push'")).toBe(true)
  })

  it('refuses for /f with a command set, also after another builtin (reddens if the imitation stops refusing for /f with a command set)', () => {
    expect(deniesOf("for /f %i in ('x') do y")).toEqual([DENY_CMD_FOR_F])
    expect(deniesOf('for /f "usebackq" %i in (`x`) do y')).toEqual([DENY_CMD_FOR_F])
    expect(deniesOf("if 1==1 for /f %i in ('x') do y")).toEqual([DENY_CMD_FOR_F])
    expect(deniesOf("for /f %i in('x') do y")).toEqual([DENY_CMD_FOR_F])
    expect(deniesOf('for /f %i in ("s") do y')).toEqual([])
  })

  it('refuses a long builtin line and text with too many readings (reddens if the imitation stops refusing them)', () => {
    expect(deniesOf(`if a==a ${Array.from({ length: 70 }, () => 'x').join(' ')} echo`)).toHaveLength(1)
    const many = Array.from({ length: 3 }, () => 'for %i in (a b c d e f g h) do (echo ^^x | p%i !a! %b% %c% ^| git %i)').join(' ')
    expect(deniesOf(many)[0]).toMatch(/too many ways to read it/)
  })

  it('keeps redirections, so a write to a package file stays visible', () => {
    expect(anyHas('x > package.json', "'x' > 'package.json'")).toBe(true)
    expect(anyHas('x < in.sql', "'x' < 'in.sql'")).toBe(true)
  })

  it('stops the caret passes once nothing changes (reddens if the passes go on after the carets are gone)', () => {
    expect(deniesOf('x' + '|x'.repeat(40) + ' ^y')).toEqual([])
  })

  it('refuses text that needs more than 32 caret passes (reddens if the imitation reads it with all of them)', () => {
    const text = 'x' + '|x'.repeat(40) + ' ' + '^^^""'.repeat(35) + '^^y'
    expect(deniesOf(text)).toEqual([`${STRICT_PREFIX} (too many ways to read it), so the command was refused — write the command plainly`])
  })

  it('reads a for header only within one line (reddens if the header may span lines)', () => {
    expect(anyHas('for x %a in (push) do git %a', "'git' 'push'")).toBe(true)
    expect(anyHas('for x\n%a in (push) do git %a', "'git' 'push'")).toBe(false)
  })

  it('reads four for headers and refuses a fifth (reddens if headers past the fourth are dropped instead of refused)', () => {
    const loops = (n: number): string => 'for %a in (1) do for %b in (1) do for %c in (1) do for %d in (1) do for %e in (push) do git %e'.split(' do ').slice(5 - n).join(' do ')
    expect(deniesOf(loops(4))).toEqual([])
    expect(deniesOf(loops(5))).toEqual([`${STRICT_PREFIX} (too many ways to read it), so the command was refused — write the command plainly`])
  })

  it('reads text that needs exactly 32 caret passes and refuses text that needs 33 (reddens if the ceiling moves)', () => {
    expect(deniesOf('x' + '|x'.repeat(40) + ' ' + '^^^""'.repeat(15) + '^^y')).toEqual([])
    expect(deniesOf('x' + '|x'.repeat(40) + ' ' + '^^^""'.repeat(15) + '^^^^y')).toEqual([`${STRICT_PREFIX} (too many ways to read it), so the command was refused — write the command plainly`])
  })

  it('refuses a command whose program is a cmd variable only where cmd starts a command', () => {
    expect(bashOf("x 'Report (%DATE%)'").some((b) => b.split('\n').some((l) => l.startsWith(VALUE)))).toBe(false)
    expect(anyHas("x 'Report (%DATE%)'", `"${VALUE}"`)).toBe(true)
    expect(bashOf('(%G% push)').some((b) => b.split('\n').some((l) => l.startsWith(`${VALUE} 'push'`)))).toBe(true)
  })
})

describe('cmdReadings — folder changes in the imitation', () => {
  it('turns a cd it can follow into a folder change', () => {
    expect(anyHas(r`cd /d C:\w & x`, (process.platform === 'win32' ? r`cd -- 'C:\w'` : UNKNOWN) + "\n'x'")).toBe(true)
    expect(anyHas(r`cd sub\w & x`, (process.platform === 'win32' ? r`cd -- 'sub\w'` : "cd -- 'sub/w'") + "\n'x'")).toBe(true)
    expect(anyHas('cd /d sub & x', "cd -- 'sub'\n'x'")).toBe(true)
    expect(anyHas('pushd sub & popd', "pushd -- 'sub'\npopd")).toBe(true)
  })

  it.skipIf(process.platform === 'win32')('reads cd and pushd to a folder rooted at / both ways on Linux and macOS, a pushd still keeping the folder it leaves (reddens if either reading is dropped or the second one loses the folder stack)', () => {
    for (const text of ['cd /w & x', 'cd /d /w & x']) {
      expect(bashOf(text)).toContain("cd -- '/w'\n'x'")
      expect(bashOf(text)).toContain(`${UNKNOWN}\n'x'`)
    }
    expect(bashOf('pushd /w & x')).toContain("pushd -- '/w'\n'x'")
    expect(bashOf('pushd /w & x')).toContain(`pushd -- ${VALUE}\n'x'`)
  })

  it.runIf(process.platform === 'win32')('reads a folder rooted at / only as written on Windows', () => {
    expect(bashOf('cd /w & x')).not.toContain(`${UNKNOWN}\n'x'`)
  })

  it.each([
    [r`cd \\s\h & x`, 'a network path'],
    ['cd a b & x', 'more than one target'],
    [r`cd D:\w & x`, 'a drive without /d'],
    ['cd D:foo & x', 'a drive-relative target'],
    ['D: & x', 'a drive change'],
    ['cd %W% & x', 'a variable target'],
    ['cd.. & x', 'a cd glued to its target'],
    [r`cd"C:\w" & x`, 'a cd glued to its target'],
    ['"cd" sub & x', 'the imitation trusts a quoted cd'],
    ['call echo cd sub & x', 'the imitation trusts a cd after call, do or a later word'],
    ['do cd sub & x', 'the imitation trusts a cd after call, do or a later word'],
    ['^"cd^" /d sub & x', 'the runtime split trusts a cd'],
    ['pushd D:sub & x', 'a drive-relative pushd'],
  ])('loses the folder after %s (%s)', (text) => {
    expect(anyHas(text, UNKNOWN)).toBe(true)
  })

  it('names the folder of a cd to a drive without /d after the folder it does not know, for the keys check (reddens if the imitation drops it)', () => {
    expect(anyHas(r`cd D:\w & x`, `${UNKNOWN} 'D:\\w'\n'x'`)).toBe(true)
    expect(anyHas('cd D:foo & x', `${UNKNOWN} '`)).toBe(false)
  })

  it('names the folder of a glued cd.. or cd\\ after the folder it does not know, for the keys check (reddens if the imitation drops it)', () => {
    expect(anyHas('cd.. & x', `${UNKNOWN} '..'\n'x'`)).toBe(true)
    expect(anyHas(r`cd\ & x`, `${UNKNOWN} '\\'\n'x'`)).toBe(true)
    expect(anyHas('CHDIR.. & x', `${UNKNOWN} '..'\n'x'`)).toBe(true)
    expect(anyHas(r`cd\Users & x`, `${UNKNOWN} '`)).toBe(false)
    expect(anyHas('if 1==1 cd.. & x', `${UNKNOWN} '`)).toBe(false)
    expect(anyHas('cd.. y & x', `${UNKNOWN} '`)).toBe(false)
  })

  it('runs a command started with start /d in a folder it does not know (reddens if the imitation drops the folder of start /d)', () => {
    expect(anyHas(r`start /d C:\w x`, `( ${UNKNOWN} && 'x' )`)).toBe(true)
    expect(anyHas('start /d %W% x', `( ${UNKNOWN} && `)).toBe(true)
  })
})

describe('splitWindowsCommandLine — a Start-Process argument string', () => {
  it('keeps backslashes and groups quotes', () => {
    expect(splitWindowsCommandLine('a "b c" d')).toEqual(['a', 'b c', 'd'])
    expect(splitWindowsCommandLine(r`C:\x\y.exe -c "q"`)).toEqual([r`C:\x\y.exe`, '-c', 'q'])
    expect(splitWindowsCommandLine(r`a\"b`)).toEqual(['a"b'])
    expect(splitWindowsCommandLine(r`"a\\" b`)).toEqual(['a\\', 'b'])
  })
})

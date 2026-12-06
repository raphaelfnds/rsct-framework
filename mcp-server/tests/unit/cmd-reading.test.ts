import { describe, it, expect } from 'vitest'
import { cmdCommandText, cmdLines, cmdReadings, splitWindowsCommandLine, DENY_CMD_FOR_F, DENY_CMD_IF, type CmdQuote } from '../../src/lib/cmd-reading.js'

const r = String.raw
const bashOf = (text: string, quote: CmdQuote = 'switch'): string[] => cmdReadings(text, quote).flatMap((x) => ('bash' in x ? [x.bash] : []))
const deniesOf = (text: string): string[] => cmdReadings(text, 'switch').flatMap((x) => ('deny' in x ? [x.deny] : []))
const anyHas = (text: string, needle: string): boolean => bashOf(text).some((b) => b.includes(needle))

describe('cmdCommandText — where cmd finds its command', () => {
  it('takes the text after /c, /k or /r (reddens if the switch regex goes back to an exact /c or /k)', () => {
    expect(cmdCommandText(['/c', 'git', 'commit']).afterSwitch).toEqual(['git', 'commit'])
    expect(cmdCommandText(['/C', 'x']).afterSwitch).toEqual(['x'])
    expect(cmdCommandText(['/r', 'x']).afterSwitch).toEqual(['x'])
    expect(cmdCommandText(['//c', 'x']).afterSwitch).toEqual(['x'])
  })

  it('reads a switch glued to the command or to other switches (reddens if glued forms are not split)', () => {
    expect(cmdCommandText(['/cgit', 'commit']).afterSwitch).toEqual(['git', 'commit'])
    expect(cmdCommandText(['/q/c', 'x']).afterSwitch).toEqual(['x'])
    expect(cmdCommandText(['/d/s/cpsql']).afterSwitch).toEqual(['psql'])
  })

  it('does not take a colour or option value for a switch', () => {
    expect(cmdCommandText(['/t:0c', 'x']).afterSwitch).toBeNull()
    expect(cmdCommandText(['/e:on', '/v:off']).afterSwitch).toBeNull()
  })

  it('reads the words from the first non-switch one when they come before the switch, or when there is no switch (reddens if V1 is dropped)', () => {
    expect(cmdCommandText(['psql', '-c', 'x']).plain).toEqual(['psql', '-c', 'x'])
    expect(cmdCommandText(['/d', 'dir', '/c', 'x']).plain).toEqual(['dir', '/c', 'x'])
    expect(cmdCommandText(['/d', '/c', 'x']).plain).toBeNull()
  })

  it('reads stdin as commands without a switch or with /k, not with /c', () => {
    expect(cmdCommandText([]).bodiesAreCommands).toBe(true)
    expect(cmdCommandText(['/k', 'x']).bodiesAreCommands).toBe(true)
    expect(cmdCommandText(['/c', 'x']).bodiesAreCommands).toBe(false)
  })
})

describe('cmdLines — how the line may reach cmd', () => {
  it('reads the plain join and the join that wraps words holding spaces or quotes (reddens if V2 is dropped)', () => {
    expect(cmdLines(['a b', 'c'])).toEqual(['a b c', '"a b" c'])
    expect(cmdLines(['a"b'])).toEqual(['a"b', '"a"b"'])
    expect(cmdLines(['a', 'b'])).toEqual(['a b'])
  })
})

describe('cmdReadings — cmd text as bash text for the judge', () => {
  it('keeps backslashes literal', () => {
    expect(anyHas(r`C:\pgsql\bin\psql.exe -c "q"`, r`'C:\pgsql\bin\psql.exe' '-c' 'q'`)).toBe(true)
  })

  it('removes the caret escape outside quotes (reddens if caret handling is dropped)', () => {
    expect(anyHas('g^it commit', "'git' 'commit'")).toBe(true)
    expect(anyHas('p^s^q^l', "'psql'")).toBe(true)
  })

  it('reads a caret inside quotes as literal and also as an escape (reddens if the S2 reading is dropped)', () => {
    expect(bashOf('"g^it" commit', 'none')).toEqual(["'g^it' 'commit'", "'git' 'commit'"])
  })

  it('reads a caret before a space both gluing and splitting the words', () => {
    expect(anyHas('git^ commit', "'git commit'")).toBe(true)
    expect(anyHas('git^ commit', "'git' 'commit'")).toBe(true)
  })

  it('splits commands at & && || and parentheses, and keeps a pipe', () => {
    expect(bashOf('a & b')).toContain("'a'\n'b'")
    expect(bashOf('a && b || c')).toContain("'a'\n'b'\n'c'")
    expect(bashOf('(a)')).toContain("'a'")
    expect(bashOf('a | b')).toContain("'a' | 'b'")
  })

  it('splits at an operator inside quotes too, in one reading', () => {
    expect(anyHas('echo "x & psql -c q"', "'psql' '-c' 'q'")).toBe(true)
  })

  it('reads %VAR% and !VAR! both as unreadable values and as literal text (reddens if the variable reading is dropped)', () => {
    expect(anyHas("%P% -c x", "$RSCT_CMD_VALUE '-c' 'x'")).toBe(true)
    expect(anyHas("%P% -c x", "'%P%' '-c' 'x'")).toBe(true)
    expect(anyHas("!P! -c x", "$RSCT_CMD_VALUE '-c' 'x'")).toBe(true)
    expect(anyHas('%A B% -c x', "$RSCT_CMD_VALUE '-c' 'x'")).toBe(true)
    expect(anyHas('for %i in (1) do psql -c %i', "'psql' '-c' '%i'")).toBe(true)
  })

  it('unwraps call, do and @, and cuts the program word at , ; = (reddens if a builtin is no longer unwrapped)', () => {
    expect(bashOf('call psql -c x')).toContain("'psql' '-c' 'x'")
    expect(bashOf('@psql')).toContain("'psql'")
    expect(bashOf('psql;-c x')).toContain("'psql' '-c' 'x'")
    expect(bashOf(',;=psql')).toContain("'psql'")
  })

  it('unwraps start, reading a first quoted word as title and as program, and scopes /d to the started command', () => {
    expect(anyHas('start /b psql', "'psql'")).toBe(true)
    const titled = bashOf('start "t" /b x').join('\n')
    expect(titled).toContain("'x'")
    expect(titled).toContain("'t' '/b' 'x'")
    expect(anyHas(r`start /d C:\w x`, r`( cd -- 'C:\w' && 'x' )`)).toBe(true)
    expect(anyHas('start /d %W% x', '( cd -- $RSCT_CMD_VALUE && ')).toBe(true)
  })

  it('reads the command after an if condition, and refuses a condition it cannot read', () => {
    for (const c of ['if exist f x', 'if not exist f x', 'if /i a==b x', 'if "a"=="b" x', 'if a == b x', 'if a== b x', 'if a ==b x', 'if a equ b x', 'if errorlevel 1 x', 'if defined V x', 'if %E%==0 x']) {
      expect(anyHas(c, "'x'")).toBe(true)
      expect(deniesOf(c)).toEqual([])
    }
    expect(deniesOf('if a b c')).toEqual([DENY_CMD_IF])
  })

  it('reads the command after for … do, and refuses for /f with a command set', () => {
    expect(anyHas('for %i in (a) do y', "'y'")).toBe(true)
    expect(deniesOf("for /f %i in ('x') do y")).toEqual([DENY_CMD_FOR_F])
    expect(deniesOf('for /f "usebackq" %i in (`x`) do y')).toEqual([DENY_CMD_FOR_F])
    expect(deniesOf('for /f %i in ("s") do y')).toEqual([])
  })

  it('turns cd /d into a folder change and loses the folder when cmd may not change it as written (reddens if /d is not skipped or the drive rules are dropped)', () => {
    expect(bashOf(r`cd /d C:\w & x`)).toContain(r`cd -- 'C:\w'` + "\n'x'")
    expect(bashOf('cd /d sub & x')).toContain("cd -- 'sub'\n'x'")
    for (const c of [r`cd \\s\h & x`, 'cd //s/h & x', 'D: & x', 'cd a b & x', r`cd D:\w & x`, 'cd D:foo & x', 'cd %W% & x', r`cd.. & x`, r`cd"C:\w" & x`]) {
      expect(anyHas(c, 'cd -- $RSCT_CMD_VALUE')).toBe(true)
    }
    expect(bashOf('cd')).toEqual([])
    expect(bashOf('pushd sub & popd')).toContain("pushd -- 'sub'\npopd")
  })

  it('keeps redirections, so a write to a package file stays visible', () => {
    expect(bashOf('x > package.json')).toContain("'x' > 'package.json'")
    expect(bashOf('x < in.sql')).toContain("'x' < 'in.sql'")
    expect(bashOf('x 2>&1')).toContain("'x'")
  })

  it("applies cmd's /c quote rule to switch text: quotes kept only with two quotes, whitespace and no special character between them", () => {
    expect(bashOf('"a b" c')).toEqual(expect.arrayContaining(["'a b' 'c'", "'a' 'b' 'c'"]))
    expect(bashOf('"a & b" c').join('\n')).not.toContain("'a & b'")
    expect(bashOf(r`"C:\P F\psql.exe" -c "q r"`)).not.toContain(r`'C:\P F\psql.exe' '-c' 'q r'`)
  })

  it('reads stdin text as written, without the /c quote rule (reddens if stdin lines get the quote rule)', () => {
    expect(bashOf(r`"C:\P F\psql.exe" -c "q r"`, 'none')).toEqual([r`'C:\P F\psql.exe' '-c' 'q r'`])
  })

  it('reads text whose wrapping is unknown both as written and with the quote rule (reddens if the both mode drops either reading)', () => {
    const both = bashOf(r`"C:\P F\psql.exe" -c "q r"`, 'both')
    expect(both).toContain(r`'C:\P F\psql.exe' '-c' 'q r'`)
    expect(both.some((b) => b.startsWith(r`'C:\P'`))).toBe(true)
  })
})

describe('splitWindowsCommandLine — a Start-Process argument string', () => {
  it('keeps backslashes and groups quotes (reddens if Start-Process strings are split only as bash)', () => {
    expect(splitWindowsCommandLine('a "b c" d')).toEqual(['a', 'b c', 'd'])
    expect(splitWindowsCommandLine(r`C:\x\y.exe -c "q"`)).toEqual([r`C:\x\y.exe`, '-c', 'q'])
    expect(splitWindowsCommandLine(r`a\"b`)).toEqual(['a"b'])
    expect(splitWindowsCommandLine(r`"a\\" b`)).toEqual(['a\\', 'b'])
  })
})

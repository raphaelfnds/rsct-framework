import { describe, it, expect } from 'vitest'
import { judgeCommand, MAX_COMMAND_BYTES, MAX_COMMAND_WORDS, type AliasResolver, type ShellDialect } from '../../src/lib/terminal-guard.js'

const NO_ALIASES: AliasResolver = () => ({ found: false })
const BOUND_MS = 1500

function timed(command: string, dialect: ShellDialect = 'bash'): { verdict: string; ms: number } {
  const start = performance.now()
  const verdict = judgeCommand(command, { dialect, resolveAlias: NO_ALIASES }).verdict
  return { verdict, ms: performance.now() - start }
}

const nearCap = (unit: string, prefix: string, suffix: string): string =>
  prefix + unit.repeat(Math.floor((MAX_COMMAND_BYTES - 1024 - prefix.length - suffix.length) / unit.length)) + suffix

const wordsOf = (text: string): number => text.trim().split(/\s+/).filter(Boolean).length
const atWordCap = (unit: string, prefix: string): string => prefix + unit.repeat(Math.floor((MAX_COMMAND_WORDS - wordsOf(prefix)) / wordsOf(unit)))

describe('terminal guard — input built to be slow is judged in bounded time', () => {
  it.each([
    ['repeated git options with no verb, inside interpreter code', nearCap('--git-dir --x ', 'node -e "/* git ', '! */ 1"')],
    ['quoted option values with no verb', nearCap('--git-dir "a b" ', "node -e '/* git ", "! */ 1'")],
    ['repeated gh options with no merge', nearCap('-a -a ', 'node -e "/* gh ', '! */ 1"')],
    ['an argument list of value options with no verb', nearCap('"-c", "-a", ', `node -e 'x(["git", `, "])'")],
    ['many short commands that change folder', nearCap('cd a; ', '', '')],
    ['many subshells', nearCap('(cd a); ', '', '')],
  ])('%s', (_name, command) => {
    expect(Buffer.byteLength(command, 'utf8')).toBeLessThan(MAX_COMMAND_BYTES)
    const r = timed(command)
    expect(r.verdict).toBe('allow')
    expect(r.ms).toBeLessThan(BOUND_MS)
  })

  it.each([
    ['words after a variable', atWordCap('$x -a ', 'echo ')],
    ['plain words', atWordCap('a ', 'echo ')],
    ['words naming git', atWordCap('git ', 'echo ')],
    ['words naming gh', atWordCap('gh ', 'echo ')],
    ['a variable before pr view', atWordCap('$x pr view ', 'echo ')],
    ['words naming cmd', atWordCap('cmd ', 'echo ')],
    ['words naming node', atWordCap('node ', 'echo ')],
    ['words naming python3', atWordCap('python3 ', 'echo ')],
    ['words naming su', atWordCap('su ', 'echo ')],
    ['words naming script', atWordCap('script ', 'echo ')],
    ['words naming pwsh', atWordCap('pwsh ', 'echo ')],
  ])('a command at the word limit: %s', (_name, command) => {
    expect(wordsOf(command)).toBeLessThanOrEqual(MAX_COMMAND_WORDS)
    for (const dialect of ['bash', 'powershell'] as const) {
      const r = timed(command, dialect)
      expect(r.verdict).toBe('allow')
      expect(r.ms).toBeLessThan(BOUND_MS)
    }
  })

  it('refuses a single command over the word limit, in both dialects', () => {
    const many = `echo ${'a '.repeat(MAX_COMMAND_WORDS)}`
    for (const dialect of ['bash', 'powershell'] as const) {
      const v = judgeCommand(many, { dialect, resolveAlias: NO_ALIASES })
      expect(v.verdict === 'deny' && v.reason).toMatch(/more than 2048 words is refused/)
    }
    expect(judgeCommand(`echo ${'a '.repeat(MAX_COMMAND_WORDS - 1)}`, { resolveAlias: NO_ALIASES }).verdict).toBe('allow')
  })

  it('still refuses the git call that comes after the slow part', () => {
    const r = timed(nearCap('--git-dir --x ', 'node -e "/* git ', '! */ require(\'child_process\').execSync(\'git commit -am x\')"'))
    expect(r.verdict).toBe('deny')
    expect(r.ms).toBeLessThan(BOUND_MS)
  })

  it('refuses a command over the size limit, in both dialects', () => {
    const big = `echo ${'a'.repeat(MAX_COMMAND_BYTES)}`
    for (const dialect of ['bash', 'powershell'] as const) {
      const v = judgeCommand(big, { dialect, resolveAlias: NO_ALIASES })
      expect(v.verdict).toBe('deny')
      expect(v.verdict === 'deny' && v.reason).toMatch(/over 64 KiB is refused/)
    }
    expect(judgeCommand(`echo ${'a'.repeat(MAX_COMMAND_BYTES - 1024)}`, { resolveAlias: NO_ALIASES }).verdict).toBe('allow')
  })

  it('stops reading cmd text once its time budget runs out, well inside the hook bound (reddens if the readings do not check the budget)', () => {
    const pre = '"q" ' + '^'.repeat(64) + 'x ' + '| '.repeat(8) + '& if %a%==!b! ' + 'for '.repeat(60)
    const command = `cmd '${pre}${'('.repeat(MAX_COMMAND_BYTES - 1024 - pre.length)}' ; git push`
    const start = performance.now()
    const v = judgeCommand(command, { resolveAlias: NO_ALIASES, workBudgetMs: 50 })
    expect(performance.now() - start).toBeLessThan(BOUND_MS / 3)
    expect(v.verdict === 'deny' && v.reason).toMatch(/could not finish judging this command in time/)
  })

  it('follows start through a long run of path words in linear time (reddens if each path word walks the rest of the chain again)', () => {
    const one = `start ${'/x/env '.repeat(2035)}x/cmd`
    const r = timed([one, one, one, one].join(' ; '))
    expect(r.verdict).toBe('allow')
    expect(r.ms).toBeLessThan(BOUND_MS / 3)
  })

  it('reads many cmd texts in one command in linear time (reddens if each cmd text scans the whole command again)', () => {
    const r = timed('cmd x ; '.repeat(7000), 'powershell')
    expect(r.verdict).toBe('allow')
    expect(r.ms).toBeLessThan(BOUND_MS / 3)
  })

  it.each([
    ['bash', (i: number) => `cmd /c "cmd /c x${i}";`, BOUND_MS],
    ['powershell', (i: number) => `cmd /c "cmd /c x${i}";`, BOUND_MS],
    ['bash', (i: number) => `echo $(git init a${i}); `, BOUND_MS / 3],
  ] as Array<[ShellDialect, (i: number) => string, number]>)('reads many nested texts in one %s command in linear time (reddens if each nested text scans the outer texts again)', (dialect, part, bound) => {
    let command = ''
    for (let i = 0; command.length + part(i).length < MAX_COMMAND_BYTES - 1024; i++) command += part(i)
    const r = timed(command, dialect)
    expect(r.verdict).toBe('allow')
    expect(r.ms).toBeLessThan(bound)
  })

  it('refuses when judging runs past its time budget', () => {
    let t = 0
    const now = () => (t += 1000)
    const v = judgeCommand('echo a b c d e f g h i j k', { resolveAlias: NO_ALIASES, now, workBudgetMs: 5000 })
    expect(v.verdict).toBe('deny')
    expect(v.verdict === 'deny' && v.reason).toMatch(/could not finish judging this command in time/)
  })

  it.each([
    ['powershell', 'cmd runs nested through start', `${'cmd /c start '.repeat(7)}cmd /c echo x`, 'allow'],
    ['powershell', 'cmd runs nested through start with a title', `${'cmd /c start "" '.repeat(7)}cmd /c echo x`, 'allow'],
    ['powershell', 'cmd runs nested through if', `${'cmd /c if a==a '.repeat(7)}cmd /c echo x`, 'allow'],
    ['bash', 'ssh text that nests cmd through if', `ssh winhost '${'if a==a cmd /c '.repeat(7)}echo x'`, 'allow'],
    ['bash', 'ssh text with two for loops of eight items', `ssh winhost 'for %i in (a b c d e f g h) do echo %i & for %j in (1 2 3 4 5 6 7 8) do echo %j'`, 'allow'],
    ['bash', 'ssh text with four for loops, carets and pipes', `ssh winhost '${'for %i in (a b c d e f g h) do echo ^^%i | '.repeat(4)}more !x'`, 'allow'],
    ['powershell', 'eight nested cmd with carets and variables', `${'cmd /c '.repeat(8)}start "" start "" echo ^ "x" %A%`, 'deny'],
    ['bash', 'ssh text with too many ways to read it', `ssh winhost '${'for %i in (a b c d e f g h) do (echo ^^x | p%i !a! %b% %c% ^| git %i) '.repeat(3)}'`, 'deny'],
    ['bash', 'a long run of slashes after cmd', `cmd ${'/'.repeat(5000)}x & git push`, 'deny'],
    ['bash', 'a long run of slashes after a cmd word that is not the program', `x cmd ${'/'.repeat(5000)}x ; git push`, 'deny'],
    ['powershell', 'a long run of slashes inside a word after cmd', `cmd a${'/'.repeat(5000)}x; git push`, 'deny'],
    ['bash', 'ssh text with a long run of opening parentheses', `ssh winhost '${'( '.repeat(30000)}%P% x' ; git push`, 'deny'],
    ['bash', 'a long command followed by a run of opening parentheses', `cmd 'if a==b ${'for '.repeat(60)}${'('.repeat(64900)}'`, 'allow'],
    ['bash', 'ssh text with thousands of for headers and no closing parenthesis', `ssh winhost '${'for\u00a0%a\u00a0in\u00a0('.repeat(4500)}' ; git push`, 'deny'],
    ['bash', 'the same for headers after a cmd word that is not the program', `x cmd '${'for\u00a0%a\u00a0in\u00a0('.repeat(1600)}' ; git push`, 'deny'],
  ] as Array<[ShellDialect, string, string, string]>)('cmd readings: %s — %s, judged within the time bound', (dialect, _name, command, verdict) => {
    const r = timed(command, dialect)
    expect(r.verdict).toBe(verdict)
    expect(r.ms).toBeLessThan(BOUND_MS)
  })

  it('a value option followed by a quoted value naming a verb is not the verb itself', () => {
    expect(judgeCommand('node -e "/* git -c \\"a push\\" status */ 1"', { resolveAlias: NO_ALIASES }).verdict).toBe('allow')
    expect(judgeCommand('node -e "require(\'child_process\').execSync(\'git -c user.name=x push\')"', { resolveAlias: NO_ALIASES }).verdict).toBe('deny')
  })
})

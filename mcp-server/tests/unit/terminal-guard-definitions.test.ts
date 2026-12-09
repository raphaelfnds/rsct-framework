import { describe, it, expect } from 'vitest'
import { resolve } from 'node:path'
import { judgeCommand, type AliasResolver, type ShellDialect } from '../../src/lib/terminal-guard.js'
import type { PackageLister, PackageReader } from '../../src/lib/package-scripts.js'

const NO_ALIASES: AliasResolver = () => ({ found: false })
const ROOT = resolve('/virtual/definitions')

function memoryFs(tree: Record<string, string | null>): { readPackage: PackageReader; listPackages: PackageLister } {
  const entries = new Map<string, string | null>()
  for (const [rel, text] of Object.entries(tree)) entries.set(resolve(ROOT, rel), text)
  return {
    readPackage: (p) => {
      const key = resolve(p)
      if (!entries.has(key)) return { kind: 'missing' }
      const text = entries.get(key)
      return text === null || text === undefined ? { kind: 'unreadable', reason: `${key} is not a regular file` } : { kind: 'text', text }
    },
    listPackages: () => ({ files: [], complete: true }),
  }
}

const pkg = (scripts: Record<string, string>): string => JSON.stringify({ name: 'p', scripts })
const BAD = memoryFs({ '.git': null, 'package.json': pkg({ x: 'git push' }) })
const SAFE = memoryFs({ '.git': null, 'package.json': pkg({ x: 'echo hi' }) })

type Fs = { readPackage: PackageReader; listPackages: PackageLister }
const judge = (command: string, fs: Fs, dialect: ShellDialect) =>
  judgeCommand(command, { dialect, cwd: ROOT, resolveAlias: NO_ALIASES, ...fs })
const reason = (command: string, fs: Fs, dialect: ShellDialect): string | false => {
  const v = judge(command, fs, dialect)
  return v.verdict === 'deny' && v.reason
}

const PUSH = /`git push` from the terminal is refused/
const ALIAS = /defining an alias is refused from the terminal/
const REBIND = /binds a name to another program/
const FUNCTION_DRIVE = /function defined through the function drive/
const DYNAMIC_NAME = /a variable named by a variable or a substitution cannot be read/
const LAUNCH_ARGUMENT = /launcher here is given a command the guard cannot tie to text/

describe('terminal guard — an alias or a command-table entry defined in the line', () => {
  it.each([
    'alias g="git push"; g',
    'alias -- gp="npm run x"',
    'builtin alias g=git',
    'command alias g=git',
    '\\alias g=git',
    "'alias' g=git",
    'a\\lias g=git',
    "alias ll='ls -la'",
    'BASH_ALIASES[g]=git; g push',
    'BASH_ALIASES+=([g]=git)',
    'BASH_ALIASES=([g]=git)',
    'declare -A BASH_ALIASES=([g]=git)',
    'declare -n r=BASH_ALIASES; r[g]=git',
    'printf -v "BASH_ALIASES[g]" %s git',
    'read "BASH_ALIASES[g]" <<< git',
    'mapfile -t BASH_ALIASES < f',
    'aliases[g]=git',
    'aliases+=(g git)',
  ])('refuses the bash or zsh alias definition %s', (command) => {
    expect(reason(command, SAFE, 'bash')).toMatch(ALIAS)
  })

  it.each([
    ['hash -p /usr/bin/git g; g push', /`hash -p`/],
    ['hash -tp /usr/bin/git g', /`hash -p`/],
    ['BASH_CMDS[g]=/usr/bin/git; g push', /`BASH_CMDS`/],
  ])('refuses %s, which binds a name to another program', (command, what) => {
    const r = reason(command, SAFE, 'bash')
    expect(r).toMatch(REBIND)
    expect(r).toMatch(what)
  })

  it.each(['declare "${N}ES[g]=git"', 'printf -v "$V" %s git', 'export "$N=git"', 'local "${N}=git"', 'printf -v "$name" x'])(
    'refuses %s, which writes a variable whose name is built at run time',
    (command) => {
      expect(reason(command, SAFE, 'bash')).toMatch(DYNAMIC_NAME)
    },
  )

  it('refuses the listing of BASH_ALIASES through declare -p, the cost the plan names', () => {
    expect(reason('declare -p BASH_ALIASES', SAFE, 'bash')).toMatch(ALIAS)
  })

  it.each([
    'alias',
    'alias ll',
    'unalias -a',
    'hash -r',
    'hash git',
    'echo $BASH_ALIASES',
    'grep BASH_ALIASES notes.txt',
    'printf "%s" BASH_ALIASES',
    'printf -v x %s y',
    'export "$N"',
    'declare -A m=([a]=b)',
    'export PATH="$HOME/bin:$PATH"',
    'local x="$1"',
    'echo aliases[g]=git',
  ])('allows %s, which lists aliases or writes a named variable', (command) => {
    expect(judge(command, SAFE, 'bash').verdict).toBe('allow')
  })
})

describe('terminal guard — a PowerShell alias, the alias drive and the function drive', () => {
  it.each([
    'Set-Alias g git; g push',
    'Set-Alias -Name g -Value git -Scope Global',
    'New-Alias -Name g -Value npm',
    'sal g git',
    'nal g git',
    'Import-Alias a.csv',
    'ipal a.csv',
    'Microsoft.PowerShell.Utility\\Set-Alias g git',
    '& Set-Alias g git',
    "& 'Set-Alias' g git",
    'Set`-Alias g git',
    'Set-Item alias:g git; g push',
    'New-Item -Path alias:g -Value git',
    'ni Alias::g -Value git',
    'Set-Item Microsoft.PowerShell.Core\\Alias::g git',
    'Copy-Item alias:gci alias:g',
    'Rename-Item alias:gp g',
    '$alias:g = "git"; g push',
    '${alias:g}="git"',
    'Set-Location alias:; Set-Item g git',
    'Push-Location alias:',
    'Set-Location function:',
    'New-PSDrive -Name A -PSProvider Alias -Root ""',
    'New-PSDrive -Name F -PSProvider Function -Root ""',
    'Set-Item -Path ("ali"+"as:g") -Value git',
    'Set-Item -Path "${d}:g" -Value git',
    'Set-Item -Path $p -Value git',
    'New-Item $p -Value npm',
  ])('refuses %s', (command) => {
    expect(reason(command, SAFE, 'powershell')).toMatch(ALIAS)
  })

  it.each([
    'Set-Item function:g "git @args"',
    'Set-Item function:global:g "npm run x"',
    'New-Item function:g -Value "psql -c x"',
    'Set-Item Microsoft.PowerShell.Core\\Function::g "git @args"',
    '$function:g = "npm run x"',
    '${function:g}="git @args"',
    '$function:g="git @args"',
  ])('refuses %s, a function drive write that runs a guarded program', (command) => {
    expect(reason(command, SAFE, 'powershell')).toMatch(FUNCTION_DRIVE)
  })

  it.each([
    'Get-Alias',
    'Get-ChildItem alias:',
    'dir alias:',
    '$alias:ls',
    'Get-Item function:prompt',
    'Set-Item function:prompt { "PS> " }',
    '$function:prompt = { "PS> " }',
    'Set-Content -Path $f -Value "npm install"',
    'New-Item -Path $d -ItemType Directory',
    'Set-Item -Path $p -Value 5',
    'New-PSDrive -Name S -PSProvider FileSystem -Root C:\\src',
  ])('allows %s', (command) => {
    expect(judge(command, SAFE, 'powershell').verdict).toBe('allow')
  })
})

describe('terminal guard — PowerShell text after the stop-parsing token', () => {
  it.each(['$env:V="push"; git --% %V%', 'git --% pu%X%sh', '& git --% %V%', 'gh --% pr %M% 1'])(
    'refuses %s, where an environment value written between percent signs decides what runs',
    (command) => {
      expect(judge(command, SAFE, 'powershell').verdict).toBe('deny')
    },
  )

  it.each(['npm --% run %S%', 'npm run --% %S%'])('refuses %s in a package with a refused script', (command) => {
    expect(judge(command, BAD, 'powershell').verdict).toBe('deny')
  })

  it.each(['icacls x --% /grant Users:F', 'git --% status', 'npm --% run x'])('allows %s in a package whose scripts pass', (command) => {
    expect(judge(command, SAFE, 'powershell').verdict).toBe('allow')
  })

  it('refuses a written-out refused command after the token', () => {
    expect(reason('git --% push', SAFE, 'powershell')).toMatch(PUSH)
  })
})

describe('terminal guard — a command handed to a .NET, COM or WMI launcher', () => {
  it.each([
    '[Diagnostics.Process]::Start("npm", "run x")',
    '[System.Diagnostics.Process]::Start("npm run x")',
    '$sh = New-Object -ComObject WScript.Shell; $sh.Run("npm run x")',
    '(New-Object -ComObject WScript.Shell).Exec("npm run x")',
    '(New-Object -ComObject Shell.Application).ShellExecute("npm", "run x")',
    'Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{CommandLine="npm run x"}',
    '([wmiclass]"Win32_Process").Create("npm run x")',
    '[powershell]::Create().AddScript("npm run x").Invoke()',
    '$ps = [powershell]::Create(); $ps.AddScript("npm run x"); $ps.Invoke()',
    '$ExecutionContext.InvokeCommand.InvokeScript("npm run x")',
    '$ExecutionContext.InvokeCommand.NewScriptBlock("npm run x").Invoke()',
    "$ExecutionContext.InvokeCommand.ExpandString('$(npm run x)')",
    '[scriptblock]::Create("npm run x").Invoke()',
    '[powershell]::Create().AddCommand("npm").AddArgument("run").AddArgument("x").Invoke()',
    '$p = New-Object Diagnostics.Process; $p.StartInfo.FileName="npm"; $p.StartInfo.Arguments="run x"; $p.Start()',
    '$psi = New-Object System.Diagnostics.ProcessStartInfo("npm", "run x"); [Diagnostics.Process]::Start($psi)',
    '$psi = [Diagnostics.ProcessStartInfo]::new(); $psi.FileName = "npm"; $psi.ArgumentList.Add("run"); $psi.ArgumentList.Add("x"); [Diagnostics.Process]::Start($psi)',
    'using namespace System.Diagnostics; [Process]::Start("npm", "run x")',
  ])('reads the literal command of %s and refuses the refused script it runs', (command) => {
    expect(reason(command, BAD, 'powershell')).toMatch(PUSH)
  })

  it.each([
    'Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{CommandLine=$c}',
    'Invoke-WmiMethod -Class Win32_Process -Name Create -ArgumentList $c',
    '([wmiclass]"Win32_Process").Create($c)',
    '[scriptblock]::Create($code).Invoke()',
    '$ps = [powershell]::Create(); $ps.AddScript($code).Invoke()',
    '$p = New-Object Diagnostics.Process; $p.StartInfo.FileName=$f; $p.Start()',
    '[Diagnostics.Process]::Start($psi)',
    '$psi = $other; [Diagnostics.Process]::Start($psi)',
    '$psi = New-Object System.Diagnostics.ProcessStartInfo($f, "run x"); [Diagnostics.Process]::Start($psi)',
    '$sh = New-Object -ComObject WScript.Shell; $sh.Run("notepad $f")',
  ])('refuses %s, where the launched command is not written in the line', (command) => {
    expect(reason(command, SAFE, 'powershell')).toMatch(LAUNCH_ARGUMENT)
  })

  it('reads the command wmic creates, in bash and in PowerShell', () => {
    expect(reason('wmic process call create "npm run x"', BAD, 'bash')).toMatch(PUSH)
    expect(judge('wmic process call create "$c"', SAFE, 'bash').verdict).toBe('deny')
    expect(judge('wmic process call create $c', SAFE, 'powershell').verdict).toBe('deny')
    expect(judge('wmic process list brief', SAFE, 'bash').verdict).toBe('allow')
  })

  it('reads a launched command line the way cmd would read it too', () => {
    expect(reason("$sh = New-Object -ComObject WScript.Shell; $sh.Run('git p^ush')", SAFE, 'powershell')).toMatch(PUSH)
  })

  it('refuses a package manager launched with arguments from a variable', () => {
    expect(judge('[Diagnostics.Process]::Start("npm", $a)', SAFE, 'powershell').verdict).toBe('deny')
  })

  it.each<[string, Fs]>([
    ['$sw = [Diagnostics.Stopwatch]::StartNew(); $sw.Start()', SAFE],
    ['$x.Run("hello world")', SAFE],
    ['[Diagnostics.Process]::Start("notepad.exe")', SAFE],
    ['[Diagnostics.Process]::Start("npm", "run x")', SAFE],
    ['$timer.Start()', SAFE],
    ['$thread.Start($arg)', SAFE],
    ['$job = Start-Job { 1 }; $job.Start()', SAFE],
    ['[System.IO.File]::Create("a.txt")', SAFE],
    ['[regex]::new("a b").Matches("x")', SAFE],
    ['$sb = [System.Text.StringBuilder]::new(); $sb.Append("npm run x")', BAD],
    ['$sh = New-Object -ComObject WScript.Shell; $sh.Run("notepad.exe", 0, $true)', SAFE],
    ['[Diagnostics.Process]::Start("notepad.exe", "a).txt")', SAFE],
    ["$ExecutionContext.InvokeCommand.ExpandString('npm run x')", BAD],
    ['[powershell]::Create().AddScript(\'Write-Output "npm run x"\').Invoke()', BAD],
    ["[powershell]::Create().AddScript('$a = @{ k = 1 }; $a.k').Invoke()", SAFE],
  ])('allows %s, which launches nothing the guard refuses', (command, fs) => {
    expect(judge(command, fs, 'powershell').verdict).toBe('allow')
  })
})

describe('terminal guard — a definition reading keeps the reason of today', () => {
  it('gives the git reason when the line also defines an alias', () => {
    expect(reason('alias g=git; git push', SAFE, 'bash')).toMatch(PUSH)
    expect(reason('Set-Alias g git; git push', SAFE, 'powershell')).toMatch(PUSH)
  })

  it('gives the git reason when a launcher earlier in the line is refused too', () => {
    expect(reason('[scriptblock]::Create($code).Invoke(); git push', SAFE, 'powershell')).toMatch(PUSH)
    expect(reason("pwsh -c '[scriptblock]::Create($code).Invoke()'; git push", SAFE, 'bash')).toMatch(PUSH)
  })
})

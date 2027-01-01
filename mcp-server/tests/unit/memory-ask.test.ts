import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { decide } from '../../src/lib/edit-scope-hook.js'
import { decideTerminal } from '../../src/lib/terminal-guard-hook.js'
import { committedMemory, type CommittedMemory } from '../../src/lib/memory-ask.js'
import { inCallScope } from '../../src/lib/call-scope.js'
import { worktreeTopOf } from '../../src/lib/repo-anchor.js'
import { commandOnlyReads, type AliasResolver, type ShellDialect } from '../../src/lib/terminal-guard.js'
import { requestCommitHandler } from '../../src/tools/request-commit.js'
import type { DialogOptions, DialogResult } from '../../src/lib/os-dialog.js'
import type { PlanAuthorizationBlock } from '../../src/lib/phase-scope.js'
import { commitAll, git, initSweepRepo } from '../sweep-repo.js'
import { recordMint } from '../plan-token-fixture.js'

const PASS = { exitCode: 0, message: null }
const ASKING_MODES = ['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions', undefined]
const KEY = ['AKIA', 'IOSFODNN7', 'EXAMPLF'].join('')

let base: string
let project: string
let config: string
let memory: string
let transcript: string

function put(path: string, text: string): string {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text, 'utf8')
  return path
}

function listedMemory(root: string, paths: () => string[] | null): CommittedMemory | null {
  const memory = committedMemory(root, paths)
  if (memory !== null && 'unreadable' in memory) throw new Error(memory.unreadable)
  return memory
}

function settings(enabled: boolean, more: Record<string, unknown> = {}): string {
  return JSON.stringify({ rsct_version: '1.0.0', app: { name: 'a', org: 'o' }, memory: { enabled }, ...more })
}

beforeEach(() => {
  base = realpathSync.native(mkdtempSync(join(tmpdir(), 'rsct-ask-')))
  project = join(base, 'proj')
  config = join(base, 'home', '.claude')
  memory = join(config, 'projects', '-proj', 'memory')
  transcript = join(config, 'projects', '-proj', 's.jsonl')
  put(join(project, '.rsct.json'), settings(true))
})

afterEach(() => {
  rmSync(base, { recursive: true, force: true })
})

interface Call {
  mode?: string | undefined
  cwd?: string
  transcript?: string
  session?: string
}

function payload(tool: string, input: Record<string, unknown>, at: Call): string {
  return JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input, cwd: at.cwd ?? project, transcript_path: at.transcript ?? transcript, ...(at.mode !== undefined && { permission_mode: at.mode }) })
}

function edit(tool: string, input: Record<string, unknown>, at: Call = {}): ReturnType<typeof decide> {
  return decide(payload(tool, input, at), { CLAUDE_PROJECT_DIR: at.session ?? project }, project)
}

function write(path: string, content = 'a lesson\n', at: Call = {}): ReturnType<typeof decide> {
  return edit('Write', { file_path: path, content }, at)
}

const NO_ALIASES: AliasResolver = () => ({ found: false })

function shell(command: string, at: Call & { tool?: string } = {}): ReturnType<typeof decideTerminal> {
  return decideTerminal(payload(at.tool ?? 'Bash', { command }, at), { CLAUDE_PROJECT_DIR: at.session ?? project }, project, { resolveAlias: NO_ALIASES })
}

describe('the agent writes project memory with Edit, Write, MultiEdit or NotebookEdit', () => {
  it('asks the developer for each memory file, in every mode that can ask, and names the file', () => {
    for (const rel of ['documentation/decisions.md', 'docs/decisions.md', 'documentation/knowledge/anti-decisions.md', 'documentation/knowledge/deep/er.md', 'packages/api/documentation/decisions.md']) {
      for (const mode of ASKING_MODES) {
        const out = write(join(project, rel), 'a lesson\n', { mode })
        expect(out, `${rel} ${mode}`).toMatchObject({ exitCode: 0, message: null })
        expect(out.ask).toContain(join(project, rel))
      }
    }
    expect(write('documentation/decisions.md').ask).toContain('Project memory')
    expect(write(join(memory, 'MEMORY.md')).ask).toContain('Project memory')
    expect(write(join(config, 'projects', '-another', 'memory', 'deep', 'x.md')).ask).toContain('Project memory')
    const file = put(join(project, 'docs', 'decisions.md'), 'old\n')
    expect(edit('Edit', { file_path: file, old_string: 'old', new_string: 'new' }).ask).toContain(file)
    expect(edit('MultiEdit', { file_path: file, edits: [{ old_string: 'old', new_string: 'new' }] }).ask).toContain(file)
    expect(edit('NotebookEdit', { notebook_path: join(project, 'documentation', 'knowledge', 'n.ipynb'), new_source: 'x' }).ask).toContain('n.ipynb')
    expect(edit('NotebookEdit', { file_path: join(project, 'src', 'a.ts'), notebook_path: join(project, 'documentation', 'knowledge', 'n.ipynb'), new_source: 'x' }).ask).toContain('n.ipynb')
  })

  it.runIf(process.platform === 'win32')('reads a Git Bash path the way Claude Code does', () => {
    const bash = join(project, 'docs', 'decisions.md').replace(/^([A-Za-z]):/, (_, drive: string) => `/${drive.toLowerCase()}`).replace(/\\/g, '/')
    expect(write(bash).ask).toContain('Project memory')
  })

  it('finds the memory folder of a Claude Code that keeps its files somewhere else', () => {
    const moved = join(base, 'elsewhere', 'projects', '-proj')
    const target = join(moved, 'memory', 'MEMORY.md')
    expect(write(target, 'x', { transcript: join(moved, 's.jsonl') }).ask).toContain('Project memory')
    expect(write(target)).toEqual(PASS)
  })

  it('says nothing about a file that is not project memory', () => {
    for (const path of [join(project, 'src', 'a.ts'), join(project, 'documentation', 'other.md'), join(project, 'decisions.md'), join(project, 'docs', 'decisions.md.txt'), join(config, 'projects', '-proj', 'notes.md'), join(config, 'projects', '-proj', 'memory'), join(base, 'elsewhere', 'docs', 'decisions.md')]) {
      expect(write(path), path).toEqual(PASS)
    }
  })

  it('follows a link into the memory, and a file reached by another name of the project', () => {
    put(join(project, 'documentation', 'decisions.md'), 'x\n')
    symlinkSync(join(project, 'documentation'), join(base, 'linked'), 'junction')
    symlinkSync(project, join(base, 'alias'), 'junction')
    expect(write(join(base, 'linked', 'decisions.md')).ask).toContain('Project memory')
    expect(write(join(base, 'alias', 'documentation', 'decisions.md')).ask).toContain('Project memory')
    mkdirSync(join(base, 'shared'))
    symlinkSync(join(base, 'shared'), join(project, 'documentation', 'knowledge'), 'junction')
    expect(write(join(project, 'documentation', 'knowledge', 'a.md')).ask).toContain('Project memory')
  })

  it('reads the setting of the project the file is in: a worktree beside it asks, a project without memory does not', () => {
    put(join(base, 'worktree', '.rsct.json'), settings(true))
    put(join(base, 'plain', '.rsct.json'), settings(false))
    for (const session of [project, join(base, 'plain')]) {
      expect(write(join(base, 'worktree', 'docs', 'decisions.md'), 'x', { session }).ask).toContain('Project memory')
      expect(write(join(base, 'plain', 'docs', 'decisions.md'), 'x', { session })).toEqual(PASS)
    }
    put(join(project, 'packages', 'api', '.rsct.json'), settings(false))
    expect(write(join(project, 'packages', 'api', 'docs', 'decisions.md')).ask).toContain('Project memory')
  })

  it('refuses in dontAsk, where Claude Code asks nothing', () => {
    for (const path of [join(project, 'docs', 'decisions.md'), join(memory, 'a.md')]) {
      const out = write(path, 'x', { mode: 'dontAsk' })
      expect(out.exitCode).toBe(2)
      expect(out.ask).toBeUndefined()
      expect(out.message).toMatch(/^\[rsct\] Edit blocked \(project_memory\): .*dontAsk/)
    }
  })

  it('refuses in auto a file outside the folders the session works in, which Claude Code judges by itself there', () => {
    const beside = join(base, 'worktree', 'docs', 'decisions.md')
    put(join(base, 'worktree', '.rsct.json'), settings(true))
    expect(write(beside, 'x', { mode: 'auto' }).message).toContain('permission mode (auto)')
    expect(write(beside, 'x', { mode: 'default' }).ask).toContain('Project memory')
    expect(write(beside, 'x', { mode: 'auto', cwd: join(base, 'worktree') }).ask).toContain('Project memory')
    expect(write(join(project, 'docs', 'decisions.md'), 'x', { mode: 'auto', cwd: join(base, 'worktree') }).ask).toContain('Project memory')
    expect(write(join(memory, 'a.md'), 'x', { mode: 'auto' }).ask).toContain('Project memory')
  })

  it('reads a sentence that ends in "token:" line by line, and still finds a credential with a hidden character', () => {
    const file = join(project, 'docs', 'decisions.md')
    for (const text of ['We never store the token:\n- it expires in 15 minutes\n', 'Nunca gravamos a password:\r\n- ela expira\r\n', '## Why we rotate the secret:\n\n1. it leaks\n']) {
      expect(write(file, text).ask, text).toContain('Project memory')
      expect(shell(`cat > ${memory}/a.md <<'EOF'\n${text}EOF`).ask, text).toContain('Project memory')
    }
    expect(write(file, `fine\nx ${KEY.slice(0, 8)}\u200b${KEY.slice(8)}\n`).message).toContain('credential')
  })

  it('refuses a credential in the text the write adds, and lets an old one in the file be', () => {
    const file = put(join(project, 'docs', 'decisions.md'), `example ${KEY}\r\nlast\r\n`)
    const refused = [
      write(file, `x ${KEY}Z ${KEY}\n`),
      edit('Edit', { file_path: file, old_string: 'last', new_string: `last ${KEY}` }),
      edit('Edit', { file_path: file, old_string: 'not there', new_string: KEY }),
      edit('MultiEdit', { file_path: file, edits: [{ old_string: 'last', new_string: 'now' }, { old_string: 'now', new_string: KEY }] }),
      edit('MultiEdit', { file_path: file, edits: [{ old_string: 'not there', new_string: KEY }] }),
      edit('NotebookEdit', { notebook_path: join(project, 'documentation', 'knowledge', 'n.ipynb'), new_source: KEY }),
      write(join(memory, 'a.md'), 'see https://me:hunter2@host/x\n'),
    ]
    for (const [k, out] of refused.entries()) {
      expect(out.exitCode, String(k)).toBe(2)
      expect(out.message).toContain('looks like it holds a credential')
      expect(out.message).not.toContain(KEY)
    }
    expect(write(file, `example ${KEY}\nlast\nnew\n`).ask).toContain('Project memory')
    expect(edit('Edit', { file_path: file, old_string: 'last', new_string: 'newer' }).ask).toContain('Project memory')
  })

  it('reads the line an edit completes, not only the piece it adds', () => {
    const file = put(join(project, 'docs', 'decisions.md'), 'password = "HERE"\n')
    expect(edit('Edit', { file_path: file, old_string: 'HERE', new_string: 'q8Zr2LmX9vTa' }).message).toContain('credential')
  })

  it('uses the extra patterns of the project', () => {
    put(join(project, '.rsct.json'), settings(true, { secrets_extra_patterns: ['ACME-[0-9]{6}'] }))
    expect(write(join(project, 'docs', 'decisions.md'), 'ACME-123456\n').message).toContain('credential')
    expect(shell(`echo ACME-123456 >> ${memory}/a.md`).message).toContain('credential')
  })

  it('never turns a refusal into a question', () => {
    mkdirSync(join(project, '.rsct'), { recursive: true })
    writeFileSync(join(project, '.rsct', 'phase-state.json'), JSON.stringify({ phase: 'code', scope_globs: ['src/**'] }))
    const out = write(join(project, 'docs', 'decisions.md'))
    expect(out.exitCode).toBe(2)
    expect(out.message).toContain('out_of_scope')
    expect(out.ask).toBeUndefined()
  })

  it('answers as before while the memory is off', () => {
    const off = [settings(false), JSON.stringify({ rsct_version: '1.0.0', app: { name: 'a', org: 'o' }, memory: { enabled: 'true' } }), JSON.stringify({ rsct_version: '1.0.0', app: { name: 'a', org: 'o' } }), JSON.stringify({ rsct_version: '1.0.0', app: { name: 'a', org: 'o' }, memory: 'yes' }), '{ broken']
    for (const text of off) {
      writeFileSync(join(project, '.rsct.json'), text)
      for (const mode of [...ASKING_MODES, 'dontAsk']) {
        expect(write(join(project, 'docs', 'decisions.md'), KEY, { mode }), text).toEqual(PASS)
        expect(write(join(memory, 'MEMORY.md'), KEY, { mode }), text).toEqual(PASS)
        expect(shell(`echo ${KEY} >> ${memory}/MEMORY.md`, { mode }), text).toEqual(PASS)
      }
    }
  })
})

describe('a terminal command that names the memory folder of Claude Code', () => {
  const writes = (): string[] => [
    `echo x >> ${memory}/MEMORY.md`,
    `cat > "${memory}"/a.md <<'EOF'\nnote\nEOF`,
    `MEM=${memory}; cp a.md "$MEM/a.md"`,
    `DIR=${config}/projects/-proj; python3 fix.py $DIR/memory/a.md`,
    `cd ${config}/projects/-proj && echo x > memory/a.md`,
    `cd ${config}/projects/-proj && echo x > "memory/a.md"`,
    `cd ${memory} && rm a.md`,
    'cd ~/.claude/projects/-other && rm -rf memory',
    'cd ~/.claude/projects/-other; cd memory; echo x >> a.md',
    'cd ~/.claude/projects/-other/ && mv ./memory old',
    'cd ~/.claude && echo x >> projects/-other/memory/MEMORY.md',
    'CLAUDE_DIR="$HOME/.claude"; echo x >> "$CLAUDE_DIR/projects/-other/memory/MEMORY.md"',
    'cd ~/.claude/projects && echo x >> ./-other/memory/MEMORY.md',
    'cd ~/.claude/projects && for d in */; do echo x >> "$d/memory/MEMORY.md"; done',
    'cd ~/.claude && cd projects/-other && touch memory/a.md',
    'BASE=~/.claude/projects; echo x >> "$BASE/-other/memory/MEMORY.md"',
    'export BASE=~/.claude/projects\ncd "$BASE/-other"\ntouch memory/a.md',
    'A=~/.claude; B="$A/projects"; echo x >> ${B}/-other/memory/a.md',
    'echo x >> "$HOME/.claude/projects/${PWD//\\//-}/memory/MEMORY.md"',
    'echo x >> "$HOME/.claude/projects/`basename a`/memory/MEMORY.md"',
    'echo x >> ~/.claude/projects/$(echo $(pwd) | tr / -)/memory/a.md',
    'for d in ~/.claude/projects/-oth*/; do echo x >> "$d"memory/MEMORY.md; done',
    'touch ~/.claude//projects/./-other/memory/a.md',
    'tar -cf a.tar --directory=~/.claude/projects/-other/memory .',
    'cd ~/.claude/projects/-other && tar -cf a.tar --add-file=memory/a.md',
    "cd ~/.claude && find projects -name memory -exec touch {} +",
    'PROJ=$(ls -d ~/.claude/projects/*proj* | head -1); echo x >> "$PROJ/memory/MEMORY.md"',
    'cd "$(ls -d ~/.claude/projects/*proj* | head -1)" && echo x >> memory/MEMORY.md',
    'PROJ=~/.claude/projects/-x; rm -rf "${PROJ:?}/memory"',
    'find ~/.claude/projects \\\n -path "*/memory/*" -name "*.md" -delete',
    'find ~/.claude/projects -name MEMORY.md -exec sed -i s/a/b/ {} +',
    'cp -r backup/memory ~/.claude/projects/-other/',
    "python3 - <<'E'\nimport os\np = os.path.join(os.path.expanduser('~'), '.claude', 'projects', '-x', 'memory', 'a.md')\nopen(p, 'w')\nE",
    'python3 -c "from pathlib import Path; (Path.home() / \'.claude\' / \'projects\' / \'-x\' / \'memory\' / \'a.md\').write_text(1)"',
    "python3 -c \"h = Path.home(); p = h / '.claude' / 'projects' / '-x' / 'memory'; p.mkdir()\"",
    'cd "${HOME}/.claude" && touch projects/-other/memory/a.md',
    "node -e \"const c = path.join(os.homedir(), '.claude'); fs.writeFileSync(path.join(c, 'projects', '-x', 'memory', 'a.md'), 'x')\"",
    "node -e \"const c = os.homedir() + '/.claude'; fs.writeFileSync(c + '/projects/-x/memory/a.md', 'x')\"",
    "python3 -c \"c = os.path.join(os.environ['HOME'], '.claude'); open(c + '/projects/-x/memory/a.md', 'w')\"",
    "python3 -c \"c = Path.home().joinpath('.claude'); (c / 'projects/-x/memory/a.md').write_text('x')\"",
    'D=$CLAUDE_CONFIG_DIR; touch "$D/projects/-other/memory/a.md"',
    'touch "$HOME/.claude"/"projects"/-other/"memory"/a.md',
    'rm -rf ~/.claude/{projects/-other/memory,x}',
    'cp -r memory ~/.claude/projects/-other',
    'cp -r memory ~/.claude/ && mv ~/.claude/memory ~/.claude/projects/-other',
    'cd "/c/Users/John Doe/.claude/projects/C--other" && echo x >> memory/MEMORY.md',
    'ls ~/.claude/projects/-other; python3 -c "import memory"',
    'for p in ~/.claude/projects/*; do rm -rf "${p}/memory"; done',
    "find ~/.claude/projects -path '*/memory/*' -delete",
    'rm ~/.claude/projects/$(pwd | tr / -)/memory/a.md',
    'rm ~/.claude/projects/*/memory/a.md',
    'tee "$HOME"/.claude/projects/-proj/memory/a.md < b',
    'cp a.md ${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects/-other/memory/',
    'cp a.md ${CLAUDE_CONFIG_DIR}/projects/-other/memory/',
    'cp a.md $CLAUDE_CONFIG_DIR/projects/-other/memory/',
    `echo "$(rm ${memory}/a.md)"`,
    `cat ${memory}/a.md | tee b`,
    `cat ${memory}/a.md 2> ${memory}/b.md`,
    `for f in ${memory}/*.md; do sed -i s/a/b/ "$f"; done`,
  ]

  it('asks for each form, and names no refusal', () => {
    for (const command of writes()) {
      const out = shell(command)
      expect(out, command).toMatchObject({ exitCode: 0, message: null })
      expect(out.ask, command).toContain('Project memory')
    }
    expect(shell('Set-Content "$env:USERPROFILE\\.claude\\projects\\-proj\\memory\\a.md" x', { tool: 'PowerShell' }).ask).toContain('Project memory')
    const moved = join(base, 'elsewhere', 'projects', '-proj')
    expect(shell(`rm ${moved}/memory/a.md`, { transcript: join(moved, 's.jsonl') }).ask).toContain('Project memory')
    expect(shell('rm ~/elsewhere/projects/-proj/memory/a.md', { transcript: join(moved, 's.jsonl') }).ask).toContain('Project memory')
    expect(shell(`rm ${join(base, 'elsewhere', 'projects', '-other')}/memory/a.md`, { transcript: join(moved, 's.jsonl') }).ask).toContain('Project memory')
    expect(shell('touch memory/a.md', { cwd: moved, transcript: join(moved, 's.jsonl') }).ask).toContain('Project memory')
    expect(shell(`rm ${join(base, 'elsewhere', 'projects', '-other')}/memory/a.md`)).toEqual(PASS)
    expect(shell('rm a.md', { cwd: join(memory, 'deep') }).ask).toContain('Project memory')
    expect(shell('rm -rf memory', { cwd: join(config, 'projects', '-proj') }).ask).toContain('Project memory')
    for (const command of ['cd "$HOME\\.claude\\projects"; Set-Content .\\C--other\\memory\\a.md x', '$b = "$HOME\\.claude\\projects"; Set-Content "$b\\C--other\\memory\\a.md" x', '$b= "$HOME\\.claude\\projects"; Set-Content "$b\\C--other\\memory\\a.md" x', '$b="$HOME\\.claude\\projects"; Set-Content "$b\\C--other\\memory\\a.md" x', 'Set-Content "$HOME\\.claude\\projects\\$((Get-Location).Path -replace "x","-")\\memory\\a.md" x', 'foreach ($p in gci "$HOME\\.claude\\projects") { Set-Content "$p\\memory\\a.md" x }']) {
      expect(shell(command, { tool: 'PowerShell' }).ask, command).toContain('Project memory')
    }
    expect(shell('touch ./-other/memory/a.md', { cwd: join(config, 'projects') }).ask).toContain('Project memory')
    const second = join(base, '.claude-work', 'projects', '-proj')
    const work = { transcript: join(second, 's.jsonl') }
    for (const command of ['echo x >> "$HOME/.claude-work/projects/$(pwd | tr / -)/memory/MEMORY.md"', 'cd ~/.claude-work && touch projects/-other/memory/a.md', `cd ${join(base, '.claude-work')} && touch projects/-other/memory/a.md`]) {
      expect(shell(command, work).ask, command).toContain('Project memory')
      expect(shell(command), command).toEqual(PASS)
    }
    expect(shell('touch projects/-other/memory/a.md', { ...work, cwd: join(base, '.claude-work') }).ask).toContain('Project memory')
    const deep = { transcript: join(base, '.config', 'claude', 'projects', '-proj', 's.jsonl') }
    for (const command of ['cd ~/.config/claude && touch projects/-other/memory/a.md', 'cd "$XDG_CONFIG_HOME/claude" && touch projects/-other/memory/a.md']) {
      expect(shell(command, deep).ask, command).toContain('Project memory')
    }
    expect(shell('cp -r /srv/projects/app/.claude /srv/projects/memory/', { transcript: '/home/app/.claude/projects/-srv-app/s.jsonl' })).toEqual(PASS)
    expect(shell('ls src/claude; python3 projects/memory/x.py', deep)).toEqual(PASS)
    expect(shell('cd /cfg && touch projects/-other/memory/a.md', { transcript: '/cfg/projects/-proj/s.jsonl' }).ask).toContain('Project memory')
    for (const command of ['$d = Join-Path -Path $env:USERPROFILE -ChildPath ".claude"; Set-Content "$d\\projects\\C--o\\memory\\a.md" x', '$d = $env:USERPROFILE + "\\.claude"; Set-Content "$d\\projects\\C--o\\memory\\a.md" x']) {
      expect(shell(command, { tool: 'PowerShell' }).ask, command).toContain('Project memory')
    }
    const twice = join(base, 'projects', 'cfg', 'projects', '-proj', 's.jsonl')
    expect(shell(`cd ${join(base, 'projects', 'cfg')} && touch projects/-other/memory/a.md`, { transcript: twice }).ask).toContain('Project memory')
    expect(shell(`python3 ${join(base, 'projects', 'x', 'memory', 'a.py')}`, { transcript: twice })).toEqual(PASS)
    expect(shell('$d = Join-Path $HOME ".claude"; Set-Content "$d\\projects\\C--o\\memory\\a.md" x', { tool: 'PowerShell' }).ask).toContain('Project memory')
    expect(shell('Copy-Item -Recurse C:\\Users\\a\\projects\\memory\\.claude C:\\Users\\a\\projects\\other\\', { tool: 'PowerShell' })).toEqual(PASS)
    const john = 'C:\\Users\\John Doe\\.claude\\projects\\C--code-app\\s.jsonl'
    expect(shell('$c = "C:\\Users\\John Doe\\.claude"; Set-Content "$c\\projects\\C--other\\memory\\a.md" x', { tool: 'PowerShell', transcript: john }).ask).toContain('Project memory')
    expect(shell('cd /d/cfg && touch projects/C--other/memory/a.md', { transcript: 'D:\\cfg\\projects\\C--app\\s.jsonl' }).ask).toContain('Project memory')
    expect(shell('touch /data/cfg/projects/-other/memory/a.md', { transcript: '/data/cfg//projects/-proj/s.jsonl' }).ask).toContain('Project memory')
    expect(shell('touch /d/cfg/projects/C--other/memory/a.md', { transcript: 'D:\\cfg\\projects\\C--app\\s.jsonl' }).ask).toContain('Project memory')
    expect(shell('touch projects/-other/memory/a.md', { cwd: config }).ask).toContain('Project memory')
    expect(shell('touch src/memory/a.ts', { cwd: join(base, 'projects', 'app', '.claude', 'worktrees', 'x') })).toEqual(PASS)
    expect(shell(`python3 x.py ${transcript}`, { cwd: join(base, 'memory') })).toEqual(PASS)
    expect(shell('$d = "$env:USERPROFILE\\.claude"; Remove-Item "$d\\projects\\-other\\memory\\a.md"', { tool: 'PowerShell' }).ask).toContain('Project memory')
    expect(shell('Set-Location "$env:USERPROFILE\\.claude\\projects\\-other"; Remove-Item -Recurse memory', { tool: 'PowerShell' }).ask).toContain('Project memory')
    expect(shell('echo x > a.md', { cwd: memory }).ask).toContain('Project memory')
    expect(shell('echo x > memory/a.md', { cwd: join(config, 'projects', '-proj') }).ask).toContain('Project memory')
  })

  it('does not ask when every program only reads', () => {
    for (const command of [
      `cat ${memory}/MEMORY.md`,
      `cat ${memory}/MEMORY.md 2>/dev/null | head -5`,
      `MEM=${memory}; ls "$MEM" 2>&1 && grep -c x "$MEM/a.md"`,
      `cd ${memory} && ls`,
      `for f in ${memory}/*.md; do if test -s "$f"; then head -1 "$f"; fi; done`,
      `wc -l < ${memory}/a.md`,
      `echo "$(cat ${memory}/a.md)"`,
      `cat ${memory}/MEMORY.md 2>/dev/null || true`,
      `cd ${memory} && pwd && ls; exit 0`,
      `ls ${memory} || :`,
    ]) {
      expect(shell(command), command).toEqual(PASS)
    }
    expect(shell(`Get-Content "${memory}\\a.md"`, { tool: 'PowerShell' })).toEqual(PASS)
  })

  it('does not ask for a command that names something else', () => {
    for (const command of [
      `python3 read.py ${transcript}`,
      'python3 memory/x.py',
      'rm projects/x/memory/a',
      'echo x > docs/decisions.md',
      'python3 x.py ~/.claude/settings.json projects/a/memory/b',
      'git add .claude/settings.json src/projects/memory/a.ts',
      'git add .claude src/projects/memory/a.ts',
      'cp -r /home/a/projects/memory/.claude /home/a/projects/other/',
      'tar --exclude=.claude -czf /tmp/b.tgz projects memory',
      "cat >> .gitignore <<'E'\n.claude/\nprojects/\nmemory/\nE",
      'python3 x.py ~/.claude/projects-old/memory',
      'ls ~/.claude && python3 projects-old/memory/x.py',
      'ls ~/.claude-old; python3 projects/memory/x.py',
      'cp -r /home/a/projects/smart-home/.claude /home/a/projects/memory/',
      'cp /home/a/projects/app/.claude/worktrees/x/src/memory/a.ts /home/a/projects/app/src/memory/',
      'rm ~/.claude.json projects/memory',
      'python3 memory/x.py ~/.claude',
      'python3 projects/memory/x.py ~/.claude',
      'ls ~/.claude && python3 my-projects/memory/x.py',
      'rm ~/code/projects/app/memory/a.md',
      'rm ~/.claude/projects/-other/memory-notes.md',
      'rm ~/.claude/projects/-other/memory.json',
      'python3 x.py ~/.claude/projects/-code-ai-memory/s.jsonl',
      'docker run --memory 2g -v ~/.claude/projects:/p x',
      'touch ~/.claude/my-projects/memory',
      'find . -name memory -exec touch {} +',
    ]) {
      expect(shell(command), command).toEqual(PASS)
    }
  })

  it('refuses where the developer may not be the one who answers', () => {
    for (const mode of ['auto', 'dontAsk']) {
      for (const command of writes()) {
        const out = shell(command, { mode })
        expect(out.exitCode, command).toBe(2)
        expect(out.ask).toBeUndefined()
        expect(out.message).toContain(`(${mode})`)
      }
      expect(shell(`cat ${memory}/MEMORY.md`, { mode })).toEqual(PASS)
    }
    expect(shell(writes()[0]!, { mode: 'auto' }).message).toContain('Write or Edit tool')
    expect(shell(writes()[0]!, { mode: 'dontAsk' }).message).not.toContain('Write or Edit tool')
  })

  it('refuses a credential, and never turns a refusal into a question', () => {
    expect(shell(`echo ${KEY} >> ${memory}/a.md`).message).toContain('credential')
    const out = shell(`echo x >> ${memory}/a.md && git commit -m x`)
    expect(out.exitCode).toBe(2)
    expect(out.ask).toBeUndefined()
    expect(out.message).toContain('rsct_request_commit')
  })
})

describe('commandOnlyReads', () => {
  it('is false for anything it cannot tell', () => {
    const cases: Array<[string, ShellDialect, boolean]> = [
      ['cat a', 'bash', true],
      ['A=1 cat a', 'bash', true],
      ['A=1', 'bash', true],
      ['cat a > b', 'bash', false],
      ['cat a >> b', 'bash', false],
      ['> b', 'bash', false],
      ['cat <(rm a)', 'bash', false],
      ['cat `rm a`', 'bash', false],
      ['$P a', 'bash', false],
      ['sudo cat a', 'bash', false],
      ['find . -delete', 'bash', false],
      ['/bin/cat a', 'bash', true],
      ['cat a && rm a', 'bash', false],
      ['cat a\nrm a', 'bash', false],
      ['gc a | sc b', 'powershell', false],
      ['gc a | sls x', 'powershell', true],
      ["$x = [IO.File]::WriteAllText('a','b')", 'powershell', false],
      ['gc a 2>$null', 'powershell', true],
    ]
    for (const [command, dialect, reads] of cases) expect(commandOnlyReads(command, dialect), command).toBe(reads)
    const nested = (times: number): string => `${'echo $('.repeat(times)}ls${')'.repeat(times)}`
    expect(commandOnlyReads(nested(3), 'bash')).toBe(true)
    expect(commandOnlyReads(nested(12), 'bash')).toBe(false)
  })
})

describe('a commit that carries project memory', () => {
  const FILE = 'documentation/knowledge/lessons.md'

  function repo(text: string, files: string[] = [FILE]): void {
    initSweepRepo(project)
    writeFileSync(join(project, '.rsct.json'), text)
    commitAll(project)
    git(project, 'checkout', '-q', '-b', 'feat/x')
    for (const file of files) put(join(project, file), 'a lesson\n')
    git(project, 'add', '-A')
  }

  function token(): PlanAuthorizationBlock {
    const at = (minutes: number): string => new Date(Date.now() + minutes * 60_000).toISOString()
    return { plan_slug: 'p', branch: 'feat/x', covers: ['commit'], authorized_at: at(-1), expires_at: at(60), max_actions: 5, actions_used: 0, approval_ref: { action_scope: 'plan_authorize:p', timestamp: at(-1) } }
  }

  function batch(): void {
    put(join(project, 'plan_p.md'), '# Plan\n\n| Status | in progress |\n\n## Phases & parallelization\n\n| Phase | Goal | File group (scope_globs) | Group | Depends on |\n|---|---|---|---|---|\n| 1 | m | src/** | A | — |\n')
    const t = token()
    put(join(project, '.rsct', 'phase-state.json'), JSON.stringify({ plan_authorization: t }))
    recordMint(project, t)
  }

  async function approved(): Promise<{ status: string; message: string }> {
    const prompts: DialogOptions[] = []
    const promptFn = async (options: DialogOptions): Promise<DialogResult> => {
      prompts.push(options)
      return { response: 'yes', channel: 'windows' }
    }
    const dev_approval = { timestamp: new Date(Date.now() - 5000).toISOString(), action_scope: 'commit: docs lessons', reason: 'the developer approves the lessons commit' }
    const out = await requestCommitHandler({ project_root: project, message: 'docs: lessons', dev_approval }, { promptFn })
    expect(prompts).toHaveLength(1)
    return { status: out.status, message: prompts[0]!.message }
  }

  it('lists the memory files in the dialog, five at most, and commits on a Yes', async () => {
    repo(settings(true), [FILE, 'docs/decisions.md', 'src.txt', ...[1, 2, 3, 4].map((n) => `documentation/knowledge/${n}.md`)])
    const { status, message } = await approved()
    expect(status).toBe('committed')
    expect(message).toContain('Project memory in this commit, read as true by later sessions: 6 file(s)\n• docs/decisions.md\n')
    expect(message).toContain('… and 1 more')
    expect(message).not.toContain('src.txt')
  })

  it('refuses the batch token without spending an action, and keeps it for the other commits', async () => {
    repo(settings(true))
    batch()
    const refused = await requestCommitHandler({ project_root: project, message: 'docs: lessons' }, {})
    expect(refused.reject_kind).toBe('memory_changed')
    expect(refused.reason).toContain(FILE)
    expect(refused.reason).not.toContain('not on in this copy')
    git(project, 'rm', '-q', '--cached', FILE)
    put(join(project, 'NOTES.md'), 'x\n')
    git(project, 'add', 'NOTES.md')
    const out = await requestCommitHandler({ project_root: project, message: 'docs: notes' }, {})
    expect(out.status).toBe('committed')
    expect(out.plan_token?.actions_used).toBe(1)
  })

  it('counts a memory file the commit removes', async () => {
    initSweepRepo(project)
    put(join(project, FILE), 'a lesson\n')
    commitAll(project)
    git(project, 'checkout', '-q', '-b', 'feat/x')
    git(project, 'rm', '-q', FILE)
    writeFileSync(join(project, '.rsct.json'), settings(true))
    batch()
    expect((await requestCommitHandler({ project_root: project, message: 'docs: lessons' }, {})).reject_kind).toBe('memory_changed')
  })

  it('counts as on while the last commit says on, and tells why', async () => {
    repo(settings(true))
    writeFileSync(join(project, '.rsct.json'), settings(false))
    batch()
    const refused = await requestCommitHandler({ project_root: project, message: 'docs: lessons' }, {})
    expect(refused.reject_kind).toBe('memory_changed')
    expect(refused.reason).toContain('not on in this copy')
    expect((await approved()).message).toContain('and still on in the last commit)')
  })

  it('reads every setting between the project or the file and the top of the repository', async () => {
    initSweepRepo(project)
    writeFileSync(join(project, '.rsct.json'), settings(false))
    const inner = join(project, 'packages', 'api')
    put(join(inner, '.rsct.json'), settings(false))
    commitAll(project)
    const files = ['docs/decisions.md', 'packages/api/docs/decisions.md', 'src/a.ts']
    const carried = (root: string): string[] | undefined => listedMemory(root, () => files)?.files
    expect(carried(project)).toEqual([])
    expect(carried(inner)).toEqual([])
    writeFileSync(join(inner, '.rsct.json'), settings(true))
    expect(carried(project)).toEqual(['packages/api/docs/decisions.md'])
    expect(carried(inner)).toEqual(files.slice(0, 2))
    expect(listedMemory(project, () => files)?.offByHand).toBe(false)
    writeFileSync(join(inner, '.rsct.json'), settings(false))
    writeFileSync(join(project, '.rsct.json'), settings(true))
    expect(carried(project)).toEqual(files.slice(0, 2))
    expect(carried(inner)).toEqual(files.slice(0, 2))
  })

  it('reads the key like the hooks, from a file RSCT rejects for another reason or that starts with a byte order mark', () => {
    for (const text of [JSON.stringify({ rsct_version: 7, memory: { enabled: true } }), `\ufeff${settings(true)}`]) {
      writeFileSync(join(project, '.rsct.json'), text)
      expect(committedMemory(project, () => [FILE])).toEqual({ files: [FILE], offByHand: false })
      expect(write(join(project, FILE)).ask).toContain('Project memory')
    }
  })

  it('counts a submodule or a link in the place of the documents', () => {
    const places = ['documentation/knowledge', 'packages/api/docs', 'Documentation', 'src/docs.ts', 'docs/a.md']
    expect(listedMemory(project, () => places)?.files).toEqual(places.slice(0, 3))
  })

  it('refuses when git cannot list the files, only while the memory is on', () => {
    expect(committedMemory(project, () => null)).toBeNull()
    writeFileSync(join(project, '.rsct.json'), settings(false))
    expect(committedMemory(project, () => null)).toEqual({ files: [], offByHand: false })
  })

  it('refuses when git cannot read the switch in the last commit, instead of taking the memory as off', () => {
    repo(settings(true))
    const blob = git(project, 'rev-parse', 'HEAD:.rsct.json').trim()
    const object = join(project, '.git', 'objects', blob.slice(0, 2), blob.slice(2))
    chmodSync(object, 0o644)
    rmSync(object)
    writeFileSync(join(project, '.rsct.json'), settings(false))
    const memory = committedMemory(project, () => [FILE])
    expect(memory !== null && 'unreadable' in memory, 'mutation: a failed read of the last commit taken as the memory off').toBe(true)
    if (memory === null || !('unreadable' in memory)) return
    expect(memory.unreadable).toContain('the project memory switch could not be read, because git could not read the last commit — git said: "')
  })

  it('refuses when the .git of the project goes away inside one call, instead of taking the memory as off', () => {
    repo(settings(true))
    writeFileSync(join(project, '.rsct.json'), settings(false))
    inCallScope(() => {
      expect(worktreeTopOf(project).state).toBe('repo')
      renameSync(join(project, '.git'), join(project, '.git-away'))
      const memory = committedMemory(project, () => [FILE])
      expect(memory !== null && 'unreadable' in memory, 'mutation: a repository that went away read as a folder outside git').toBe(true)
    })
  })

  it('counts as on in a package of a monorepo when its own last committed setting says on', async () => {
    repo(settings(false), ['packages/api/.rsct.json', 'x.txt'])
    const inner = join(project, 'packages', 'api')
    writeFileSync(join(inner, '.rsct.json'), settings(true))
    commitAll(project)
    writeFileSync(join(inner, '.rsct.json'), settings(false))
    put(join(inner, 'docs', 'decisions.md'), 'x\n')
    git(project, 'add', 'packages/api/docs')
    put(join(inner, '.rsct', 'phase-state.json'), JSON.stringify({}))
    const prompts: DialogOptions[] = []
    const dev_approval = { timestamp: new Date(Date.now() - 5000).toISOString(), action_scope: 'commit: docs lessons', reason: 'the developer approves the lessons commit' }
    await requestCommitHandler({ project_root: inner, message: 'docs: x', dev_approval }, { promptFn: async (o) => (prompts.push(o), { response: 'no', channel: 'windows' }) })
    expect(prompts[0]!.message).toContain('• packages/api/docs/decisions.md')
  })

  it('counts as on in a package when only the last commit of the top folder says on', () => {
    repo(settings(true), ['packages/api/docs/decisions.md'])
    writeFileSync(join(project, '.rsct.json'), settings(false))
    const inner = join(project, 'packages', 'api')
    expect(committedMemory(inner, () => ['packages/api/docs/decisions.md'])).toEqual({ files: ['packages/api/docs/decisions.md'], offByHand: true })
  })

  it('says nothing, and the token covers it, while the memory is off', async () => {
    repo(settings(false))
    batch()
    expect((await requestCommitHandler({ project_root: project, message: 'docs: lessons' }, {})).status).toBe('committed')
    put(join(project, FILE), 'another\n')
    git(project, 'add', FILE)
    expect((await approved()).message).not.toContain('Project memory')
  })
})

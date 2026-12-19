import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'

const DIST = resolve(__dirname, '..', '..', 'dist', 'scripts')

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rsct-memory-hook-'))
  mkdirSync(join(dir, 'docs'))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

function run(script: string, enabled: boolean, call: Record<string, unknown>): { status: number | null; stdout: string; stderr: string } {
  writeFileSync(join(dir, '.rsct.json'), JSON.stringify({ rsct_version: '1.0.0', app: { name: 'a', org: 'o' }, memory: { enabled } }))
  const r = spawnSync('node', [join(DIST, script)], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 20_000,
    env: { ...process.env, HOME: dir, USERPROFILE: dir, CLAUDE_PROJECT_DIR: dir },
    input: JSON.stringify({ hook_event_name: 'PreToolUse', cwd: dir, permission_mode: 'default', transcript_path: join(dir, '.claude', 'projects', 'p', 's.jsonl'), ...call }),
  })
  return { status: r.status, stdout: r.stdout, stderr: r.stderr }
}

describe('the hook scripts a project runs', () => {
  const CALLS: Array<[string, () => Record<string, unknown>, () => Record<string, unknown>]> = [
    [
      'edit-scope-guard.js',
      () => ({ tool_name: 'Write', tool_input: { file_path: join(dir, 'docs', 'decisions.md'), content: 'x' } }),
      () => ({ tool_name: 'Write', tool_input: { file_path: join(dir, '.git', 'config'), content: 'x' } }),
    ],
    [
      'terminal-guard.js',
      () => ({ tool_name: 'Bash', tool_input: { command: 'echo x > ~/.claude/projects/p/memory/a.md' } }),
      () => ({ tool_name: 'Bash', tool_input: { command: 'git push' } }),
    ],
  ]

  it.each(CALLS)('%s answers with a question Claude Code can read, and with silence while the memory is off', (script, writes, refused) => {
    const asked = run(script, true, writes())
    expect(asked.status, asked.stderr).toBe(0)
    expect(asked.stderr).toBe('')
    const answer = JSON.parse(asked.stdout) as { hookSpecificOutput: Record<string, string> }
    expect(answer.hookSpecificOutput).toMatchObject({ hookEventName: 'PreToolUse', permissionDecision: 'ask' })
    expect(answer.hookSpecificOutput.permissionDecisionReason).toContain('Project memory')
    expect(run(script, false, writes())).toEqual({ status: 0, stdout: '', stderr: '' })
    const denied = run(script, true, refused())
    expect(denied.status).toBe(2)
    expect(denied.stdout).toBe('')
  }, 60_000)
})

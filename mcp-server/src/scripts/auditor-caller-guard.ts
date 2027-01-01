import { readFileSync } from 'node:fs'
import { inCallScope } from '../lib/call-scope.js'

function readStdin(): string {
  try {
    return readFileSync(0, 'utf8')
  } catch {
    return ''
  }
}

function parse(raw: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(raw)
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
  } catch {
    return null
  }
}

const input = parse(readStdin())
const tool = input?.tool_name
if (tool !== 'mcp__rsct__rsct_auditor_package' && tool !== 'mcp__rsct__rsct_auditor_verdict') process.exit(input === null ? 2 : 0)

await inCallScope(async () => {
  try {
    const hooks = await import('../lib/auditor-hooks.js')
    const decision = hooks.decideCallerHook(input!, hooks.hookProjectRoot(input!, process.env, process.cwd()))
    if (decision.stdout) process.stdout.write(decision.stdout)
    if (decision.stderr) process.stderr.write(`${decision.stderr}\n`)
    process.exitCode = decision.exitCode
  } catch (err) {
    process.stderr.write(`RSCT auditor: the check failed (${err instanceof Error ? err.message : String(err)}).\n`)
    process.exit(2)
  }
})

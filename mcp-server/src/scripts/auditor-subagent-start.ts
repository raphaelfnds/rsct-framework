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
const agentType = input?.agent_type
if (input === null || typeof agentType !== 'string' || agentType.trim().toLowerCase() !== 'rsct-auditor') process.exit(0)

await inCallScope(async () => {
  try {
    const hooks = await import('../lib/auditor-hooks.js')
    hooks.decideSubagentStart(input, hooks.hookProjectRoot(input, process.env, process.cwd()))
  } catch {
    process.exit(0)
  }
})
process.exit(0)

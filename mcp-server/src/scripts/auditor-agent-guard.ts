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
const toolInput = input?.tool_input
const subagentType = toolInput !== null && typeof toolInput === 'object' ? (toolInput as Record<string, unknown>).subagent_type : undefined
const auditorCall = (tool === 'Agent' || tool === 'Task') && typeof subagentType === 'string' && subagentType.toLowerCase() === 'rsct-auditor'

if (input !== null && !auditorCall && tool !== 'SendMessage') process.exit(0)

await inCallScope(async () => {
  let hooks: typeof import('../lib/auditor-hooks.js') | null = null
  try {
    hooks = await import('../lib/auditor-hooks.js')
    if (input === null) {
      const decision = hooks.sendMessageOnError(hooks.hookProjectRoot({}, process.env, process.cwd()))
      if (decision.stderr) process.stderr.write(`${decision.stderr}\n`)
      process.exit(decision.exitCode)
    }
    const decision = hooks.decideAgentHook(input, hooks.hookProjectRoot(input, process.env, process.cwd()))
    if (decision.stderr) process.stderr.write(`${decision.stderr}\n`)
    process.exit(decision.exitCode)
  } catch (err) {
    if (!auditorCall && hooks !== null) {
      const decision = hooks.sendMessageOnError(hooks.hookProjectRoot(input ?? {}, process.env, process.cwd()))
      if (decision.stderr) process.stderr.write(`${decision.stderr}\n`)
      process.exit(decision.exitCode)
    }
    process.stderr.write(`RSCT auditor: the check failed (${err instanceof Error ? err.message : String(err)}).\n`)
    process.exit(2)
  }
})

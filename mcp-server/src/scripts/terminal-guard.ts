import { readFileSync, writeSync } from 'node:fs'
import { decideTerminal } from '../lib/terminal-guard-hook.js'
import { askOutput } from '../lib/memory-command.js'

function readStdin(): string {
  try {
    return readFileSync(0, 'utf8')
  } catch {
    return ''
  }
}

const decision = decideTerminal(readStdin(), process.env, process.cwd())
if (decision.ask !== undefined) writeSync(1, `${askOutput(decision.ask)}\n`)
if (decision.message) process.stderr.write(`${decision.message}\n`)
process.exit(decision.exitCode)

import { readFileSync } from 'node:fs'
import { decideGovernance } from '../lib/governance-guard-hook.js'

function readStdin(): string {
  try {
    return readFileSync(0, 'utf8')
  } catch {
    return ''
  }
}

void decideGovernance(readStdin(), process.env, process.cwd()).then((decision) => {
  if (decision.message) process.stderr.write(`${decision.message}\n`)
  process.exit(decision.exitCode)
})

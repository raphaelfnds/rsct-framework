import { z } from 'zod/v3'
import type { Tool } from '@modelcontextprotocol/sdk/types.js'

import { runAuditor, type AuditorRunDeps, type RunOutcome } from '../lib/auditor-run.js'
import { resolveProjectRoot } from '../lib/project-root.js'

export const auditorRunInputSchema = z.object({ project_root: z.string().optional() }).strict()

export const auditorRunTool: Tool = {
  name: 'rsct_auditor_run',
  description:
    'Run the project\'s auditor, a second model that checks the work against the project\'s rules, for the current phase: role pm at the end of V (standard and complex tasks), qa at the end of T, reviewer at the end of REVIEW. Works only when the project turns the auditor on ("auditor": {"enabled": true} in .rsct.json); otherwise it answers "off" and reads nothing. RSCT picks the role from the phase, builds the package itself from the rules read at HEAD (required body, governance, contracts, plan) and the change, with secrets masked and private files withheld, sends it to the auditor the developer approved on this machine, checks the verdict and records it: you never see or edit the package. A block counts only when it quotes a rule word for word; a valid verdict is final for the same change. When the auditor cannot do the role (none configured, not approved, too large, offline, daily limit and so on), RSCT records the fall, the developer sees it, and the answer tells you to do the role yourself with rsct_auditor_self_review. A call can take minutes.',
  inputSchema: {
    type: 'object',
    properties: { project_root: { type: 'string' } },
    additionalProperties: false,
  },
}

export async function auditorRunHandler(rawInput: unknown, deps: AuditorRunDeps = {}): Promise<RunOutcome> {
  const input = auditorRunInputSchema.parse(rawInput ?? {})
  const { root, config } = resolveProjectRoot(input.project_root)
  return runAuditor(root, config, deps)
}

import { z } from 'zod/v3'
import type { Tool } from '@modelcontextprotocol/sdk/types.js'

import type { AuditorRunDeps } from '../lib/auditor-run.js'
import { takeVerdict, type SubagentToolOutcome } from '../lib/auditor-subagent-tools.js'
import { resolveProjectRoot } from '../lib/project-root.js'
import { CALLER_DESCRIPTION } from './auditor-package.js'

export const auditorVerdictInputSchema = z
  .object({
    project_root: z.string().optional(),
    code: z.string().regex(/^[0-9a-f]{32}$/).describe('The one-time code the subagent received as its prompt.'),
    verdict: z.record(z.unknown()).describe('The verdict, one JSON object of the schema the first page of the package gives.'),
    caller: z.unknown().optional().describe(CALLER_DESCRIPTION),
  })
  .strict()

export const auditorVerdictTool: Tool = {
  name: 'rsct_auditor_verdict',
  description:
    'Only for the rsct-auditor subagent: deliver the verdict for the code in its prompt, after reading every page with rsct_auditor_package. Refused for the main agent and for any other subagent. RSCT checks the verdict as it checks the auditor\'s: a block counts only when it quotes a rule word for word. An invalid verdict gets one more try; a second one ends the audit.',
  inputSchema: {
    type: 'object',
    properties: {
      project_root: { type: 'string' },
      code: { type: 'string', pattern: '^[0-9a-f]{32}$', description: 'The one-time code the subagent received as its prompt.' },
      verdict: { type: 'object', description: 'The verdict, one JSON object of the schema the first page of the package gives.' },
      caller: { description: CALLER_DESCRIPTION },
    },
    required: ['code', 'verdict'],
    additionalProperties: false,
  },
}

export async function auditorVerdictHandler(rawInput: unknown, deps: AuditorRunDeps = {}): Promise<SubagentToolOutcome> {
  const input = auditorVerdictInputSchema.parse(rawInput ?? {})
  const { root } = resolveProjectRoot(input.project_root)
  return takeVerdict(root, { code: input.code, verdict: input.verdict, caller: input.caller }, deps)
}

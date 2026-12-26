import { z } from 'zod/v3'
import type { Tool } from '@modelcontextprotocol/sdk/types.js'

import type { AuditorRunDeps } from '../lib/auditor-run.js'
import { servePage, type SubagentToolOutcome } from '../lib/auditor-subagent-tools.js'
import { resolveProjectRoot } from '../lib/project-root.js'

export const CALLER_DESCRIPTION = 'Never fill this field: the RSCT hook fills it inside the rsct-auditor subagent, and a call that brings it is refused.'

export const auditorPackageInputSchema = z
  .object({
    project_root: z.string().optional(),
    code: z.string().regex(/^[0-9a-f]{32}$/).describe('The one-time code the subagent received as its prompt.'),
    page: z.number().int().min(1).describe('The page to read, from 1.'),
    caller: z.unknown().optional().describe(CALLER_DESCRIPTION),
  })
  .strict()

export const auditorPackageTool: Tool = {
  name: 'rsct_auditor_package',
  description:
    'Only for the rsct-auditor subagent: read one page of the package RSCT built for the code in its prompt. Refused for the main agent and for any other subagent; the RSCT hook checks who calls. Page 1 holds the instructions of the audit; read every page before calling rsct_auditor_verdict.',
  inputSchema: {
    type: 'object',
    properties: {
      project_root: { type: 'string' },
      code: { type: 'string', pattern: '^[0-9a-f]{32}$', description: 'The one-time code the subagent received as its prompt.' },
      page: { type: 'integer', minimum: 1, description: 'The page to read, from 1.' },
      caller: { description: CALLER_DESCRIPTION },
    },
    required: ['code', 'page'],
    additionalProperties: false,
  },
  _meta: { 'anthropic/maxResultSizeChars': 500_000 },
}

export async function auditorPackageHandler(rawInput: unknown, deps: AuditorRunDeps = {}): Promise<SubagentToolOutcome> {
  const input = auditorPackageInputSchema.parse(rawInput ?? {})
  const { root } = resolveProjectRoot(input.project_root)
  return servePage(root, { code: input.code, page: input.page, caller: input.caller }, deps)
}

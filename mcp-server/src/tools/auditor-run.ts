import { z } from 'zod/v3'
import type { Tool } from '@modelcontextprotocol/sdk/types.js'

import { resolveAcceptanceTarget } from '../lib/auditor-acceptance.js'
import { runAuditor, SUBAGENT_FAILED_MAX, type AuditorRunDeps, type RunOutcome } from '../lib/auditor-run.js'
import { resolveProjectRoot } from '../lib/project-root.js'

export const ACCEPTANCE_SOURCE_MAX = 256

export const acceptanceRoleShape = {
  role: z.literal('acceptance').optional().describe('Only "acceptance": audit what a merge, rebase or push integrates, before it runs.'),
  source: z.string().trim().min(1).max(ACCEPTANCE_SOURCE_MAX).optional().describe('With role "acceptance": the branch or commit the merge, rebase or push integrates.'),
}

export function acceptanceRoleProblem(input: { role?: 'acceptance' | undefined; source?: string | undefined }): string | null {
  if (input.role === 'acceptance' && input.source === undefined) return 'role "acceptance" needs source: the branch or commit the merge, rebase or push integrates'
  if (input.role === undefined && input.source !== undefined) return 'source is only for role "acceptance"'
  return null
}

export const acceptanceRoleJson = {
  role: { type: 'string', enum: ['acceptance'], description: 'Only "acceptance": audit what a merge, rebase or push integrates, before it runs. Leave it out for the role of the current phase.' },
  source: { type: 'string', minLength: 1, maxLength: ACCEPTANCE_SOURCE_MAX, description: 'With role "acceptance": the branch or commit the merge, rebase or push integrates (the action\'s refusal names it).' },
}

const SUBAGENT_FAILED_DESCRIPTION = 'Only when the rsct-auditor subagent RSCT asked you to start cannot run or stopped without a verdict: the reason, in one short sentence. RSCT records it as declared by you, the developer sees it, and the role falls to your own review.'

export const auditorRunInputSchema = z.object({ project_root: z.string().optional(), ...acceptanceRoleShape, subagent_failed: z.string().trim().min(1).max(SUBAGENT_FAILED_MAX).optional().describe(SUBAGENT_FAILED_DESCRIPTION) }).strict()

export const auditorRunTool: Tool = {
  name: 'rsct_auditor_run',
  description:
    'Run the project\'s auditor, a second model that checks the work against the project\'s rules, for the current phase: role pm at the end of V (standard and complex tasks), qa at the end of T, reviewer at the end of REVIEW; with role "acceptance" and source, the acceptance of what a merge, rebase or push integrates: for each plan its commits are linked to (the RSCT-Plan line RSCT writes in each commit), the frozen plan against the tree at the tip and everything it brings beyond the default branch, one plan per call until the action\'s refusal stops naming one. Works only when the project turns the auditor on ("auditor": {"enabled": true} in .rsct.json); otherwise it answers "off" and reads nothing. RSCT picks the role from the phase, builds the package itself from the rules read at HEAD (at the tip of the source for the acceptance: required body, governance, contracts, plan) and the change, with secrets masked and private files withheld, sends it to the auditor the developer approved on this machine, checks the verdict and records it: you never see or edit the package. A block counts only when it quotes a rule word for word; a valid verdict is final for the same change. When the auditor cannot do the role (none configured, not approved, too large, offline, daily limit and so on), RSCT records the fall and, where the project has the subagent mode installed, answers \"subagent\" with a one-time code: start the rsct-auditor subagent with the Agent tool, subagent_type \"rsct-auditor\" and the code as the whole prompt, nothing else, then call rsct_auditor_run again for its result. When the subagent cannot run either, the developer sees it and the answer tells you to do the role yourself with rsct_auditor_self_review. A call can take minutes.',
  inputSchema: {
    type: 'object',
    properties: { project_root: { type: 'string' }, ...acceptanceRoleJson, subagent_failed: { type: 'string', minLength: 1, maxLength: SUBAGENT_FAILED_MAX, description: SUBAGENT_FAILED_DESCRIPTION } },
    additionalProperties: false,
  },
}

export async function auditorRunHandler(rawInput: unknown, deps: AuditorRunDeps = {}): Promise<RunOutcome> {
  const input = auditorRunInputSchema.parse(rawInput ?? {})
  const problem = acceptanceRoleProblem(input)
  if (problem !== null) throw new Error(problem)
  const { root, config } = resolveProjectRoot(input.project_root)
  const request = input.subagent_failed === undefined ? {} : { subagentFailed: input.subagent_failed }
  return input.source === undefined ? runAuditor(root, config, deps, undefined, request) : runAuditor(root, config, deps, resolveAcceptanceTarget(root, config, input.source, deps), request)
}

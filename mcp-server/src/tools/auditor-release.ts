import { z } from 'zod/v3'
import type { Tool } from '@modelcontextprotocol/sdk/types.js'

import { MAX_RELEASE_REASON, releaseRejection, type ReleaseOutcome } from '../lib/auditor-locks.js'
import type { AuditorRunDeps } from '../lib/auditor-run.js'
import { resolveProjectRoot } from '../lib/project-root.js'

export const auditorReleaseInputSchema = z
  .object({
    project_root: z.string().optional(),
    reason: z.string().trim().min(1).max(MAX_RELEASE_REASON).describe('Why the developer should release the rejection, in your words; the dialog labels it as written by the agent.'),
  })
  .strict()

export const auditorReleaseTool: Tool = {
  name: 'rsct_auditor_release',
  description:
    'Ask the developer to release the auditor\'s rejection of the current phase (pm in V, qa in T, reviewer in REVIEW), so the phase can close with the blocks open. Only the developer releases: RSCT opens a native dialog every time (the trust list never applies), showing the blocks the auditor cited and your reason, labelled as written by the agent, up to 1,000 characters. Yes records the release; No keeps the rejection; with no desktop dialog there is no release, so fix the blocks and run rsct_auditor_run again. A failure of the auditor never needs a release: it falls to the next level on its own.',
  inputSchema: {
    type: 'object',
    required: ['reason'],
    properties: {
      project_root: { type: 'string' },
      reason: { type: 'string', minLength: 1, maxLength: MAX_RELEASE_REASON, description: 'Why the developer should release the rejection, in your words; the dialog labels it as written by the agent.' },
    },
    additionalProperties: false,
  },
}

export async function auditorReleaseHandler(rawInput: unknown, deps: AuditorRunDeps = {}): Promise<ReleaseOutcome> {
  const input = auditorReleaseInputSchema.parse(rawInput ?? {})
  const { root } = resolveProjectRoot(input.project_root)
  return releaseRejection(root, input.reason, deps)
}

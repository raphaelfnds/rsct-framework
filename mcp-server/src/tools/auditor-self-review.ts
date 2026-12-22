import { z } from 'zod/v3'
import type { Tool } from '@modelcontextprotocol/sdk/types.js'

import { MAX_REVIEW_CHARS, selfReview, type AuditorRunDeps, type SelfReviewOutcome } from '../lib/auditor-run.js'
import { resolveProjectRoot } from '../lib/project-root.js'

export const auditorSelfReviewInputSchema = z
  .object({
    project_root: z.string().optional(),
    review: z.string().trim().min(1).max(MAX_REVIEW_CHARS).optional().describe('Your review of the role, sent on the second call.'),
  })
  .strict()

export const auditorSelfReviewTool: Tool = {
  name: 'rsct_auditor_self_review',
  description:
    'Do the auditor\'s role yourself, the last resort: accepted only after rsct_auditor_run recorded that the auditor and the subagent both failed for the current change. Without review, it returns the role instructions, a selection of the project\'s rules (up to 30,000 characters, chosen by relevance to the change, with the list of what was left out), the list of changed files and diff_file, a file RSCT wrote with the whole change, secrets masked. With review, it records your review as the agent\'s own review, without guarantee: it never counts as a verdict, and the developer sees that the auditor was not used.',
  inputSchema: {
    type: 'object',
    properties: {
      project_root: { type: 'string' },
      review: { type: 'string', minLength: 1, maxLength: MAX_REVIEW_CHARS, description: 'Your review of the role, sent on the second call.' },
    },
    additionalProperties: false,
  },
}

export async function auditorSelfReviewHandler(rawInput: unknown, deps: AuditorRunDeps = {}): Promise<SelfReviewOutcome> {
  const input = auditorSelfReviewInputSchema.parse(rawInput ?? {})
  const { root, config } = resolveProjectRoot(input.project_root)
  return selfReview(root, config, input.review, deps)
}

import { z } from 'zod/v3'
import type { Tool } from '@modelcontextprotocol/sdk/types.js'

import { effectiveProtectedList } from '../lib/branch-protection.js'
import { DEFAULT_SEARCH_CHARS, MAX_SEARCH_CHARS, searchMemory, type MemorySearch } from '../lib/memory-search.js'
import { anchorFor } from '../lib/repo-anchor.js'
import { memoryEnabled, resolveProjectRoot } from '../lib/project-root.js'

const MIN_SEARCH_CHARS = 4_000
const MAX_PATHS = 200
const NOTICE = 'What the memory holds is not a rule by itself: check it against the repository before you rely on it.'

export const memorySearchInputSchema = z
  .object({
    project_root: z.string().optional(),
    query: z.string().trim().min(1).max(2_000).describe('What you are about to do or need to know, in words. Matched by words, not by meaning: use the terms the project uses.'),
    paths: z.array(z.string().min(1)).max(MAX_PATHS).default([]).describe('Files of the task. A page that names one of them counts more.'),
    include_change: z.boolean().default(false).describe('Also search with the files and lines changed since the default branch, the work not committed included.'),
    max_chars: z.number().int().min(MIN_SEARCH_CHARS).max(MAX_SEARCH_CHARS).default(DEFAULT_SEARCH_CHARS).describe('The size of the results plus the list of what did not fit.'),
  })
  .strict()

export interface MemorySearchOutput extends MemorySearch {
  status: 'disabled' | 'found' | 'nothing_found'
  notice: string
  hints: string[]
}

const EMPTY: MemorySearch = {
  results: [],
  left_out: [],
  left_out_total: { pieces: 0, chars: 0 },
  searched: { files: 0, pieces: 0, without_match: 0 },
  not_read: [],
  change: null,
  always_whole: [],
}

export const memorySearchTool: Tool = {
  name: 'rsct_memory_search',
  description:
    'Search what the project already learned, before you propose an approach: the entries of documentation/knowledge/ (incidents, edge cases, vendors, costs, rituals, people and any page the team added) and the session records of this repository. Works only when the project turns its memory on ("memory": {"enabled": true} in .rsct.json); otherwise it answers "disabled" and reads nothing. Read-only. It matches words, not meaning: ask with the terms the project uses, pass the files of the task in paths, and set include_change to search with the current change too. Each result says which signal found it and whether the page is committed; a long entry comes cut, with its whole size, and what did not fit is listed in left_out, never dropped in silence. The business rules, anti-decisions, decisions, roadmap, requirements, architecture and conventions are not searched here: always_whole names the ones the project has, and you read them whole.',
  inputSchema: {
    type: 'object',
    required: ['query'],
    properties: {
      project_root: { type: 'string' },
      query: { type: 'string', minLength: 1, maxLength: 2_000, description: 'What you are about to do or need to know, in the terms the project uses.' },
      paths: { type: 'array', items: { type: 'string', minLength: 1 }, maxItems: MAX_PATHS, description: 'Files of the task.' },
      include_change: { type: 'boolean', description: 'Also search with the files and lines changed since the default branch. Default false.' },
      max_chars: { type: 'integer', minimum: MIN_SEARCH_CHARS, maximum: MAX_SEARCH_CHARS, description: `The size of the results plus the list of what did not fit. Default ${DEFAULT_SEARCH_CHARS}.` },
    },
    additionalProperties: false,
  },
}

export async function memorySearchHandler(rawInput: unknown): Promise<MemorySearchOutput> {
  const input = memorySearchInputSchema.parse(rawInput ?? {})
  const { root, config } = resolveProjectRoot(input.project_root)
  if (!memoryEnabled(config)) {
    return { status: 'disabled', ...EMPTY, notice: NOTICE, hints: ['Nothing was read. The developer turns the project memory on with "memory": {"enabled": true} in .rsct.json.'] }
  }
  const found = searchMemory({
    projectRoot: root,
    query: input.query,
    paths: input.paths,
    includeChange: input.include_change,
    maxChars: input.max_chars,
    protectedBranches: effectiveProtectedList(config ?? undefined).list,
  })
  const anchor = anchorFor(root)
  const unconfirmed = anchor.status === 'unavailable' ? [`⚠ The session records were read from the project folder, not from the top of the repository, because ${anchor.detail}.`] : []
  return { status: found.results.length + found.left_out_total.pieces === 0 ? 'nothing_found' : 'found', ...found, notice: NOTICE, hints: [...unconfirmed, ...hintsFor(found)] }
}

function hintsFor(found: MemorySearch): string[] {
  const { searched, left_out_total: left, not_read: notRead, always_whole: whole } = found
  return [
    ...(searched.pieces === 0 && notRead.length === 0 ? ['The memory has no entry yet: documentation/knowledge/ holds only its templates, or nothing, and there is no session record.'] : []),
    ...(searched.pieces > 0 && found.results.length + left.pieces === 0 ? ['No entry has these words. Try the terms the project uses; nothing found does not mean nothing known.'] : []),
    ...(left.pieces > 0 ? [`${left.pieces} more result(s), ${left.chars} characters, did not fit. Raise max_chars (up to ${MAX_SEARCH_CHARS}), narrow the query, or read the files in left_out.`] : []),
    ...(notRead.length > 0 ? [`${notRead.length} file(s) or folder(s) could not be read and were not searched: see not_read.`] : []),
    ...(whole.length > 0 ? [`Not searched here, read them whole: ${whole.join(', ')}.`] : []),
  ]
}

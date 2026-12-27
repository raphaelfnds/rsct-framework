import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { TOOLS } from '../../src/catalog.js'

const README = readFileSync(resolve(__dirname, '..', '..', 'README.md'), 'utf8').replace(/\r\n?/g, '\n')

const entries = README.split(/\n(?=#{2,4} )/).flatMap((section) => {
  const heading = /^#{3,4} `(rsct_[a-z_]+)`/.exec(section)
  return heading ? [{ name: heading[1]!, section }] : []
})

const WITH_ENTRY = [
  'rsct_status',
  'rsct_load_context',
  'rsct_get_decisions',
  'rsct_get_knowledge',
  'rsct_get_environments',
  'rsct_get_architecture',
  'rsct_get_universe',
  'rsct_universe_sync',
  'rsct_get_topology',
  'rsct_detect_onboarding',
  'rsct_check_premise',
  'rsct_check_branch',
  'rsct_check_secrets',
  'rsct_check_edit_scope',
  'rsct_request_commit',
  'rsct_request_push',
  'rsct_request_merge',
  'rsct_request_rebase',
  'rsct_plan_authorize',
  'rsct_plan_revoke',
  'rsct_session_record',
  'rsct_memory_search',
  'rsct_auditor_run',
  'rsct_auditor_package',
  'rsct_auditor_verdict',
  'rsct_auditor_self_review',
  'rsct_auditor_release',
]

const withoutNested = (text: string): string => {
  let previous = ''
  let current = text
  while (current !== previous) {
    previous = current
    current = current.replace(/\{[^{}]*\}|\([^()]*\)/g, '')
  }
  return current
}

function documentedInputs(section: string): string[] {
  const bullets = [...section.matchAll(/^- Input: ([\s\S]*?)(?=\n- |\n\n|$(?![\s\S]))/gm)]
  expect(bullets, 'one "- Input:" line per entry').toHaveLength(1)
  const list = withoutNested(bullets[0]![1]!).split(/\.\s/)[0]!
  return [...list.matchAll(/`([a-z_]+)\??[^`]*`/g)].map((m) => m[1]!)
}

describe('mcp-server/README.md tool entries — documented inputs (#83)', () => {
  it('finds exactly the entries listed in this file (reddens if one is removed, added or its heading changes form)', () => {
    expect(entries.map((e) => e.name)).toEqual(WITH_ENTRY)
    expect(README.match(/^#{2,6} .*\brsct_[a-z_]+/gm)).toHaveLength(WITH_ENTRY.length)
  })

  it.each(entries)('$name — the list that opens the "- Input:" line names exactly the inputs the tool publishes (reddens if a schema gains, loses or renames one)', ({ name, section }) => {
    const tool = TOOLS.find((t) => t.name === name)
    expect(tool, `${name} is in the catalog`).toBeDefined()
    expect(documentedInputs(section).sort()).toEqual(Object.keys(tool!.inputSchema.properties ?? {}).sort())
  })
})

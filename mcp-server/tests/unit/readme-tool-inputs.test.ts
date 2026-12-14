import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { TOOLS } from '../../src/catalog.js'

const README = readFileSync(resolve(__dirname, '..', '..', 'README.md'), 'utf8').replace(/\r\n?/g, '\n')

const entries = README.split(/\n(?=#{2,4} )/).flatMap((section) => {
  const heading = /^#{3,4} `(rsct_[a-z_]+)`/.exec(section)
  return heading ? [{ name: heading[1]!, section }] : []
})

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
  it('finds every entry (reddens if the heading of one is written in another form and its check would disappear)', () => {
    const headings = README.match(/^#{2,6} .*\brsct_[a-z_]+/gm) ?? []
    expect(headings.length).toBeGreaterThan(0)
    expect(entries).toHaveLength(headings.length)
  })

  it.each(entries)('$name — the "- Input:" line names exactly the inputs the tool publishes (reddens if a schema gains, loses or renames one)', ({ name, section }) => {
    const tool = TOOLS.find((t) => t.name === name)
    expect(tool, `${name} is in the catalog`).toBeDefined()
    expect(documentedInputs(section).sort()).toEqual(Object.keys(tool!.inputSchema.properties ?? {}).sort())
  })
})

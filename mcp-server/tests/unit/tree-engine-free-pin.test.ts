import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { copyFileSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Parser, Tree, TreeCursor } from 'web-tree-sitter'
import { locateGrammarsDir, resetTreeEngineForTests, scanSymbols, scanTree } from '../../src/lib/comment-sweep/tree-engine.js'

type Constructed = { initialize(): void }

let events: string[]
let scratch: string[]

beforeEach(() => {
  events = []
  scratch = []
  const parserProto = Parser.prototype as unknown as Constructed
  const initialize = parserProto.initialize
  const cursorDelete = TreeCursor.prototype.delete
  const treeDelete = Tree.prototype.delete
  const parserDelete = Parser.prototype.delete
  vi.spyOn(parserProto, 'initialize').mockImplementation(function (this: Constructed) {
    events.push('parser made')
    return initialize.call(this)
  })
  vi.spyOn(TreeCursor.prototype, 'delete').mockImplementation(function (this: TreeCursor) {
    events.push('cursor freed')
    return cursorDelete.call(this)
  })
  vi.spyOn(Tree.prototype, 'delete').mockImplementation(function (this: Tree) {
    events.push('tree freed')
    return treeDelete.call(this)
  })
  vi.spyOn(Parser.prototype, 'delete').mockImplementation(function (this: Parser) {
    events.push('parser freed')
    return parserDelete.call(this)
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true })
})

function grammarsWithout(file: string): string {
  const source = locateGrammarsDir()
  expect(source, 'precondition: the shipped grammars are found').not.toBeNull()
  const dir = mkdtempSync(join(tmpdir(), 'rsct-tree-free-'))
  scratch.push(dir)
  for (const f of readdirSync(source!)) copyFileSync(join(source!, f), join(dir, f))
  writeFileSync(join(dir, file), Buffer.from('not wasm'))
  return dir
}

describe('what scanTree makes and frees', () => {
  it('frees the cursor, then the tree, then the parser on a good source', async () => {
    const result = await scanTree('typescript', '// c\nconst a = "x"\n')
    expect(result.ok, 'precondition: the source parsed').toBe(true)
    expect(events.join(' > '), 'mutation: the walk of scanTree no longer frees its cursor, or frees it out of order').toBe(
      ['parser made', 'cursor freed', 'tree freed', 'parser freed'].join(' > '),
    )
  })

  it('makes no cursor on a parse error', async () => {
    const result = await scanTree('typescript', 'const = ;\n')
    expect(JSON.stringify(result), 'precondition: the source did not parse').toBe(JSON.stringify({ ok: false, reason: 'parse_error' }))
    expect(events.join(' > '), 'mutation: scanTree walks a tree that did not parse').toBe(['parser made', 'tree freed', 'parser freed'].join(' > '))
  })

  it('constructs no parser when there are no grammars', async () => {
    await scanTree('typescript', '// c\n', null)
    expect(events.join(' > '), 'mutation: scanTree constructs a parser before it has grammars').toBe('')
  })

  it('constructs no parser when the language cannot load', async () => {
    resetTreeEngineForTests()
    const result = await scanTree('java', 'class A {}\n', grammarsWithout('tree-sitter-java.wasm'))
    expect(JSON.stringify(result), 'precondition: the language did not load').toBe(JSON.stringify({ ok: false, reason: 'engine_unavailable' }))
    expect(events.join(' > '), 'mutation: scanTree constructs a parser before its language loaded').toBe('')
  })
})

describe('what scanSymbols makes and frees', () => {
  it('frees the cursor, then the tree, then the parser on a good source', async () => {
    const result = await scanSymbols('typescript', 'export const a = 1\n')
    expect(result.ok, 'precondition: the source parsed').toBe(true)
    expect(events.join(' > '), 'mutation: scanSymbols frees what it made out of order, or leaks it').toBe(
      ['parser made', 'cursor freed', 'tree freed', 'parser freed'].join(' > '),
    )
  })

  it('constructs no parser when there are no grammars', async () => {
    await scanSymbols('typescript', 'const a = 1\n', null)
    expect(events.join(' > '), 'mutation: scanSymbols constructs a parser before it has grammars').toBe('')
  })

  it('constructs no parser when the language cannot load', async () => {
    resetTreeEngineForTests()
    const result = await scanSymbols('python', 'a = 1\n', grammarsWithout('tree-sitter-python.wasm'))
    expect(JSON.stringify(result), 'precondition: the language did not load').toBe(JSON.stringify({ ok: false, reason: 'engine_unavailable' }))
    expect(events.join(' > '), 'mutation: scanSymbols constructs a parser before its language loaded').toBe('')
  })
})

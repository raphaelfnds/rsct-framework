import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { copyFileSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Parser, Tree } from 'web-tree-sitter'
import { locateGrammarsDir, resetTreeEngineForTests, scanSymbols, scanTree } from '../../src/lib/comment-sweep/tree-engine.js'

const SYMBOLS_OF_ONE_EXPORT = {
  ok: true,
  symbols: {
    declarations: [{ name: 'a', kind: 'value', exported: true, effect: false, typeCheck: false, exposures: ['a'], start: 0, end: 18, ownerStart: 13, ownerEnd: 18 }],
    references: [],
    imports: [],
    memberUses: [],
    dynamicPrefixes: [],
    unboundDynamic: false,
    directEval: false,
    module: true,
    dualMode: false,
    hasJsx: false,
  },
}

let freed: string[]
let scratch: string[]

beforeEach(() => {
  freed = []
  scratch = []
  const treeDelete = Tree.prototype.delete
  const parserDelete = Parser.prototype.delete
  vi.spyOn(Tree.prototype, 'delete').mockImplementation(function (this: Tree) {
    freed.push('tree')
    return treeDelete.call(this)
  })
  vi.spyOn(Parser.prototype, 'delete').mockImplementation(function (this: Parser) {
    freed.push('parser')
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
  const dir = mkdtempSync(join(tmpdir(), 'rsct-tree-pin-'))
  scratch.push(dir)
  for (const f of readdirSync(source!)) copyFileSync(join(source!, f), join(dir, f))
  writeFileSync(join(dir, file), Buffer.from('not wasm'))
  return dir
}

describe('scanTree keeps its results and frees what it parsed', () => {
  it('returns the comments of a good source, then frees the tree before the parser', async () => {
    const result = await scanTree('typescript', '// c\nconst a = "x"\n')
    expect(JSON.stringify(result), 'mutation: the ok result of scanTree changed shape').toBe(JSON.stringify({ ok: true, comments: [{ start: 0, end: 4 }], texts: [] }))
    expect(freed.join(','), 'mutation: scanTree no longer frees the tree and then the parser, once each').toBe('tree,parser')
  })

  it('returns parse_error on a broken source, and still frees the tree before the parser', async () => {
    const result = await scanTree('typescript', 'const = ;\n')
    expect(JSON.stringify(result), 'mutation: a parse error of scanTree reads as something else').toBe(JSON.stringify({ ok: false, reason: 'parse_error' }))
    expect(freed.join(','), 'mutation: scanTree leaks the tree or the parser on a parse error').toBe('tree,parser')
  })

  it('returns engine_unavailable with no grammars, and makes no parser', async () => {
    const result = await scanTree('typescript', '// c\n', null)
    expect(JSON.stringify(result), 'mutation: missing grammars no longer read as engine_unavailable in scanTree').toBe(JSON.stringify({ ok: false, reason: 'engine_unavailable' }))
    expect(freed.join(','), 'mutation: scanTree makes a parser before it has grammars').toBe('')
  })

  it('returns engine_unavailable when the language cannot load, and makes no parser', async () => {
    resetTreeEngineForTests()
    const result = await scanTree('java', 'class A {}\n', grammarsWithout('tree-sitter-java.wasm'))
    expect(JSON.stringify(result), 'mutation: a language that fails to load no longer reads as engine_unavailable in scanTree').toBe(JSON.stringify({ ok: false, reason: 'engine_unavailable' }))
    expect(freed.join(','), 'mutation: scanTree makes a parser before its language loaded').toBe('')
  })
})

describe('scanSymbols keeps its results and frees what it parsed', () => {
  it('returns the symbols of a good source, then frees the tree before the parser', async () => {
    const result = await scanSymbols('typescript', 'export const a = 1\n')
    expect(JSON.stringify(result), 'mutation: the ok result of scanSymbols changed shape').toBe(JSON.stringify(SYMBOLS_OF_ONE_EXPORT))
    expect(freed.join(','), 'mutation: scanSymbols no longer frees the tree and then the parser, once each').toBe('tree,parser')
  })

  it('returns parse_error on a broken source, and still frees the tree before the parser', async () => {
    const result = await scanSymbols('typescript', 'const = ;\n')
    expect(JSON.stringify(result), 'mutation: a parse error of scanSymbols reads as something else').toBe(JSON.stringify({ ok: false, reason: 'parse_error' }))
    expect(freed.join(','), 'mutation: scanSymbols leaks the tree or the parser on a parse error').toBe('tree,parser')
  })

  it('returns engine_unavailable with no grammars, and makes no parser', async () => {
    const result = await scanSymbols('typescript', 'const a = 1\n', null)
    expect(JSON.stringify(result), 'mutation: missing grammars no longer read as engine_unavailable in scanSymbols').toBe(JSON.stringify({ ok: false, reason: 'engine_unavailable' }))
    expect(freed.join(','), 'mutation: scanSymbols makes a parser before it has grammars').toBe('')
  })

  it('returns engine_unavailable when the language cannot load, and makes no parser', async () => {
    resetTreeEngineForTests()
    const result = await scanSymbols('python', 'a = 1\n', grammarsWithout('tree-sitter-python.wasm'))
    expect(JSON.stringify(result), 'mutation: a language that fails to load no longer reads as engine_unavailable in scanSymbols').toBe(JSON.stringify({ ok: false, reason: 'engine_unavailable' }))
    expect(freed.join(','), 'mutation: scanSymbols makes a parser before its language loaded').toBe('')
  })
})

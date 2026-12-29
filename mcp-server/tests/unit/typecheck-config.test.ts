import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

const PACKAGE = join(import.meta.dirname, '..', '..')

const slash = (path: string): string => path.split('\\').join('/')

function parse(name: string): ts.ParsedCommandLine {
  const read = ts.readConfigFile(join(PACKAGE, name), ts.sys.readFile)
  if (read.error !== undefined) throw new Error(ts.flattenDiagnosticMessageText(read.error.messageText, '\n'))
  return ts.parseJsonConfigFileContent(read.config, ts.sys, PACKAGE, undefined, join(PACKAGE, name))
}

function tsFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? tsFiles(join(dir, entry.name)) : entry.name.endsWith('.ts') ? [slash(join(dir, entry.name))] : [],
  )
}

describe('npm run typecheck covers the test files (#78)', () => {
  it('checks src, then the tests, and emits nothing', () => {
    const pkg = JSON.parse(readFileSync(join(PACKAGE, 'package.json'), 'utf8')) as { scripts: Record<string, string> }
    expect(pkg.scripts['typecheck'], 'mutation: the test program dropped from the script, or its failure swallowed').toBe(
      'tsc --noEmit && tsc --noEmit -p tsconfig.test.json',
    )
  })

  it('reads every .ts file under tests/', () => {
    const config = parse('tsconfig.test.json')
    expect(config.errors.map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n')), 'mutation: tests excluded again, so the config matches nothing').toEqual([])
    const matched = new Set(config.fileNames.map(slash))
    expect(tsFiles(join(PACKAGE, 'tests')).filter((file) => !matched.has(file)), 'mutation: the include narrowed').toEqual([])
  })

  it('checks the tests with the compiler options of src', () => {
    const { rootDir: _baseRoot, configFilePath: _baseFile, ...base } = parse('tsconfig.json').options
    const { rootDir, noEmit, configFilePath: _testFile, ...tests } = parse('tsconfig.test.json').options
    expect(tests, 'mutation: a strict option turned off, or an option added, for the tests').toEqual(base)
    expect(noEmit, 'mutation: noEmit dropped from the config').toBe(true)
    expect(slash(String(rootDir)), 'mutation: rootDir left at src or moved off the package').toBe(slash(PACKAGE))
  })
})

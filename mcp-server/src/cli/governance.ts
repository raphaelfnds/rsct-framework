import { randomBytes } from 'node:crypto'
import { accessSync, chmodSync, constants, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { choiceOnlyInThisCopy, notionPage, notionPageId, parseGovernanceSetting, readGovernanceSource } from '../lib/governance-source.js'
import { appendMember, jsonMembers, replaceValue, rootObject, type JsonMember } from '../lib/json-splice.js'
import { notionAnchors, renameWithRetry } from '../lib/notion-store.js'
import { MAX_UNIVERSE_JSON_BYTES } from '../lib/universe.js'

export interface GovernanceIO {
  stdout: { write(text: string): unknown }
  stderr: { write(text: string): unknown }
  cwd: string
}

const OK = 'GOVERNANCE_OK=yes'
const LINK_FORMS = 'the link of a Notion page (https://app.notion.com/p/… or https://www.notion.so/…, the page\'s own link, not one opened in a side peek)'

const USAGE = [
  'Usage: rsct-mcp governance read <universe folder>',
  '       rsct-mcp governance set <universe folder> universe',
  '       rsct-mcp governance set <universe folder> notion <link of the governance root page>',
  '       rsct-mcp governance anchor <project folder> <link or id of the governance root page>',
  '',
  'read says where the universe keeps its governance, in every version git has and in the folder.',
  'set writes that choice in the .universe.json of the folder.',
  'anchor adds the root page to universe.notion_roots in the .rsct.json of the project.',
  'None of them uses the network, a key or git commits.',
  '',
].join('\n')

class Refusal extends Error {}

type JsonObject = Record<string, unknown>

interface JsonFile {
  path: string
  text: string
  value: JsonObject
  open: number
}

function isObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function reasonOf(err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code
  return typeof code === 'string' ? code : err instanceof Error ? err.message : String(err)
}

function folder(io: GovernanceIO, arg: string): string {
  const dir = resolve(io.cwd, arg)
  let found = false
  try {
    found = statSync(dir).isDirectory()
  } catch {
    found = false
  }
  if (!found) throw new Refusal(`${dir} is not a folder`)
  return dir
}

function openJson(dir: string, name: string): JsonFile {
  const path = join(dir, name)
  let bytes: Buffer
  try {
    if (statSync(path).size > MAX_UNIVERSE_JSON_BYTES) throw new Refusal(`${path} is larger than RSCT reads`)
    bytes = readFileSync(path)
  } catch (err) {
    if (err instanceof Refusal) throw err
    throw new Refusal(reasonOf(err) === 'ENOENT' ? `there is no ${name} in ${dir}` : `${path} could not be read (${reasonOf(err)})`)
  }
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    throw new Refusal(`${path} is not UTF-8 text`)
  }
  if (text.startsWith('\uFEFF')) throw new Refusal(`${path} starts with a byte order mark, which RSCT does not accept there: save it as UTF-8 without BOM`)
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    throw new Refusal(`${path} is not valid JSON (a comment, a trailing comma or a merge conflict does that)`)
  }
  if (!isObject(value)) throw new Refusal(`${path} is not a JSON object`)
  return { path, text, value, open: rootObject(text) }
}

function onlyMember(file: JsonFile, members: readonly JsonMember[], key: string): JsonMember | null {
  const named = members.filter((m) => m.key === key)
  if (named.length > 1) throw new Refusal(`${file.path} names "${key}" more than once: keep one`)
  return named[0] ?? null
}

function without(value: JsonObject, key: string): JsonObject {
  return Object.fromEntries(Object.entries(value).filter(([k]) => k !== key))
}

function replaceFile(path: string, text: string): void {
  accessSync(path, constants.W_OK)
  const real = realpathSync(path)
  const temp = `${real}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
  try {
    const mode = statSync(real).mode & 0o777
    writeFileSync(temp, text, { encoding: 'utf8', flag: 'wx', mode })
    if ((statSync(temp).mode & 0o777) !== mode) chmodSync(temp, mode)
    renameWithRetry(temp, real)
  } catch (err) {
    rmSync(temp, { force: true })
    throw err
  }
}

function save(file: JsonFile, next: string, sound: (after: JsonObject) => boolean): void {
  let after: unknown = null
  try {
    after = JSON.parse(next)
  } catch {
    after = null
  }
  if (!isObject(after) || !sound(after)) throw new Refusal(`${file.path} has a shape RSCT cannot change safely; nothing was written`)
  try {
    replaceFile(file.path, next)
  } catch (err) {
    throw new Refusal(`${file.path} could not be written (${reasonOf(err)}) and is as it was`)
  }
}

function read(io: GovernanceIO, dir: string): string[] {
  const source = readGovernanceSource(dir)
  if (!source.found) throw new Refusal(`${dir} is not a universe: neither the folder nor its git history has a .universe.json`)
  const notes = [source.lead, ...source.notes].filter((n): n is string => n !== null)
  if (source.workingTree?.fileLevel === true) notes.push(`The .universe.json in the folder cannot be used: ${source.workingTree.problem}.`)
  return [
    `GOVERNANCE_SOURCE=${source.source}`,
    `GOVERNANCE_ROOT=${source.rootId ?? ''}`,
    `GOVERNANCE_URL=${source.notionUrl ?? ''}`,
    `GOVERNANCE_WORKTREE=${source.copy === 'absent' || source.copy === 'unreadable' ? source.copy : source.workingTree!.source}`,
    `GOVERNANCE_WORKTREE_ROOT=${source.workingTree?.root ?? ''}`,
    `GOVERNANCE_WORKTREE_URL=${source.workingTree?.url ?? ''}`,
    `GOVERNANCE_COPY=${source.copy}`,
    `GOVERNANCE_ONLY_HERE=${choiceOnlyInThisCopy(dir, source) ? 'yes' : 'no'}`,
    `GOVERNANCE_ANY_NOTION=${source.anyNotion ? 'yes' : 'no'}`,
    `GOVERNANCE_UNREAD=${source.unread ? 'yes' : 'no'}`,
    ...notes.map((n) => `GOVERNANCE_NOTE=${n.replace(/\s+/g, ' ')}`),
  ]
}

function set(dir: string, choice: string, link: string | undefined): string[] {
  const page = choice === 'notion' ? notionPage(link) : null
  if (choice === 'notion' && page === null) throw new Refusal(`that is not ${LINK_FORMS}`)
  const file = openJson(dir, '.universe.json')
  const member = onlyMember(file, jsonMembers(file.text, file.open), 'governance')
  const now = parseGovernanceSetting(file.text)
  if (now.source === choice && now.url === (page?.url ?? null)) return ['GOVERNANCE_WRITTEN=no']
  const value = page === null ? '{ "source": "universe" }' : `{ "source": "notion", "notion_url": ${JSON.stringify(page.url)} }`
  const next = member === null ? appendMember(file.text, file.open, `"governance": ${value}`) : replaceValue(file.text, member, value)
  save(file, next, (after) => {
    const setting = parseGovernanceSetting(next)
    return setting.source === choice && setting.root === (page?.id ?? null) && isDeepStrictEqual(without(after, 'governance'), without(file.value, 'governance'))
  })
  return ['GOVERNANCE_WRITTEN=yes']
}

function anchor(dir: string, target: string): string[] {
  const id = notionPageId(target)
  if (id === null) throw new Refusal(`that is not a Notion page id, nor ${LINK_FORMS}`)
  const file = openJson(dir, '.rsct.json')
  const universe = onlyMember(file, jsonMembers(file.text, file.open), 'universe')
  if (universe === null) throw new Refusal(`${file.path} has no "universe" block: link the project to its universe first`)
  if (!isObject(file.value.universe)) throw new Refusal(`"universe" in ${file.path} is not an object`)
  const roots = onlyMember(file, jsonMembers(file.text, universe.valueStart), 'notion_roots')
  const before = notionAnchors(file.value.universe)
  if (before.broken) throw new Refusal(`"universe.notion_roots" in ${file.path} is not a list of Notion page ids: the developer fixes it by hand`)
  if (before.roots.includes(id)) return ['GOVERNANCE_WRITTEN=no']
  const next =
    roots === null
      ? appendMember(file.text, universe.valueStart, `"notion_roots": ["${id}"]`)
      : appendMember(file.text, roots.valueStart, `"${id}"`)
  save(file, next, (after) => {
    if (!isObject(after.universe)) return false
    const now = notionAnchors(after.universe)
    return (
      !now.broken &&
      isDeepStrictEqual(now.roots, [...before.roots, id]) &&
      isDeepStrictEqual(without(after, 'universe'), without(file.value, 'universe')) &&
      isDeepStrictEqual(without(after.universe, 'notion_roots'), without(file.value.universe as JsonObject, 'notion_roots'))
    )
  })
  return ['GOVERNANCE_WRITTEN=yes']
}

function answer(io: GovernanceIO, args: readonly string[]): string[] | null {
  const [command, dir, third, fourth] = args
  if (dir === undefined || dir === '') return null
  if (command === 'read' && args.length === 2) return read(io, folder(io, dir))
  if (command === 'set' && ((third === 'universe' && args.length === 3) || (third === 'notion' && args.length === 4))) return set(folder(io, dir), third, fourth)
  if (command === 'anchor' && third !== undefined && args.length === 3) return anchor(folder(io, dir), third)
  return null
}

export function runGovernance(args: readonly string[], io: GovernanceIO): number {
  if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) {
    io.stdout.write(USAGE)
    return 0
  }
  try {
    const lines = answer(io, args)
    if (lines === null) {
      io.stderr.write(USAGE)
      return 2
    }
    io.stdout.write(`${[...lines, OK].join('\n')}\n`)
    return 0
  } catch (err) {
    io.stderr.write(`rsct-mcp governance: ${err instanceof Error ? err.message : String(err)}.\n`)
    return 1
  }
}

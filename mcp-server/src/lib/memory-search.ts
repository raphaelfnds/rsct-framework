import { closeSync, existsSync, lstatSync, openSync, readdirSync, readFileSync, readSync, statSync, type Dirent } from 'node:fs'
import { join } from 'node:path'

import { defaultGitExecutor, type GitExecutor } from './git.js'
import { parseSections } from './markdown.js'
import { anchorFor } from './repo-anchor.js'
import { recordPath, SESSION_MEMORY_DIR } from './session-memory.js'

export const DEFAULT_SEARCH_CHARS = 12_000
export const MAX_SEARCH_CHARS = 30_000
export const ALWAYS_WHOLE = [
  'documentation/roadmap.md',
  'documentation/requirements.md',
  'documentation/decisions.md',
  'documentation/knowledge/anti-decisions.md',
  'documentation/knowledge/business-rules.md',
  'documentation/architecture.md',
  'CONVENTIONS.md',
] as const

const KNOWLEDGE_DIR = 'documentation/knowledge'
const NOT_SEARCHED = /(?:^|\/)readme\.md$|^documentation\/knowledge\/(?:anti-decisions|business-rules)\.md$/i
const TEMPLATE_SECTION = /^(?:When to capture|When NOT to capture|Entry schema|Example entr|Anti-example)/i
const MAX_FILE_BYTES = 1024 * 1024
const MAX_PIECE_CHARS = 1_000
const LEFT_OUT_CHARS = 1_500
const CHANGE_CHARS = 60_000
const CHANGE_CHARS_PER_FILE = 4_000
const CHANGE_PIECES = 10
const HEADING_WEIGHT = 3
const FUSION = 20
const SATURATION = 1.2
const LENGTH_WEIGHT = 0.75
const STOP_WORDS = new Set(
  ('the a an of to in is it and or for on by with that this as at be are was were not no its from but when which who so if then than into out one two only also now new they them their these those there ' +
    'de o que e do da em um para com nao uma os se na por mais as dos como mas foi ao ele das tem seu sua ou ser quando ha nos ja eu so pelo pela ate isso isto este esta esse essa deste desta neste nesta ela entre era sem mesmo aos ter seus nas').split(' '),
)

export interface MemoryPiece {
  source: 'knowledge' | 'session_facts' | 'session_agent'
  path: string
  heading: string
  under: string
  text: string
  uncommitted: boolean | null
}

export type Signal = 'query' | 'files' | 'change'

export interface FoundPiece extends MemoryPiece {
  signals: Signal[]
  chars: number
  cut: boolean
}

export interface SearchedChange {
  base: string | null
  files: number
  notes: string[]
}

export interface MemorySearch {
  results: FoundPiece[]
  left_out: Array<{ path: string; heading: string; chars: number }>
  left_out_total: { pieces: number; chars: number }
  searched: { files: number; pieces: number; without_match: number }
  not_read: Array<{ path: string; reason: string }>
  change: SearchedChange | null
  always_whole: string[]
}

export interface MemorySearchRequest {
  projectRoot: string
  query: string
  paths?: readonly string[]
  includeChange?: boolean
  maxChars?: number
  factsOnly?: boolean
  protectedBranches?: readonly string[]
  executor?: GitExecutor
}

interface Corpus {
  pieces: MemoryPiece[]
  files: number
  notRead: Array<{ path: string; reason: string }>
}

function parts(nul: string): string[] {
  return nul.split('\0').filter((part) => part !== '')
}

function withoutComments(text: string): string {
  return text
    .split('<!--')
    .map((part, i) => (i === 0 ? part : part.includes('-->') ? part.slice(part.indexOf('-->') + 3) : `<!--${part}`))
    .join('')
}

function filled(body: string): string {
  return body.replace(/^<TODO\b.*$/gm, '').trim().replace(/(?:^|\n)-{3,}$/, '').trim()
}

function pagesOf(text: string): Array<{ title: string; body: string }> {
  const pages: Array<{ title: string; lines: string[] }> = [{ title: '', lines: [] }]
  let fence = ''
  for (const line of text.split('\n')) {
    const mark = /^\s*(`{3,}(?=[^`]*$)|~{3,})(.*)$/.exec(line)
    if (mark !== null && fence === '') fence = mark[1]!
    else if (mark !== null && mark[1]!.startsWith(fence) && mark[2]!.trim() === '') fence = ''
    const title = fence !== '' ? null : /^#\s+(.+?)\s*$/.exec(line)
    if (title === null) pages.at(-1)!.lines.push(line)
    else pages.push({ title: title[1]!, lines: [] })
  }
  return pages.map(({ title, lines }) => ({ title, body: lines.join('\n') }))
}

export function knowledgePieces(path: string, raw: string): Array<Pick<MemoryPiece, 'heading' | 'under' | 'text'>> {
  const found: Array<Pick<MemoryPiece, 'heading' | 'under' | 'text'>> = []
  const pages = pagesOf(withoutComments(raw.replace(/\r\n?/g, '\n')))
  for (const [p, { title, body: page }] of pages.entries()) {
    const ofSetup = p < 2 && raw.includes('RSCT-GENERATED')
    const sections = parseSections(page)
    const first = page.search(/^#{2,3}\s+\S/m)
    const intro = filled(first === -1 ? page : page.slice(0, first))
    if (!ofSetup && (intro !== '' || (title !== '' && sections.length === 0))) found.push({ heading: title || path.split('/').pop()!, under: '', text: intro })
    let parent = ''
    for (const [i, { level, heading, body }] of sections.entries()) {
      if (level === 2) parent = heading
      if (TEMPLATE_SECTION.test(parent)) continue
      const text = filled(body)
      const waits = body.includes('<TODO') || (level === 2 && (ofSetup || sections[i + 1]?.level === 3))
      if (text === '' && waits) continue
      found.push({ heading, under: [title, level === 2 ? '' : parent].filter((part) => part !== '').join(' > '), text })
    }
  }
  return found
}

type NotRead = (path: string, error: unknown) => void

function linksToFolder(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

function markdownFiles(folder: string, rel: string, notRead: NotRead): string[] {
  let entries: Dirent[]
  try {
    entries = readdirSync(folder, { withFileTypes: true })
  } catch (error) {
    notRead(rel, error)
    return []
  }
  return entries
    .sort((a, b) => (a.name < b.name ? -1 : 1))
    .flatMap((entry) => {
      const path = `${rel}/${entry.name}`
      if (entry.isDirectory()) return markdownFiles(join(folder, entry.name), path, notRead)
      if (entry.isSymbolicLink() && linksToFolder(join(folder, entry.name))) {
        notRead(path, 'a link to another folder is not followed')
        return []
      }
      return /\.md$/i.test(entry.name) ? [path] : []
    })
}

function uncommittedPaths(projectRoot: string, executor: GitExecutor): ((path: string) => boolean) | null {
  const prefix = executor(projectRoot, ['rev-parse', '--show-prefix'])
  const status = executor(projectRoot, ['--no-optional-locks', 'status', '--porcelain=v1', '-z', '--no-renames', '--ignored', '--untracked-files=normal', '--', KNOWLEDGE_DIR])
  if (!prefix.ok || !status.ok) return null
  const listed = parts(status.stdout).map((line) => line.slice(3).normalize('NFC').replace(/\/$/, ''))
  const top = prefix.stdout.trim().normalize('NFC')
  return (path) => listed.some((changed) => `${top}${path.normalize('NFC')}/`.startsWith(`${changed}/`))
}

function utf8(bytes: Buffer): string | null {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    return text.includes('\0') ? null : text
  } catch {
    return null
  }
}

function readCorpus(projectRoot: string, factsOnly: boolean, executor: GitExecutor): Corpus {
  const corpus: Corpus = { pieces: [], files: 0, notRead: [] }
  const notRead: NotRead = (path, error) => corpus.notRead.push({ path, reason: error instanceof Error ? error.message : String(error) })
  const read = (path: string, shown: string): string | null => {
    try {
      const { size } = statSync(path)
      if (size > MAX_FILE_BYTES) throw new Error(`larger than ${MAX_FILE_BYTES} bytes`)
      const text = utf8(readFileSync(path))
      if (text === null) throw new Error('not UTF-8 text')
      corpus.files++
      return text
    } catch (error) {
      notRead(shown, error)
      return null
    }
  }
  const list = (folder: string, rel: string): string[] => (existsSync(folder) ? markdownFiles(folder, rel, notRead) : [])

  const knowledge = list(join(projectRoot, KNOWLEDGE_DIR), KNOWLEDGE_DIR).filter((path) => !NOT_SEARCHED.test(path))
  const changed = knowledge.length === 0 ? null : uncommittedPaths(projectRoot, executor)
  for (const path of knowledge) {
    const raw = read(join(projectRoot, path), path)
    if (raw === null) continue
    const uncommitted = changed === null ? null : changed(path)
    for (const piece of knowledgePieces(path, raw)) corpus.pieces.push({ source: 'knowledge', path, ...piece, uncommitted })
  }

  const { root } = anchorFor(projectRoot)
  const sessions = `${SESSION_MEMORY_DIR}/sessions`
  for (const rel of list(join(root, sessions), sessions).reverse()) {
    const path = recordPath(root, rel)
    const raw = read(path, path)
    if (raw === null) continue
    const heading = /^# (.+)$/m.exec(raw)?.[1]?.trim() ?? rel.split('/').pop()!
    const facts = between(raw, 'rsct:facts')
    if (facts !== '') corpus.pieces.push({ source: 'session_facts', path, heading, under: '', text: facts, uncommitted: true })
    const told = facts === '' ? withoutComments(raw).trim() : between(raw, 'rsct:agent')
    if (!factsOnly && told !== '') corpus.pieces.push({ source: 'session_agent', path, heading, under: '', text: told, uncommitted: true })
  }
  return corpus
}

function between(raw: string, marker: string): string {
  const open = `<!-- ${marker} -->`
  const start = raw.indexOf(open)
  const end = raw.indexOf(`<!-- /${marker} -->`, start + 1)
  return start === -1 || end === -1 ? '' : raw.slice(start + open.length, end).trim()
}

function singular(word: string): string {
  return word.replace(word.length > 3 ? /([^s])s$/ : /([^aeious])s$/, '$1')
}

function stem(word: string): string {
  if (word.length < 3) return word
  const one = singular(word.replace(/oes$/, 'ao').replace(/ie[sd]$/, 'y'))
  const bare = one.replace(/(?:ing|(?<!e)ed)$/, '')
  const verb = bare !== one && bare.length > 2 && /[aeiouy]/.test(bare)
  const root = !verb ? one : /^[^aeiou][aeiouy][^aeiouwxy]$/.test(bare) ? `${bare}e` : bare.replace(/([bgmnprt])\1$/, '$1')
  return root.length > 4 || /^..[rsxz]e$/.test(root) ? singular(root.replace(/e$/, '')) : verb ? singular(root) : root
}

export function searchWords(text: string): string[] {
  const words: string[] = []
  for (const word of text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').match(/[\p{L}\p{N}_]+/gu) ?? []) {
    const pieces = word.replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, '$1_$2').split('_').filter((part) => part !== '')
    for (const part of pieces.length > 1 ? [word, ...pieces] : [word]) {
      const lower = part.toLowerCase()
      if (lower.length < 2 || STOP_WORDS.has(lower)) continue
      words.push(stem(lower))
    }
  }
  return words
}

interface Indexed {
  counts: Map<string, number>
  length: number
}

export type RankedPiece = Pick<MemoryPiece, 'text' | 'heading'> & Partial<Pick<MemoryPiece, 'source' | 'under' | 'path'>>

export function indexPieces(pieces: readonly RankedPiece[]): (words: readonly string[]) => number[] {
  const indexed: Indexed[] = pieces.map((piece) => {
    const words = searchWords(piece.text)
    const counts = new Map<string, number>()
    const add = (word: string, weight: number): unknown => counts.set(word, (counts.get(word) ?? 0) + weight)
    for (const word of words) add(word, 1)
    for (const word of searchWords(piece.heading)) add(word, HEADING_WEIGHT)
    if (piece.source === 'knowledge') for (const word of searchWords(`${piece.under ?? ''} ${(piece.path ?? '').slice(KNOWLEDGE_DIR.length).replace(/\.md$/i, '')}`)) add(word, 1)
    return { counts, length: words.length }
  })
  const holders = new Map<string, number>()
  for (const { counts } of indexed) for (const word of counts.keys()) holders.set(word, (holders.get(word) ?? 0) + 1)
  const average = indexed.reduce((sum, { length }) => sum + length, 0) / Math.max(1, indexed.length) || 1

  return (words) => {
    const asked = [...new Set(words)].filter((word) => holders.has(word))
    const scores = indexed.map(({ counts, length }) =>
      asked.reduce((sum, word) => {
        const count = counts.get(word) ?? 0
        if (count === 0) return sum
        const held = holders.get(word)!
        const rarity = Math.log(1 + (indexed.length - held + 0.5) / (held + 0.5))
        return sum + (rarity * count * (SATURATION + 1)) / (count + SATURATION * (1 - LENGTH_WEIGHT + (LENGTH_WEIGHT * length) / average))
      }, 0),
    )
    return byScore(scores)
  }
}

function byScore(scores: readonly number[]): number[] {
  return scores.map((score, i) => ({ score, i })).filter(({ score }) => score > 0).sort((a, b) => b.score - a.score || a.i - b.i).map(({ i }) => i)
}

function names(text: string, file: string): boolean {
  for (let at = text.indexOf(file); at !== -1; at = text.indexOf(file, at + 1)) {
    if (!/[\w-]/.test(text[at - 1] ?? ' ') && !/[\w-]/.test(text[at + file.length] ?? ' ')) return true
  }
  return false
}

export function rankByFiles(pieces: readonly RankedPiece[], files: readonly string[]): number[] {
  const scores = pieces.map(() => 0)
  for (const file of new Set(files.map((path) => path.replace(/\\/g, '/').split('/').pop()!).filter((name) => name !== ''))) {
    const naming = pieces.flatMap((piece, i) => (names(piece.text, file) || names(piece.heading, file) ? [i] : []))
    for (const i of naming) scores[i]! += Math.log(1 + pieces.length / naming.length)
  }
  return byScore(scores)
}

interface ChangeRead extends Omit<SearchedChange, 'files'> {
  files: string[]
  lines: string
}

export function changedLines(diff: string): string {
  const kept: string[] = []
  let total = 0
  let ofFile = 0
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) ofFile = 0
    if (!/^[+-]/.test(line) || ofFile > CHANGE_CHARS_PER_FILE) continue
    kept.push(line.slice(1, CHANGE_CHARS_PER_FILE))
    ofFile += line.length
    total += Math.min(line.length, CHANGE_CHARS_PER_FILE)
    if (total > CHANGE_CHARS) break
  }
  return kept.join('\n')
}

function headOfFile(path: string): string | null {
  try {
    if (!lstatSync(path).isFile()) return ''
    const file = openSync(path, 'r')
    try {
      const buffer = Buffer.alloc(CHANGE_CHARS_PER_FILE)
      const head = buffer.toString('utf8', 0, readSync(file, buffer, 0, buffer.length, 0))
      return head.includes('\0') ? '' : head
    } finally {
      closeSync(file)
    }
  } catch {
    return null
  }
}

function newLines(projectRoot: string, files: readonly string[]): { text: string; unread: number } {
  let text = ''
  let unread = 0
  for (const file of files) {
    if (text.length > CHANGE_CHARS) break
    const head = headOfFile(join(projectRoot, file))
    if (head === null) unread++
    else text += `${head}\n`
  }
  return { text, unread }
}

function baseOfChange(projectRoot: string, branches: readonly string[], executor: GitExecutor): string | null {
  const refs = ['refs/remotes/origin/HEAD', ...branches.flatMap((branch) => [`refs/remotes/origin/${branch}`, `refs/heads/${branch}`])]
  for (const ref of refs) {
    const found = executor(projectRoot, ['merge-base', 'HEAD', ref])
    if (found.ok) return found.stdout.trim()
  }
  return null
}

export function readChange(projectRoot: string, branches: readonly string[], executor: GitExecutor = defaultGitExecutor): ChangeRead {
  const base = baseOfChange(projectRoot, branches, executor)
  const notes = base === null ? ['the default branch was not found, so only the work not committed was read'] : []
  const scope = ['--', '.', `:(exclude)${KNOWLEDGE_DIR}`]
  const diff = (...args: string[]): ReturnType<GitExecutor> =>
    executor(projectRoot, ['--no-optional-locks', 'diff', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', ...args, base ?? 'HEAD', ...scope])
  const changed = diff('--name-only', '-z')
  const added = executor(projectRoot, ['ls-files', '--others', '--exclude-standard', '-z', ...scope])
  const content = diff('-U0')
  if (!changed.ok || !added.ok) notes.push('git could not list the changed files')
  if (!content.ok) notes.push('git could not show the lines changed in the files it knows')
  const created = added.ok ? parts(added.stdout) : []
  const written = newLines(projectRoot, created)
  if (written.unread > 0) notes.push(`${written.unread} new file(s) could not be read, so only their names were used`)
  return { base, files: [...new Set([...(changed.ok ? parts(changed.stdout) : []), ...created])], lines: `${content.ok ? changedLines(content.stdout) : ''}\n${written.text}`, notes }
}

function clip(text: string): string {
  if (text.length <= MAX_PIECE_CHARS) return text
  const line = text.lastIndexOf('\n', MAX_PIECE_CHARS)
  const space = text.lastIndexOf(' ', MAX_PIECE_CHARS)
  return text.slice(0, [line, space].find((at) => at > MAX_PIECE_CHARS / 2) ?? MAX_PIECE_CHARS)
}

export function fuseOrders<S extends string>(rankings: ReadonlyArray<{ signal: S; order: readonly number[] }>): Array<{ i: number; signals: S[] }> {
  const fused = new Map<number, { score: number; signals: S[] }>()
  for (const { signal, order } of rankings) {
    for (const [place, i] of order.entries()) {
      const held = fused.get(i) ?? { score: 0, signals: [] }
      fused.set(i, { score: held.score + 1 / (FUSION + place), signals: [...held.signals, signal] })
    }
  }
  return [...fused].sort(([a, x], [b, y]) => y.score - x.score || a - b).map(([i, { signals }]) => ({ i, signals }))
}

export function searchMemory(request: MemorySearchRequest): MemorySearch {
  const executor = request.executor ?? defaultGitExecutor
  const { pieces, files, notRead } = readCorpus(request.projectRoot, request.factsOnly === true, executor)
  const change = request.includeChange === true ? readChange(request.projectRoot, request.protectedBranches ?? [], executor) : null
  const rank = indexPieces(pieces)
  const mentioned = [...(request.paths ?? []), ...(change?.files ?? [])]
  const rankings: Array<{ signal: Signal; order: number[] }> = [
    { signal: 'query', order: rank(searchWords(request.query)) },
    { signal: 'files', order: rankByFiles(pieces, mentioned) },
    { signal: 'change', order: change === null ? [] : rank(searchWords(`${change.files.join(' ')}\n${change.lines}`)).slice(0, CHANGE_PIECES) },
  ]
  const fused = fuseOrders(rankings)

  const results: FoundPiece[] = []
  const leftOut: MemorySearch['left_out'] = []
  let room = (request.maxChars ?? DEFAULT_SEARCH_CHARS) - LEFT_OUT_CHARS
  for (const { i, signals } of fused) {
    const piece = pieces[i]!
    const text = clip(piece.text)
    const found = { ...piece, text, signals, chars: piece.text.length, cut: text.length < piece.text.length }
    const cost = JSON.stringify(found).length
    if (cost > room) {
      leftOut.push({ path: piece.path, heading: piece.heading, chars: piece.text.length })
      continue
    }
    room -= cost
    results.push(found)
  }
  const listed = [...leftOut]
  while (JSON.stringify(listed).length > LEFT_OUT_CHARS) listed.pop()
  return {
    results,
    left_out: listed,
    left_out_total: { pieces: leftOut.length, chars: leftOut.reduce((sum, { chars }) => sum + chars, 0) },
    searched: { files, pieces: pieces.length, without_match: pieces.length - fused.length },
    not_read: notRead,
    change: change === null ? null : { base: change.base, files: change.files.length, notes: change.notes },
    always_whole: ALWAYS_WHOLE.filter((path) => existsSync(join(request.projectRoot, path))),
  }
}

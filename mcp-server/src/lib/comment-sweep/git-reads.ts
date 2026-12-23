import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, rmSync, statSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { safeGitBuffer } from '../git.js'

export interface SweepRepo {
  toplevel: string
  prefix: string
  headCommit: string | null
}

export type TouchedStatus = 'added' | 'modified' | 'deleted'

export interface TouchedPath {
  path: string
  status: TouchedStatus
  symlink: boolean
}

export interface CommitPath {
  path: string
  symlink: boolean
}

export interface StagedEntry {
  path: string
  status: TouchedStatus
  headBlob: string | null
  stagedBlob: string | null
  symlink: boolean
}

const GITLINK_MODE = '160000'
const SYMLINK_MODE = '120000'
const ADD_BATCH = 50

function text(buf: Buffer | null): string | null {
  return buf === null ? null : buf.toString('utf8')
}

function line(buf: Buffer | null): string | null {
  const out = text(buf)
  return out === null ? null : out.trim()
}

function nulList(buf: Buffer | null): string[] | null {
  const out = text(buf)
  return out === null ? null : out.split('\0').filter((p) => p.length > 0)
}

export function openSweepRepo(projectRoot: string): SweepRepo | null {
  const toplevel = line(safeGitBuffer(projectRoot, ['rev-parse', '--show-toplevel']))
  if (!toplevel) return null
  const prefix = line(safeGitBuffer(projectRoot, ['rev-parse', '--show-prefix'])) ?? ''
  const headCommit = line(safeGitBuffer(toplevel, ['rev-parse', '-q', '--verify', 'HEAD^{commit}']))
  return { toplevel, prefix, headCommit: headCommit && headCommit.length > 0 ? headCommit : null }
}

function emptyTree(repo: SweepRepo): string | null {
  return line(safeGitBuffer(repo.toplevel, ['hash-object', '-t', 'tree', '--stdin'], ''))
}

interface RawEntry {
  path: string
  status: TouchedStatus
  oldMode: string
  newMode: string
  oldBlob: string
  newBlob: string
}

function readRaw(repo: SweepRepo, args: string[]): RawEntry[] | null {
  const tokens = nulList(safeGitBuffer(repo.toplevel, ['diff', '--raw', '--no-abbrev', '-z', '--no-renames', ...args]))
  if (tokens === null) return null
  const out: RawEntry[] = []
  for (let i = 0; i + 1 < tokens.length; i += 2) {
    const header = tokens[i]!.replace(/^:/, '').split(' ')
    const code = header[4] ?? ''
    out.push({
      path: tokens[i + 1]!,
      status: code === 'D' ? 'deleted' : code === 'A' ? 'added' : 'modified',
      oldMode: header[0] ?? '',
      newMode: header[1] ?? '',
      oldBlob: header[2] ?? '',
      newBlob: header[3] ?? '',
    })
  }
  return out
}

function effectiveMode(entry: RawEntry): string {
  return entry.status === 'deleted' ? entry.oldMode : entry.newMode
}

function hasContent(entry: RawEntry): boolean {
  return effectiveMode(entry) !== GITLINK_MODE
}

function isSymlink(entry: RawEntry): boolean {
  return effectiveMode(entry) === SYMLINK_MODE
}

export function readTouchedPaths(repo: SweepRepo): TouchedPath[] | null {
  const base = repo.headCommit ?? emptyTree(repo)
  if (!base) return null
  const diff = readRaw(repo, [base])
  const others = nulList(safeGitBuffer(repo.toplevel, ['ls-files', '--others', '--exclude-standard', '-z']))
  if (diff === null || others === null) return null
  const byPath = new Map<string, TouchedPath>()
  for (const entry of diff) {
    if (!hasContent(entry)) continue
    byPath.set(entry.path, { path: entry.path, status: entry.status, symlink: isSymlink(entry) })
  }
  for (const path of others) byPath.set(path, { path, status: 'added', symlink: false })
  return [...byPath.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
}

function readStagedRaw(repo: SweepRepo, tree: string | null): RawEntry[] | null {
  const base = repo.headCommit ?? emptyTree(repo) ?? ''
  return readRaw(repo, tree !== null ? [base, tree] : ['--cached', ...(repo.headCommit ? [] : [base])])
}

export interface StagedMode {
  path: string
  oldMode: string
  newMode: string
}

export function readStagedModes(repo: SweepRepo, tree: string | null = null): StagedMode[] | null {
  const entries = readStagedRaw(repo, tree)
  return entries === null ? null : entries.map((e) => ({ path: e.path, oldMode: e.oldMode, newMode: e.newMode }))
}

export function readStagedEntries(repo: SweepRepo, tree: string | null = null): StagedEntry[] | null {
  const entries = readStagedRaw(repo, tree)
  if (entries === null) return null
  return entries.filter(hasContent).map((e) => ({
    path: e.path,
    status: e.oldMode === SYMLINK_MODE && e.newMode !== SYMLINK_MODE && e.status !== 'deleted' ? 'modified' : e.status,
    headBlob: /^0+$/.test(e.oldBlob) ? null : e.oldBlob,
    stagedBlob: /^0+$/.test(e.newBlob) ? null : e.newBlob,
    symlink: isSymlink(e),
  }))
}

type IndexGit = (args: readonly string[]) => Buffer | null

function withWorkingIndex<T>(repo: SweepRepo, paths: readonly string[], work: (git: IndexGit, failed: readonly string[]) => T | null, removed: readonly string[] = []): T | null {
  const indexOut = line(safeGitBuffer(repo.toplevel, ['rev-parse', '--git-path', 'index']))
  if (!indexOut) return null
  const realIndex = isAbsolute(indexOut) ? indexOut : join(repo.toplevel, indexOut)
  const dir = mkdtempSync(join(tmpdir(), 'rsct-sweep-index-'))
  const tempIndex = join(dir, 'index')
  const noHooks = join(dir, 'no-hooks')
  try {
    mkdirSync(noHooks, { recursive: true })
    if (existsSync(realIndex)) {
      copyFileSync(realIndex, tempIndex)
      const stats = statSync(realIndex)
      utimesSync(tempIndex, stats.atime, stats.mtime)
    }
    const env = { GIT_INDEX_FILE: tempIndex }
    const config = [
      '-c', `core.hooksPath=${noHooks}`,
      '-c', 'core.splitIndex=false',
      '-c', 'core.safecrlf=false',
      '-c', 'core.fsmonitor=false',
    ]
    const git: IndexGit = (args) => safeGitBuffer(repo.toplevel, [...config, '--literal-pathspecs', ...args], '', env)
    const addPaths = (batch: readonly string[]): boolean => git(['add', '-f', '--', ...batch]) !== null
    const failed: string[] = []
    for (let i = 0; i < removed.length; i += ADD_BATCH) {
      const batch = removed.slice(i, i + ADD_BATCH)
      if (git(['update-index', '--force-remove', '--', ...batch]) === null) failed.push(...batch)
    }
    for (let i = 0; i < paths.length; i += ADD_BATCH) {
      const batch = paths.slice(i, i + ADD_BATCH)
      if (addPaths(batch)) continue
      for (const path of batch) if (!addPaths([path]) && onDisk(repo, path)) failed.push(path)
    }
    return work(git, failed)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function onDisk(repo: SweepRepo, path: string): boolean {
  try {
    lstatSync(join(repo.toplevel, path))
    return true
  } catch {
    return false
  }
}

function indexBlobs(git: IndexGit, paths: readonly string[]): Map<string, string> | null {
  const ids = new Map<string, string>()
  for (let i = 0; i < paths.length; i += ADD_BATCH) {
    const listing = nulList(git(['ls-files', '-s', '-z', '--', ...paths.slice(i, i + ADD_BATCH)]))
    if (listing === null) return null
    for (const record of listing) {
      const tab = record.indexOf('\t')
      if (tab < 0) continue
      const [mode, blob, stage] = record.slice(0, tab).split(' ')
      const path = record.slice(tab + 1)
      if (stage === '0' && blob && mode && mode !== GITLINK_MODE) ids.set(path, blob)
    }
  }
  return ids
}

export function readWorkingBlobIds(repo: SweepRepo, paths: readonly string[]): Map<string, string> | null {
  if (paths.length === 0) return new Map<string, string>()
  return withWorkingIndex(repo, paths, (git, failed) => {
    const ids = indexBlobs(git, paths)
    if (ids === null) return null
    for (const path of paths) {
      if (ids.has(path)) continue
      if (failed.includes(path)) continue
      const fallback = line(safeGitBuffer(repo.toplevel, ['hash-object', `--path=${path}`, '--', path]))
      if (fallback) ids.set(path, fallback)
    }
    return ids
  })
}

export interface WorkingDiff {
  diff: string
  binary: string[]
  failed: string[]
  blobs: Map<string, string>
}

const C_ESCAPES: Readonly<Record<string, number>> = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, '\\': 92 }

function unquoteC(text: string): { value: string; rest: string } | null {
  if (text[0] !== '"') return null
  const bytes: number[] = []
  for (let i = 1; i < text.length; i++) {
    const c = String.fromCodePoint(text.codePointAt(i)!)
    if (c === '"') return { value: Buffer.from(bytes).toString('utf8'), rest: text.slice(i + 1) }
    if (c !== '\\') {
      bytes.push(...Buffer.from(c, 'utf8'))
      i += c.length - 1
      continue
    }
    const next = text[i + 1] ?? ''
    const octal = /^[0-7]{3}/.exec(text.slice(i + 1, i + 4))
    if (octal !== null) {
      bytes.push(Number.parseInt(octal[0], 8))
      i += 3
    } else if (C_ESCAPES[next] !== undefined) {
      bytes.push(C_ESCAPES[next]!)
      i += 1
    } else {
      return null
    }
  }
  return null
}

function sectionPath(header: string): string | null {
  const rest = header.slice('diff --git '.length)
  if (rest.startsWith('"')) {
    const a = unquoteC(rest)
    return a !== null && a.value.startsWith('a/') ? a.value.slice(2) : null
  }
  if (!rest.startsWith('a/') || (rest.length - 5) % 2 !== 0) return null
  const path = rest.slice(2, 2 + (rest.length - 5) / 2)
  return rest === `a/${path} b/${path}` ? path : null
}

function keepSections(diff: string, keep: ReadonlySet<string>): string {
  const out: string[] = []
  let keeping = false
  for (const piece of diff.split(/(?<=\n)/)) {
    if (piece.startsWith('diff --git ')) {
      const path = sectionPath(piece.replace(/\n$/, ''))
      keeping = path !== null && keep.has(path)
    }
    if (keeping) out.push(piece)
  }
  return out.join('')
}

const DIFF_CONFIG = ['-c', 'core.quotePath=false', '-c', 'diff.noprefix=false', '-c', 'diff.mnemonicPrefix=false', '-c', 'diff.relative=false', '-c', 'color.ui=never']

function batchedDiff(git: (args: string[]) => Buffer | null, diffArgs: (batch: readonly string[], extra: readonly string[]) => string[], paths: readonly string[]): { diff: string; binary: string[] } | null {
  const listed = [...paths].sort()
  const binary: string[] = []
  const parts: string[] = []
  for (let i = 0; i < listed.length; i += ADD_BATCH) {
    const batch = listed.slice(i, i + ADD_BATCH)
    const stats = nulList(git(diffArgs(batch, ['--numstat', '-z'])))
    if (stats === null) return null
    const inBatch = new Set(batch)
    const statPaths = stats.map((r) => r.split('\t').slice(2).join('\t'))
    const isBinary = new Set(stats.filter((r) => r.startsWith('-\t-\t')).map((r) => r.slice(4)))
    binary.push(...batch.filter((p) => isBinary.has(p)))
    const textual = batch.filter((p) => !isBinary.has(p))
    if (textual.length === 0) continue
    const out = text(git(diffArgs(textual, ['--text', '-U3'])))
    if (out === null) return null
    parts.push(statPaths.every((p) => inBatch.has(p)) ? out : keepSections(out, new Set(textual)))
  }
  return { diff: parts.join(''), binary }
}

export function readWorkingDiff(repo: SweepRepo, paths: readonly string[], removed: readonly string[] = []): WorkingDiff | null {
  if (paths.length === 0 && removed.length === 0) return { diff: '', binary: [], failed: [], blobs: new Map<string, string>() }
  const base = repo.headCommit ?? emptyTree(repo)
  if (!base) return null
  return withWorkingIndex(repo, paths, (git, failed) => {
    const diffArgs = (batch: readonly string[], extra: readonly string[]): string[] => [
      ...DIFF_CONFIG, 'diff', '--cached', '--no-ext-diff', '--no-textconv', '--no-renames', '--no-color', '--src-prefix=a/', '--dst-prefix=b/', ...extra, base, '--', ...batch,
    ]
    const readable = paths.filter((p) => !failed.includes(p))
    const done = batchedDiff(git, diffArgs, [...readable, ...removed.filter((p) => !failed.includes(p))])
    if (done === null) return null
    const blobs = indexBlobs(git, readable)
    if (blobs === null) return null
    return { diff: done.diff, binary: done.binary, failed: [...failed], blobs }
  }, removed)
}

export interface RangeEntry {
  path: string
  status: TouchedStatus
  blob: string
  gitlink: boolean
}

const RAW_STATUS: Readonly<Record<string, TouchedStatus>> = { A: 'added', M: 'modified', T: 'modified', D: 'deleted' }

export function readRangeEntries(repo: SweepRepo, base: string | null, tip: string): RangeEntry[] | null {
  const from = base ?? emptyTree(repo)
  if (!from) return null
  const fields = nulList(safeGitBuffer(repo.toplevel, ['--no-replace-objects', 'diff-tree', '-r', '-z', '--no-renames', '--no-ext-diff', '--no-textconv', from, tip]))
  if (fields === null) return null
  const entries: RangeEntry[] = []
  for (let i = 0; i < fields.length; i += 2) {
    const meta = /^:(\d{6}) (\d{6}) ([0-9a-f]+) ([0-9a-f]+) ([AMTD])$/.exec(fields[i]!)
    const path = fields[i + 1]
    if (meta === null || path === undefined) return null
    const status = RAW_STATUS[meta[5]!]!
    const deleted = status === 'deleted'
    entries.push({ path, status, blob: deleted ? meta[3]! : meta[4]!, gitlink: (deleted ? meta[1] : meta[2]) === GITLINK_MODE })
  }
  return entries
}

export function readRangeDiff(repo: SweepRepo, base: string | null, tip: string, paths: readonly string[]): { diff: string; binary: string[] } | null {
  if (paths.length === 0) return { diff: '', binary: [] }
  const from = base ?? emptyTree(repo)
  if (!from) return null
  const git = (args: string[]): Buffer | null => safeGitBuffer(repo.toplevel, ['--no-replace-objects', '--literal-pathspecs', ...args])
  const diffArgs = (batch: readonly string[], extra: readonly string[]): string[] => [
    ...DIFF_CONFIG, 'diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--no-color', '--src-prefix=a/', '--dst-prefix=b/', ...extra, from, tip, '--', ...batch,
  ]
  return batchedDiff(git, diffArgs, paths)
}

function verifyObject(repo: SweepRepo, spec: string): string | null {
  const id = line(safeGitBuffer(repo.toplevel, ['rev-parse', '-q', '--verify', spec]))
  return id && id.length > 0 ? id : null
}

export function readStagedBlobId(repo: SweepRepo, path: string, tree: string | null = null): string | null {
  return verifyObject(repo, tree !== null ? `${tree}:${path}` : `:0:${path}`)
}

export function readCommitBlobId(repo: SweepRepo, commit: string, path: string): string | null {
  return verifyObject(repo, `${commit}:${path}`)
}

export function readBlob(repo: SweepRepo, blobId: string): Buffer | null {
  return safeGitBuffer(repo.toplevel, ['cat-file', 'blob', blobId])
}

export function readHeadContent(repo: SweepRepo, path: string): Buffer | null {
  if (!repo.headCommit) return null
  const id = readCommitBlobId(repo, repo.headCommit, path)
  return id ? readBlob(repo, id) : null
}

export type HeadFile = { state: 'present'; text: string } | { state: 'missing' } | { state: 'failed' }

function headEntry(repo: SweepRepo, commit: string, path: string): { mode: string; type: string; id: string } | null | undefined {
  const listed = nulList(safeGitBuffer(repo.toplevel, ['--literal-pathspecs', 'ls-tree', '-z', '--full-tree', commit, '--', path]))
  if (listed === null) return null
  for (const record of listed) {
    const tab = record.indexOf('\t')
    if (tab < 0 || record.slice(tab + 1) !== path) continue
    const [mode, type, id] = record.slice(0, tab).split(' ')
    return mode && type && id ? { mode, type, id } : null
  }
  return undefined
}

function absentAtHead(repo: SweepRepo, commit: string, path: string): 'missing' | 'failed' {
  const parts = path.split('/')
  for (let i = parts.length - 1; i >= 1; i--) {
    const parent = headEntry(repo, commit, parts.slice(0, i).join('/'))
    if (parent === null || (parent !== undefined && parent.type !== 'tree')) return 'failed'
    if (parent !== undefined) return 'missing'
  }
  return 'missing'
}

export function readHeadFile(repo: SweepRepo, path: string): HeadFile {
  if (!repo.headCommit) return { state: 'missing' }
  const entry = headEntry(repo, repo.headCommit, path)
  if (entry === null) return { state: 'failed' }
  if (entry === undefined) return { state: absentAtHead(repo, repo.headCommit, path) }
  if (entry.type !== 'blob' || (entry.mode !== '100644' && entry.mode !== '100755')) return { state: 'failed' }
  const content = readBlob(repo, entry.id)
  return content === null ? { state: 'failed' } : { state: 'present', text: content.toString('utf8') }
}

export interface HeadFolderEntry {
  name: string
  mode: string
  type: string
  id: string
}

export type HeadFolder = { state: 'present'; entries: HeadFolderEntry[] } | { state: 'missing' } | { state: 'failed' }

export function readHeadFolder(repo: SweepRepo, path: string): HeadFolder {
  if (!repo.headCommit) return { state: 'missing' }
  const entry = headEntry(repo, repo.headCommit, path)
  if (entry === null) return { state: 'failed' }
  if (entry === undefined) return { state: absentAtHead(repo, repo.headCommit, path) }
  if (entry.type !== 'tree') return { state: 'failed' }
  const listed = nulList(safeGitBuffer(repo.toplevel, ['--literal-pathspecs', 'ls-tree', '-z', '--full-tree', repo.headCommit, '--', `${path}/`]))
  if (listed === null) return { state: 'failed' }
  const entries: HeadFolderEntry[] = []
  for (const record of listed) {
    const tab = record.indexOf('\t')
    if (tab < 0) return { state: 'failed' }
    const child = record.slice(tab + 1)
    if (!child.startsWith(`${path}/`)) continue
    const name = child.slice(path.length + 1)
    if (name === '' || name.includes('/')) continue
    const [mode, type, id] = record.slice(0, tab).split(' ')
    if (!mode || !type || !id) return { state: 'failed' }
    entries.push({ name, mode, type, id })
  }
  return { state: 'present', entries }
}

export function isRegularFileMode(mode: string): boolean {
  return REGULAR_FILE_MODES.has(mode)
}

export function readFilesUnderPrefix(repo: SweepRepo): string[] | null {
  const scope = repo.prefix === '' ? [] : ['--', repo.prefix]
  const listed = nulList(
    safeGitBuffer(repo.toplevel, ['--literal-pathspecs', 'ls-files', '--cached', '--others', '--exclude-standard', '-z', '--full-name', ...scope]),
  )
  if (listed === null) return null
  return [...new Set(listed.filter((path) => path.startsWith(repo.prefix)).map((path) => path.slice(repo.prefix.length)))]
}

const REGULAR_FILE_MODES: ReadonlySet<string> = new Set(['100644', '100755'])
const CAT_FILE_BATCH = 1000
const CAT_FILE_BATCH_BYTES = 32 * 1024 * 1024
const BLOB_READ_MAX_BUFFER = 64 * 1024 * 1024
const BLOB_TEXT_CACHE_MAX = 4000
const blobTextCache = new Map<string, string>()
let blobReadLimits = { batchCount: CAT_FILE_BATCH, batchBytes: CAT_FILE_BATCH_BYTES, maxBuffer: BLOB_READ_MAX_BUFFER }

export function limitBlobReadsForTests(limits: { batchCount: number; batchBytes: number; maxBuffer: number } | null): void {
  blobReadLimits = limits ?? { batchCount: CAT_FILE_BATCH, batchBytes: CAT_FILE_BATCH_BYTES, maxBuffer: BLOB_READ_MAX_BUFFER }
  blobTextCache.clear()
}

export function readIndexEntries(repo: SweepRepo): { paths: Set<string>; blobs: Map<string, string> } | null {
  const listed = nulList(safeGitBuffer(repo.toplevel, ['ls-files', '-s', '-z', '--full-name']))
  if (listed === null) return null
  const paths = new Set<string>()
  const blobs = new Map<string, string>()
  for (const entry of listed) {
    const tab = entry.indexOf('\t')
    if (tab < 0) continue
    const [mode, oid, stage] = entry.slice(0, tab).split(' ')
    const path = entry.slice(tab + 1)
    paths.add(path)
    if (stage === '0' && oid && mode && REGULAR_FILE_MODES.has(mode)) blobs.set(path, oid)
  }
  return { paths, blobs }
}

function rememberBlobText(oid: string, text: string): void {
  while (blobTextCache.size >= BLOB_TEXT_CACHE_MAX) {
    const oldest = blobTextCache.keys().next().value
    if (oldest === undefined) break
    blobTextCache.delete(oldest)
  }
  blobTextCache.set(oid, text)
}

function readBlobSizes(repo: SweepRepo, oids: readonly string[]): Map<string, number> | null {
  const listed = text(safeGitBuffer(repo.toplevel, ['cat-file', '--batch-check'], `${oids.join('\n')}\n`))
  if (listed === null) return null
  const sizes = new Map<string, number>()
  for (const entry of listed.split('\n')) {
    const [oid, type, size] = entry.split(' ')
    if (oid && type === 'blob' && size !== undefined && Number.isInteger(Number(size))) sizes.set(oid, Number(size))
  }
  return sizes
}

function blobBatches(oids: readonly string[], sizes: ReadonlyMap<string, number>): string[][] {
  const batches: string[][] = []
  let current: string[] = []
  let bytes = 0
  for (const oid of oids) {
    const size = sizes.get(oid)
    if (size === undefined) continue
    if (current.length > 0 && (current.length >= blobReadLimits.batchCount || bytes + size > blobReadLimits.batchBytes)) {
      batches.push(current)
      current = []
      bytes = 0
    }
    current.push(oid)
    bytes += size
  }
  if (current.length > 0) batches.push(current)
  return batches
}

export function readBlobTexts(repo: SweepRepo, oids: readonly string[]): { texts: Map<string, string>; failed: Set<string> } | null {
  const texts = new Map<string, string>()
  const failed = new Set<string>()
  const missing: string[] = []
  for (const oid of new Set(oids)) {
    const cached = blobTextCache.get(oid)
    if (cached === undefined) missing.push(oid)
    else texts.set(oid, cached)
  }
  if (missing.length === 0) return { texts, failed }
  const sizes = readBlobSizes(repo, missing)
  if (sizes === null) return null
  for (const chunk of blobBatches(missing, sizes)) {
    const batch = safeGitBuffer(repo.toplevel, ['cat-file', '--batch'], `${chunk.join('\n')}\n`, undefined, blobReadLimits.maxBuffer)
    if (batch === null) {
      if (chunk.length > 1) return null
      for (const oid of chunk) failed.add(oid)
      continue
    }
    let offset = 0
    for (const oid of chunk) {
      const newline = batch.indexOf(0x0a, offset)
      if (newline < 0) return null
      const header = batch.subarray(offset, newline).toString('utf8').split(' ')
      offset = newline + 1
      if (header[1] === 'missing' || header.length < 3) continue
      const size = Number(header[2])
      if (!Number.isInteger(size) || offset + size > batch.length) return null
      const content = batch.subarray(offset, offset + size).toString('utf8')
      texts.set(oid, content)
      rememberBlobText(oid, content)
      offset += size + 1
    }
  }
  return { texts, failed }
}

export function readUntrackedPaths(repo: SweepRepo): string[] | null {
  return nulList(safeGitBuffer(repo.toplevel, ['ls-files', '--others', '--exclude-standard', '-z', '--full-name']))
}

export function readSkipWorktreePaths(repo: SweepRepo): Set<string> | null {
  const listed = nulList(safeGitBuffer(repo.toplevel, ['ls-files', '-v', '-z', '--full-name']))
  if (listed === null) return null
  const paths = new Set<string>()
  for (const entry of listed) {
    const tag = entry.slice(0, 1)
    if (tag === 'S' || (tag !== '' && tag === tag.toLowerCase() && tag !== tag.toUpperCase())) paths.add(entry.slice(2))
  }
  return paths
}

export function readWorktreeChangedPaths(repo: SweepRepo): string[] | null {
  return nulList(safeGitBuffer(repo.toplevel, ['diff', '--name-only', '--no-renames', '-z']))
}

export function readIndexFingerprint(repo: SweepRepo): string | null {
  const listed = safeGitBuffer(repo.toplevel, ['ls-files', '-s', '-z', '--full-name'])
  return listed === null ? null : createHash('sha256').update(listed).digest('hex')
}

export function readKnownPaths(repo: SweepRepo): Set<string> | null {
  const index = nulList(safeGitBuffer(repo.toplevel, ['ls-files', '-z', '--full-name']))
  if (index === null) return null
  const known = new Set(index)
  if (repo.headCommit) {
    const tree = nulList(safeGitBuffer(repo.toplevel, ['ls-tree', '-r', '-z', '--name-only', '--full-tree', repo.headCommit]))
    if (tree === null) return null
    for (const p of tree) known.add(p)
  }
  return known
}

export function readCommitPaths(repo: SweepRepo, before: string | null, after: string): CommitPath[] | null {
  const base = before ?? emptyTree(repo)
  if (!base) return null
  const entries = readRaw(repo, [base, after])
  if (entries === null) return null
  return entries
    .filter((e) => e.status !== 'deleted' && hasContent(e))
    .map((e) => ({ path: e.path, symlink: isSymlink(e) }))
}

export function looksLikeLinkTarget(bytes: Buffer): boolean {
  return bytes.length > 0 && bytes.length <= 4096 && !bytes.includes(0x0a) && !bytes.includes(0)
}

export function hasGitFilter(repo: SweepRepo, path: string): boolean | null {
  const out = nulList(safeGitBuffer(repo.toplevel, ['check-attr', '-z', 'filter', '--', path]))
  if (out === null) return null
  const value = out[2]
  return value !== undefined && value !== 'unspecified' && value !== 'unset'
}

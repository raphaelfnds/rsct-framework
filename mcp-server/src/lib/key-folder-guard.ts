import { realpathSync } from 'node:fs'
import { homedir } from 'node:os'

export const KEY_READ_RULE = 'Read(~/.rsct/keys/**)'

export interface KeyFolders {
  windows: boolean
  homes: string[]
  rsct: string[][]
  keys: string[][]
  near: Map<string, boolean>
  pieces: Map<string, Piece>
  far: Map<string, boolean>
  stays: Map<string, boolean>
}

export interface Traversal {
  roots: string[]
  lists: boolean
}

type Piece = string | RegExp | '**'

interface Scan {
  operands: string[]
  short: Set<string>
  long: string[]
  valued: Array<[string, string]>
}

interface PowerShellScan {
  named: Array<[string, string]>
  switches: string[]
  positional: string[]
}

const MAY_NAME = /rsct/i
const MAY_SPLIT = /rsct|keys/i
const MAY_REACH = /rsct|[*?[{$%`]/i
const KEYS_PATH = /\.rsct[. ]*[\\/]+(?:\.[\\/]+)*keys\b/i
const RSCT_HOME_KEYS = /\$(?:\{RSCT_HOME(?::?[-=?][^}]*)?\}|RSCT_HOME\b)[\\/]+(?:\.[\\/]+)*keys\b/i
const QUOTED_RSCT = /(["'`])(?:[^"'`\n]*[\\/])?\.rsct[\\/. ]*\1/i
const QUOTED_KEYS = /(["'`])[\\/]?keys(?:[\\/][^"'`\n]*)?\1/i
const HOME_PREFIX = /^(?:~|\$(?:HOME|USERPROFILE|HOMEPATH|HOMEDRIVE\$HOMEPATH|env:(?:USERPROFILE|HOME|HOMEPATH|HOMEDRIVE\$env:HOMEPATH))|\$\{(?:HOME|USERPROFILE|HOMEPATH)(?::?[-=?][^}]*)?\}|\$\{env:(?:USERPROFILE|HOME|HOMEPATH)\}|\$\{env:HOMEDRIVE\}\$\{env:HOMEPATH\}|\$\{HOMEDRIVE\}\$\{HOMEPATH\}|%(?:USERPROFILE|HOMEPATH|HOMEDRIVE%%HOMEPATH)%)(?=$|[\\/])/i
const RSCT_PREFIX = /^(?:\$RSCT_HOME|\$\{RSCT_HOME(?::?[-=?][^}]*)?\})(?=$|[\\/])/i
const DYNAMIC_PIECE = /[$%`]/
const DYNAMIC_SPAN = /\$\{[^}]*\}|\$\([^)]*\)?|\$\w+(?::\w+)?|\$[@*#?$!-]|%[^%]+%|`[^`]*`?/g
const ROOTED = /^(?:[\\/~$%]|[a-zA-Z]:[\\/])/
const GLOB_PIECE = /[*?[{]/
const DOT_GLOB = /(?:^|[\\/])\.[^\\/]*[*?[{]/
const NOT_RSCT = /^(?!\.rsct$).*$/s
const LEAVES_BASE = /^(?:[\\/~$%]|[a-zA-Z]:[\\/])/
const MAX_PATH_CHARS = 4096
const MAX_PIECES = 256
const MAX_BRACES = 64
const NULL_TARGETS = new Set(['/dev/null', 'nul', 'nul:', '$null'])

const GREP_FAMILY = new Set(['grep', 'egrep', 'fgrep', 'ggrep', 'gegrep', 'gfgrep', 'rgrep', 'zgrep', 'zegrep', 'zfgrep', 'ugrep', 'ug'])
const GREP_SHORT = 'efmABCdD'
const GREP_LONG = new Set(['--regexp', '--file', '--max-count', '--after-context', '--before-context', '--context', '--directories', '--devices', '--include', '--exclude', '--exclude-dir', '--exclude-from', '--label', '--binary-files', '--group-separator'])
const RG_SHORT = 'efgtTmABCjrEMd'
const SEARCH_LONG = new Set([
  ...GREP_LONG,
  '--glob', '--iglob', '--type', '--type-not', '--threads', '--replace', '--encoding', '--max-columns', '--max-depth', '--ignore-file',
  '--pre', '--pre-glob', '--sort', '--sortr', '--path-separator', '--type-add', '--type-clear', '--context-separator',
  '--field-match-separator', '--field-context-separator', '--dfa-size-limit', '--regex-size-limit', '--max-filesize', '--engine',
  '--colors', '--hostname-bin', '--hyperlink-format', '--ignore-dir', '--ignore', '--depth', '--path-to-ignore', '--pager',
  '--file-search-regex', '--match', '--type-set',
])
const RG_LONG = new Set([...SEARCH_LONG, '--color', '--maxdepth', '--generate'].filter((f) => f !== '--ignore'))
const COUNTED_LONG = new Set(['--after', '--before', '--context', '--proximate'])
const OTHER_LONG = new Set([...SEARCH_LONG].filter((f) => !COUNTED_LONG.has(f)))
const OTHER_SEARCHERS = new Set(['ag', 'ack', 'ack-grep', 'pt', 'sift'])
const DIFF_LONG = new Set(['--exclude', '--exclude-from', '--ignore-matching-lines', '--show-function-line', '--label', '--starting-file', '--width', '--ifdef', '--to-file', '--from-file', '--unified', '--context', '--tabsize', '--horizon-lines', '--line-format', '--old-line-format', '--new-line-format', '--unchanged-line-format', '--old-group-format', '--new-group-format', '--changed-group-format', '--unchanged-group-format', '--palette'])
const FD_LONG = new Set(['--and', '--extension', '--type', '--max-depth', '--min-depth', '--exact-depth', '--exclude', '--threads', '--color', '--size', '--changed-within', '--changed-before', '--change-newer-than', '--change-older-than', '--owner', '--base-directory', '--search-path', '--path-separator', '--ignore-file', '--max-results', '--format', '--batch-size'])
const TAR_LONG = new Set(['--file', '--directory', '--files-from', '--exclude-from', '--exclude', '--newer', '--after-date', '--label', '--owner', '--group', '--mode', '--mtime', '--transform', '--use-compress-program', '--blocking-factor', '--index-file', '--listed-incremental', '--suffix', '--volno-file', '--tape-length', '--rsh-command', '--info-script', '--format'])
const COPY_LONG = new Set(['--target-directory', '--suffix'])
const RSYNC_LONG = new Set(['--exclude', '--include', '--filter', '--rsh', '--rsync-path', '--log-file', '--files-from', '--password-file', '--link-dest', '--compare-dest', '--copy-dest', '--partial-dir', '--temp-dir', '--chown', '--chmod', '--usermap', '--groupmap', '--port', '--timeout', '--contimeout', '--bwlimit', '--max-size', '--min-size', '--block-size', '--backup-dir', '--suffix', '--out-format', '--info', '--debug', '--exclude-from', '--include-from', '--remote-option', '--modify-window'])
const FIND_EXEC = new Set(['-exec', '-execdir', '-ok', '-okdir'])
const FIND_FILE_OUTPUT = new Set(['-fprint', '-fprint0', '-fprintf', '-fls'])
const GCI_VALUES = ['path', 'literalpath', 'pspath', 'lp', 'filter', 'include', 'exclude', 'depth', 'attributes']
const COPY_ITEM_VALUES = ['path', 'literalpath', 'pspath', 'lp', 'destination', 'filter', 'include', 'exclude', 'credential', 'tosession', 'fromsession']
const COMPRESS_VALUES = ['path', 'literalpath', 'pspath', 'lp', 'destinationpath', 'compressionlevel']
const PATH_PARAMS = ['path', 'literalpath', 'pspath']
const COMMON_VALUES = ['erroraction', 'warningaction', 'informationaction', 'progressaction', 'errorvariable', 'warningvariable', 'informationvariable', 'outvariable', 'outbuffer', 'pipelinevariable', 'ea', 'infa', 'proga', 'ev', 'wv', 'iv', 'ov', 'ob', 'pv']
const ITEM_GETTERS = new Set(['get-item', 'gi', 'get-childitem', 'gci'])
const PATH_GETTERS = new Set(['resolve-path', 'rvpa', 'convert-path', 'cvpa'])
const JOIN_VALUES = ['path', 'childpath', 'additionalchildpath']

export function defaultKeyHomes(env: NodeJS.ProcessEnv = process.env): string[] {
  const homes = [homedir(), env.HOME, env.USERPROFILE].filter((h): h is string => typeof h === 'string' && h.length > 0)
  return [...new Set([...homes, ...homes.map(realHome)])]
}

function realHome(home: string): string {
  try {
    return realpathSync(home)
  } catch {
    return home
  }
}

export function keyFolders(homes: readonly string[], platform: string): KeyFolders {
  const windows = platform === 'win32'
  const rsct: string[][] = []
  const seen = new Set<string>()
  for (const home of homes) {
    const pieces = splitPath(`${home}/.rsct`, windows)
    if (pieces === null) continue
    const id = pieces.join('/')
    if (seen.has(id)) continue
    seen.add(id)
    rsct.push(pieces)
  }
  return { windows, homes: [...homes], rsct, keys: rsct.map((r) => [...r, 'keys']), near: new Map(), pieces: new Map(), far: new Map(), stays: new Map() }
}

export function namesKeyFolder(text: string): boolean {
  if (!MAY_NAME.test(text)) return false
  const t = text.split(KEY_READ_RULE).join(' ')
  return KEYS_PATH.test(t) || RSCT_HOME_KEYS.test(t) || (QUOTED_RSCT.test(t) && QUOTED_KEYS.test(t))
}

export function splitsKeyFolder(values: readonly string[]): boolean {
  let rsct = false
  let keys = false
  for (const value of values) {
    if (!MAY_SPLIT.test(value)) continue
    const w = value.replace(/\\/g, '/').replace(/\/+$/, '').replace(/[. ]+$/, '').toLowerCase()
    if (w === '.rsct' || w.endsWith('/.rsct')) rsct = true
    if (w === 'keys' || w.startsWith('keys/') || w === './keys' || w.startsWith('./keys/')) keys = true
  }
  return rsct && keys
}

export function reachesKeyFolder(value: string, base: string | undefined, folders: KeyFolders): boolean {
  if (!MAY_REACH.test(value) && !nearKeys(base, folders)) return false
  const at = cachedPiece(folders)
  return patternsOf(value, base, folders).some((p) => folders.keys.some((k) => within(p, k, at)))
}

function nearKeys(base: string | undefined, folders: KeyFolders): boolean {
  if (base === undefined) return false
  let near = folders.near.get(base)
  if (near === undefined) {
    near = insideRsctFolder(base, undefined, folders)
    folders.near.set(base, near)
  }
  return near
}

export function coversRsctFolder(value: string, base: string | undefined, folders: KeyFolders): boolean {
  const at = cachedPiece(folders)
  return patternsOf(value, base, folders).some((p) => folders.rsct.some((r) => upTo(p, r, at)) || folders.keys.some((k) => within(p, k, at)))
}

function insideRsctFolder(value: string, base: string | undefined, folders: KeyFolders): boolean {
  const at = cachedPiece(folders)
  return patternsOf(value, base, folders).some((p) => folders.rsct.some((r) => within(p, r, at)))
}

export function entersRsctFolder(value: string, base: string | undefined, folders: KeyFolders): boolean {
  return wordPaths(value, base, folders.homes).some((path) => {
    const pieces = splitPath(path, folders.windows)
    const at = cachedPiece(folders)
    return pieces !== null && folders.rsct.some((r) => within(pieces, r, (c) => (c !== '**' && DYNAMIC_PIECE.test(c) ? NOT_RSCT : at(c))))
  })
}

export function nextKeyBases(target: string, bases: ReadonlyArray<string | undefined>, folders: KeyFolders): string[] | null {
  const paths = [...new Set(bases.flatMap((b) => wordPaths(target, b, folders.homes)))]
  return paths.length > 0 ? paths : null
}

export function isOpaque(value: string): boolean {
  return /^[$%`]/.test(value) && HOME_PREFIX.exec(value) === null
}

export function isNullTarget(value: string): boolean {
  return NULL_TARGETS.has(value.toLowerCase())
}

export function pipedItemRoots(name: string, args: readonly string[], fed: readonly string[] | null = null): string[] | null {
  if (name === 'join-path') return joinedPath(powerShellScan(args, JOIN_VALUES))
  if (!ITEM_GETTERS.has(name) && !PATH_GETTERS.has(name) && name !== 'ls' && name !== 'dir') return null
  const roots = powerShellRoots(powerShellScan(args, GCI_VALUES))
  if (roots.length > 0) return roots
  if (fed !== null) return [...fed]
  return name === 'get-item' || name === 'gi' || PATH_GETTERS.has(name) ? null : ['.']
}

export function traversalOf(name: string, args: readonly string[], dialect: string, piped?: readonly string[]): Traversal | null {
  const powershell = dialect === 'powershell'
  const fed = (roots: string[]): string[] => (roots.length === 0 && piped !== undefined ? [...piped] : roots)
  if (GREP_FAMILY.has(name)) {
    const s = scan(args, GREP_SHORT, GREP_LONG)
    const always = name === 'ugrep' || name === 'ug' || name === 'rgrep'
    const recursive =
      always ||
      s.short.has('r') ||
      s.short.has('R') ||
      s.long.includes('--recursive') ||
      s.long.includes('--dereference-recursive') ||
      s.valued.some(([f, v]) => (f === '-d' || f === '--directories') && v === 'recurse')
    if (!recursive) return null
    return { roots: searchRoots(s, explicitPattern(s)), lists: false }
  }
  if (name === 'rg') {
    const s = scan(args, RG_SHORT, RG_LONG)
    const files = s.long.includes('--files')
    return { roots: searchRoots(s, files || explicitPattern(s)), lists: files }
  }
  if (OTHER_SEARCHERS.has(name)) {
    const values = name === 'ag' ? 'mGgp' : 'mGg'
    const readings = [args, countedArgs(args)].map((a) => scan(a, values, OTHER_LONG))
    const files = readings.some((s) => s.valued.some(([f]) => f === '-g')) || ((name === 'ack' || name === 'ack-grep') && readings[0]!.short.has('f'))
    return { roots: [...new Set(readings.flatMap((s) => searchRoots(s, files || s.valued.some(([f]) => f === '--match'))))], lists: files }
  }
  if (name === 'git') return gitTraversal(args)
  if (name === 'diff' || name === 'gdiff' || name === 'colordiff') {
    const s = scan(args, 'UCxXIFLSWD', DIFF_LONG)
    if (!s.short.has('r') && !s.long.includes('--recursive')) return null
    const files = s.valued.filter(([f]) => f === '--to-file' || f === '--from-file').map(([, v]) => v)
    return { roots: [...s.operands, ...files], lists: false }
  }
  if ((name === 'find' && !powershell) || name === 'gfind') return findTraversal(args)
  if (name === 'fd' || name === 'fdfind') return fdTraversal(args)
  if (name === 'tar' || name === 'bsdtar' || name === 'gtar') return tarTraversal(args)
  if (name === 'zip') {
    const s = scan(zipSources(args), 'bntPZsO', new Set())
    const recursive = s.short.has('r') || s.short.has('R') || s.long.includes('--recurse-paths') || s.long.includes('--recurse-patterns')
    const patterns = s.short.has('R') || s.long.includes('--recurse-patterns')
    return recursive ? { roots: patterns ? [...s.operands.slice(1), '.'] : s.operands.slice(1), lists: false } : null
  }
  if (name === '7z' || name === '7za' || name === '7zz' || name === '7zr') {
    const ops = args.filter((a) => !a.startsWith('-'))
    const recursive = args.some((a) => /^-r0?$/i.test(a))
    return ops[0] === 'a' || ops[0] === 'u' ? { roots: recursive ? ops.slice(2).map(wildcardParent) : ops.slice(2), lists: false } : null
  }
  if ((name === 'cp' && !powershell) || name === 'gcp') {
    const s = scan(args, 'tS', COPY_LONG)
    const recursive = s.short.has('r') || s.short.has('R') || s.short.has('a') || s.long.includes('--recursive') || s.long.includes('--archive')
    return recursive ? { roots: sources(s), lists: false } : null
  }
  if ((name === 'mv' && !powershell) || name === 'gmv') return { roots: sources(scan(args, 'tS', COPY_LONG)), lists: false }
  if (name === 'ln' || name === 'gln') {
    const s = scan(args, 'tS', COPY_LONG)
    return { roots: s.operands.length === 1 ? s.operands : sources(s), lists: false }
  }
  if (name === 'rsync') {
    const s = scan(args, 'efBTM', RSYNC_LONG)
    const recursive = s.short.has('r') || s.short.has('a') || s.long.includes('--recursive') || s.long.includes('--archive')
    return recursive ? { roots: s.operands.slice(0, -1).filter(isLocal), lists: false } : null
  }
  if (name === 'scp') {
    const s = scan(args, 'cFiJlmoPSDX', new Set())
    return s.short.has('r') ? { roots: s.operands.slice(0, -1).filter(isLocal), lists: false } : null
  }
  if (name === 'ditto') return { roots: scan(args, '', new Set(['--arch'])).operands.slice(0, -1), lists: false }
  if (name === 'get-childitem' || name === 'gci' || (powershell && (name === 'ls' || name === 'dir'))) {
    const p = powerShellScan(args, GCI_VALUES)
    const recursive = recurses(p, true) || p.named.some(([n]) => isPrefix(n, 'depth'))
    if (!recursive) return null
    const roots = fed(powerShellRoots(p)).map(wildcardParent)
    return { roots: roots.length > 0 ? roots : ['.'], lists: true }
  }
  if (name === 'copy-item' || name === 'cpi' || name === 'copy' || (powershell && name === 'cp')) {
    const p = powerShellScan(args, COPY_ITEM_VALUES)
    return recurses(p, false) ? { roots: fed(powerShellRoots(p)), lists: false } : null
  }
  if (name === 'move-item' || name === 'mi' || name === 'move' || (powershell && name === 'mv')) {
    return { roots: fed(powerShellRoots(powerShellScan(args, COPY_ITEM_VALUES))), lists: false }
  }
  if (name === 'compress-archive') return { roots: fed(powerShellRoots(powerShellScan(args, COMPRESS_VALUES))), lists: false }
  if (name === 'robocopy' || name === 'xcopy') {
    const positional = args.filter((a) => slashPieces(a) === null)
    const recursive = args.some((a) => slashPieces(a)?.some((x) => x === 's' || x === 'e' || x === 'mir') === true)
    return recursive && positional.length > 0 ? { roots: [wildcardParent(positional[0]!)], lists: false } : null
  }
  if (name === 'findstr') {
    const options = args.filter(isSlashOption)
    if (!options.some((o) => /^\/\/?[a-z]*s[a-z]*$/i.test(o))) return null
    const positional = args.filter((a) => !isSlashOption(a))
    const specs = options.some((o) => /^\/\/?[cg]:/i.test(o)) ? positional : positional.slice(1)
    const folders = options.filter((o) => /^\/\/?d:/i.test(o)).flatMap((o) => o.slice(o.indexOf(':') + 1).split(';'))
    return { roots: folders.length > 0 ? folders : specs.map(specRoot), lists: false }
  }
  if (name === 'dir' && !powershell) {
    if (!args.some((a) => slashPieces(a)?.includes('s') === true)) return null
    const positional = args.filter((a) => slashPieces(a) === null)
    return { roots: positional.length > 0 ? positional.map(wildcardParent) : ['.'], lists: true }
  }
  return null
}

function scan(args: readonly string[], shortValues: string, longValues: ReadonlySet<string>): Scan {
  const operands: string[] = []
  const short = new Set<string>()
  const long: string[] = []
  const valued: Array<[string, string]> = []
  for (let k = 0; k < args.length; k++) {
    const a = args[k]!
    if (a === '--') {
      operands.push(...args.slice(k + 1))
      break
    }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=')
      const name = eq === -1 ? a : a.slice(0, eq)
      long.push(name)
      if (eq !== -1) valued.push([name, a.slice(eq + 1)])
      else if (longValues.has(name) && k + 1 < args.length) valued.push([name, args[++k]!])
      continue
    }
    if (a.length > 1 && a.startsWith('-')) {
      const letters = a.slice(1)
      for (let j = 0; j < letters.length; j++) {
        const l = letters[j]!
        short.add(l)
        if (shortValues.includes(l)) {
          const attached = letters.slice(j + 1)
          if (attached.length > 0) valued.push([`-${l}`, attached])
          else if (k + 1 < args.length) valued.push([`-${l}`, args[++k]!])
          break
        }
      }
      continue
    }
    operands.push(a)
  }
  return { operands, short, long, valued }
}

function countedArgs(args: readonly string[]): string[] {
  const out: string[] = []
  for (let k = 0; k < args.length; k++) {
    const a = args[k]!
    if ((/^-[A-Za-z]*[ABCp]$/.test(a) || COUNTED_LONG.has(a)) && /^\d+$/.test(args[k + 1] ?? '')) out.push(`${a}=${args[++k]}`)
    else out.push(a)
  }
  return out
}

function zipSources(args: readonly string[]): string[] {
  let list = false
  return args.filter((a) => {
    if (a.startsWith('-')) list = /^(?:-[xi]|--exclude|--include)$/.test(a)
    return !list
  })
}

function explicitPattern(s: Scan): boolean {
  return s.valued.some(([f]) => f === '-e' || f === '-f' || f === '--regexp' || f === '--file')
}

function searchRoots(s: Scan, explicit: boolean): string[] {
  const roots = explicit ? s.operands : s.operands.slice(1)
  return roots.length > 0 ? roots : ['.']
}

function sources(s: Scan): string[] {
  return s.valued.some(([f]) => f === '-t' || f === '--target-directory') ? s.operands : s.operands.slice(0, -1)
}

function isLocal(p: string): boolean {
  return /^[a-zA-Z]:[\\/]/.test(p) || !/^[^\\/]*:/.test(p)
}

function gitTraversal(args: readonly string[]): Traversal | null {
  let k = 0
  let dir: string | undefined
  while (k < args.length && args[k]!.startsWith('-')) {
    const a = args[k]!
    if (a === '-C' && k + 1 < args.length) {
      const v = args[k + 1]!
      dir = dir === undefined || ROOTED.test(v) ? v : joinPath(dir, v)
    }
    if (/^-[Cc]$/.test(a) || a === '--git-dir' || a === '--work-tree' || a === '--namespace') k++
    k++
  }
  const t = gitVerb(args[k], args.slice(k + 1))
  return t === null || dir === undefined ? t : { ...t, roots: t.roots.map((r) => (ROOTED.test(r) ? r : joinPath(dir, r))) }
}

function gitVerb(verb: string | undefined, rest: readonly string[]): Traversal | null {
  const noIndex = rest.includes('--no-index')
  const others = rest.filter((a) => a !== '--no-index')
  if (verb === 'grep' && noIndex) {
    const s = scan(others, GREP_SHORT, GREP_LONG)
    return { roots: searchRoots(s, explicitPattern(s)), lists: false }
  }
  if (verb !== 'diff') return null
  const operands = scan(others, 'UlSO', DIFF_LONG).operands
  return noIndex || operands.length === 2 ? { roots: operands, lists: false } : null
}

function findTraversal(args: readonly string[]): Traversal {
  let k = 0
  const roots: string[] = []
  while (k < args.length && /^-(?:[HLPEXdsx]+|O\d*|D|f)$/.test(args[k]!)) {
    if (args[k] === '-f' && k + 1 < args.length) roots.push(args[k + 1]!)
    if (args[k] === '-D' || args[k] === '-f') k++
    k++
  }
  if (args[k] === '--') k++
  while (k < args.length && !/^[-(!)]/.test(args[k]!) && args[k] !== '\\(') roots.push(args[k++]!)
  return { roots: roots.length > 0 ? roots : ['.'], lists: !args.some((a) => FIND_EXEC.has(a) || FIND_FILE_OUTPUT.has(a)) }
}

function fdTraversal(args: readonly string[]): Traversal {
  const execAt = args.findIndex((a) => /^(?:-x|-X|--exec|--exec-batch)$/.test(a) || /^--exec(?:-batch)?=/.test(a))
  const end = execAt === -1 ? -1 : args.indexOf(';', execAt + 1)
  const s = scan(execAt === -1 ? args : [...args.slice(0, execAt), ...(end === -1 ? [] : args.slice(end + 1))], 'etdEjcSo', FD_LONG)
  const extra = s.valued.filter(([f]) => f === '--search-path' || f === '--base-directory').map(([, v]) => v)
  const roots = [...s.operands.slice(1), ...extra]
  return { roots: roots.length > 0 ? roots : ['.'], lists: execAt === -1 }
}

function nextDir(dir: string, value: string): string {
  return ROOTED.test(value) || dir === '.' ? value : joinPath(dir, value)
}

function tarTraversal(args: readonly string[]): Traversal | null {
  let creates = false
  let dir = '.'
  const roots: string[] = []
  let k = 0
  if (args.length > 0 && !args[0]!.startsWith('-')) {
    k = 1
    for (const l of args[0]!) {
      if ('cru'.includes(l)) creates = true
      if (l === 'C') {
        const v = args[k++]
        if (v !== undefined) dir = nextDir(dir, v)
      } else if ('fbTXN'.includes(l)) k++
    }
  }
  for (; k < args.length; k++) {
    const a = args[k]!
    if (a.startsWith('--')) {
      const eq = a.indexOf('=')
      const name = eq === -1 ? a : a.slice(0, eq)
      if (name === '--create' || name === '--append' || name === '--update') creates = true
      const value = eq !== -1 ? a.slice(eq + 1) : TAR_LONG.has(name) ? args[++k] : undefined
      if (name === '--directory' && value !== undefined) dir = nextDir(dir, value)
      continue
    }
    if (a.length > 1 && a.startsWith('-')) {
      const letters = a.slice(1)
      for (let j = 0; j < letters.length; j++) {
        const l = letters[j]!
        if ('cru'.includes(l)) creates = true
        if ('CfbTXN'.includes(l)) {
          const attached = letters.slice(j + 1)
          const value = attached.length > 0 ? attached : args[++k]
          if (l === 'C' && value !== undefined) dir = nextDir(dir, value)
          break
        }
      }
      continue
    }
    for (const form of braceForms(a) ?? [a]) roots.push(ROOTED.test(form) ? form : joinPath(dir, form))
  }
  return creates ? { roots, lists: false } : null
}

function powerShellScan(args: readonly string[], own: readonly string[]): PowerShellScan {
  const values = [...own, ...COMMON_VALUES]
  const named: Array<[string, string]> = []
  const switches: string[] = []
  const positional: string[] = []
  for (let k = 0; k < args.length; k++) {
    const a = args[k]!
    const m = /^-([A-Za-z][\w-]*)(?::(.*))?$/.exec(a)
    if (m === null) {
      positional.push(a)
      continue
    }
    const name = m[1]!.toLowerCase()
    if (m[2] !== undefined) named.push([name, m[2]])
    else if (values.some((v) => isPrefix(name, v)) && k + 1 < args.length) named.push([name, args[++k]!])
    else switches.push(name)
  }
  return { named, switches, positional }
}

function joinedPath(p: PowerShellScan): string[] | null {
  const named = (full: string): string | undefined => p.named.find(([n]) => isPrefix(n, full))?.[1]
  const parts = [named('path') ?? p.positional[0], named('childpath') ?? p.positional[named('path') === undefined ? 1 : 0], named('additionalchildpath')]
  const given = parts.filter((x): x is string => x !== undefined && x.length > 0)
  return given.length > 0 ? [given.join('/')] : null
}

function powerShellRoots(p: PowerShellScan): string[] {
  const values = p.named.filter(([n]) => n === 'lp' || PATH_PARAMS.some((v) => isPrefix(n, v))).map(([, v]) => v)
  if (values.length === 0 && p.positional.length > 0) values.push(p.positional[0]!)
  return values.flatMap((v) => v.split(',')).map((v) => v.trim().replace(/^(["'])([\s\S]*)\1$/, '$2')).filter((v) => v.length > 0)
}

function isPrefix(name: string, full: string): boolean {
  return name.length > 0 && full.startsWith(name)
}

function slashPieces(a: string): string[] | null {
  if (/^\/\/?[a-z](?:\/[a-z])+$/i.test(a)) return a.split('/').filter((x) => x.length > 0).map((x) => x.toLowerCase())
  return isSlashOption(a) ? [a.replace(/^\/\/?/, '').replace(/:[\s\S]*$/, '').toLowerCase()] : null
}

function isSlashOption(a: string): boolean {
  return /^\/\/?[A-Za-z?]+(?::.*)?$/.test(a)
}

function recurses(p: PowerShellScan, alias: boolean): boolean {
  const named = (n: string): boolean => isPrefix(n, 'recurse') || (alias && n === 's')
  return p.switches.some(named) || p.named.some(([n, v]) => named(n) && v.trim().toLowerCase() !== '$false')
}

function specRoot(spec: string): string {
  const s = spec.replace(/\\/g, '/')
  const at = s.lastIndexOf('/')
  const last = s.slice(at + 1)
  if (!/[*?]/.test(last)) return s
  return at === -1 ? '.' : at === 0 ? '/' : s.slice(0, at)
}

function wildcardParent(path: string): string {
  const at = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  if (!/[*?[]/.test(path.slice(at + 1))) return path
  const drive = /^[a-zA-Z]:/.test(path)
  if (at === -1) return drive ? path.slice(0, 2) : '.'
  return at === 0 || (at === 2 && drive) ? path.slice(0, at + 1) : path.slice(0, at)
}

function patternsOf(value: string, base: string | undefined, folders: KeyFolders): string[][] {
  if (base !== undefined && farFromRsct(base, folders) && staysUnder(value, folders)) return []
  const out: string[][] = []
  for (const path of wordPaths(value, base, folders.homes)) {
    const pieces = splitPath(path, folders.windows)
    if (pieces !== null) out.push(pieces)
  }
  return out
}

function farFromRsct(base: string, folders: KeyFolders): boolean {
  let far = folders.far.get(base)
  if (far === undefined) {
    const pieces = folders.windows && /^[\\/]mnt[\\/]*$/.test(base) ? null : splitPath(base, folders.windows)
    const at = cachedPiece(folders)
    far = pieces !== null && !folders.rsct.some((r) => upTo(pieces, r, at) || within(pieces, r, at))
    folders.far.set(base, far)
  }
  return far
}

function staysUnder(value: string, folders: KeyFolders): boolean {
  let stays = folders.stays.get(value)
  if (stays === undefined) {
    stays = pathForms(value).every((form) => !LEAVES_BASE.test(form) && !form.split(/[\\/]/).includes('..'))
    folders.stays.set(value, stays)
  }
  return stays
}

function cachedPiece(folders: KeyFolders): (c: string) => Piece {
  return (c) => {
    let piece = folders.pieces.get(c)
    if (piece === undefined) {
      piece = pieceOf(c)
      folders.pieces.set(c, piece)
    }
    return piece
  }
}

function wordPaths(value: string, base: string | undefined, homes: readonly string[]): string[] {
  if (value.length === 0 || value.length > MAX_PATH_CHARS || /[\r\n]/.test(value)) return []
  return pathForms(value).flatMap((v) => plainPaths(v, base, homes))
}

function pathForms(value: string): string[] {
  const forms = braceForms(value) ?? [value]
  const dotted = forms.flatMap((v) => dotForms(v) ?? [v])
  return dotted.length > MAX_BRACES ? forms : dotted
}

function dotForms(value: string): string[] | null {
  if (!DOT_GLOB.test(value)) return null
  let forms = ['']
  for (const part of value.split(/([\\/])/)) {
    const piece = part.startsWith('.') && GLOB_PIECE.test(part) ? pieceOf(part) : part
    const alts = piece instanceof RegExp ? [part, ...['..', '.'].filter((d) => piece.test(d))] : [part]
    forms = forms.flatMap((f) => alts.map((a) => f + a))
    if (forms.length > MAX_BRACES) return null
  }
  return forms
}

function plainPaths(value: string, base: string | undefined, homes: readonly string[]): string[] {
  const home = HOME_PREFIX.exec(value)
  if (home !== null) return homes.map((h) => `${h}/${value.slice(home[0].length)}`)
  const rsct = RSCT_PREFIX.exec(value)
  if (rsct !== null) return homes.map((h) => `${h}/.rsct/${value.slice(rsct[0].length)}`)
  if (/^[$%`]/.test(value)) return []
  const drive = base === undefined ? null : /^[a-zA-Z]:/.exec(base)
  if (drive !== null && /^[\\/](?![\\/])/.test(value) && !/^[\\/](?:mnt[\\/])?[a-zA-Z](?=$|[\\/])/.test(value)) return [`${drive[0]}${value}`]
  if (/^(?:[\\/]|[a-zA-Z]:[\\/])/.test(value)) return [value]
  return base === undefined ? [] : [joinPath(base, value)]
}

function braceForms(value: string): string[] | null {
  let forms = [value]
  for (let grew = false; ; grew = true) {
    const next: string[] = []
    for (const form of forms) {
      next.push(...(leadingBraces(form) ?? [form]))
      if (next.length > MAX_BRACES) return null
    }
    if (next.length === forms.length) return grew ? forms : null
    forms = next
  }
}

function leadingBraces(value: string): string[] | null {
  if (!value.startsWith('{')) return null
  let depth = 0
  const cuts: number[] = []
  for (let i = 0; i < value.length; i++) {
    const c = value[i]
    if (c === '{') depth++
    else if (c === ',' && depth === 1) cuts.push(i)
    else if (c === '}' && --depth === 0) {
      if (cuts.length === 0 || cuts.length >= MAX_BRACES) return null
      const rest = value.slice(i + 1)
      return [1, ...cuts.map((k) => k + 1)].map((from, n) => value.slice(from, n < cuts.length ? cuts[n] : i) + rest)
    }
  }
  return null
}

function joinPath(base: string, rest: string): string {
  return /[\\/]$/.test(base) ? `${base}${rest}` : `${base}/${rest}`
}

function splitPath(path: string, windows: boolean): string[] | null {
  if (path.length > MAX_PATH_CHARS) return null
  let p = path.replace(/\\/g, '/')
  if (windows) p = p.replace(/^\/mnt\/([a-zA-Z])(?=\/|$)/, '$1:').replace(/^\/([a-zA-Z])(?=\/|$)/, '$1:')
  let root: string
  let rest: string
  const drive = /^([a-zA-Z]):(?=\/|$)/.exec(p)
  if (drive !== null) {
    root = `${drive[1]!.toLowerCase()}:`
    rest = p.slice(2)
  } else if (windows && p.startsWith('//')) {
    root = '//'
    rest = p.slice(2)
  } else if (p.startsWith('/')) {
    root = windows ? '?:' : ''
    rest = p.slice(1)
  } else return null
  const out = [root]
  for (const c of rest.split('/')) {
    if (c === '' || c === '.') continue
    if (c === '..') {
      if (out.length > 1) out.pop()
      continue
    }
    const t = c.replace(/[. ]+$/, '')
    out.push((t.length > 0 ? t : c).toLowerCase())
    if (out.length > MAX_PIECES) return null
  }
  return out
}

function pieceOf(c: string): Piece {
  if (c === '**') return '**'
  const s = (DYNAMIC_PIECE.test(c) ? fixedPart(c) : c).replace(/\{\}/g, '*')
  if (!GLOB_PIECE.test(s)) return s
  try {
    return new RegExp(`^${globSource(s)}$`, 'is')
  } catch {
    return /^.*$/s
  }
}

function fixedPart(c: string): string {
  const s = c.replace(DYNAMIC_SPAN, '*')
  return /[$`]/.test(s) ? '*' : s
}

function globSource(s: string): string {
  let out = ''
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!
    if (ch === '*') out += '.*'
    else if (ch === '?') out += '.'
    else if (ch === '[') {
      const end = s.indexOf(']', i + 2)
      if (end === -1) {
        out += '\\['
        continue
      }
      let body = s.slice(i + 1, end)
      if (body.startsWith('!')) body = `^${body.slice(1)}`
      out += `[${body.replace(/\\/g, '\\\\')}]`
      i = end
    } else if (ch === '{') {
      const end = closingBrace(s, i)
      if (end === -1) {
        out += '\\{'
        continue
      }
      out += `(?:${splitTop(s.slice(i + 1, end)).map(globSource).join('|')})`
      i = end
    } else out += ch.replace(/[.+^$()|\\\]}]/g, '\\$&')
  }
  return out
}

function closingBrace(s: string, at: number): number {
  let depth = 0
  for (let i = at; i < s.length; i++) {
    if (s[i] === '{') depth++
    else if (s[i] === '}' && --depth === 0) return i
  }
  return -1
}

function splitTop(s: string): string[] {
  const parts: string[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '{') depth++
    else if (s[i] === '}') depth--
    else if (s[i] === ',' && depth === 0) {
      parts.push(s.slice(start, i))
      start = i + 1
    }
  }
  parts.push(s.slice(start))
  return parts
}

function pieceMatches(p: Piece, name: string): boolean {
  if (p === '**') return true
  return typeof p === 'string' ? p === name : p.test(name)
}

function within(p: readonly string[], t: string[], at: (c: string) => Piece, pi = 0, ti = 0): boolean {
  if (ti === t.length) return true
  if (pi === p.length) return false
  const piece = at(p[pi]!)
  if (piece === '**') return within(p, t, at, pi + 1, ti) || within(p, t, at, pi, ti + 1)
  return pieceMatches(piece, t[ti]!) && within(p, t, at, pi + 1, ti + 1)
}

function upTo(p: readonly string[], t: string[], pieceAt: (c: string) => Piece): boolean {
  const failed = new Set<number>()
  const go = (pi: number, ti: number): boolean => {
    if (pi === p.length) return true
    const at = pi * (t.length + 1) + ti
    if (failed.has(at)) return false
    const piece = pieceAt(p[pi]!)
    const ok = piece === '**' ? go(pi + 1, ti) || (ti < t.length && go(pi, ti + 1)) : ti < t.length && pieceMatches(piece, t[ti]!) && go(pi + 1, ti + 1)
    if (!ok) failed.add(at)
    return ok
  }
  return go(0, 0)
}

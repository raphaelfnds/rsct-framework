import { cmdCommandText, cmdLines, cmdReadings, DENY_SLOW, splitWindowsCommandLine, START_VALUE_SWITCHES, type CmdSource } from './cmd-reading.js'
import { spawnGitSync } from './git-launch.js'
import { coversRsctFolder, defaultKeyHomes, entersRsctFolder, isNullTarget, isOpaque, keyFolders, namesKeyFolder, nextKeyBases, pipedItemRoots, reachesKeyFolder, splitsKeyFolder, traversalOf, type KeyFolders } from './key-folder-guard.js'
import { helperUrl } from './git-url.js'
import { createHash } from 'node:crypto'
import { accessSync, constants, existsSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, posix, resolve } from 'node:path'
import {
  EXEC_RUNNERS,
  MANAGERS,
  PACKAGE_FILE_NAME,
  defaultPackageLister,
  defaultPackageReader,
  findUp,
  parsePackage,
  planExecRunner,
  planManager,
  repoRoot,
  resolveFolder,
  scriptTexts,
  type Manager,
  type ManagerPlan,
  type PackageLister,
  type PackageListing,
  type PackageReader,
} from './package-scripts.js'
import {
  ARTISAN_GLOBAL_VALUES,
  ARTISAN_REFUSE,
  ARTISAN_TESTS,
  containerCommandAt,
  containerDataLoss,
  DB_CLIENTS,
  DJANGO_READ_FLAGS,
  DJANGO_REFUSE,
  LARAVEL_TEST,
  MIGRATION_TOOLS,
  mongoVerdict,
  PG_RESTORE_TO_DATABASE,
  railsTaskChangesDatabase,
  redisVerdict,
  REPL_COMMANDS,
  skipOptions,
  SQLITE_READ_DOT,
  statementVerdict,
  toolSubVerdict,
  WRANGLER_D1,
  WRITE_PROGRAMS,
  type ClientSpec,
  type DbVerdict,
} from './database-guard.js'

export type ShellDialect = 'bash' | 'powershell'

export type TerminalVerdict = { verdict: 'allow' } | { verdict: 'deny'; reason: string }

export type AliasLookup = { found: true; value: string } | { found: false } | { error: string }

export type AliasResolver = (name: string, gitDir: string | null, cwd: string | undefined, timeoutMs: number) => AliasLookup

export interface JudgeOptions {
  dialect?: ShellDialect
  cwd?: string
  resolveAlias?: AliasResolver
  aliasBudgetMs?: number
  workBudgetMs?: number
  now?: () => number
  readPackage?: PackageReader
  listPackages?: PackageLister
  database?: boolean
  databaseTestGuard?: boolean
  platform?: string
  homes?: readonly string[]
}

const BLOCKED_GIT_VERBS: ReadonlyMap<string, string> = new Map([
  ['commit', 'rsct_request_commit'],
  ['push', 'rsct_request_push'],
  ['merge', 'rsct_request_merge'],
  ['rebase', 'rsct_request_rebase'],
  ['cherry-pick', 'rsct_request_commit'],
  ['revert', 'rsct_request_commit'],
  ['am', 'rsct_request_commit'],
  ['commit-tree', 'rsct_request_commit'],
  ['filter-branch', 'rsct_request_commit'],
  ['fast-import', 'rsct_request_commit'],
  ['quiltimport', 'rsct_request_commit'],
  ['replay', 'rsct_request_rebase'],
  ['pull', 'rsct_request_merge'],
])

const RECOVERY_VERBS = new Set(['merge', 'rebase', 'cherry-pick', 'revert', 'am'])
const RECOVERY_FLAGS = new Set(['--abort', '--quit', '--continue', '--skip'])

const GIT_VALUE_OPTIONS = new Set(['-c', '--git-dir', '--work-tree', '--namespace', '--config-env', '--super-prefix', '--list-cmds', '--attr-source'])
const GIT_GLOBAL_FLAGS = new Set([
  '-p', '-P', '--paginate', '--no-pager', '--bare', '--no-replace-objects', '--no-lazy-fetch', '--no-optional-locks',
  '--no-advice', '--literal-pathspecs', '--glob-pathspecs', '--noglob-pathspecs', '--icase-pathspecs', '--exec-path',
  '--html-path', '--man-path', '--info-path', '-v', '--version', '-h', '--help',
])
const START_PROCESS = new Set(['start-process', 'saps', 'start'])
const START_PROCESS_PARAMS: ReadonlyMap<string, 'program' | 'arguments' | 'value' | 'switch'> = new Map([
  ['filepath', 'program'], ['pspath', 'program'], ['path', 'program'],
  ['argumentlist', 'arguments'], ['args', 'arguments'],
  ['workingdirectory', 'value'], ['windowstyle', 'value'], ['verb', 'value'], ['credential', 'value'], ['environment', 'value'],
  ['redirectstandardinput', 'value'], ['redirectstandardoutput', 'value'], ['redirectstandarderror', 'value'],
  ['erroraction', 'value'], ['warningaction', 'value'], ['informationaction', 'value'], ['progressaction', 'value'],
  ['errorvariable', 'value'], ['warningvariable', 'value'], ['informationvariable', 'value'], ['outvariable', 'value'],
  ['outbuffer', 'value'], ['pipelinevariable', 'value'],
  ['loaduserprofile', 'switch'], ['lup', 'switch'], ['nonewwindow', 'switch'], ['nnw', 'switch'], ['passthru', 'switch'],
  ['wait', 'switch'], ['usenewenvironment', 'switch'], ['verbose', 'switch'], ['debug', 'switch'], ['whatif', 'switch'],
  ['confirm', 'switch'],
])
const WRAPPERS = new Set(['sudo', 'doas', 'env', 'command', 'exec', 'nohup', 'time', 'nice', 'xargs', 'builtin'])
const RUNNERS = new Set([...WRAPPERS, 'timeout', 'busybox', 'stdbuf', 'ionice', 'chrt', 'taskset'])
const POWERSHELL_INVOKE = new Set(['&', '.'])

function isRunnerName(name: string, dialect: ShellDialect): boolean {
  return RUNNERS.has(name) || (dialect === 'powershell' && POWERSHELL_INVOKE.has(name))
}
const RUNNER_VALUE_OPTIONS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['sudo', new Set(['-u', '-g', '-C', '-D', '-h', '-p', '-r', '-t', '-U', '-T', '--user', '--group', '--chdir', '--host', '--prompt', '--role', '--type', '--other-user', '--close-from', '--command-timeout'])],
  ['doas', new Set(['-u', '-C'])],
  ['nice', new Set(['-n', '--adjustment'])],
  ['xargs', new Set(['-I', '-n', '-L', '-P', '-s', '-d', '-E', '-a', '--max-args', '--max-lines', '--max-procs', '--max-chars', '--delimiter', '--eof', '--arg-file', '--process-slot-var'])],
  ['time', new Set(['-o', '-f', '--output', '--format'])],
  ['timeout', new Set(['-s', '-k', '--signal', '--kill-after'])],
  ['env', new Set(['-u', '--unset', '-C', '--chdir', '-S', '--split-string'])],
  ['ionice', new Set(['-c', '-n', '-p', '-P', '-u', '--class', '--classdata'])],
  ['stdbuf', new Set(['-i', '-o', '-e'])],
])
const RUNNER_POSITIONALS: ReadonlyMap<string, number> = new Map([['timeout', 1], ['taskset', 1], ['chrt', 1]])
const SHELL_KEYWORDS = new Set(['if', 'then', 'elif', 'else', 'do', 'while', 'until', '!'])
const POWERSHELL_VALUE_OPTIONS = [
  'executionpolicy', 'windowstyle', 'inputformat', 'outputformat', 'version', 'psconsolefile',
  'configurationname', 'workingdirectory', 'custompipename', 'settingsfile',
]
const POWERSHELL_VALUE_ALIASES = new Set(['ep', 'ex', 'w', 'wd', 'v'])
const INTERPRETER_VALUE_OPTIONS = new Set(['-X', '-W', '-r', '--require', '--import', '--loader', '--experimental-loader', '--input-type', '-C', '--conditions', '--title', '--disable-warning'])
const GH_VALUE_OPTIONS = new Set(['-R', '--repo', '--hostname'])

const GIT_BUILTINS = new Set(
  (
    'add am annotate apply archive backfill bisect blame branch bugreport bundle cat-file check-attr check-ignore ' +
    'check-mailmap check-ref-format checkout checkout-index cherry cherry-pick citool clean clone column commit ' +
    'commit-graph commit-tree config count-objects credential credential-cache credential-store describe diagnose ' +
    'diff diff-files diff-index diff-pairs diff-tree difftool fast-export fast-import fetch fetch-pack filter-branch ' +
    'fmt-merge-msg for-each-ref for-each-repo format-patch fsck fsck-objects gc get-tar-commit-id grep gui ' +
    'hash-object help hook http-backend http-fetch http-push imap-send index-pack init init-db instaweb ' +
    'interpret-trailers last-modified log ls-files ls-remote ls-tree mailinfo mailsplit maintenance merge merge-base ' +
    'merge-file merge-index merge-one-file merge-tree mergetool mktag mktree multi-pack-index mv name-rev notes ' +
    'pack-objects pack-redundant pack-refs patch-id prune prune-packed pull push quiltimport range-diff read-tree ' +
    'rebase receive-pack reflog refs remote repack replace replay repo request-pull rerere reset restore rev-list ' +
    'rev-parse revert rm scalar send-email send-pack sh-i18n sh-setup shortlog show show-branch show-index show-ref ' +
    'sparse-checkout stage stash status stripspace submodule switch symbolic-ref tag unpack-file unpack-objects ' +
    'update-index update-ref update-server-info upload-archive upload-pack var verify-commit verify-pack verify-tag ' +
    'version whatchanged worktree write-tree'
  ).split(' '),
)

const POSIX_SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'mksh', 'ash', 'fish', 'csh', 'tcsh', 'yash', 'posh'])
const POWERSHELLS = new Set(['powershell', 'pwsh', 'powershell_ise'])
const DISTRO_LAUNCHERS = /^(ubuntu[\d.]*|debian|kali|kali-linux|opensuse[\w.-]*|sles[\w.-]*|fedora[\w.-]*|alpine|oraclelinux[\w.-]*|almalinux[\w.-]*)$/
const WSL_VALUE_OPTIONS = new Set(['-d', '--distribution', '-u', '--user', '--cd', '--shell-type', '--distribution-id'])
const WSL_LATER_VALUE_OPTIONS = new Set([...WSL_VALUE_OPTIONS, '--parent-console'])
const WSL_GUID = /^\{?[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\}?$/
const SSH_VALUE_OPTIONS = new Set(['-b', '-c', '-D', '-E', '-e', '-F', '-I', '-i', '-J', '-L', '-l', '-m', '-O', '-o', '-p', '-Q', '-R', '-S', '-W', '-w', '-B'])
type CodeFlag = { separate: RegExp; attached: RegExp; switches?: RegExp }
const NODE_CODE_FLAG: CodeFlag = { separate: /^(-e|--eval|-p|--print|-pe|-ep)$/, attached: /^--(?:eval|print)=(.*)$/s }
const PYTHON_CODE_FLAG: CodeFlag = {
  separate: /^-[bBdEhiIOPqsSuvVxR]*c$/,
  attached: /^-[bBdEhiIOPqsSuvVxR]*c(.+)$/s,
  switches: /^-[bBdEhiIOPqsSuvVxR]+$/,
}
const INTERPRETER_FLAGS: ReadonlyMap<string, CodeFlag> = new Map([
  ['node', NODE_CODE_FLAG],
  ['nodejs', NODE_CODE_FLAG],
  ['bun', NODE_CODE_FLAG],
  ['tsx', NODE_CODE_FLAG],
  ['ts-node', NODE_CODE_FLAG],
  ['python', PYTHON_CODE_FLAG],
  ['python3', PYTHON_CODE_FLAG],
  ['python2', PYTHON_CODE_FLAG],
  ['py', PYTHON_CODE_FLAG],
  ['pythonw', PYTHON_CODE_FLAG],
  ['perl', { separate: /^-[acnpstTuUvwWXl0-9fg]*[eE]$/, attached: /^-[acnpstTuUvwWXl0-9fg]*[eE](.+)$/s, switches: /^-[acnpstTuUvwWXl0-9fg]+$/ }],
  ['ruby', { separate: /^-[acdlnpsSvwyU0-9]*e$/, attached: /^-[acdlnpsSvwyU0-9]*e(.+)$/s, switches: /^-[acdlnpsSvwyU0-9]+$/ }],
  ['php', { separate: /^-r$/, attached: /^-r(.+)$/s, switches: /^-[aChHiqsvw]+$/ }],
])
const PHP_LONG_VALUES = /^--(?:define|php-ini|zend-extension)$/
const PHP_ALL_SWITCHES: CodeFlag = { separate: /^-r$/, attached: /^-r(.+)$/s, switches: /^-[aChHielmnqsvw]+$/ }
const SU_COMMAND_FLAG: CodeFlag = {
  separate: /^(-[a-zA-Z]*c|--command|--session-command)$/,
  attached: /^(?:-[a-zA-Z]*?c|--command=|--session-command=)(.+)$/s,
}
const ENV_SPLIT_FLAG: CodeFlag = { separate: /^(-[a-zA-Z0]*S|--split-string)$/, attached: /^(?:-[a-zA-Z0]*?S|--split-string=)(.+)$/s }
const STDIN_SCRIPTS = new Set(['-', '/dev/stdin', '/dev/fd/0', '/proc/self/fd/0'])
const BASH_QUOTED_ESCAPES = new Set(['$', '`', '"', '\\'])
const BASH_FOLDER_CHANGES = new Set(['cd', 'pushd', 'popd', 'chdir'])
const POWERSHELL_FOLDER_CHANGES = new Set(['cd', 'chdir', 'sl', 'set-location', 'pushd', 'push-location', 'popd', 'pop-location'])
const READ_ONLY_PROGRAMS = new Set([
  'cat', 'head', 'tail', 'less', 'more', 'grep', 'egrep', 'fgrep', 'zgrep', 'rg', 'ag', 'ack', 'jq', 'wc', 'diff', 'cmp',
  'ls', 'dir', 'stat', 'file', 'sha256sum', 'sha1sum', 'sha512sum', 'md5sum', 'shasum', 'cksum', 'echo', 'printf', 'test',
  '[', '[[', 'type', 'realpath', 'readlink', 'basename', 'dirname', 'get-content', 'gc', 'select-string', 'sls', 'test-path',
  'get-item', 'gi', 'get-childitem', 'gci', 'get-filehash', 'write-output', 'write-host', 'convertfrom-json',
])
const GIT_READ_VERBS = new Set(['add', 'diff', 'show', 'log', 'status', 'blame', 'annotate', 'ls-files', 'ls-tree', 'grep', 'check-ignore', 'check-attr', 'cat-file', 'rev-parse', 'shortlog', 'whatchanged'])
const COPY_PROGRAMS = new Set(['cp', 'copy', 'copy-item', 'cpi', 'rsync', 'install', 'ln', 'mv', 'move', 'move-item', 'mi', 'scp'])

const VERBS_PATTERN = 'commit-tree|commit|push|merge|rebase|cherry-pick|revert|am|pull|filter-branch|fast-import|quiltimport|replay'
const VALUE_OPTIONS_PATTERN = ['-C', ...GIT_VALUE_OPTIONS].join('|')
const FLAG_TOKEN = String.raw`-[\w.=:/-]+`
const VALUE_TOKEN = String.raw`(?:"[^"]*"|'[^']*'|[^\s"'])+`
const QUOTE = String.raw`["'\x60]`
const NOT_QUOTE = String.raw`[^"'\x60]`
const CODE_GIT_TEXT = new RegExp(
  String.raw`\bgit(?:\.exe)?\s+(?:${FLAG_TOKEN}\s+|(?<=(?:^|\s)(?:${VALUE_OPTIONS_PATTERN})\s+)(?!${FLAG_TOKEN}\s)${VALUE_TOKEN}\s+)*(${VERBS_PATTERN})(?![\w-])`,
  'i',
)
const CODE_GIT_ARGV = new RegExp(
  String.raw`${QUOTE}git(?:\.exe)?${QUOTE}\s*,\s*(?:\{[^}]*?\bargs\s*:\s*)?(?:\[\s*)?` +
    String.raw`(?:${QUOTE}-${NOT_QUOTE}*${QUOTE}\s*,\s*|(?<=${QUOTE}(?:${VALUE_OPTIONS_PATTERN})${QUOTE}\s*,\s*)(?!${QUOTE}-)(?:${QUOTE}${NOT_QUOTE}*${QUOTE}|[\w.$]+)\s*,\s*)*` +
    String.raw`${QUOTE}(${VERBS_PATTERN})${QUOTE}`,
  'i',
)
const CODE_GH_MERGE = /\bgh(?:\.exe)?\s+(?:-\S+\s+|(?<=(?:^|\s)-\S+\s+)(?!-)\S+\s+)*pr\s+merge\b/i
const CODE_GH_ARGV = new RegExp(
  `["'\`]gh(?:\\.exe)?["'\`]\\s*,\\s*(?:\\[\\s*)?(?:["'\`][^"'\`]*["'\`]\\s*,\\s*)*?["'\`]pr["'\`]\\s*,\\s*(?:["'\`]-[^"'\`]*["'\`]\\s*,\\s*)*["'\`]merge["'\`]`,
  'i',
)
const HOOKS_OFF_KEY = /disableallhooks/i
const DATABASE_SWITCH_KEY = /database_(?:test_)?guard/i

const MAX_DEPTH = 8
const MAX_ALIAS_DEPTH = 5
const DEFAULT_ALIAS_BUDGET_MS = 3000
const WORK_BUDGET_MS = 5000
export const MAX_COMMAND_BYTES = 64 * 1024
export const MAX_CMD_READING_BYTES = 16 * 1024 * 1024
const MAX_LINE_ENV_VALUES = 64
const MAX_KEY_ITEMS = 64
const MAX_POWERSHELL_ASSIGNS = 64
const MAX_KEY_CHARS = 4096
export const MAX_COMMAND_WORDS = 2048
const MAX_FOLDER_LENGTH = 4096

type Token =
  | { kind: 'word'; value: string; keyValue?: string; expansion: boolean; glob?: true; spliced?: true; member?: true; chained?: true; quoted?: true; listed?: true; redirect?: true; stdin?: true; side?: true; procsub?: true; string?: true }
  | { kind: 'sep'; pipe?: true; opens?: number; closes?: number; blocks?: number; unblocks?: number; call?: true }
  | { kind: 'body'; text: string; via: 'heredoc' | 'herestring' }

interface Lexed {
  tokens: Token[]
  nested: Array<{ text: string; dialect: ShellDialect; piped?: true; at: number }>
}

interface Command {
  tokens: Token[]
  piped: boolean
  opens: number
  closes: number
  from: number
  called?: true
  fed?: true
  feed?: Input
  assigned?: true
  blocks?: number
  unblocks?: number
}

interface Folder {
  start: string | undefined
  current: string | undefined
  stack: Array<string | undefined>
  keyBases?: string[]
  keyStack?: Array<string[] | undefined>
}

interface ScriptUnit {
  wrote: Set<string>
  wroteUnknown: boolean
}

interface PackageState {
  read: PackageReader
  list: PackageLister
  memo: Map<string, TerminalVerdict | null>
  lists: Map<string, PackageListing>
  bytes: number
  readBytes: number
  running: string[]
  ids: Map<string, number>
  idsOf: WeakMap<object, { full?: number; script?: number }>
}

interface Ctx {
  depth: number
  aliasDepth: number
  cwd: string | undefined
  resolveAlias: AliasResolver
  deadline: number
  workDeadline: number
  now: () => number
  folder: Folder
  unit: ScriptUnit
  pkg: PackageState
  database: boolean
  databaseTestGuard: boolean
  units: readonly ShellUnit[]
  input?: Input
  late: { verdict: TerminalVerdict | null }
  platform: string
  hostDialect: ShellDialect
  foreign?: Foreign
  foreignAt?: { folder: string | undefined; units: number }
  reading?: 'guessed'
  keyFolders: KeyFolders
  feeds?: true
  captured?: true
  pipeRoots?: string[]
  blockItems?: string[]
}

type Foreign = 'wsl' | 'ssh'

function inForeign(ctx: Ctx, kind: Foreign): Ctx {
  if (ctx.foreign === 'ssh' || ctx.foreign === kind) return ctx
  return { ...ctx, foreign: kind, foreignAt: { folder: kind === 'ssh' ? undefined : ctx.folder.current, units: ctx.units.length } }
}

function enterableFolder(path: string): boolean {
  try {
    if (!statSync(path).isDirectory()) return false
    accessSync(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

function movedUnderMarker(ctx: Ctx): boolean {
  return ctx.units.slice(ctx.foreignAt?.units ?? 0).some((u) => u.words.split(/\s+/).some((w) => POWERSHELL_FOLDER_CHANGES.has(w.toLowerCase())))
}

const WSL_BASH_PATH = /(?:^|\/)(?:system32|sysnative)\/bash(?:\.exe)?$/i

function isWslBash(word: string, name: string, dialect: ShellDialect, ctx: Ctx): boolean {
  if (name !== 'bash') return false
  if (WSL_BASH_PATH.test(posix.normalize(word.replace(/\\/g, '/')))) return true
  return ctx.platform === 'win32' && ctx.hostDialect === 'powershell' && !/[\\/]/.test(word)
}

interface Input {
  pipe: boolean
  file: boolean
  bodies: readonly string[]
  script?: true
}

interface ShellUnit {
  text: string
  dialect: ShellDialect
  words: string
  chain?: true
  arithmetic?: true
}

const ALLOW: TerminalVerdict = { verdict: 'allow' }

function deny(reason: string): TerminalVerdict {
  return { verdict: 'deny', reason }
}

function isDeny(v: TerminalVerdict): v is { verdict: 'deny'; reason: string } {
  return v.verdict === 'deny'
}

export function decodeUnicodeEscapes(text: string): string {
  return text.replace(/\\u([0-9a-fA-F]{4})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
}

export function programName(word: string): string {
  const last = word.split(/[\\/]/).pop() ?? word
  return last.toLowerCase().replace(/\.(exe|cmd|bat|com|ps1)$/, '')
}

type Heredoc = { delim: string; strip: boolean; quoted: boolean }

function readHeredocStart(text: string, from: number): { heredoc: Heredoc | null; end: number } {
  let j = from
  const strip = text[j] === '-'
  if (strip) j++
  while (text[j] === ' ' || text[j] === '\t') j++
  const m = /^(?:'([^']*)'|"([^"]*)"|\\?([^\s;&|<>()]+))/.exec(text.slice(j))
  if (!m) return { heredoc: null, end: j }
  return { heredoc: { delim: (m[1] ?? m[2] ?? m[3] ?? '').replace(/["'\\]/g, ''), strip, quoted: /['"\\]/.test(m[0]) }, end: j + m[0].length }
}

function readHeredocBody(text: string, from: number, h: Heredoc): { body: string; end: number } {
  const lines: string[] = []
  let i = from
  while (i < text.length) {
    const nl = text.indexOf('\n', i)
    const raw = nl === -1 ? text.slice(i) : text.slice(i, nl)
    i = nl === -1 ? text.length : nl + 1
    const line = raw.replace(/\r$/, '')
    if ((h.strip ? line.replace(/^\t+/, '') : line) === h.delim) break
    lines.push(line)
  }
  return { body: lines.join('\n'), end: i }
}

function readBalanced(text: string, start: number, open: string, close: string): { inner: string; end: number } {
  let depth = 1
  let i = start
  const pending: Heredoc[] = []
  while (i < text.length) {
    const c = text[i]!
    if (c === '\\') {
      i += 2
      continue
    }
    if (c === '<' && text[i + 1] === '<') {
      const heredoc = readHeredocStart(text, i + 2)
      if (heredoc.heredoc) pending.push(heredoc.heredoc)
      i = heredoc.end
      continue
    }
    if (open === '(' && c === '(' && text[i + 1] === '(') {
      const arithmetic = readBalanced(text, i + 2, '(', ')')
      i = text[arithmetic.end] === ')' ? arithmetic.end + 1 : arithmetic.end
      continue
    }
    if (c === '\n' && pending.length > 0) {
      i++
      while (pending.length > 0) i = readHeredocBody(text, i, pending.shift()!).end
      continue
    }
    if (c === "'") {
      const j = text.indexOf("'", i + 1)
      i = j === -1 ? text.length : j + 1
      continue
    }
    if (c === '"') {
      i = skipDoubleQuoted(text, i + 1)
      continue
    }
    if (c === open) depth++
    else if (c === close) {
      depth--
      if (depth === 0) return { inner: text.slice(start, i), end: i + 1 }
    }
    i++
  }
  return { inner: text.slice(start), end: text.length }
}

function skipDoubleQuoted(text: string, from: number): number {
  let i = from
  while (i < text.length) {
    const c = text[i]!
    if (c === '\\' || c === '`') {
      i += 2
      continue
    }
    if (c === '$' && text[i + 1] === '(') {
      i = readBalanced(text, i + 2, '(', ')').end
      continue
    }
    if (c === '"') return i + 1
    i++
  }
  return text.length
}

function readBacktick(text: string, start: number): { inner: string; end: number } {
  let i = start
  let inner = ''
  while (i < text.length) {
    const c = text[i]!
    if (c === '\\' && i + 1 < text.length) {
      inner += text[i + 1]
      i += 2
      continue
    }
    if (c === '`') return { inner, end: i + 1 }
    inner += c
    i++
  }
  return { inner, end: text.length }
}

const ANSI_SIMPLE: Record<string, string> = { n: '\n', t: '\t', r: '\r', a: '\x07', b: '\b', e: '\x1b', E: '\x1b', f: '\f', v: '\v' }

function ansiEscape(text: string, at: number): { value: string; end: number } {
  const e = text[at]!
  if (e in ANSI_SIMPLE) return { value: ANSI_SIMPLE[e]!, end: at + 1 }
  const rest = text.slice(at)
  const hex = /^x([0-9a-fA-F]{1,2})/.exec(rest) ?? /^u([0-9a-fA-F]{1,4})/.exec(rest) ?? /^U([0-9a-fA-F]{1,8})/.exec(rest)
  if (hex) return { value: String.fromCodePoint(Math.min(parseInt(hex[1]!, 16), 0x10ffff)), end: at + hex[0].length }
  const oct = /^[0-7]{1,3}/.exec(rest)
  if (oct) return { value: String.fromCharCode(parseInt(oct[0], 8)), end: at + oct[0].length }
  const ctrl = /^c(.)/.exec(rest)
  if (ctrl) return { value: String.fromCharCode(ctrl[1]!.charCodeAt(0) & 0x1f), end: at + 2 }
  return { value: e, end: at + 1 }
}

function chainsAmpersand(text: string, at: number): boolean {
  let n = 0
  while (text[at - 1 - n] === '&') n++
  return n % 2 === 1
}

function isArithmetic(text: string, at: number, dialect: ShellDialect): boolean {
  if (dialect === 'powershell' || text[at + 2] !== '(') return false
  const { end } = readBalanced(text, at + 3, '(', ')')
  return text[end] === ')' || end >= text.length
}

function arithmeticReading(text: string, at: number, end: number, dialect: ShellDialect): string[] {
  return text[at + 2] === '(' ? substitutionsIn(text.slice(at + 1, end), dialect) : []
}

function substitutionsIn(text: string, dialect: ShellDialect): string[] {
  const older = olderSubstitutionsIn(text, dialect)
  const seen = new Set(older)
  return [...older, ...addedSubstitutionsIn(text, dialect).filter((s) => !seen.has(s))]
}

function olderSubstitutionsIn(text: string, dialect: ShellDialect): string[] {
  const found: string[] = []
  let i = 0
  while (i < text.length) {
    const c = text[i]!
    if (c === '\\') {
      i += 2
      continue
    }
    if (c === '$' && text[i + 1] === '(' && text[i + 2] !== '(') {
      const { inner, end } = readBalanced(text, i + 2, '(', ')')
      found.push(inner)
      i = end
      continue
    }
    if (dialect === 'bash' && c === '`') {
      const { inner, end } = readBacktick(text, i + 1)
      found.push(inner)
      i = end
      continue
    }
    i++
  }
  return found
}

function addedSubstitutionsIn(text: string, dialect: ShellDialect): string[] {
  const found: string[] = []
  const open: number[] = []
  let view = text
  let i = 0
  while (i < text.length) {
    while (open.length > 0 && open[open.length - 1]! <= i) {
      open.pop()
      view = open.length > 0 ? text.slice(0, open[open.length - 1]) : text
    }
    const c = view[i]!
    if (c === '\\') {
      i += 2
      continue
    }
    if (c === '$' && view[i + 1] === '(' && view[i + 2] === '(' && open.length >= MAX_DEPTH) {
      i++
      continue
    }
    if (c === '$' && view[i + 1] === '(' && !isArithmetic(view, i, dialect)) {
      const { inner, end } = readBalanced(view, i + 2, '(', ')')
      found.push(inner)
      if (view[i + 2] !== '(') {
        i = end
        continue
      }
      open.push(end)
      view = text.slice(0, end)
      i++
      continue
    }
    if (dialect === 'bash' && c === '`') {
      const { inner, end } = readBacktick(view, i + 1)
      found.push(inner)
      i = end
      continue
    }
    i++
  }
  return found
}

const DYNAMIC_KEY = '$(_)'

function lex(text: string, dialect: ShellDialect, chain = false, mainArithmetic = false): Lexed {
  const tokens: Token[] = []
  const nested: Lexed['nested'] = []
  const pendingHeredocs: Array<Heredoc & { at: number; seps: number; token: Extract<Token, { kind: 'body' }> }> = []
  let seps = 0
  const pushNested = (n: { text: string; dialect: ShellDialect; piped?: true }): void => {
    nested.push({ ...n, at: tokens.length })
  }
  let word = ''
  let keyWord = ''
  let inWord = false
  let expansion = true
  let quoted = false
  let string = false
  let redirectTarget = false
  let afterComma = false
  let bare = ''
  let spliced = false
  let redirectIn = false
  let redirectSide = false
  let i = 0
  let parenDepth = 0
  let pendingPipes: Array<Extract<Token, { kind: 'sep' }>> = []

  const endWord = (): void => {
    if (inWord) {
      const pattern = shellPattern(bare, dialect)
      const token: Extract<Token, { kind: 'word' }> = { kind: 'word', value: word, expansion: pattern !== null || (expansion && word.length > 0) }
      if (pattern === 'glob') token.glob = true
      if (spliced) token.spliced = true
      if (keyWord !== word) token.keyValue = keyWord
      if (spliced && dialect === 'powershell' && MEMBER_EXPANSION.test(word)) token.member = true
      if (quoted) token.quoted = true
      if (string) token.string = true
      if (afterComma) token.listed = true
      if (redirectTarget) token.redirect = true
      if (redirectIn) token.stdin = true
      if (redirectSide) token.side = true
      tokens.push(token)
      redirectTarget = false
      redirectIn = false
      redirectSide = false
      afterComma = false
    }
    word = ''
    keyWord = ''
    bare = ''
    spliced = false
    inWord = false
    expansion = true
    quoted = false
    string = false
  }
  const sep = (): void => {
    endWord()
    redirectTarget = false
    afterComma = false
    pendingPipes = []
    if (tokens.length > 0 && tokens[tokens.length - 1]!.kind !== 'sep') {
      tokens.push({ kind: 'sep' })
      seps++
    }
  }
  const pipeSep = (): void => {
    endWord()
    redirectTarget = false
    afterComma = false
    const last = tokens[tokens.length - 1]
    if (last === undefined) return
    if (last.kind === 'sep') {
      last.pipe = true
      pendingPipes.push(last)
      return
    }
    const token: Extract<Token, { kind: 'sep' }> = { kind: 'sep', pipe: true }
    tokens.push(token)
    seps++
    pendingPipes.push(token)
  }
  const markScope = (side: 'opens' | 'closes'): void => {
    if (dialect !== 'bash') return
    const last = tokens[tokens.length - 1]
    if (last?.kind === 'sep') last[side] = (last[side] ?? 0) + 1
    else tokens.push({ kind: 'sep', [side]: 1 })
  }
  const closeParen = (): void => {
    const subshell = parenDepth > 0
    if (subshell) parenDepth--
    else for (const p of pendingPipes) delete p.pipe
    sep()
    if (subshell) markScope('closes')
  }
  const literal = (s: string, key = s): void => {
    word += s
    keyWord += key
    inWord = true
    if (s.length > 0) expansion = false
  }
  const bareChar = (c: string): void => {
    literal(c)
    bare += c
  }
  const splice = (s: string, key = s): void => {
    word += s
    keyWord += key
    inWord = true
    spliced = true
  }
  const readHeredocBodies = (): void => {
    while (pendingHeredocs.length > 0) {
      const h = pendingHeredocs.shift()!
      const read = readHeredocBody(text, i, h)
      const body = read.body
      i = read.end
      if (!h.quoted) for (const s of substitutionsIn(body, 'bash')) nested.push({ text: s, dialect: 'bash', at: h.at })
      h.token.text = body
      if (seps !== h.seps) tokens.push({ kind: 'body', text: body, via: 'heredoc' })
    }
  }

  while (i < text.length) {
    const c = text[i]!
    const next = text[i + 1]

    if (c === '\n') {
      endWord()
      i++
      if (pendingHeredocs.length > 0) readHeredocBodies()
      sep()
      continue
    }
    if (c === ' ' || c === '\t' || c === '\r') {
      endWord()
      i++
      continue
    }
    if (dialect === 'powershell' && c === '<' && next === '#') {
      const close = text.indexOf('#>', i + 2)
      i = close === -1 ? text.length : close + 2
      continue
    }
    if (c === '#' && !inWord) {
      const nl = text.indexOf('\n', i)
      i = nl === -1 ? text.length : nl
      continue
    }
    if (c === "'") {
      if (dialect === 'powershell') {
        if (!inWord) string = true
        let j = i + 1
        let value = ''
        while (j < text.length) {
          if (text[j] === "'" && text[j + 1] === "'") {
            value += "'"
            j += 2
            continue
          }
          if (text[j] === "'") break
          value += text[j]
          j++
        }
        literal(value)
        i = j + 1
        continue
      }
      const j = text.indexOf("'", i + 1)
      literal(j === -1 ? text.slice(i + 1) : text.slice(i + 1, j))
      i = j === -1 ? text.length : j + 1
      continue
    }
    if (dialect === 'bash' && c === '$' && next === "'") {
      let j = i + 2
      let value = ''
      while (j < text.length && text[j] !== "'") {
        if (text[j] === '\\' && j + 1 < text.length) {
          const decoded = ansiEscape(text, j + 1)
          value += decoded.value
          j = decoded.end
          continue
        }
        value += text[j]
        j++
      }
      literal(value)
      i = j + 1
      continue
    }
    if (c === '"') {
      if (dialect === 'powershell' && !inWord) string = true
      let j = i + 1
      let value = ''
      let keyValue = ''
      const escape = dialect === 'powershell' ? '`' : '\\'
      const startJ = j
      let substitutions = 0
      let literalChars = false
      let expands = false
      while (j < text.length) {
        const d = text[j]!
        if (d === escape && j + 1 < text.length) {
          const e = text[j + 1]!
          if (dialect === 'bash' && e === '\n') {
            j += 2
            continue
          }
          if (dialect === 'bash' && !BASH_QUOTED_ESCAPES.has(e)) {
            value += d
            keyValue += d
            literalChars = true
            j++
            continue
          }
          value += e
          keyValue += e
          literalChars = true
          j += 2
          continue
        }
        if (dialect === 'powershell' && d === '"' && text[j + 1] === '"') {
          value += '"'
          keyValue += '"'
          literalChars = true
          j += 2
          continue
        }
        if (d === '"') break
        if (d === '$' && text[j + 1] === '(' && !(mainArithmetic ? text[j + 2] === '(' : isArithmetic(text, j, dialect))) {
          const { inner, end } = readBalanced(text, j + 2, '(', ')')
          pushNested({ text: inner, dialect })
          for (const s of arithmeticReading(text, j, end, dialect)) pushNested({ text: s, dialect })
          value += inner
          keyValue += DYNAMIC_KEY
          substitutions++
          j = end
          continue
        }
        if (dialect === 'bash' && d === '`') {
          const { inner, end } = readBacktick(text, j + 1)
          pushNested({ text: inner, dialect })
          value += inner
          keyValue += DYNAMIC_KEY
          substitutions++
          j = end
          continue
        }
        if (d === '$' && /^\$[\w{(@*#?!$-]/.test(text.slice(j, j + 2))) expands = true
        value += d
        keyValue += d
        literalChars = true
        j++
      }
      const rawInner = text.slice(startJ, Math.min(j, text.length))
      const variable = /^\$(\{[^}]*\}|[A-Za-z_]\w*(?::\w+)?|[@*#?$!0-9-])$/.test(rawInner)
      if (!inWord && (variable || (substitutions === 1 && !literalChars))) {
        word = variable ? rawInner : value
        keyWord = variable ? rawInner : keyValue
        inWord = true
        if (!/^\$(@|\{[^}]*\[@\]\})$/.test(rawInner)) quoted = true
      } else {
        literal(value, keyValue)
        if (substitutions > 0 || expands) spliced = true
      }
      i = j + 1
      continue
    }
    if (c === '\\' && dialect === 'bash') {
      if (next === '\n') {
        i += 2
        continue
      }
      if (next !== undefined) literal(next)
      i += 2
      continue
    }
    if (c === '`') {
      if (dialect === 'powershell') {
        if (next === '\n') {
          i += 2
          continue
        }
        if (next !== undefined) literal(next)
        i += 2
        continue
      }
      const { inner, end } = readBacktick(text, i + 1)
      pushNested({ text: inner, dialect })
      splice(inner, DYNAMIC_KEY)
      i = end
      continue
    }
    if (c === '$') {
      if (next === '(') {
        if (mainArithmetic ? text[i + 2] === '(' : isArithmetic(text, i, dialect)) {
          const { inner, end } = readBalanced(text, i + 3, '(', ')')
          for (const s of substitutionsIn(inner, dialect)) pushNested({ text: s, dialect })
          i = text[end] === ')' ? end + 1 : end
          literal('0')
          continue
        }
        const { inner, end } = readBalanced(text, i + 2, '(', ')')
        pushNested({ text: inner, dialect })
        for (const s of arithmeticReading(text, i, end, dialect)) pushNested({ text: s, dialect })
        splice(inner, DYNAMIC_KEY)
        i = end
        continue
      }
      if (next === '{') {
        const close = text.indexOf('}', i + 2)
        const end = close === -1 ? text.length : close + 1
        for (const s of substitutionsIn(text.slice(i + 2, end), dialect)) pushNested({ text: s, dialect })
        splice(text.slice(i, end))
        i = end
        continue
      }
      const m = /^\$(?:[A-Za-z_]\w*(?::\w+)?|[@*#?$!0-9-])/.exec(text.slice(i))
      if (m) {
        splice(m[0])
        i += m[0].length
        continue
      }
      literal('$')
      i++
      continue
    }
    if (dialect === 'bash' && (c === '<' || c === '>') && next === '(') {
      const { inner, end } = readBalanced(text, i + 2, '(', ')')
      pushNested({ text: inner, dialect, ...(c === '>' && { piped: true as const }) })
      endWord()
      if (c === '<') tokens.push({ kind: 'word', value: '/dev/fd/63', expansion: true, procsub: true })
      i = end
      continue
    }
    if (dialect === 'powershell' && c === '@' && (next === "'" || next === '"') && /^\r?\n/.test(text.slice(i + 2))) {
      const closer = `\n${next}@`
      const close = text.indexOf(closer, i + 2)
      const body = (close === -1 ? text.slice(i + 2) : text.slice(i + 2, close)).replace(/^\r?\n/, '').replace(/\r$/, '')
      if (next === '"') for (const s of substitutionsIn(body, 'powershell')) pushNested({ text: s, dialect })
      literal(body)
      i = close === -1 ? text.length : close + closer.length
      continue
    }
    if (dialect === 'bash' && c === '<' && next === '<') {
      endWord()
      if (text[i + 2] === '<') {
        i += 3
        while (text[i] === ' ' || text[i] === '\t') i++
        const m = /^("((?:\\.|[^"\\])*)"|'([^']*)'|([^\s;&|<>()]*))/.exec(text.slice(i)) ?? ['']
        const raw = m[0] ?? ''
        const value = m[2] ?? m[3] ?? m[4] ?? ''
        if (!raw.startsWith("'")) for (const s of substitutionsIn(raw, 'bash')) pushNested({ text: s, dialect: 'bash' })
        tokens.push({ kind: 'body', text: value, via: 'herestring' })
        i += raw.length
        continue
      }
      const heredoc = readHeredocStart(text, i + 2)
      if (heredoc.heredoc) {
        const token: Extract<Token, { kind: 'body' }> = { kind: 'body', text: '', via: 'heredoc' }
        pendingHeredocs.push({ ...heredoc.heredoc, at: tokens.length, seps, token })
        tokens.push(token)
      }
      i = heredoc.end
      continue
    }
    if (c === '&' && next === '>') {
      endWord()
      i += 2
      if (text[i] === '>') i++
      redirectTarget = true
      continue
    }
    if (c === '<' || c === '>') {
      const input = c === '<' && text[i + 1] !== '>'
      let fd: string | undefined
      if (inWord && (/^\d+$/.test(word) || (dialect === 'powershell' && word === '*'))) {
        fd = word
        word = ''
        keyWord = ''
        bare = ''
        spliced = false
        inWord = false
        expansion = true
      } else {
        endWord()
      }
      i++
      if (text[i] === '>' || text[i] === '|' || text[i] === '<') i++
      if (text[i] === '&' && /[0-9-]/.test(text[i + 1] ?? '')) {
        i++
        while (/[0-9-]/.test(text[i] ?? '')) i++
      } else {
        if (text[i] === '&') i++
        redirectTarget = true
        if (input) redirectIn = true
        else if (fd !== undefined && fd !== '1' && fd !== '*') redirectSide = true
      }
      continue
    }
    if (dialect === 'powershell' && c === ',') {
      endWord()
      afterComma = true
      i++
      continue
    }
    if (dialect === 'bash' && c === '(' && inWord && /^[A-Za-z_][A-Za-z0-9_]*(\[[^\]]*\])?\+?=$/.test(word)) {
      const { inner, end } = readBalanced(text, i + 1, '(', ')')
      for (const s of substitutionsIn(inner, 'bash')) pushNested({ text: s, dialect: 'bash' })
      literal(`(${inner})`)
      i = end
      continue
    }
    if (dialect === 'bash' && c === '(' && next === '(' && !inWord) {
      const { inner, end } = readBalanced(text, i + 2, '(', ')')
      if (/\b(git|gh)\b/i.test(inner)) pushNested({ text: inner, dialect: 'bash' })
      for (const s of substitutionsIn(inner, 'bash')) pushNested({ text: s, dialect: 'bash' })
      i = text[end] === ')' ? end + 1 : end
      literal('0')
      continue
    }
    if (c === '{' && next === '}' && !inWord && (text[i + 2] === undefined || /[\s;|&)]/.test(text[i + 2]!))) {
      literal('{}')
      i += 2
      continue
    }
    if (dialect === 'powershell' && c === '&' && next !== '&' && !(chain && text[i - 1] === '&') && !inWord && (tokens.length === 0 || tokens[tokens.length - 1]!.kind === 'sep')) {
      literal('&')
      endWord()
      if (chainsAmpersand(text, i)) (tokens[tokens.length - 1] as Extract<Token, { kind: 'word' }>).chained = true
      i++
      continue
    }
    if (dialect === 'powershell' && (c === '(' || (c === '@' && next === '('))) {
      endWord()
      if (tokens[tokens.length - 1]?.kind === 'word') {
        const { inner, end } = readBalanced(text, c === '@' ? i + 2 : i + 1, '(', ')')
        pushNested({ text: inner, dialect })
        tokens.push({ kind: 'word', value: inner, expansion: true })
        i = end
        continue
      }
    }
    if (dialect === 'bash' && (c === '{' || c === '}') && (inWord || (next !== undefined && !(c === '{' ? /\s/ : /[\s;|&)<>]/).test(next)))) {
      bareChar(c)
      i++
      continue
    }
    if (c === '|' && next === '|') {
      sep()
      i += 2
      continue
    }
    if (c === '|') {
      pipeSep()
      i += next === '&' ? 2 : 1
      continue
    }
    if (c === ')') {
      closeParen()
      i++
      continue
    }
    if (c === '(') {
      parenDepth++
      sep()
      markScope('opens')
      i++
      continue
    }
    if (c === ';' || c === '&' || c === '{' || c === '}') {
      sep()
      if (dialect === 'powershell' && (c === '{' || c === '}')) {
        const side = c === '{' ? 'blocks' : 'unblocks'
        const mark = tokens[tokens.length - 1]
        if (mark?.kind === 'sep') mark[side] = (mark[side] ?? 0) + 1
      }
      const last = tokens[tokens.length - 1]
      if (dialect === 'powershell' && c === '&' && next !== '&' && !(chain && text[i - 1] === '&') && last?.kind === 'sep') last.call = true
      i++
      continue
    }
    if (dialect === 'powershell' && c === '@' && next === '(') {
      sep()
      i += 2
      continue
    }
    if (dialect === 'powershell' && c === '@' && !inWord && /[A-Za-z_]/.test(next ?? '')) {
      const m = /^@\w+/.exec(text.slice(i))!
      word += m[0]
      keyWord += m[0]
      inWord = true
      i += m[0].length
      continue
    }
    bareChar(c)
    i++
  }
  endWord()
  readHeredocBodies()
  return { tokens, nested }
}

function shellPattern(bare: string, dialect: ShellDialect): 'brace' | 'glob' | null {
  if (dialect === 'bash' && /\{[^{}]*(?:,|\.\.)[^{}]*\}/.test(bare)) return 'brace'
  return /[*?]/.test(bare) || /\[[^\]]+\]/.test(bare) ? 'glob' : null
}

function splitCommands(tokens: Token[], firstPiped = false): Command[] {
  const commands: Command[] = [{ tokens: [], piped: firstPiped, opens: 0, closes: 0, from: 0 }]
  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k]!
    if (t.kind === 'sep') {
      let current = commands[commands.length - 1]!
      if (current.tokens.length > 0) {
        current.closes += t.closes ?? 0
        if (t.unblocks !== undefined) current.unblocks = (current.unblocks ?? 0) + t.unblocks
        current = { tokens: [], piped: t.pipe === true, opens: 0, closes: 0, from: k + 1, ...(t.call === true ? { called: true } : {}) }
        commands.push(current)
      } else {
        if (t.pipe === true) current.piped = true
        const previous = commands[commands.length - 2]
        if (previous !== undefined) previous.closes += t.closes ?? 0
      }
      current.opens += t.opens ?? 0
      if (t.blocks !== undefined) current.blocks = (current.blocks ?? 0) + t.blocks
      continue
    }
    commands[commands.length - 1]!.tokens.push(t)
  }
  return commands.filter((c) => c.tokens.length > 0)
}

function assignsAfterBackground(tokens: Token[]): boolean {
  const op = wordsOf(tokens)[1]
  return op !== undefined && POWERSHELL_ASSIGN.test(op.value)
}

function redirectOnly(c: Command | undefined): Input | null {
  if (c === undefined) return null
  let file = false
  const bodies: string[] = []
  for (const t of c.tokens) {
    if (t.kind === 'body') bodies.push(t.text)
    else if (t.kind === 'word' && t.stdin === true) file = true
    else if (t.kind !== 'word' || t.redirect !== true) return null
  }
  return file || bodies.length > 0 ? { pipe: false, file, bodies } : null
}

function feedGroups(commands: Command[]): boolean {
  const stack: boolean[] = []
  const starts: number[] = []
  let any = false
  for (let k = 0; k < commands.length; k++) {
    const c = commands[k]!
    for (let n = 0; n < c.opens; n++) {
      stack.push(c.piped || stack[stack.length - 1] === true)
      starts.push(k)
    }
    if (stack[stack.length - 1] === true) {
      c.fed = true
      any = true
    }
    for (let n = 0; n < c.closes && stack.length > 0; n++) {
      stack.pop()
      const first = starts.pop()!
      const feed = redirectOnly(commands[k + 1])
      if (feed === null) continue
      for (let j = first; j <= k; j++) commands[j]!.feed ??= feed
      any = true
    }
  }
  return any
}

type Word = { value: string; keyValue?: string; expansion: boolean; glob?: true; spliced?: true; member?: true; chained?: true; quoted?: true; listed?: true; procsub?: true }

const UNSURE_VALUE_OPTIONS: ReadonlyMap<string, ReadonlySet<string>> = new Map([['xargs', new Set(['--max-lines', '--eof'])]])

const MAYBE_VALUE_OPTIONS: ReadonlyMap<string, ReadonlySet<string>> = new Map([['xargs', new Set(['-J', '-R', '-S'])], ['stdbuf', new Set(['--input', '--output', '--error'])], ['sudo', new Set(['-R', '--chroot'])]])

function mayTakeNext(x: string, name: string, valueOptions: ReadonlySet<string> | undefined): boolean {
  const sure = [...(valueOptions ?? [])]
  const takes = [...sure, ...(MAYBE_VALUE_OPTIONS.get(name) ?? [])]
  if (takes.includes(x)) return true
  if (/^--[A-Za-z][\w-]*$/.test(x)) return takes.some((o) => o.startsWith(x))
  if (!/^-[A-Za-z0-9]{2,}$/.test(x)) return false
  return [sure, takes].some((set) => [...x.slice(1)].findIndex((c) => set.includes(`-${c}`)) === x.length - 2)
}

type RunnerWalk = { k: number; name: string | null; viaXargs: boolean; positionals: number }
const MAX_RUNNER_READINGS = 64

function denyReadings(): TerminalVerdict {
  return deny(`a command whose wrapper options can be read in more than ${MAX_RUNNER_READINGS} ways is refused: the guard cannot judge it in time. Write each option apart with its value (-t -I {} instead of -tI {})`)
}

function programEnds(values: string[], program: number): number[] {
  return programPositions(values, program, 'bash', false, undefined, true).at.flatMap((on, p) => (on && !isRunnerName(programName(values[p]!), 'bash') ? [p] : []))
}

function programPositions(values: string[], program: number, dialect: ShellDialect, launchers = false, walked?: Set<number>, every = false): { at: boolean[]; xargs: boolean[] } {
  const at: boolean[] = []
  const xargs: boolean[] = []
  if (program === -1) return { at, xargs }
  const todo: RunnerWalk[] = [{ k: program, name: null, viaXargs: false, positionals: 0 }]
  const seen = new Set<string>()
  while (todo.length > 0) {
    let { k, name, viaXargs, positionals } = todo.pop()!
    while (k < values.length) {
      if (every) {
        const key = `${k} ${name} ${viaXargs} ${positionals}`
        if (seen.has(key)) break
        seen.add(key)
      }
      if (name === null) {
        if (walked !== undefined) {
          if (walked.has(k)) break
          walked.add(k)
        }
        const here = programName(values[k]!)
        at[k] = true
        xargs[k] = xargs[k] === true || viaXargs
        if (!(isRunnerName(here, dialect) || (launchers && here === 'winpty')) || (here === 'command' && /^-[a-zA-Z]*[vV]/.test(values[k + 1] ?? ''))) break
        if (here === 'xargs') viaXargs = true
        name = here
        positionals = RUNNER_POSITIONALS.get(here) ?? 0
        k++
        continue
      }
      const x = values[k]!
      if (x.startsWith('-') && x !== '-') {
        if (launchers && name === 'env' && ENV_SPLIT_FLAG.separate.test(x) && k + 1 < values.length) at[k + 1] = true
        const valueOptions = RUNNER_VALUE_OPTIONS.get(name)
        const takes = valueOptions?.has(x) === true
        if (every && (takes ? UNSURE_VALUE_OPTIONS.get(name)?.has(x) === true : mayTakeNext(x, name, valueOptions))) todo.push({ k: k + (takes ? 1 : 2), name, viaXargs, positionals })
        k += takes ? 2 : 1
        continue
      }
      if (name === 'env' && /^[A-Za-z_][A-Za-z0-9_]*=/.test(x)) {
        k++
        continue
      }
      if (every && (name === 'sudo' || name === 'time') && /^[A-Za-z_][A-Za-z0-9_]*=/.test(x)) todo.push({ k: k + 1, name, viaXargs, positionals })
      if (positionals > 0) {
        positionals--
        k++
        continue
      }
      name = null
    }
  }
  return { at, xargs }
}

const TEXT_ONLY_PROGRAMS = new Set([
  'echo', 'printf', 'cat', 'tee', 'grep', 'egrep', 'fgrep', 'zgrep', 'rg', 'ag', 'ack', 'curl', 'jq', 'yq',
  'write-output', 'write-host', 'select-string', 'set-content', 'add-content', 'out-file', 'invoke-webrequest',
  'invoke-restmethod', 'iwr', 'irm', 'gh', 'glab',
])
const SELF_JUDGED_PROGRAMS = new Set([
  ...POSIX_SHELLS, ...POWERSHELLS, ...INTERPRETER_FLAGS.keys(), 'cmd', 'wsl', 'ssh', 'su', 'script', 'eval', 'env',
  'deno', 'invoke-expression', 'iex', 'start-process', 'saps', 'start', 'source', '.',
])
const SHELL_BUILTINS = new Set(['[', '[[', 'test', 'export', 'declare', 'local', 'readonly', 'typeset', 'set', 'unset', 'alias'])
const FIND_EXEC = new Set(['-exec', '-execdir', '-ok', '-okdir'])

function denyDb(reason: string): TerminalVerdict {
  return deny(`${reason}, so it is refused from the terminal: the developer runs it in their own terminal where a database change is their decision`)
}

const SAIL_CLIENTS: ReadonlyMap<string, string> = new Map([['redis', 'redis-cli'], ['mongodb', 'mongosh']])
const SAIL_ARTISAN = new Set(['test', 'dusk', 'tinker'])
const PHP_NAME = /^php[\d.]*$/
const PYTHON_NAME = /^(python|python2|python3|py|pythonw)(\d[\d.]*)?$/
const PYTHON_MODULES = /^(alembic|flask|django)$/
const DJANGO_NAMES = new Set(['manage.py', 'django-admin', 'django'])
const BUNDLE_VALUES: ReadonlySet<string> = new Set(['--gemfile'])
const DOTENV_VALUES: ReadonlySet<string> = new Set(['-e', '-v'])
const FLASK_VALUES: ReadonlySet<string> = new Set(['--app', '-A', '-e', '--env-file'])
const TURSO_VALUES: ReadonlySet<string> = new Set(['--instance', '--location', '--proxy'])
const RUN_WRAPPERS = new Set(['uv', 'poetry', 'pipenv', 'pdm', 'rye', 'hatch', 'dotenvx', 'doppler'])
const RUN_VALUE_OPTIONS: ReadonlySet<string> = new Set(['--with', '--python', '-p', '--project', '-C', '--directory', '--env', '-e', '--config', '-c', '-f', '--env-file'])
const ENV_CMD_VALUES: ReadonlySet<string> = new Set(['-f', '--file', '-e', '--environments', '--rc-file'])
const MAX_UNWRAP_DEPTH = 8

type Unwrapped = { name: string; args: Word[]; scriptPath: string | null; tooDeep?: true; tooMany?: true; dynamic?: Word; php?: Word[]; other?: true }
const MAX_UNWRAP_ENTRIES = 256
type UnwrapBudget = { left: number }

function scriptPathOf(word: string): string | null {
  return /[\\/]/.test(word) || programName(word) === 'artisan' ? word : null
}

function minimistCommandAt(values: string[]): number {
  let k = 0
  while (k < values.length && values[k]!.startsWith('-') && values[k] !== '--') {
    const next = values[k + 1]
    k += !values[k]!.includes('=') && next !== undefined && !next.startsWith('-') ? 2 : 1
  }
  return k
}

function dbUnwrap(name: string, args: Word[], scriptPath: string | null, depth = 0, entered = new Set<string>(), unwraps: UnwrapBudget = { left: MAX_UNWRAP_ENTRIES }): Unwrapped[] {
  const here: Unwrapped = { name, args, scriptPath }
  if (depth >= MAX_UNWRAP_DEPTH) return [{ ...here, tooDeep: true }]
  const values = args.map((w) => w.value)
  const enter = (at: number, once = true): Unwrapped[] => {
    if (at < 0 || at >= values.length) return [here]
    if (isDynamicProgramWord(args[at]!)) return [{ name: values[at]!, args: args.slice(at + 1), scriptPath, dynamic: args[at]! }]
    const path = scriptPathOf(values[at]!) ?? scriptPath
    const key = `${args.length - at} ${depth} ${path}`
    if (once && entered.has(key)) return []
    if (unwraps.left <= 0) return [{ ...here, tooMany: true }]
    unwraps.left--
    entered.add(key)
    return dbUnwrap(programName(values[at]!), args.slice(at + 1), path, depth + 1, entered, unwraps)
  }

  const inner = execInnerCommand(name, args)
  if (inner !== null && inner.length > 0) return enter(args.length - inner.length)
  if (RUNNERS.has(name)) {
    const all = [name, ...values]
    const idx = programPositions(all, 0, 'bash').at.lastIndexOf(true)
    const ends = [...new Set([idx, ...programEnds(all, 0)])].filter((p) => p > 0)
    if (ends.length > MAX_RUNNER_READINGS + 1) return [{ ...here, tooMany: true }]
    return ends.length > 0 ? ends.flatMap((p) => (p === idx ? enter(p - 1) : enter(p - 1).map((u) => ({ ...u, other: true as const })))) : [here]
  }
  if (RUN_WRAPPERS.has(name)) {
    const r = values.indexOf('run')
    if (r !== -1) {
      let k = skipOptions(values, r + 1, RUN_VALUE_OPTIONS)
      if (values[k] === '--') k++
      return enter(k)
    }
  }
  if (name === 'env-cmd') return enter(skipOptions(values, 0, ENV_CMD_VALUES))
  if (PHP_NAME.test(name)) {
    const f = values.indexOf('-f')
    const php = INTERPRETER_FLAGS.get('php')!
    const ats = f !== -1 ? [f + 1] : [...new Set([scriptIndex(values, php), scriptIndex(values, PHP_ALL_SWITCHES, PHP_LONG_VALUES)])]
    const laravel = ats.filter((at) => {
      const script = programName(values[at] ?? '')
      return script === 'artisan' || LARAVEL_TEST.has(script)
    })
    if (laravel.length > 0) return laravel.flatMap((at) => enter(at, false).map((u) => ({ ...u, php: [...args.slice(0, at), ...(u.php ?? [])] })))
  }
  const flag = INTERPRETER_FLAGS.get(PYTHON_NAME.test(name) ? 'python' : name)
  const at = PHP_NAME.test(name) ? -1 : flag !== undefined ? scriptIndex(values, flag) : -1
  const script = programName(values[at] ?? '')
  if (PYTHON_NAME.test(name) && (script === 'manage.py' || (values[at - 1] === '-m' && PYTHON_MODULES.test(values[at] ?? '')))) return enter(at)
  if (name === 'ruby' && (script === 'rails' || script === 'rake')) return enter(at)
  if (name === 'bundle') {
    const e = skipOptions(values, 0, BUNDLE_VALUES)
    if (values[e] === 'exec') return enter(skipOptions(values, e + 1, BUNDLE_VALUES))
  }
  if (name === 'herd' || name === 'winpty') return enter(0)
  if (name === 'cross-env') return enter(values.findIndex((v) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(v)))
  if (name === 'dotenv') {
    const dash = values.indexOf('--')
    if (dash !== -1) return enter(dash + 1)
    return [...new Set([skipOptions(values, 0, DOTENV_VALUES), minimistCommandAt(values)])].flatMap((at) => enter(at))
  }
  if (name === 'sail' && values.length > 0) {
    const sub = values[0]!.toLowerCase()
    if (SAIL_ARTISAN.has(sub)) return [{ name: 'artisan', args, scriptPath }]
    if (sub === 'bin') return enter(1)
    const client = SAIL_CLIENTS.get(sub)
    if (client !== undefined) return [{ name: client, args: args.slice(1), scriptPath }]
    return enter(0)
  }
  return [here]
}

function fromDbVerdict(v: DbVerdict): TerminalVerdict {
  return v.ok ? ALLOW : denyDb(v.reason)
}

function databaseVerdict(rawName: string, rawArgs: Word[], bodies: string[], piped: boolean, ctx: Ctx, programWord: string, unwraps?: UnwrapBudget): TerminalVerdict {
  for (const u of dbUnwrap(rawName, rawArgs, scriptPathOf(programWord), 0, new Set(), unwraps)) {
    const here = u.other === true ? folderApart(ctx) : ctx
    const v = unwrappedVerdict(u, bodies, piped, here)
    if (isDeny(v)) return v
    if (u.name !== rawName && u.tooDeep !== true) {
      const call = managerCall(u.name, u.args)
      if (call !== null) {
        const mv = judgeManager(call, here, piped)
        if (isDeny(mv)) return mv
      }
    }
  }
  return ALLOW
}

function folderApart(ctx: Ctx): Ctx {
  return { ...ctx, folder: { ...ctx.folder, stack: [...ctx.folder.stack] } }
}

function replFromPipe(name: string, sub: string, piped: boolean): TerminalVerdict {
  if (!piped || REPL_COMMANDS.get(name)?.has(sub) !== true) return ALLOW
  return denyDb(`\`${name} ${sub}\` reads code or statements from a pipe or file, which the guard cannot read`)
}

const CONTAINER_TOOLS = new Set(['docker', 'podman', 'docker-compose', 'podman-compose'])
const CONTAINER_GROUPS = new Set(['compose', 'volume', 'system', 'container'])

function verbWords(args: Word[], max: number): Word[] {
  const out: Word[] = []
  for (let k = 0; k < args.length && out.length < max; k++) {
    const w = args[k]!
    if (w.value === '--' && !isDynamicWord(w)) break
    if (!w.expansion && w.value.startsWith('-')) continue
    const prev = args[k - 1]
    if (prev !== undefined && !isDynamicWord(prev) && prev.value.startsWith('-') && !prev.value.includes('=')) continue
    out.push(w)
  }
  return out
}

function migrationVerbs(tool: { refusePrefix?: readonly string[] }, args: Word[]): Word[] {
  const prefixes = (tool.refusePrefix ?? []).map((p) => p.split(' '))
  const out: Word[] = []
  const read: string[] = []
  for (const w of verbWords(args, Number.POSITIVE_INFINITY)) {
    out.push(w)
    read.push(w.value.toLowerCase())
    if (!prefixes.some((p) => p.length > read.length && read.every((r, k) => p[k] === r))) break
  }
  return out
}

function dynamicVerbVerdict(name: string, args: Word[], ctx: Ctx): TerminalVerdict {
  const dialect = ctx.units[ctx.units.length - 1]?.dialect ?? 'bash'
  const dbTool = DB_CLIENTS.has(name) || MIGRATION_TOOLS.has(name) || name === 'artisan' || DJANGO_NAMES.has(name) || name === 'rails' || name === 'rake' || name === 'flask' || LARAVEL_TEST.has(name)
  if (!dbTool && !CONTAINER_TOOLS.has(name)) return ALLOW
  const several = dbTool ? args.find((w, k) => mayHoldSeveralWords(w, dialect) || (dialect === 'powershell' && w.expansion && w.quoted !== true && args[k + 1]?.listed === true)) : undefined
  if (several !== undefined) return denyDb(`\`${name}\` is given '${several.value}', which can expand to several arguments the guard cannot read`)
  let verbs: Word[] = []
  if (name === 'artisan') verbs = args.slice(skipOptions(args.map((w) => w.value), 0, ARTISAN_GLOBAL_VALUES)).slice(0, 1)
  else if (name === 'flask') verbs = args.slice(skipOptions(args.map((w) => w.value), 0, FLASK_VALUES)).slice(0, 2)
  else if (DB_CLIENTS.get(name)?.mode === 'redis' || DJANGO_NAMES.has(name) || name === 'rails') verbs = verbWords(args, 1)
  else if (name === 'rake') verbs = verbWords(args, Number.POSITIVE_INFINITY).filter((w) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(w.value))
  else if (MIGRATION_TOOLS.has(name)) verbs = migrationVerbs(MIGRATION_TOOLS.get(name)!, args)
  else if (CONTAINER_TOOLS.has(name)) {
    const two = verbWords(args, 2)
    const grouped = !name.endsWith('-compose') && two[0] !== undefined && !isDynamicWord(two[0]) && CONTAINER_GROUPS.has(two[0].value.toLowerCase())
    verbs = grouped ? two : two.slice(0, 1)
  }
  const dynamicVerb = verbs.find((w) => isDynamicWord(w) && w.value !== '$RSCT_CMD_VALUE')
  if (dynamicVerb === undefined) return ALLOW
  return denyDb(`the \`${name}\` command or task '${dynamicVerb.value}' comes from a variable or a substitution, so the guard cannot read whether it changes a database (write it out)`)
}

function unwrappedVerdict(u: Unwrapped, bodies: string[], piped: boolean, ctx: Ctx): TerminalVerdict {
  if (u.tooDeep) return denyDb(`the command runs through more than ${MAX_UNWRAP_DEPTH} wrappers, too many to read`)
  if (u.tooMany) return denyReadings()
  const v = u.dynamic !== undefined ? ALLOW : knownToolVerdict(u, bodies, piped, ctx)
  if (isDeny(v)) return v
  const late = u.dynamic !== undefined ? dynamicProgramVerdict(u.dynamic, u.args, piped) : dynamicVerbVerdict(u.name, u.args, ctx)
  if (isDeny(late)) ctx.late.verdict ??= late
  return ALLOW
}

function knownToolVerdict({ name, args, scriptPath, php }: Unwrapped, bodies: string[], piped: boolean, ctx: Ctx): TerminalVerdict {
  const values = args.map((w) => w.value)
  const positional = values.filter((v) => !v.startsWith('-')).map((v) => v.toLowerCase())

  const container = containerDataLoss(name, values)
  if (!container.ok) return denyDb(container.reason)
  if (WRITE_PROGRAMS.has(name)) return denyDb(`\`${name}\` loads or restores data into a database`)
  if (name === 'pg_restore' && values.some((v) => PG_RESTORE_TO_DATABASE.test(v))) return denyDb('`pg_restore -d` restores data into a database')

  const spec = DB_CLIENTS.get(name)
  if (spec) return clientVerdict(spec, name, args, bodies, piped)
  if (name === 'wrangler' && positional[0] === 'd1' && positional[1] === 'execute') return clientVerdict(WRANGLER_D1, 'wrangler d1 execute', args, bodies, piped)
  if (name === 'turso' && positional[0] === 'db' && positional[1] === 'shell') return tursoShellVerdict(args, bodies, piped)
  if ((name === 'pscale' || name === 'planetscale') && positional[0] === 'shell') {
    if (values.some((v) => /^(-e|--execute)(=|$)/.test(v))) return denyDb(`\`${name} shell\` runs a statement the guard does not read`)
    if (bodies.length > 0) return bodies.map(statementVerdict).map(fromDbVerdict).find(isDeny) ?? ALLOW
    return piped ? denyDb(`\`${name} shell\` reads its statements from a pipe or file, which the guard cannot read`) : ALLOW
  }

  const tool = MIGRATION_TOOLS.get(name)
  if (tool) return fromDbVerdict(toolSubVerdict(tool, values, name))

  if (name === 'artisan') {
    const k = skipOptions(values, 0, ARTISAN_GLOBAL_VALUES)
    const sub = (values[k] ?? '').toLowerCase()
    const rest = args.slice(k + 1)
    if (ARTISAN_REFUSE.has(sub)) return denyDb(`\`artisan ${sub}\` changes the database`)
    if (sub === 'tinker' && allFlagValues(rest, /^(--execute|--command)$/, /^--(?:execute|command)=([\s\S]+)$/).length > 0) {
      return denyDb('`artisan tinker --execute` runs arbitrary code against the database')
    }
    if (ARTISAN_TESTS.has(sub)) return laravelTestVerdict(ctx, scriptPath, rest, sub, args.slice(0, k), php ?? [])
    return replFromPipe('artisan', sub, piped)
  }
  if (DJANGO_NAMES.has(name)) {
    const sub = (values[0] ?? '').toLowerCase()
    if (sub === 'migrate' && values.some((v) => DJANGO_READ_FLAGS.test(v))) return ALLOW
    if (DJANGO_REFUSE.has(sub)) return denyDb(`\`manage.py ${sub}\` changes the database`)
    if (sub === 'shell' && values.some((v) => /^(-c|--command)(=|$)/.test(v))) return denyDb('`manage.py shell -c` runs arbitrary code against the database')
    if (sub === 'dbshell' && values.includes('--')) return denyDb('`manage.py dbshell --` hands arguments the guard does not read to the database client')
    return replFromPipe('manage.py', sub, piped)
  }
  if (name === 'rails' || name === 'rake') {
    const sub = positional[0] ?? ''
    if (name === 'rails' && (sub === 'runner' || sub === 'r')) return denyDb('`rails runner` runs arbitrary code against the database')
    const task = positional.find(railsTaskChangesDatabase)
    if (task !== undefined) return denyDb(`\`${name} ${task}\` changes the database`)
    return replFromPipe(name, sub, piped)
  }
  if (name === 'flask') {
    const k = skipOptions(values, 0, FLASK_VALUES)
    const sub = (values[k] ?? '').toLowerCase()
    const rest = values.slice(k + 1)
    const action = (rest[0] ?? '').toLowerCase()
    if (sub === 'db' && /^(upgrade|downgrade|stamp)$/.test(action) && !rest.includes('--sql')) return denyDb(`\`flask db ${action}\` changes the database`)
    return replFromPipe('flask', sub, piped)
  }
  if (LARAVEL_TEST.has(name)) return laravelTestVerdict(ctx, scriptPath, args, null, [], php ?? [])
  return ALLOW
}

function tursoShellVerdict(args: Word[], bodies: string[], piped: boolean): TerminalVerdict {
  const positional: Word[] = []
  for (let k = 0; k < args.length; k++) {
    const v = args[k]!.value
    if (v.startsWith('-')) {
      if (TURSO_VALUES.has(v)) k++
      continue
    }
    positional.push(args[k]!)
  }
  const statements = positional.slice(3)
  if (statements.length > 0) return statements.map((s) => sqliteVerdict('turso db shell', s)).find(isDeny) ?? ALLOW
  if (bodies.length > 0) return bodies.map(statementVerdict).map(fromDbVerdict).find(isDeny) ?? ALLOW
  return piped ? denyDb('`turso db shell` reads its statements from a pipe or file, which the guard cannot read') : ALLOW
}

const DB_ENV_KEYS = new Set(['DB_CONNECTION', 'DB_DATABASE', 'DB_URL', 'DATABASE_URL'])
const DB_URL_KEYS = ['DB_URL', 'DATABASE_URL']
const TEST_DB_NAME = /(^|[^a-z])test(s|ing)?([^a-z]|$)/i
const PHPUNIT_FILES = ['phpunit.xml', 'phpunit.dist.xml', 'phpunit.xml.dist']
const NO_TEST_RUN =
  /^(--version|--help|-h|--list-tests|--list-tests-xml|--list-suites|--list-groups|--list-test-files|--check-version|--generate-configuration|--migrate-configuration|--atleast-version)(=|$)/

type PhpunitEnv = { forced: Map<string, string>; unforced: string[] }

function phpunitEnv(xml: string): PhpunitEnv {
  const forced = new Map<string, string>()
  const unforced: string[] = []
  for (const element of xml.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<(?:server|env)\s([^>]*)>/g)) {
    const attrs = new Map<string, string>()
    for (const a of element[1]!.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs.set(a[1]!, a[2] ?? a[3] ?? '')
    const key = attrs.get('name')
    if (key === undefined || !DB_ENV_KEYS.has(key)) continue
    if ((attrs.get('force') ?? '').toLowerCase() === 'true') forced.set(key, attrs.get('value') ?? '')
    else unforced.push(key)
  }
  return { forced, unforced }
}

function isDisposableDb(env: PhpunitEnv): boolean {
  if (DB_URL_KEYS.some((k) => (env.forced.get(k) ?? '') !== '')) return false
  const database = env.forced.get('DB_DATABASE')
  if (database === undefined) return false
  if (database === ':memory:') return (env.forced.get('DB_CONNECTION') ?? '').toLowerCase() === 'sqlite'
  return TEST_DB_NAME.test(database.split(/[\\/]/).pop() ?? '')
}

function readTextAt(ctx: Ctx, path: string): string | null {
  const read = ctx.pkg.read(path)
  return read.kind === 'text' ? read.text.replace(/^\uFEFF/, '') : null
}

function laravelProject(ctx: Ctx, here: string, scriptPath: string | null): string | null {
  const script = scriptPath === null ? undefined : resolveFolder(here, scriptPath)
  for (const start of [script === undefined ? undefined : dirname(script), here]) {
    if (start === undefined) continue
    const found = findUp(start, 'composer.json', ctx.pkg.read)
    if (found === null) continue
    const dir = dirname(found.path)
    const laravel = found.read.kind === 'unreadable' || /laravel\/framework/.test(found.read.text)
    if (laravel && ctx.pkg.read(join(dir, 'artisan')).kind !== 'missing') return dir
  }
  return null
}

function configOption(args: Word[]): { path: string | null; dynamic: boolean } | 'none' | null {
  for (let k = 0; k < args.length; k++) {
    const v = args[k]!.value
    if (v === '--no-configuration') return 'none'
    if (v === '-c' || v === '--configuration') {
      const next = args[k + 1]
      return next === undefined ? { path: null, dynamic: false } : { path: next.value, dynamic: isDynamicWord(next) }
    }
    const m = /^(?:--configuration=|-c)(.+)$/.exec(v)
    if (m) return { path: m[1]!, dynamic: isDynamicWord(args[k]!) }
  }
  return null
}

function laravelTestVerdict(ctx: Ctx, scriptPath: string | null, args: Word[], artisanSub: string | null, artisanGlobals: Word[], php: Word[]): TerminalVerdict {
  if (!ctx.databaseTestGuard) return ALLOW
  if (args.some((w) => NO_TEST_RUN.test(w.value))) return ALLOW
  if (ctx.foreign !== undefined) return denyForeignTest(ctx.foreign)
  const here = ctx.folder.current
  if (here === undefined) {
    if (ctx.cwd === undefined) return ALLOW
    return deny(
      'this test run is refused: the guard lost track of the folder it runs in (a `cd` through a variable, or `cd -`), so it cannot ' +
        'confirm the tests use a throwaway database — write the folder out, run it from the project, or the developer runs it themselves. ' +
        'Turn this check off with database_test_guard=false in .rsct.json if it does not fit this project.',
    )
  }
  const v = laravelProjectVerdict(ctx, here, scriptPath, args, artisanSub, artisanGlobals, php)
  if (isDeny(v) || ctx.late.verdict !== null) return v
  if (ctx.reading === undefined && here !== ctx.cwd && !enterableFolder(here)) {
    return deny(
      `this test run is refused: it runs after a change into ${here}, which the guard cannot find as a folder it can enter here; if that change fails, the tests run in the folder before it, ` +
        'and the guard cannot confirm that folder uses a throwaway database. Run the tests as a separate command once the folder exists (on Git Bash, a drive folder written as /c/…), ' +
        'or the developer runs it themselves. Turn this check off with database_test_guard=false in .rsct.json if it does not fit this project.',
    )
  }
  return v
}

function laravelProjectVerdict(ctx: Ctx, here: string, scriptPath: string | null, args: Word[], artisanSub: string | null, artisanGlobals: Word[], php: Word[]): TerminalVerdict {
  const project = laravelProject(ctx, here, scriptPath)
  if (project === null) return ALLOW
  if (artisanSub === 'dusk') return refuseLaravelTest(project, null, ['Dusk swaps in its own environment file, which the guard does not read'])

  const option = configOption(args)
  if (option === 'none') return refuseLaravelTest(project, null, ['--no-configuration runs the tests without phpunit.xml'])
  if (option !== null && (option.dynamic || option.path === null)) return refuseLaravelTest(project, null, ['the phpunit configuration file comes from a variable the guard cannot read'])
  const configDir = artisanSub === null ? here : project
  const named = option === null ? undefined : resolveFolder(configDir, option.path!)
  const candidates = option === null ? PHPUNIT_FILES.map((f) => join(configDir, f)) : named === undefined ? [] : [...PHPUNIT_FILES.map((f) => join(named, f)), named]
  let file: string | undefined
  let xml: string | null = null
  for (const c of candidates) {
    const read = ctx.pkg.read(c)
    if (read.kind === 'missing') continue
    file = c
    xml = read.kind === 'text' ? read.text : null
    break
  }
  if (file === undefined) {
    return deny(
      `this Laravel test run is refused: no phpunit configuration file was found in ${option === null ? configDir : named} ` +
        `(${project} is a Laravel project), so the guard cannot confirm a throwaway test database. Run it from the project root, ` +
        'pass -c <file>, or the developer runs it themselves. Turn this check off with database_test_guard=false in .rsct.json.',
    )
  }
  if (xml === null) return refuseLaravelTest(project, file, [`${basename(file)} could not be read`])

  const env = phpunitEnv(xml)
  const reasons: string[] = []
  const loose = [...new Set(env.unforced.filter((k) => !env.forced.has(k)))]
  if (loose.length > 0) reasons.push(`${basename(file)} sets ${loose.join(', ')} without force="true", so a value from the environment or .env wins`)
  const envFiles = ['.env', '.env.testing'].map((f) => readTextAt(ctx, join(project, f)) ?? '')
  const urlSet = DB_URL_KEYS.some((k) => !env.forced.has(k) && envFiles.some((t) => new RegExp(`^[ \\t]*(?:export[ \\t]+)?${k}[ \\t]*=[ \\t]*["']?[^\\s"'#]`, 'm').test(t)))
  if (urlSet) reasons.push('DB_URL or DATABASE_URL is set in .env or .env.testing and overrides the database phpunit.xml names')
  if (urlSet || !isDisposableDb(env)) return refuseLaravelTest(project, file, reasons)
  const added = laravelEnvReason(ctx, { project, file, xml, env, configDir, args, artisanSub, artisanGlobals, php })
  if (added !== null) ctx.late.verdict ??= refuseLaravelTest(project, file, [added])
  return ALLOW
}

function denyForeignTest(kind: Foreign): TerminalVerdict {
  const where =
    kind === 'ssh'
      ? 'it runs on another machine through ssh, whose files the guard cannot read'
      : 'it runs inside WSL (wsl, wslg, a distro launcher or WSL\'s bash), whose files the guard does not read from here'
  return deny(
    `this test run is refused: ${where}, so it cannot confirm the tests use a throwaway database. ` +
      (kind === 'ssh'
        ? 'The developer runs the suite on that machine themselves. '
        : 'The developer runs the suite in the distro\'s own terminal, or opens Claude Code inside WSL (install RSCT there with --wsl), where the guard reads the project it runs in. ') +
      'Turn this check off with database_test_guard=false in .rsct.json if it does not fit this project.',
  )
}

function refuseLaravelTest(dir: string | null, file: string | null, reasons: string[]): TerminalVerdict {
  return deny(
    `this Laravel test run is refused: the guard cannot confirm it uses a throwaway test database, and a suite with RefreshDatabase recreates whatever database it connects to${dir === null ? '' : ` (${dir})`}. ` +
      (reasons.length > 0 ? `${reasons.join('; ')}. ` : '') +
      `Point the tests at a disposable database — add \`<env name="DB_CONNECTION" value="sqlite" force="true"/>\` and \`<env name="DB_DATABASE" value=":memory:" force="true"/>\` to ${file === null ? 'phpunit.xml' : basename(file)} — ` +
      'or the developer runs the tests themselves. Turn this check off with database_test_guard=false in .rsct.json if it does not fit this project.',
  )
}

const LINE_ENV_KEYS = new Set([...DB_ENV_KEYS, 'APP_ENV', 'APP_CONFIG_CACHE', 'PHPRC', 'PHP_INI_SCAN_DIR'])
const PHP_CONFIG_KEYS = ['APP_CONFIG_CACHE', 'PHPRC', 'PHP_INI_SCAN_DIR']
const PHP_SAFE_SETTINGS = /^(?!opcache\.preload)(?:memory_limit|max_execution_time|display_errors|error_reporting|zend\.assertions|(?:xdebug|pcov|opcache)\.[\w.]+)$/i
const ENV_EXPORTERS = new Set(['export', 'declare', 'typeset', 'local', 'readonly'])
const ENV_SETTERS = new Set(['env', 'cross-env', 'cross-env-shell'])
const LINE_ENV_PREFIXES = new Set(['time', 'builtin', 'command'])
const ENV_LOADERS = new Set(['dotenv', 'dotenvx', 'env-cmd'])
const ENV_ITEM_WRITERS = new Set(['set-item', 'si', 'new-item', 'ni', 'set-content', 'sc', 'add-content', 'ac'])
const ENV_PATH = /^(?:microsoft\.powershell\.core\\)?env::?\\?/i
const ENV_VARIABLE = /^\$\{?env:([A-Za-z_][A-Za-z0-9_]*)\}?(?:(\+?=)([\s\S]*))?$/i
const SETTING_NAME = /^([A-Za-z_][A-Za-z0-9_]*)(\+?=)([\s\S]*)$/

type LineEnv = { writes: Map<string, Array<string | null>>; opaque: string | null; cachesConfig: boolean }

const lineEnvMemo = new WeakMap<ShellUnit, LineEnv>()
const lineEnvKeys = new WeakMap<readonly ShellUnit[], { env: LineEnv; key: string }>()

function lineEnvKey(units: readonly ShellUnit[]): string {
  return lineEnvEntry(units).key
}

function lineEnv(units: readonly ShellUnit[]): LineEnv {
  return lineEnvEntry(units).env
}

function lineEnvEntry(units: readonly ShellUnit[]): { env: LineEnv; key: string } {
  const cached = lineEnvKeys.get(units)
  if (cached !== undefined) return cached
  const env = mergeLineEnv(units)
  const empty = env.writes.size === 0 && env.opaque === null && !env.cachesConfig
  const entry = { env, key: empty ? '' : textKey(JSON.stringify([[...env.writes], env.opaque, env.cachesConfig])) }
  lineEnvKeys.set(units, entry)
  return entry
}

function mergeLineEnv(units: readonly ShellUnit[]): LineEnv {
  const out: LineEnv = { writes: new Map(), opaque: null, cachesConfig: false }
  for (const unit of units) {
    let known = lineEnvMemo.get(unit)
    if (known === undefined) {
      known = unitLineEnv(unit)
      lineEnvMemo.set(unit, known)
    }
    if (known.writes.size === 0 && known.opaque === null && !known.cachesConfig) continue
    out.opaque ??= known.opaque
    out.cachesConfig ||= known.cachesConfig
    for (const [key, values] of known.writes) {
      const list = out.writes.get(key)
      if (list === undefined) out.writes.set(key, [...values])
      else if (list.length + values.length <= MAX_LINE_ENV_VALUES) list.push(...values)
      else out.opaque ??= tooManyWrites(key)
    }
  }
  return out
}

function tooManyWrites(key: string): string {
  return `the command sets ${key} more than ${MAX_LINE_ENV_VALUES} times, more ways than the guard reads`
}

function unitLineEnv(unit: ShellUnit): LineEnv {
  const env: LineEnv = { writes: new Map(), opaque: null, cachesConfig: false }
  const write = (key: string, value: string | null): void => {
    if (!LINE_ENV_KEYS.has(key)) return
    const list = env.writes.get(key)
    if (list === undefined) env.writes.set(key, [value])
    else if (list.length < MAX_LINE_ENV_VALUES) list.push(value)
    else env.opaque ??= tooManyWrites(key)
  }
  const setting = (w: Word, unknown = false): boolean => {
    const m = SETTING_NAME.exec(w.value)
    if (m === null) return false
    write(m[1]!, unknown || isDynamicWord(w) || m[2] === '+=' ? null : m[3]!)
    return true
  }
  const opaque = (why: string): void => {
    env.opaque ??= why
  }
  const powershell = unit.dialect === 'powershell'
  if (powershell && /setenvironmentvariable/i.test(unit.text)) opaque('[Environment]::SetEnvironmentVariable sets an environment variable the guard does not read')
  let reads = false
  let exports = false
  for (const command of splitCommands(lex(unit.text, unit.dialect, unit.chain === true, unit.arithmetic === true).tokens)) {
    const words = wordsOf(command.tokens)
    const values = words.map((w) => w.value)
    const names = values.map(programName)
    const artisan = names.indexOf('artisan')
    if (artisan !== -1 && values.slice(artisan + 1).some((x) => /^(?:config:cache|optimize)$/i.test(x))) env.cachesConfig = true
    const loader = names.find((v) => ENV_LOADERS.has(v))
    if (loader !== undefined) opaque(`\`${loader}\` loads environment variables from a file the guard does not read`)
    for (const [j, v] of names.entries()) {
      if (j > 0 && (v === 'cross-env' || v === 'cross-env-shell')) for (const w of words.slice(j + 1)) if (!setting(w)) break
      if ((j > 0 && v === 'env') || v === 'sudo') for (const w of words.slice(j + 1)) if (!w.value.startsWith('-')) setting(w)
    }
    if (powershell) {
      const m = ENV_VARIABLE.exec(values[0] ?? '')
      if (m !== null && m[2] !== undefined) write(m[1]!, m[2] === '+=' || m[3]!.includes('$') ? null : m[3]!)
      else if (m !== null && POWERSHELL_ASSIGN.test(values[1] ?? '')) write(m[1]!, values[1] === '=' && words.length === 3 && !isDynamicWord(words[2]!) ? values[2]! : null)
    }
    let k = 0
    while (!powershell && k < words.length && (setting(words[k]!) || SHELL_KEYWORDS.has(values[k]!) || LINE_ENV_PREFIXES.has(names[k]!))) k++
    if (k >= words.length) continue
    const name = names[k]!
    const args = words.slice(k + 1)
    if (name === 'source' || name === '.') opaque(`\`${values[k]}\` runs a file that can set environment variables the guard does not read`)
    else if (name === 'eval' || name === 'iex' || name === 'invoke-expression') opaque(`\`${values[k]}\` runs text that can set environment variables the guard does not read`)
    else if (name === 'direnv' && values[k + 1] === 'exec') opaque('`direnv exec` loads environment variables from a file the guard does not read')
    else if (name === 'read' || name === 'readarray' || name === 'mapfile' || (name === 'printf' && args.some((w) => /^-[A-Za-z]*v/.test(w.value)))) reads = true
    if (powershell) {
      if (POWERSHELL_FOLDER_CHANGES.has(name) && args.some((w) => ENV_PATH.test(w.value))) opaque('a change into the env: drive lets later commands set environment variables by a bare name')
      if (!ENV_ITEM_WRITERS.has(name)) continue
      const path = args.findIndex((w) => ENV_PATH.test(w.value))
      if (path === -1) continue
      const at = (flag: RegExp): Word | undefined => {
        const i = args.findIndex((w) => flag.test(w.value))
        return i === -1 ? undefined : args[i + 1]
      }
      const nameWord = args[path]!.value.replace(ENV_PATH, '') === '' ? at(/^-name$/i) : args[path]
      const key = nameWord === undefined ? '' : nameWord.value.replace(ENV_PATH, '')
      if (nameWord === undefined || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
        opaque('an environment variable is written through the env: drive under a name the guard cannot read')
        continue
      }
      const value = at(/^-value$/i) ?? args.slice(path + 1).find((w) => !w.value.startsWith('-'))
      write(key, value === undefined || isDynamicWord(value) ? null : value.value)
      continue
    }
    if (ENV_EXPORTERS.has(name)) {
      const exported = name === 'export' || args.some((w) => /^-[A-Za-z]*x/.test(w.value))
      if (exported) exports = true
      for (const a of args) {
        if (!isDynamicWord(a) && a.value.startsWith('-')) continue
        if (setting(a)) continue
        if (exported && (isDynamicWord(a) || /[$`]/.test(a.value))) opaque('an exported environment variable is named by a variable or a substitution')
      }
    } else if (ENV_SETTERS.has(name)) {
      for (let j = 0; j < args.length; j++) {
        const v = args[j]!.value
        if (/^(?:-[A-Za-z]*S|--split-string)/.test(v)) opaque(`\`${name} -S\` splits a string into environment variables the guard does not read`)
        else if (v === '-u' || v === '--unset' || v === '-C' || v === '--chdir') j++
        else if (!v.startsWith('-') && !setting(args[j]!)) break
      }
    } else if (name === 'shopt' && args.some((w) => w.value === 'allexport') && args.some((w) => /^-[A-Za-z]*s/.test(w.value))) {
      opaque('`shopt -o -s allexport` exports every variable the command sets, which the guard does not read')
    } else if (name === 'set') {
      const prompt = args.some((w) => /^\/[ap]$/i.test(w.value))
      for (let j = 0; j < args.length && args[j]!.value !== '--'; j++) {
        const v = args[j]!.value
        if (/^-[A-Za-z]*a/.test(v) || (v === '-o' && args[j + 1]?.value === 'allexport')) opaque('`set -a` exports every variable the command sets, which the guard does not read')
        else setting(args[j]!, prompt)
      }
    }
  }
  if (reads && exports) opaque('a variable read from input or `printf -v` and then exported cannot be read')
  return env
}

function envFileValues(text: string, key: string): Array<string | null> {
  const out: Array<string | null> = []
  for (const m of text.replace(/^\uFEFF/, '').matchAll(new RegExp(`^[ \\t]*(?:export[ \\t]+)?${key}[ \\t]*=[ \\t]*(.*)$`, 'gm'))) {
    const raw = m[1]!.replace(/\r$/, '').trim()
    const quoted = /^(["'])([\s\S]*)\1/.exec(raw)
    const value = quoted !== null ? quoted[2]! : raw.replace(/(?:^|[ \t]+)#.*$/, '')
    out.push(value.includes('${') || (quoted?.[1] !== "'" && value.includes('$')) ? null : value)
  }
  return out
}

type LaravelRun = {
  project: string
  file: string
  xml: string
  env: PhpunitEnv
  configDir: string
  args: Word[]
  artisanSub: string | null
  artisanGlobals: Word[]
  php: Word[]
}

function phpOptionReason(php: Word[]): string | null {
  for (let k = 0; k < php.length; k++) {
    const v = php[k]!.value
    if (/^(?:-[cz]|--php-ini|--zend-extension)(?:=|$)/.test(v) || /^-[cz]./.test(v)) return `\`php ${v}\` loads a PHP configuration or extension the guard does not read`
    let setting: Word | undefined
    if (v === '-d' || v === '--define') setting = php[++k]
    else if (/^-d./.test(v)) setting = { ...php[k]!, value: v.slice(2) }
    else if (v.startsWith('--define=')) setting = { ...php[k]!, value: v.slice(9) }
    else continue
    const key = setting?.value.split('=')[0] ?? ''
    if (setting === undefined || !PHP_SAFE_SETTINGS.test(key)) return `\`php -d ${key}\` changes a PHP setting that can load other code or configuration before the tests`
  }
  return null
}

function laravelEnvReason(ctx: Ctx, run: LaravelRun): string | null {
  const php = phpOptionReason(run.php)
  if (php !== null) return php
  const line = lineEnv(ctx.units)
  if (line.opaque !== null) return line.opaque
  const config = PHP_CONFIG_KEYS.find((k) => line.writes.has(k))
  if (config !== undefined) return `the command sets ${config}, which changes the configuration PHP or Laravel loads`
  const own = /<phpunit\b[^>]*\sbootstrap\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(run.xml)
  const ownPath = own === null ? undefined : resolveFolder(dirname(run.file), own[1] ?? own[2] ?? '')
  for (const b of allFlagValues(run.args, /^--bootstrap$/, /^--bootstrap=([\s\S]*)$/)) {
    const path = resolveFolder(run.configDir, b.text)
    if (path === undefined || (path !== ownPath && path !== join(run.project, 'vendor', 'autoload.php'))) return '--bootstrap runs a file other than the one the phpunit configuration names, before the tests'
  }
  if (line.cachesConfig) return 'the command caches the Laravel configuration (`config:cache` or `optimize`), and a cached configuration ignores the environment phpunit.xml sets'
  if (ctx.pkg.read(join(run.project, 'bootstrap', 'cache', 'config.php')).kind !== 'missing') {
    return 'bootstrap/cache/config.php is present, so Laravel loads the cached configuration and ignores the environment phpunit.xml sets — run `php artisan config:clear` first, as its own command'
  }
  const overrides = new Map<string, Array<string | null>>()
  for (const key of DB_ENV_KEYS) if (line.writes.has(key)) overrides.set(key, [...line.writes.get(key)!])
  const files: string[] = []
  const named = run.artisanSub === null ? [] : allFlagValues([...run.artisanGlobals, ...run.args], /^--env$/, /^--env=([\s\S]*)$/)
  for (const n of named) {
    if (n.dynamic || !/^[\w.-]+$/.test(n.text)) return '--env does not name an environment file the guard can read'
    const read = ctx.pkg.read(join(run.project, `.env.${n.text}`))
    if (read.kind === 'missing') return `--env=${n.text} names .env.${n.text}, which does not exist, so Laravel falls back to .env and hands its values to the tests`
    if (read.kind !== 'text') return `.env.${n.text} could not be read`
    for (const key of DB_ENV_KEYS) {
      const values = envFileValues(read.text, key)
      if (values.length > 0) overrides.set(key, [...(overrides.get(key) ?? []), ...values])
    }
  }
  const appEnvs = [...(line.writes.get('APP_ENV') ?? [])]
  for (const m of run.xml.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<(?:server|env)\s[^>]*\bname\s*=\s*["']APP_ENV["'][^>]*>/g)) {
    appEnvs.push(/\bvalue\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(m[0])?.slice(1).find((x) => x !== undefined) ?? '')
  }
  for (const a of appEnvs) {
    if (a === null || (a !== '' && !/^[\w.-]+$/.test(a))) return 'APP_ENV comes from a value the guard cannot read, so it cannot tell which .env file Laravel loads'
    if (a !== '') files.push(`.env.${a}`)
  }
  const texts = ['.env', '.env.testing', ...files, ...named.map((n) => `.env.${n.text}`)].map((f) => readTextAt(ctx, join(run.project, f)) ?? '')
  if (texts.some((t) => envFileValues(t, 'APP_CONFIG_CACHE').some((v) => v !== ''))) return 'APP_CONFIG_CACHE is set in an environment file, which moves the configuration cache Laravel loads'
  const urlSet = DB_URL_KEYS.find((k) => !run.env.forced.has(k) && texts.some((t) => envFileValues(t, k).some((v) => v !== '')))
  if (urlSet !== undefined) return `${urlSet} is set in an environment file Laravel loads for this run and overrides the database phpunit.xml names`
  if (overrides.size === 0) return null
  const keys = [...DB_ENV_KEYS]
  const choices: Array<Array<string | null | undefined>> = keys.map((k) => overrides.get(k) ?? [run.env.forced.get(k)])
  if (choices.some((c) => c.includes(null))) return `the command sets ${keys.filter((k) => overrides.get(k)?.includes(null)).join(', ')} from a value the guard cannot read, and Laravel reads the process environment before phpunit.xml's forced values`
  if (choices.reduce((n, c) => n * c.length, 1) > 64) return 'the command sets the database variables too many ways to check'
  let combos: Array<Array<string | undefined>> = [[]]
  for (const c of choices) combos = combos.flatMap((prefix) => c.map((v) => [...prefix, v ?? undefined]))
  for (const combo of combos) {
    const forced = new Map<string, string>()
    combo.forEach((v, j) => {
      if (v !== undefined) forced.set(keys[j]!, v)
    })
    if (!isDisposableDb({ forced, unforced: [] })) {
      return `the command sets ${[...overrides.keys()].join(', ')}, and Laravel reads the process environment before phpunit.xml's forced values, so the run would not use a throwaway database`
    }
  }
  return null
}

function allFlagValues(args: Word[], flag: RegExp, attached: RegExp): Array<{ text: string; dynamic: boolean }> {
  const found: Array<{ text: string; dynamic: boolean }> = []
  for (let k = 0; k < args.length; k++) {
    const v = args[k]!.value
    if (flag.test(v)) {
      const next = args[k + 1]
      found.push(next === undefined ? { text: '', dynamic: false } : { text: next.value, dynamic: isDynamicWord(next) })
      k++
      continue
    }
    const m = attached.exec(v)
    if (m) found.push({ text: m[1]!, dynamic: isDynamicWord(args[k]!) })
  }
  return found
}

const SQLITE_VALUE_OPTIONS = new Set(['-separator', '-newline', '-nullvalue', '-vfs', '-lookaside', '-maxsize', '-mmap', '-pagecache', '-heap', '-escape'])

function sqliteStatements(args: Word[]): Word[] {
  const positionals: Word[] = []
  for (let k = 0; k < args.length; k++) {
    const v = args[k]!.value
    if (v.startsWith('-')) {
      if (SQLITE_VALUE_OPTIONS.has(v)) k++
      continue
    }
    positionals.push(args[k]!)
  }
  return positionals.slice(1)
}

function sqliteVerdict(name: string, statement: Word): TerminalVerdict {
  if (isDynamicWord(statement)) return denyDb(`\`${name}\` runs a statement built from a variable the guard cannot read`)
  const dot = statement.value.trim().split(/\s+/)[0]!.toLowerCase()
  if (dot.startsWith('.')) return SQLITE_READ_DOT.has(dot) ? ALLOW : denyDb(`\`${name} ${dot}\` is not a read-only command`)
  return fromDbVerdict(statementVerdict(statement.value))
}

function clientVerdict(spec: ClientSpec, name: string, args: Word[], bodies: string[], piped: boolean): TerminalVerdict {
  for (const w of args) {
    if (spec.unreadable?.test(w.value) || w.value === '-') return denyDb(`\`${name}\` reads its statements from a file or stdin, which the guard cannot read`)
  }
  if (spec.mode === 'redis') return fromDbVerdict(redisVerdict(args.map((w) => w.value), piped))

  if (spec.mode === 'sqlite') {
    const statements = sqliteStatements(args)
    if (statements.length > 0) return statements.map((s) => sqliteVerdict(name, s)).find(isDeny) ?? ALLOW
    if (bodies.length > 0) return bodies.map(statementVerdict).map(fromDbVerdict).find(isDeny) ?? ALLOW
    if (piped) return denyDb(`\`${name}\` reads its statements from a pipe or file, which the guard cannot read`)
    return ALLOW
  }

  const statements = spec.sqlFlags && spec.attachedSql ? allFlagValues(args, spec.sqlFlags, spec.attachedSql) : []
  if (statements.some((s) => s.dynamic)) return denyDb(`\`${name}\` runs a statement built from a variable the guard cannot read`)

  if (statements.length > 0) {
    const judge = spec.mode === 'mongo' ? mongoVerdict : statementVerdict
    return statements.map((s) => fromDbVerdict(judge(s.text))).find(isDeny) ?? ALLOW
  }
  if (bodies.length > 0 && spec.mode === 'sql') return bodies.map(statementVerdict).map(fromDbVerdict).find(isDeny) ?? ALLOW
  if (piped) return denyDb(`\`${name}\` reads its statements from a pipe, which the guard cannot read`)
  return ALLOW
}

function literalGitVerdict(name: string, args: Word[], bodies: string[], dialect: ShellDialect): TerminalVerdict {
  if (TEXT_ONLY_PROGRAMS.has(name) || SELF_JUDGED_PROGRAMS.has(name) || SHELL_BUILTINS.has(name) || DISTRO_LAUNCHERS.test(name)) return ALLOW
  if (dialect === 'powershell' && (name.startsWith('$') || name.startsWith('-') || name.startsWith("'") || name.startsWith('"'))) return ALLOW
  const values = args.map((a) => a.value)
  if (name === 'git') {
    const configValues: string[] = []
    for (let k = 0; k < values.length; k++) {
      if (values[k] === '-c' || values[k] === '--config-env') configValues.push(values[k + 1] ?? '')
      else if (/^-c./.test(values[k]!)) configValues.push(values[k]!.slice(2))
    }
    const at = gitGlobalEnd(values)
    if (values[at]?.toLowerCase() === 'config') configValues.push(...values.slice(at + 1).filter((v) => !v.startsWith('-')))
    return configValues.map(judgeCode).find(isDeny) ?? ALLOW
  }
  if (name === 'find') {
    for (let k = 0; k < args.length; k++) {
      if (!FIND_EXEC.has(values[k]!)) {
        const v = judgeCode(values[k]!)
        if (isDeny(v)) return v
        continue
      }
      let end = k + 1
      while (end < args.length && values[end] !== ';' && values[end] !== '+') end++
      const span = args.slice(k + 1, end)
      if (span.length > 0) {
        const v = literalGitVerdict(programName(span[0]!.value), span.slice(1), [], dialect)
        if (isDeny(v)) return v
      }
      k = end
    }
    return bodies.map(judgeCode).find(isDeny) ?? ALLOW
  }
  return [...values, ...bodies].map(judgeCode).find(isDeny) ?? ALLOW
}

function denyReader(name: string): TerminalVerdict {
  return deny(`'${name}' here would run commands it reads from a pipe or from another command's output; the guard cannot read them, so the command was refused — write the commands out`)
}

function shellScriptArg(args: Word[]): { code: boolean; stdin: boolean; script: Word | undefined } {
  let code = false
  let stdin = false
  for (let k = 0; k < args.length; k++) {
    const x = args[k]!.value
    if (x === '--') return { code, stdin, script: args[k + 1] }
    if (/^[-+]o$|^[-+]O$/.test(x)) {
      k++
      continue
    }
    if (/^-[a-zA-Z]*c[a-zA-Z]*$/.test(x)) code = true
    if (/^-[a-zA-Z]*s[a-zA-Z]*$/.test(x)) stdin = true
    if (x.startsWith('-') || x.startsWith('+')) {
      if (x === '-') return { code, stdin: true, script: undefined }
      continue
    }
    return { code, stdin, script: args[k] }
  }
  return { code, stdin, script: undefined }
}

function execInnerCommand(name: string, args: Word[]): Word[] | null {
  const sub = args[0]?.value
  const at = containerCommandAt(name, args.map((a) => a.value))
  if (at !== null) return args.slice(at)
  if (name === 'kubectl' && sub === 'exec') {
    const dash = args.findIndex((a) => a.value === '--')
    return dash === -1 ? null : args.slice(dash + 1)
  }
  return null
}

function readerVerdict(name: string, args: Word[], dialect: ShellDialect, piped: boolean, viaXargs: boolean): TerminalVerdict {
  const values = args.map((a) => a.value)
  if (POSIX_SHELLS.has(name)) {
    if (piped && viaXargs) return denyReader(name)
    const s = shellScriptArg(name === 'bash' && args[0]?.value === '~' ? args.slice(1) : args)
    if (s.script?.procsub === true) return denyReader(name)
    if (s.code) return ALLOW
    if (piped && (s.stdin || s.script === undefined || STDIN_SCRIPTS.has(s.script.value))) return denyReader(name)
    return ALLOW
  }
  if (dialect === 'bash' && (name === 'source' || name === '.')) {
    const target = args[0]
    if (target !== undefined && (target.procsub === true || STDIN_SCRIPTS.has(target.value))) return denyReader(name)
    return ALLOW
  }
  if (POWERSHELLS.has(name)) {
    if (!piped) return ALLOW
    const named = values.findIndex((v) => /^-(c|co|com|comm|comma|comman|command|f|fi|fil|file)$/i.test(v))
    if (named !== -1) return values[named + 1] === '-' ? denyReader(name) : ALLOW
    return values.some((v) => !v.startsWith('-')) && !values.includes('-') ? ALLOW : denyReader(name)
  }
  if (name === 'cmd') return piped && cmdReadsPipe(values) ? denyReader(name) : ALLOW
  if (dialect === 'powershell' && (name === 'iex' || name === 'invoke-expression')) return piped && values.length === 0 ? denyReader(name) : ALLOW
  if (INTERPRETER_FLAGS.has(name)) {
    const flag = INTERPRETER_FLAGS.get(name)!
    if (flagValues(values, flag).length > 0) return ALLOW
    const at = scriptIndex(values, flag)
    const script = args[at]
    if (script?.procsub === true) return denyReader(name)
    if (piped && (script === undefined || STDIN_SCRIPTS.has(script.value))) return denyReader(name)
    return ALLOW
  }
  if (name === 'at' || name === 'batch') return piped ? denyReader(name) : ALLOW
  if (name === 'su') return piped && !values.some((v) => /^(-[a-zA-Z]*c|--command|--session-command)(=|$)/.test(v)) ? denyReader(name) : ALLOW
  if (name === 'ssh') {
    let k = 0
    while (k < values.length && values[k]!.startsWith('-')) k += SSH_VALUE_OPTIONS.has(values[k]!) ? 2 : 1
    return piped && k + 1 >= values.length ? denyReader(name) : ALLOW
  }
  if (name === 'git' && viaXargs && piped) {
    const at = gitGlobalEnd(values)
    const verb = values[at]
    return verb === undefined || verb.includes('{}') ? denyReader('xargs git') : ALLOW
  }
  const inner = execInnerCommand(name, args)
  if (inner !== null && inner.length > 0) return readerVerdict(programName(inner[0]!.value), inner.slice(1), 'bash', piped, false)
  return ALLOW
}

function isVariable(w: Word): boolean {
  return w.expansion && w.value.startsWith('$')
}

function isDynamicWord(w: Word): boolean {
  return w.expansion || w.spliced === true
}

const SINGLE_EXPANSION = /^\$(?:[A-Za-z_][A-Za-z0-9_]*|[0-9]|\{[^}]*\}|\([\s\S]*\))$/
const BASH_MULTI_WORD = /\$(?:@|\{@[^}]*\}|\{!?[A-Za-z_][A-Za-z0-9_]*\[@\][^}]*\}|\{![A-Za-z_][A-Za-z0-9_]*@\})/
const BASH_MULTI_WORD_WHOLE = new RegExp(`^(?:${BASH_MULTI_WORD.source})$`)

const MEMBER_EXPANSION = /^\$(?:(?:[A-Za-z]+:)?[A-Za-z_]\w*|\{[^}]*\})(?:\.[A-Za-z_]\w*|\[[^\]]*\])+$/

function isWholeExpansion(w: Word): boolean {
  return w.expansion || (w.spliced === true && (SINGLE_EXPANSION.test(w.value) || w.member === true))
}

function isDynamicProgramWord(w: Word): boolean {
  return isWholeExpansion(w) && w.value !== '$RSCT_CMD_VALUE'
}

const PLAIN_VARIABLE = /^\$(?:(?:[A-Za-z]+:)?[A-Za-z_][A-Za-z0-9_]*|[0-9]|\{[^}\s'"$`*@]*\})$/

function mayHoldSeveralWords(w: Word, dialect: ShellDialect): boolean {
  if (dialect === 'bash' && w.spliced === true && !w.expansion) return BASH_MULTI_WORD.test(w.value)
  if (!w.expansion || w.glob === true || w.value === '$RSCT_CMD_VALUE') return false
  if (dialect === 'powershell') return w.quoted !== true && (w.listed === true || !PLAIN_VARIABLE.test(w.value))
  return BASH_MULTI_WORD_WHOLE.test(w.value) || (w.quoted !== true && !PLAIN_VARIABLE.test(w.value))
}

function onlyVersionOrHelp(after: Word[]): boolean {
  return after.length === 1 && !isDynamicWord(after[0]!) && /^--(?:version|help)$/.test(after[0]!.value)
}

function dynamicProgramVerdict(w: Word, after: Word[], fed: boolean): TerminalVerdict {
  if (onlyVersionOrHelp(after) && !fed) return ALLOW
  return denyDb(`the program name '${w.value}' comes from a variable, a substitution or an expression, so the guard cannot read which program runs or whether it writes to a database (write the program name out; only \`--version\` or \`--help\` alone passes)`)
}

function wordsOf(command: Token[]): Word[] {
  return command.filter((t): t is Extract<Token, { kind: 'word' }> => t.kind === 'word' && t.redirect !== true)
}

function splitJoined(words: Word[]): Word[] {
  return words.flatMap((w) => (!w.expansion && /\s/.test(w.value) ? wordsOf(lex(w.value, 'bash').tokens) : [w]))
}

function gitGlobalEnd(args: string[]): number {
  let j = 0
  while (j < args.length) {
    const a = args[j]!
    if (a === '-C' || GIT_VALUE_OPTIONS.has(a)) {
      j += 2
      continue
    }
    if (GIT_GLOBAL_FLAGS.has(a) || /^--[\w-]+=/.test(a)) {
      j++
      continue
    }
    break
  }
  return j
}

function mayNameGatedVerb(next: string): boolean {
  const lower = next.toLowerCase()
  return next.startsWith('-') || BLOCKED_GIT_VERBS.has(lower) || lower === 'pr'
}

function judgeDynamicProgram(after: Word[]): TerminalVerdict {
  const args = after.map((w) => w.value)
  const at = gitGlobalEnd(args)
  const verb = args[at]?.toLowerCase()
  const alias = verb === undefined ? undefined : scanGitOptions(args).aliases[verb]?.replace(/^\s*!/, '')
  const viaAlias = alias !== undefined && (BLOCKED_GIT_VERBS.has(alias.trim().split(/\s+/)[0]!.toLowerCase()) || CODE_GIT_TEXT.test(alias))
  const gitVerb = viaAlias || (verb !== undefined && BLOCKED_GIT_VERBS.has(verb) && !isAllowedForm(verb, args.slice(0, at), args.slice(at + 1), after.slice(at + 1).map(isDynamicWord)))
  const ghFirst = args.find((a, k) => !a.startsWith('-') && !GH_VALUE_OPTIONS.has(args[k - 1] ?? ''))
  const ghMerge = ghFirst?.toLowerCase() === 'pr' && isDeny(judgeGh(args, after.map(isDynamicWord)))
  if (!gitVerb && !ghMerge) return ALLOW
  return deny(`a command name built from a variable, a substitution or a brace or glob pattern is followed by '${gitVerb ? args[at] : 'pr merge'}'; the guard cannot read which program that is, so the command was refused — write the program name out`)
}

function startProcessParam(word: string): { kind: 'program' | 'arguments' | 'value' | 'switch'; attached: string | null } | null {
  const m = /^-([A-Za-z]+)(?::(.*))?$/s.exec(word)
  if (!m) return null
  const name = m[1]!.toLowerCase()
  const exact = START_PROCESS_PARAMS.get(name)
  const kinds = exact !== undefined ? [exact] : [...START_PROCESS_PARAMS].filter(([p]) => p.startsWith(name)).map(([, k]) => k)
  return kinds.length === 1 ? { kind: kinds[0]!, attached: m[2] ?? null } : null
}

function judgeStartProcess(after: Word[], ctx: Ctx): TerminalVerdict {
  if (ctx.depth > MAX_DEPTH) return deny('the command nests shells or substitutions too deeply to be read; write it out plainly')
  let program: Word | null = null
  const args: Word[] = []
  let inArguments = false
  for (let k = 0; k < after.length; k++) {
    const w = after[k]!
    if (inArguments && w.listed) {
      args.push(w)
      continue
    }
    const p = w.expansion ? null : startProcessParam(w.value)
    if (p) {
      inArguments = false
      if (p.kind === 'switch') continue
      const value: Word | undefined = p.attached !== null ? { value: p.attached, expansion: false } : after[++k]
      if (value === undefined) continue
      if (p.kind === 'program') program = value
      else if (p.kind === 'arguments') {
        args.push(value)
        inArguments = true
      }
      continue
    }
    inArguments = false
    if (program !== null) args.push(w)
    else program = w
  }
  if (program === null) return ALLOW
  const toToken = (x: Word): Token => ({ kind: 'word', value: x.value, ...(x.keyValue !== undefined ? { keyValue: x.keyValue } : {}), expansion: x.expansion, ...(x.spliced ? { spliced: true as const } : {}), ...(x.member ? { member: true as const } : {}), ...(x.listed ? { listed: true as const } : {}) })
  const v = judgeCommandWords([program, ...splitJoined(args)].map(toToken), 'powershell', ctx, false, true)
  if (isDeny(v)) return v
  const windows = args.flatMap((w): Word[] => (!w.expansion && /\s/.test(w.value) ? splitWindowsCommandLine(w.value).map((value) => ({ value, expansion: false })) : [w]))
  return judgeCommandWords([program, ...windows].map(toToken), 'powershell', ctx, false, true)
}

function bodiesOf(command: Token[]): string[] {
  return command.filter((t): t is Extract<Token, { kind: 'body' }> => t.kind === 'body').map((t) => t.text)
}

function switchKeyVerdict(text: string): TerminalVerdict {
  const decoded = decodeUnicodeEscapes(text)
  if (HOOKS_OFF_KEY.test(text) || HOOKS_OFF_KEY.test(decoded)) return denyHooksOff()
  const hex = decoded.replace(/\\x([0-9a-fA-F]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)))
  if (namesKeyFolder(text) || (decoded !== text && namesKeyFolder(decoded)) || (hex !== decoded && namesKeyFolder(hex))) return denyKeyFolder()
  if (DATABASE_SWITCH_KEY.test(text) || DATABASE_SWITCH_KEY.test(decoded)) {
    return deny('a command that mentions database_guard or database_test_guard is refused: switching the database guard off is the developer\'s own edit of .rsct.json')
  }
  return ALLOW
}

function judgeText(text: string, dialect: ShellDialect, ctx: Ctx, firstPiped = false): TerminalVerdict {
  if (ctx.depth > MAX_DEPTH) return deny('the command nests shells or substitutions too deeply to be read; write it out plainly')
  const keys = switchKeyVerdict(text)
  if (isDeny(keys)) return keys
  const here = ctx.folder.current
  const start = here ?? ctx.folder.start
  const lexed = lex(text, dialect)
  const commands = splitCommands(lexed.tokens, firstPiped)
  const words = commands.map((c) => wordsOf(c.tokens).map((w) => w.value).join(' ')).join('\n')
  const inner: Ctx = { ...ctx, depth: ctx.depth + 1, folder: folderAt(start, here, ctx.folder.keyBases), units: [...ctx.units, { text, dialect, words }] }
  const nestedAt: Array<Lexed['nested']> = commands.map(() => [])
  for (const n of lexed.nested) {
    const v = judgeText(n.text, n.dialect, { ...inner, captured: true }, n.piped === true)
    if (isDeny(v)) return v
    const k = commandAt(commands, n.at)
    if (k !== -1) nestedAt[k]!.push(n)
  }
  const fed = feedGroups(commands) || (dialect === 'bash' && commands.some((c, k) => c.piped && nestedAt[k]!.length > 0))
  const arithmetic = text.includes('$((')
  const unitBefore = dialect === 'powershell' || fed || arithmetic ? { wrote: new Set(inner.unit.wrote), wroteUnknown: inner.unit.wroteUnknown } : inner.unit
  const v = judgeCommandList(commands, dialect, inner, nestedAt, here)
  if (!isDeny(v) && arithmetic) mainArithmeticReading(text, dialect, ctx, lexed, firstPiped, start, here, unitBefore)
  if (!isDeny(v) && fed) {
    const late = judgeCommandList(commands, dialect, { ...inner, folder: folderAt(start, here, ctx.folder.keyBases), unit: unitBefore }, nestedAt, here, true)
    if (isDeny(late)) ctx.late.verdict ??= late
  }
  if (isDeny(v) || dialect !== 'powershell') return v
  const launched = launchCallsVerdict(text, inner)
  if (isDeny(launched)) ctx.late.verdict ??= launched
  const fresh = (): Ctx => ({ ...inner, folder: folderAt(start, here, ctx.folder.keyBases), unit: { wrote: new Set(unitBefore.wrote), wroteUnknown: unitBefore.wroteUnknown } })
  powerShellPasses(commands, nestedAt, false, fresh, here, ctx)
  const relexed = text.includes('&&') ? lex(text, dialect, true) : lexed
  if (!sameTokens(relexed.tokens, lexed.tokens)) {
    const chained = splitCommands(relexed.tokens, firstPiped)
    const chainedAt: Array<Lexed['nested']> = chained.map(() => [])
    for (const n of relexed.nested) {
      const k = commandAt(chained, n.at)
      if (k !== -1) chainedAt[k]!.push(n)
    }
    const chainedWords = chained.map((c) => wordsOf(c.tokens).map((w) => w.value).join(' ')).join('\n')
    const units = [...ctx.units, { text, dialect, words: chainedWords, chain: true as const }]
    powerShellPasses(chained, chainedAt, true, () => ({ ...fresh(), units }), here, ctx)
  }
  return ALLOW
}

function mainArithmeticReading(text: string, dialect: ShellDialect, ctx: Ctx, lexed: Lexed, firstPiped: boolean, start: string | undefined, here: string | undefined, unitBefore: ScriptUnit): void {
  const relexed = lex(text, dialect, false, true)
  if (sameTokens(relexed.tokens, lexed.tokens)) return
  const commands = splitCommands(relexed.tokens, firstPiped)
  const words = commands.map((c) => wordsOf(c.tokens).map((w) => w.value).join(' ')).join('\n')
  const inner: Ctx = {
    ...ctx,
    depth: ctx.depth + 1,
    folder: folderAt(start, here, ctx.folder.keyBases),
    unit: { wrote: new Set(unitBefore.wrote), wroteUnknown: unitBefore.wroteUnknown },
    units: [...ctx.units, { text, dialect, words, arithmetic: true as const }],
  }
  const nestedAt: Array<Lexed['nested']> = commands.map(() => [])
  let v: TerminalVerdict = ALLOW
  for (const n of relexed.nested) {
    v = judgeText(n.text, n.dialect, inner, n.piped === true)
    if (isDeny(v)) break
    const k = commandAt(commands, n.at)
    if (k !== -1) nestedAt[k]!.push(n)
  }
  if (!isDeny(v)) v = judgeCommandList(commands, dialect, inner, nestedAt, here)
  if (isDeny(v)) ctx.late.verdict ??= v
  for (const file of inner.unit.wrote) ctx.unit.wrote.add(file)
  if (inner.unit.wroteUnknown) ctx.unit.wroteUnknown = true
}

function sameTokens(a: Token[], b: Token[]): boolean {
  return a === b || (a.length === b.length && a.every((t, k) => t.kind === b[k]!.kind && (t.kind !== 'word' || t.value === (b[k] as Extract<Token, { kind: 'word' }>).value)))
}

function powerShellPasses(commands: Command[], nestedAt: Array<Lexed['nested']>, whole: boolean, fresh: () => Ctx, here: string | undefined, ctx: Ctx): void {
  if (whole) {
    const v = judgeCommandList(commands, 'powershell', fresh(), nestedAt, here)
    if (isDeny(v)) ctx.late.verdict ??= v
  }
  let long = false
  const stripped = commands.map((c) => {
    const tokens = withoutPowerShellPrefix(c.tokens)
    if (tokens === 'long') long = true
    return tokens === null || tokens === 'long' ? c : { ...c, tokens, assigned: true as const }
  })
  if (long) {
    ctx.late.verdict ??= deny(`a PowerShell statement assigns more than ${MAX_POWERSHELL_ASSIGNS} times in a row before its command, more than the guard reads; write it plainly`)
    return
  }
  if (stripped.every((c, k) => c === commands[k])) return
  const late = judgeCommandList(stripped, 'powershell', fresh(), nestedAt, here)
  if (isDeny(late)) ctx.late.verdict ??= late
}

const LAUNCH_METHOD = /(\.|::)\s*(start|run|exec|shellexecute|invokescript|newscriptblock|addscript|addcommand|addargument|addparameter|create|expandstring)\s*\(/gi
const LAUNCHER_TYPE = /^\[\s*(?:system\.)?(?:diagnostics\.process(?:startinfo)?|(?:management\.automation\.)?(?:powershell|scriptblock|runspaces\.runspace(?:factory)?)|runspacefactory|wmiclass|management\.managementclass)\s*\]$/i
const LAUNCHER_MAKER = /new-object\s+(?:-c(?:o(?:m(?:o(?:b(?:j(?:e(?:c(?:t)?)?)?)?)?)?)?)?\s+|-t(?:y(?:p(?:e(?:n(?:a(?:m(?:e)?)?)?)?)?)?)?\s+)?['"]?(?:wscript\.shell|shell\.application|(?:system\.)?diagnostics\.process(?:startinfo)?)\b|\[\s*(?:system\.)?diagnostics\.process(?:startinfo)?\s*\]::new|\[\s*(?:system\.management\.automation\.)?powershell\s*\]::create|\[\s*wmiclass\s*\]\s*['"]?\s*win32_process|get-(?:wmiobject|ciminstance|cimclass)\b[^;|\n]*win32_process|\[\s*(?:system\.management\.automation\.)?scriptblock\s*\]::create|runspacefactory\s*\]::createrunspace/i
const SCRIPT_METHODS = new Set(['addscript', 'invokescript', 'newscriptblock'])
const COMMAND_METHODS = new Set(['addcommand', 'addargument', 'addparameter'])

type LaunchCall = { method: string; receiver: string; launcher: boolean; args: string; close: number; chain: number }

function denyLaunchArgument(): TerminalVerdict {
  return deny('a .NET, COM or WMI launcher here is given a command the guard cannot tie to text written in this command, so it was refused — write the command out')
}

function matchBack(text: string, close: number, open: string, shut: string): number {
  let depth = 0
  for (let j = close; j >= 0; j--) {
    if (text[j] === shut) depth++
    else if (text[j] === open && --depth === 0) return j
  }
  return -1
}

function matchForward(text: string, open: number): number {
  let depth = 0
  let quote: string | null = null
  for (let j = open; j < text.length; j++) {
    const ch = text[j]!
    if (quote !== null) {
      if (ch === '`' && quote === '"') j++
      else if (ch === quote) quote = null
      continue
    }
    if (ch === "'" || ch === '"') quote = ch
    else if (ch === '(') depth++
    else if (ch === ')' && --depth === 0) return j
  }
  return -1
}

function parenPairs(text: string): Map<number, number> {
  const pairs = new Map<number, number>()
  const stack: number[] = []
  let quote: string | null = null
  for (let j = 0; j < text.length; j++) {
    const ch = text[j]!
    if (quote !== null) {
      if (ch === '`' && quote === '"') j++
      else if (ch === quote) quote = null
      continue
    }
    if (ch === "'" || ch === '"') quote = ch
    else if (ch === '(') {
      stack.push(j)
      pairs.set(j, -1)
    } else if (ch === ')') {
      const open = stack.pop()
      if (open !== undefined) pairs.set(open, j)
    }
  }
  return pairs
}

function splitLaunchArgs(s: string): string[] {
  const out: string[] = []
  let quote: string | null = null
  let start = 0
  for (let j = 0; j < s.length; j++) {
    const ch = s[j]!
    if (quote !== null) {
      if (ch === '`' && quote === '"') j++
      else if (ch === quote) quote = null
      continue
    }
    if (ch === "'" || ch === '"') quote = ch
    else if (ch === ',') {
      out.push(s.slice(start, j).trim())
      start = j + 1
    }
  }
  const last = s.slice(start).trim()
  if (last !== '' || out.length > 0) out.push(last)
  return out
}

function launchLiteral(arg: string): { text: string } | 'other' | null {
  const single = /^'((?:[^']|'')*)'$/.exec(arg)
  if (single) return { text: single[1]!.replace(/''/g, "'") }
  const double = /^"((?:[^"`$]|`.)*)"$/.exec(arg)
  if (double) return { text: double[1]!.replace(/`(.)/g, '$1') }
  if (/^(?:-?\d+|\$true|\$false|\$null)$/i.test(arg)) return 'other'
  return null
}

function denyLaunchLarge(): TerminalVerdict {
  return deny(`the commands a .NET launcher builds here from a ProcessStartInfo are over ${MAX_COMMAND_BYTES / 1024} KiB together with the command, too long to judge in time; the developer runs it`)
}

function startInfoParts(text: string, name: string): { parts: string[]; unread: boolean } {
  const parts: string[] = []
  let unread = false
  const v = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const ctor = new RegExp(`\\$${v}\\s*=\\s*(?:new-object\\s+(?:-typename\\s+)?['"]?(?:system\\.)?diagnostics\\.processstartinfo['"]?|\\[\\s*(?:system\\.)?diagnostics\\.processstartinfo\\s*\\]::new)\\s*\\(`, 'gi')
  for (const m of text.matchAll(ctor)) {
    const close = matchForward(text, m.index + m[0].length - 1)
    if (close === -1) return { parts, unread: true }
    for (const a of splitLaunchArgs(text.slice(m.index + m[0].length, close))) {
      const lit = launchLiteral(a)
      if (lit === null) unread = true
      else if (lit !== 'other') parts.push(lit.text)
    }
  }
  const set = new RegExp(`\\$${v}(?:\\.startinfo)?\\.(?:filename|arguments)\\s*=\\s*('(?:[^']|'')*'|"(?:[^"\`]|\`.)*"|[^;\\n|]+)`, 'gi')
  for (const m of text.matchAll(set)) {
    const lit = launchLiteral(m[1]!.trim())
    if (lit === null || lit === 'other') unread = true
    else parts.push(lit.text)
  }
  const add = new RegExp(`\\$${v}(?:\\.startinfo)?\\.argumentlist\\.add\\s*\\(`, 'gi')
  for (const m of text.matchAll(add)) {
    const close = matchForward(text, m.index + m[0].length - 1)
    const lit = close === -1 ? null : launchLiteral(text.slice(m.index + m[0].length, close).trim())
    if (lit === null || lit === 'other') unread = true
    else parts.push(lit.text)
  }
  if (new RegExp(`\\$${v}(?:\\.startinfo)?\\s*=\\s*\\$`, 'i').test(text)) unread = true
  if (!new RegExp(`\\$${v}\\b(?:\\.startinfo)?\\s*=|\\$${v}(?:\\.startinfo)?\\.(?:filename|arguments|argumentlist)\\b`, 'i').test(text)) unread = true
  return { parts, unread }
}

const LAUNCHER_HINT = /\[\s*(?:system\.)?(?:diagnostics\.process|(?:management\.automation\.)?(?:powershell|scriptblock|runspaces\.runspace)|runspacefactory|wmiclass|management\.managementclass)|\$executioncontext/i

function launchCalls(text: string, ctx: Ctx): LaunchCall[] | null {
  const renamed = /using\s+namespace|typeaccelerators/i.test(text)
  if (!renamed && !LAUNCHER_HINT.test(text) && !LAUNCHER_MAKER.test(text)) return []
  const vars = new Set<string>()
  for (const m of text.matchAll(/\$(\w+)\s*=\s*([^;\n|]*)/g)) if (LAUNCHER_MAKER.test(m[2]!)) vars.add(m[1]!.toLowerCase())
  const calls: LaunchCall[] = []
  const pairs = parenPairs(text)
  const byClose = new Map<number, LaunchCall>()
  for (const m of text.matchAll(LAUNCH_METHOD)) {
    if (ctx.now() > ctx.workDeadline) return null
    const open = m.index + m[0].length - 1
    const close = pairs.get(open) ?? matchForward(text, open)
    if (close === -1) continue
    let j = m.index - 1
    while (j >= 0 && /\s/.test(text[j]!)) j--
    let receiver = ''
    let launcher = false
    let chain = -1
    if (text[j] === ']') {
      const start = matchBack(text, j, '[', ']')
      receiver = start === -1 ? '' : text.slice(start, j + 1)
      launcher = LAUNCHER_TYPE.test(receiver) || (renamed && receiver !== '')
    } else if (text[j] === ')') {
      const start = matchBack(text, j, '(', ')')
      const previous = byClose.get(j)
      if (previous !== undefined) {
        receiver = previous.receiver
        launcher = previous.launcher
        chain = previous.chain === -1 ? calls.indexOf(previous) : previous.chain
      } else if (start !== -1) {
        receiver = text.slice(start, j + 1)
        launcher = LAUNCHER_MAKER.test(receiver)
      }
    } else {
      let start = j
      while (start >= 0 && /[\w.$:{}]/.test(text[start]!)) start--
      receiver = text.slice(start + 1, j + 1)
      const lower = receiver.toLowerCase()
      launcher = lower.startsWith('$executioncontext') || vars.has(lower.replace(/^\$\{?/, '').split(/[.}]/)[0]!)
    }
    const call = { method: m[2]!.toLowerCase(), receiver, launcher, args: text.slice(open + 1, close), close, chain }
    calls.push(call)
    if (!byClose.has(close)) byClose.set(close, call)
  }
  return calls
}

function launchCallsVerdict(text: string, ctx: Ctx): TerminalVerdict {
  if (!/\(/.test(text) && !/win32_process/i.test(text)) return ALLOW
  const lines: Array<{ text: string; dialect: 'line' | 'powershell' }> = []
  const chains = new Map<number, string[]>()
  const calls = launchCalls(text, ctx)
  if (calls === null) return denySlow()
  const infos = new Map<string, { parts: string[]; unread: boolean; bytes: number }>()
  const infoOf = (name: string): { parts: string[]; unread: boolean; bytes: number } => {
    let info = infos.get(name)
    if (info === undefined) {
      const found = startInfoParts(text, name)
      infos.set(name, (info = { ...found, bytes: found.parts.reduce((n, p) => n + Buffer.byteLength(p, 'utf8') + 1, 0) }))
    }
    return info
  }
  const spend = (bytes: number): boolean => {
    ctx.pkg.bytes += bytes
    return ctx.pkg.bytes > MAX_COMMAND_BYTES
  }
  for (const [k, c] of calls.entries()) {
    if (!c.launcher) continue
    const args = c.args.trim() === '' ? [] : splitLaunchArgs(c.args)
    const strings: string[] = []
    for (const a of args) {
      const lit = launchLiteral(a)
      if (lit === 'other') continue
      if (lit !== null) {
        strings.push(lit.text)
        continue
      }
      const variable = /^\$(\w+)$/.exec(a)
      if (variable === null || c.method !== 'start') return denyLaunchArgument()
      const info = infoOf(variable[1]!)
      if (info.unread) return denyLaunchArgument()
      if (spend(info.bytes)) return denyLaunchLarge()
      for (const p of info.parts) strings.push(p)
    }
    if (args.length === 0 && (c.method === 'start' || c.method === 'run' || c.method === 'exec')) {
      const base = /^\$\{?(\w+)/.exec(c.receiver)
      if (base !== null) {
        const info = infoOf(base[1]!)
        if (info.unread) return denyLaunchArgument()
        if (spend(info.bytes)) return denyLaunchLarge()
        for (const p of info.parts) strings.push(p)
      }
    }
    if (strings.length === 0) continue
    if (COMMAND_METHODS.has(c.method)) {
      const id = c.chain === -1 ? k : c.chain
      chains.set(id, [...(chains.get(id) ?? []), ...strings])
    } else if (SCRIPT_METHODS.has(c.method) || (c.method === 'create' && /scriptblock/i.test(c.receiver))) lines.push({ text: strings.join('\n'), dialect: 'powershell' })
    else if (c.method === 'expandstring') lines.push({ text: `"${strings.join('')}"`, dialect: 'powershell' })
    else lines.push({ text: strings.join(' '), dialect: 'line' })
  }
  for (const words of chains.values()) lines.push({ text: words.join(' '), dialect: 'line' })
  if (/invoke-(?:wmi|cim)method\b[^;\n|]*win32_process|win32_process[^;\n|]*invoke-(?:wmi|cim)method/i.test(text)) {
    for (const m of text.matchAll(/commandline\s*=\s*('(?:[^']|'')*'|"(?:[^"`]|`.)*"|[^;}\n]+)/gi)) {
      const lit = launchLiteral(m[1]!.trim())
      if (lit === null || lit === 'other') return denyLaunchArgument()
      lines.push({ text: lit.text, dialect: 'line' })
    }
    for (const m of text.matchAll(/-argumentlist\s+(\S+)/gi)) {
      const lit = launchLiteral(m[1]!.trim())
      if (lit === null && !/^['"]/.test(m[1]!)) return denyLaunchArgument()
    }
  }
  for (const l of lines) {
    if (ctx.now() > ctx.workDeadline) return denySlow()
    const v =
      l.dialect === 'powershell'
        ? judgeText(l.text, 'powershell', ctx)
        : [() => judgeText(l.text, 'bash', ctx), () => judgeCmdTexts([{ text: l.text, source: 'uncertain' }], ctx), () => judgeText(l.text, 'powershell', ctx)].reduce<TerminalVerdict>((found, read) => (isDeny(found) ? found : read()), ALLOW)
    if (isDeny(v)) return v
  }
  return ALLOW
}

function commandAt(commands: Command[], at: number): number {
  let lo = 0
  let hi = commands.length - 1
  let found = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (commands[mid]!.from <= at) {
      found = mid
      lo = mid + 1
    } else hi = mid - 1
  }
  return found
}

function judgeCommandList(commands: Command[], dialect: ShellDialect, inner: Ctx, nestedAt: Array<Lexed['nested']>, here: string | undefined, groups = false): TerminalVerdict {
  const saved: Array<{ current: string | undefined; keyBases: string[] | undefined }> = []
  const keysHere = inner.folder.keyBases
  let items: string[] | null = null
  const held: Array<string[] | null> = []
  for (let k = 0; k < commands.length; k++) {
    const command = commands[k]!
    for (let n = 0; n < (command.blocks ?? 0); n++) held.push(items)
    for (let n = 0; n < command.opens; n++) saved.push({ current: inner.folder.current, keyBases: inner.folder.keyBases })
    const before = inner.folder.current
    const keysBefore = inner.folder.keyBases
    const piped = groups && (command.piped || command.fed === true)
    const feed = groups ? command.feed : undefined
    const given = piped ? { pipe: true, file: false, bodies: [] } : feed
    if (groups ? given !== undefined : before !== here || inner.folder.keyBases !== keysHere) {
      for (const n of nestedAt[k]!) {
        const v = judgeText(n.text, n.dialect, { ...inner, captured: true, folder: folderAt(before ?? inner.folder.start, before, inner.folder.keyBases), ...(given !== undefined ? { input: given } : {}) }, n.piped === true)
        if (isDeny(v)) {
          inner.late.verdict ??= v
          break
        }
      }
    }
    const fedIn = feed !== undefined ? { ...inner, input: feed } : inner
    const marked = command.assigned === true ? { ...fedIn, captured: true as const } : fedIn
    const fedItems = command.piped && items !== null ? { ...marked, pipeRoots: items } : marked
    const block = held[held.length - 1]
    const own = block !== undefined && block !== null ? { ...fedItems, blockItems: block } : fedItems
    items = dialect === 'powershell' ? (pathMember(command.tokens) ? items : itemRootsOf(command.tokens, command.piped ? items : null)) : null
    const v = judgeCommandWords(command.tokens, dialect, commands[k + 1]?.piped === true ? { ...own, feeds: true } : own, command.piped || piped, command.called === true && !assignsAfterBackground(command.tokens))
    if (isDeny(v)) return v
    for (let n = 0; n < (command.unblocks ?? 0) && held.length > 0; n++) {
      const outer = held.pop()!
      items = outer === null ? items : items === null ? outer : [...outer, ...items]
    }
    if (dialect === 'bash' && ((command.piped && !(groups && command.opens > 0)) || commands[k + 1]?.piped === true)) {
      inner.folder.current = before
      setKeyBases(inner.folder, keysBefore)
    }
    for (let n = 0; n < command.closes && saved.length > 0; n++) {
      const back = saved.pop()!
      inner.folder.current = back.current
      setKeyBases(inner.folder, back.keyBases)
    }
  }
  return ALLOW
}

const POWERSHELL_ASSIGN = /^(?:[-+*/%]|\?\?)?=$/
const POWERSHELL_GLUED_ASSIGN = /^(\$[^=]*|\[[^=]*|[A-Za-z_][A-Za-z0-9_]*)(=)([\s\S]*)$/
const POWERSHELL_LEADING_ASSIGN = /^((?:[-+*/%]|\?\?)?=)([\s\S]+)$/
const POWERSHELL_EXIT_WORDS = new Set(['return', 'throw', 'exit'])

type WordToken = Extract<Token, { kind: 'word' }>

function plainWord(value: string): WordToken {
  return { kind: 'word', value, expansion: false }
}

function isPlainWordToken(t: Token | undefined): t is WordToken {
  return t !== undefined && t.kind === 'word' && t.redirect !== true
}

function isAssignTarget(t: WordToken): boolean {
  return t.value.startsWith('$') || t.value.startsWith('[')
}

function isBareKey(t: WordToken): boolean {
  return /^[A-Za-z_][A-Za-z0-9_-]*$/.test(t.value)
}

function startsCommandMode(t: Token | undefined, next: Token | undefined): boolean {
  if (!isPlainWordToken(t) || t.string === true || (isPlainWordToken(next) && next.listed === true)) return false
  return /^[A-Za-z_.\\/~]/.test(t.value)
}

function splitGluedAssign(tokens: Token[], at: number): Token[] {
  const t = tokens[at]
  if (!isPlainWordToken(t) || t.quoted === true) return tokens
  const m = POWERSHELL_GLUED_ASSIGN.exec(t.value)
  if (m === null) return tokens
  const pieces: Token[] = [{ ...t, value: m[1]! }, plainWord(m[2]!)]
  if (m[3] !== '') pieces.push(plainWord(m[3]!))
  return [...tokens.slice(0, at), ...pieces, ...tokens.slice(at + 1)]
}

function splitLeadingAssign(tokens: Token[], at: number): Token[] {
  const t = tokens[at]
  if (!isPlainWordToken(t) || t.quoted === true) return tokens
  const m = POWERSHELL_LEADING_ASSIGN.exec(t.value)
  if (m === null) return tokens
  return [...tokens.slice(0, at), plainWord(m[1]!), plainWord(m[2]!), ...tokens.slice(at + 1)]
}

function withoutPowerShellPrefix(command: Token[]): Token[] | null | 'long' {
  let tokens = command
  let k = 0
  let changed = false
  for (let steps = 0; ; steps++) {
    if (steps > MAX_POWERSHELL_ASSIGNS) return 'long'
    tokens = splitGluedAssign(tokens, k)
    let j = k
    while (isPlainWordToken(tokens[j]) && isAssignTarget(tokens[j] as WordToken)) j++
    if (j === k && isPlainWordToken(tokens[k]) && isBareKey(tokens[k] as WordToken)) j = k + 1
    if (j === k) break
    tokens = splitLeadingAssign(tokens, j)
    const op = tokens[j]
    if (isPlainWordToken(op) && POWERSHELL_ASSIGN.test(op.value)) {
      k = j + 1
      changed = true
      continue
    }
    if (isPlainWordToken(op) && op.value.toLowerCase() === 'in' && !op.expansion && j === k + 1 && (tokens[k] as WordToken).value.startsWith('$')) {
      k = j + 1
      changed = true
      continue
    }
    break
  }
  const exitWord = tokens[k]
  if (isPlainWordToken(exitWord) && !exitWord.expansion && POWERSHELL_EXIT_WORDS.has(exitWord.value.toLowerCase())) {
    k++
    changed = true
  }
  if (!changed || !startsCommandMode(tokens[k], tokens[k + 1])) return null
  return tokens.slice(k)
}

function judgeCommandWords(command: Token[], dialect: ShellDialect, outer: Ctx, ownPiped = false, called = false): TerminalVerdict {
  const words = wordsOf(command)
  if (words.length > MAX_COMMAND_WORDS) {
    return deny(`a single command with more than ${MAX_COMMAND_WORDS} words is refused: the guard cannot judge it in time. Split it into shorter commands, or write long input to a file with the Write tool`)
  }
  const ownBodies = bodiesOf(command)
  const ownStdin = ownPiped || ownBodies.length > 0 || command.some((t) => t.kind === 'word' && t.stdin === true)
  const given = ownStdin ? undefined : outer.input
  const piped = ownPiped || given?.pipe === true
  const stdinFile = given?.file === true || command.some((t) => t.kind === 'word' && (t.stdin === true || t.procsub === true))
  const bodies = given === undefined || given.bodies.length === 0 ? ownBodies : [...ownBodies, ...given.bodies]
  const ctx: Ctx = piped || stdinFile || bodies.length > 0 ? { ...outer, input: { pipe: piped, file: stdinFile, bodies, ...(given?.script === true ? { script: true as const } : {}) } } : outer
  const values = words.map((x) => x.value)
  const dynamic = words.map(isDynamicWord)
  const program = words.findIndex((x) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(x.value) && !SHELL_KEYWORDS.has(x.value))
  const runsHere: boolean[] = []
  let chain = program !== -1
  for (let k = 0; k < words.length; k++) {
    runsHere.push(chain && k >= program)
    if (k < program) continue
    const x = values[k]!
    if (programName(x) === 'command' && /^-[a-zA-Z]*[vV]/.test(values[k + 1] ?? '')) chain = false
    else if (!WRAPPERS.has(programName(x)) && !(k > program && x.startsWith('-'))) chain = false
  }
  const sure = programPositions(values, program, dialect)
  const runner = sure.at.some((on, p) => on && isRunnerName(programName(values[p]!), dialect)) ? programPositions(values, program, dialect, false, undefined, true) : sure
  if (runner.at.filter((on, p) => on && sure.at[p] !== true).length > MAX_RUNNER_READINGS) return denyReadings()
  const main = sure.at.lastIndexOf(true)
  const priorUnit: ScriptUnit = main !== -1 && programName(values[main]!) === 'find' ? { wrote: new Set(ctx.unit.wrote), wroteUnknown: ctx.unit.wroteUnknown } : ctx.unit
  recordPackageWrites(command, values, bodies, sure.at, ctx)
  const keyWords = keyWordsVerdict(command, values, dialect, ctx)
  if (isDeny(keyWords)) return keyWords
  let pending: TerminalVerdict | null = null
  const unwraps = { left: MAX_UNWRAP_ENTRIES }
  const timeStarts = words.slice(0, Math.max(program, 0)).every((x) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(x.value))
  for (let i = 0; i < words.length; i++) {
    if (ctx.now() > ctx.workDeadline) return denySlow()
    const w = words[i]!
    const name = programName(w.value)
    const runs = runsHere[i] === true || runner.at[i] === true
    let restCache: string[] | null = null
    const rest = (): string[] => (restCache ??= values.slice(i + 1))
    const restDynamic = (): boolean[] => dynamic.slice(i + 1)
    if (runs && (name === 'sudo' || name === 'doas')) loginShellReading(name, rest(), bodies, piped, ctx)

    if (dialect === 'bash' && w.expansion && !w.quoted && w.glob !== true && (runsHere[i] || runner.at[i] === true)) {
      return deny(`a command run from an unquoted variable, substitution or brace or glob pattern ('${w.value}') cannot be read: the shell splits it into a whole command line, so the command was refused — write the program name out (or quote the variable when it holds only a program path)`)
    }
    const statementStart = dialect === 'powershell' && i === program && !called
    const casePattern = w.glob === true && words.length === 1
    if (ctx.database && runner.at[i] === true && !statementStart && words[i - 1]?.chained !== true && !casePattern && isDynamicProgramWord(w) && !isComSpecWord(w)) {
      const fed = piped || bodies.length > 0 || stdinFile
      const v = dynamicProgramVerdict(w, words.slice(i + 1), fed)
      if (isDeny(v)) pending ??= v
    }
    if (runner.at[i] === true && !isRunnerName(name, dialect)) {
      const after = words.slice(i + 1)
      const reader = readerVerdict(name, after, dialect, piped, runner.xargs[i] === true)
      if (isDeny(reader)) return reader
      const literal = literalGitVerdict(name, after, given?.script === true ? ownBodies : bodies, dialect)
      if (isDeny(literal)) return literal
      const here = sure.at[i] === true ? ctx : folderApart(ctx)
      if (ctx.database) {
        const db = databaseVerdict(name, after, bodies, piped || stdinFile || bodies.length > 0, here, w.value, unwraps)
        if (isDeny(db)) return db
      }
      const call = managerCall(name, after)
      if (call !== null) {
        const v = judgeManager(call, here, piped)
        if (isDeny(v)) return v
      }
      const glued = dialect === 'powershell' && !isDynamicWord(w) ? /^cd(\.\.|\\)$/i.exec(w.value) : null
      const keyRun = glued !== null ? keyFolderChange('cd', [{ value: glued[1]!, expansion: false }], dialect, keyBases(here.folder), here) : keyRunVerdict(name, after, dialect, command, here, values.slice(program, i).some((v, p) => sure.at[program + p] === true && !(RUNS_IN_THIS_SHELL.has(v) && (v !== 'time' || (p === 0 && timeStarts)))))
      if (isDeny(keyRun)) return keyRun
      if (sure.at[i] === true && (dialect === 'bash' ? BASH_FOLDER_CHANGES : POWERSHELL_FOLDER_CHANGES).has(name)) changeFolder(name, after, dialect, ctx.folder)
    }
    if (isWholeExpansion(w) && i + 1 < words.length && mayNameGatedVerb(values[i + 1]!)) {
      const v = judgeDynamicProgram(words.slice(i + 1))
      if (isDeny(v)) return v
    }

    let v: TerminalVerdict = ALLOW
    const dashed = w.value.includes('://') ? undefined : /^git-(.+)$/.exec(name)?.[1]
    if (name === 'git') v = judgeGit(rest(), ctx, {}, restDynamic())
    else if (dashed !== undefined && BLOCKED_GIT_VERBS.has(dashed)) v = isAllowedForm(dashed, [], rest(), restDynamic()) ? ALLOW : denyGit(dashed)
    else if (dashed === 'init' || dashed === 'init-db' || dashed === 'clone') v = judgeGitPlanting(dashed, [], rest(), restDynamic(), ctx.units)
    else if (name === 'gh') {
      v = judgeGh(rest(), restDynamic())
      if (!isDeny(v) && rest().includes('repo') && (rest().includes('clone') || rest().includes('--clone'))) {
        const passed = rest().indexOf('--')
        const planted = passed === -1 ? null : plantingOption(rest().slice(passed + 1))
        v = planted !== null
          ? deny(`\`gh repo\` passes '${planted}' to git clone, which can plant hooks or configuration that git then runs inside RSCT's approved git calls; that is the developer's own command, in their own terminal`)
          : judgePlantingNames('clone', ctx.units)
      }
    }
    else if (name === 'scalar' && rest().includes('clone')) v = judgePlantingNames('clone', ctx.units)
    else if (POSIX_SHELLS.has(name)) {
      v = judgeShellRunner(rest(), bodies, isWslBash(w.value, name, dialect, ctx) ? inForeign(ctx, 'wsl') : ctx)
      if (!isDeny(v) && name === 'bash' && values[i + 1] === '~' && (dialect === 'powershell' || isWslBash(w.value, name, dialect, ctx))) v = judgeShellRunner(rest().slice(1), bodies, inForeign(remoteCtx(ctx), 'wsl'))
    }
    else if (POWERSHELLS.has(name)) v = judgePowerShellRunner(rest(), words.slice(i + 1).map(isVariable), bodies, ctx, name !== 'pwsh')
    else if (dialect === 'powershell' && START_PROCESS.has(name)) v = judgeStartProcess(words.slice(i + 1), { ...ctx, depth: ctx.depth + 1 })
    else if (name === 'cmd' || isComSpecWord(w)) {
      const source = runs ? 'switch' : cmdWordSource(w, values, program, i, dialect)
      v = judgeCmdRunner(rest(), bodies, ctx, source)
      if (!isDeny(v) && piped && (runs || followsCmdLauncher(values, program, i, dialect)) && cmdReadsPipe(rest())) v = denyReader('cmd')
    }
    else if (name === 'wsl' || name === 'wslg') v = judgeWslRunner(name, rest(), inForeign(ctx, 'wsl'), runs ? bodies : null)
    else if (DISTRO_LAUNCHERS.test(name) && values[i + 1]?.toLowerCase() === 'run') v = joinedVerdict(rest().slice(1), (t) => judgeText(t, 'bash', inForeign(ctx, 'wsl')))
    else if (runs && DISTRO_LAUNCHERS.test(name) && values[i + 1] === '-c') v = scriptBodies([rest().slice(1).join(' '), joinWords(rest().slice(1), 'bash')], (b) => judgeText(b, 'bash', inForeign(ctx, 'wsl')), ctx)
    else if (runs && DISTRO_LAUNCHERS.test(name) && rest().length === 0) {
      if (piped) ctx.late.verdict ??= denyReader(name)
      v = scriptBodies(bodies, (b) => judgeText(b, 'bash', asScript(inForeign(ctx, 'wsl'))), ctx)
    }
    else if (name === 'ssh') v = judgeSshRunner(rest(), ctx, runs ? bodies : null)
    else if (name === 'su' || name === 'script') {
      const texts = flagValues(rest(), SU_COMMAND_FLAG)
      const command = runs && name === 'script' ? scriptCommand(rest()) : null
      if (command !== null) {
        const late = judgeText(joinWords(command, 'bash'), 'bash', ctx)
        if (isDeny(late)) ctx.late.verdict ??= late
      } else if (runs && name === 'script' && texts.length === 0 && piped) ctx.late.verdict ??= denyReader(name)
      v = texts.length > 0 ? texts.map((c) => judgeText(c.text, 'bash', ctx)).find(isDeny) ?? ALLOW : runs ? scriptBodies(bodies, (b) => judgeText(b, 'bash', asScript(ctx)), ctx) : ALLOW
    }
    else if (name === 'eval' && dialect === 'bash' && runsHere[i]) v = judgeText(rest().join(' '), 'bash', ctx)
    else if ((name === 'invoke-expression' || name === 'iex') && dialect === 'powershell' && (i === 0 || ['=', '&', '.'].includes(values[i - 1]!))) {
      v = words.slice(i + 1).some(isVariable)
        ? deny('Invoke-Expression with code built from a variable cannot be read, so the command was refused — write the command out')
        : judgeText(rest().join(' '), 'powershell', ctx)
    }
    else if (name === 'env') v = envSplitStrings(rest()).map((t) => judgeText(t, 'bash', ctx)).find(isDeny) ?? ALLOW
    else if (name === 'deno' && values[i + 1] === 'eval') {
      v = words.slice(i + 2).some((x) => x.expansion)
        ? deny('code passed to deno from a variable or a substitution cannot be read, so the command was refused — write the code out')
        : judgeCode(rest().slice(1).join(' '))
    }
    else if (INTERPRETER_FLAGS.has(name)) {
      const flag = INTERPRETER_FLAGS.get(name)!
      const scriptAt = scriptIndex(rest(), flag)
      const codes = flagValues(rest(), flag, words.slice(i + 1).map((x) => x.expansion))
      if (codes.some((c) => c.dynamic && c.at < scriptAt)) {
        v = deny(`code passed to ${name} from a variable or a substitution cannot be read, so the command was refused — write the code out`)
      } else if (codes.length > 0) v = codes.map((c) => judgeCode(c.text)).find(isDeny) ?? ALLOW
      else {
        const script = rest()[scriptAt]
        if (script === undefined || STDIN_SCRIPTS.has(script)) v = bodies.map(judgeCode).find(isDeny) ?? ALLOW
      }
    }
    if (isDeny(v)) return v
    if (name !== 'cmd' && !isComSpecWord(w) && reachesCmd(w, rest(), runs)) {
      const cmd = judgeCmdRunner(rest(), bodies, ctx, 'uncertain')
      if (isDeny(cmd)) return cmd
    }
  }
  if (pending !== null) ctx.late.verdict ??= pending
  const late = definitionVerdict(words, main, dialect)
  const others = runner.at.flatMap((on, p) => (on && p !== main && !isRunnerName(programName(values[p]!), dialect) ? [p] : []))
  const judged = others.length > 0 ? freshJudged() : undefined
  const habit = isDeny(late) ? late : [main, ...others].reduce<TerminalVerdict>((v, p) => (isDeny(v) ? v : habitVerdict(words, p, dialect, ctx, p === main ? priorUnit : ctx.unit, judged)), ALLOW)
  const raw = isDeny(habit) || dialect !== 'powershell' ? habit : stopParsingVerdict(words, ctx)
  if (isDeny(raw)) ctx.late.verdict ??= raw
  return ALLOW
}

const ALIAS_SETTERS = new Set(['set-alias', 'new-alias', 'sal', 'nal', 'import-alias', 'ipal'])
const ITEM_WRITERS = new Set(['set-item', 'new-item', 'set-content', 'add-content', 'copy-item', 'move-item', 'rename-item', 'si', 'ni', 'sc', 'ac', 'cpi', 'copy', 'cp', 'mi', 'move', 'mv', 'rni', 'ren'])
const ITEM_CREATORS = new Set(['set-item', 'new-item', 'si', 'ni'])
const DRIVE_MOUNTERS = new Set(['new-psdrive', 'ndr', 'mount'])
const DECLARE_NAMES = new Set(['declare', 'typeset', 'local', 'export', 'readonly'])
const ALIAS_DRIVE = /^(?:(?:microsoft\.powershell\.core\\)?alias::|alias:)/i
const FUNCTION_DRIVE = /^(?:(?:microsoft\.powershell\.core\\)?function::|function:)/i
const DRIVE_VARIABLE = /^\$\{?(alias|function):/i
const GUARDED_NAMES: ReadonlySet<string> = new Set([
  'git', 'gh', 'corepack', 'artisan', 'rails', 'rake', 'flask', 'manage.py', 'django-admin',
  ...MANAGERS.keys(), ...EXEC_RUNNERS, ...DB_CLIENTS.keys(), ...WRITE_PROGRAMS, ...MIGRATION_TOOLS.keys(), ...LARAVEL_TEST,
])

function mentionsGuarded(text: string): boolean {
  return text.split(/[\s{}()[\];|&'"`,=@]+/).some((t) => t !== '' && GUARDED_NAMES.has(programName(t)))
}

function denyAlias(): TerminalVerdict {
  return deny('defining an alias is refused from the terminal: the guard reads each command by the name written in it, and an alias makes a later name run another program — write the command out')
}

function denyRebind(what: string): TerminalVerdict {
  return deny(`${what} binds a name to another program, so a later command would run something other than its name; the guard reads commands by their written names, so it was refused — write the program out`)
}

function denyFunctionDrive(): TerminalVerdict {
  return deny('a PowerShell function defined through the function drive with git, a package manager or a database tool in it is refused: the guard reads commands by their written names — write the command out')
}

function denyDynamicName(): TerminalVerdict {
  return deny('a variable named by a variable or a substitution cannot be read (it can rewrite the alias or command table), so the command was refused — write the name out')
}

function definitionVerdict(words: Word[], main: number, dialect: ShellDialect): TerminalVerdict {
  const values = words.map((w) => w.value)
  const name = main === -1 ? '' : programName(values[main]!)
  const args = main === -1 ? [] : words.slice(main + 1)
  if (dialect === 'bash') {
    const printsOnly = TEXT_ONLY_PROGRAMS.has(name) && !(name === 'printf' && args.some((w) => /^-[A-Za-z]*v/.test(w.value)))
    if (!printsOnly && values.some((v) => /BASH_ALIASES/.test(v))) return denyAlias()
    if (!printsOnly && values.some((v) => /BASH_CMDS/.test(v))) return denyRebind('`BASH_CMDS`')
    if (values.some((v, k) => (main === -1 || k <= main) && /^aliases(?:\[[^\]]*\])?\+?=/.test(v))) return denyAlias()
    if (name === 'alias' && args.some((w) => w.value.includes('='))) return denyAlias()
    if (name === 'hash' && args.some((w) => /^-[A-Za-z]*p/.test(w.value))) return denyRebind('`hash -p`')
    if (DECLARE_NAMES.has(name) && args.some((w) => isDynamicWord(w) && w.value.includes('=') && w.value.split('=')[0]!.includes('$'))) return denyDynamicName()
    if (name === 'printf') {
      const at = args.findIndex((w) => w.value === '-v')
      if (at !== -1 && args[at + 1] !== undefined && isDynamicWord(args[at + 1]!)) return denyDynamicName()
    }
    return ALLOW
  }
  if (ALIAS_SETTERS.has(name)) return denyAlias()
  const rest = args.map((w) => w.value).join(' ')
  if (ITEM_WRITERS.has(name)) {
    if (args.some((w) => ALIAS_DRIVE.test(w.value))) return denyAlias()
    if (args.some((w) => FUNCTION_DRIVE.test(w.value)) && mentionsGuarded(rest)) return denyFunctionDrive()
    const literal = args.filter((w) => !isDynamicWord(w)).map((w) => w.value).join(' ')
    if (ITEM_CREATORS.has(name) && args.some((w) => isDynamicWord(w)) && mentionsGuarded(literal)) return denyAlias()
  }
  if (POWERSHELL_FOLDER_CHANGES.has(name) && args.some((w) => ALIAS_DRIVE.test(w.value) || FUNCTION_DRIVE.test(w.value))) return denyAlias()
  if (DRIVE_MOUNTERS.has(name) && args.some((w) => /^(?:alias|function)$/i.test(w.value))) return denyAlias()
  const target = words.findIndex((w) => DRIVE_VARIABLE.test(w.value))
  if (target !== -1) {
    const word = values[target]!
    const glued = word.indexOf('=')
    if (glued !== -1 || POWERSHELL_ASSIGN.test(values[target + 1] ?? '')) {
      if (DRIVE_VARIABLE.exec(word)![1]!.toLowerCase() === 'alias') return denyAlias()
      const value = glued !== -1 ? [word.slice(glued + 1), ...values.slice(target + 1)] : values.slice(target + 2)
      if (mentionsGuarded(value.join(' '))) return denyFunctionDrive()
    }
  }
  return ALLOW
}

function stopParsingVerdict(words: Word[], ctx: Ctx): TerminalVerdict {
  const at = words.findIndex((w) => w.value === '--%')
  if (at === -1 || ctx.depth >= MAX_DEPTH) return ALLOW
  const raw = [...words.slice(0, at), ...words.slice(at + 1).map((w): Word => (/%[A-Za-z_][A-Za-z0-9_]*%/.test(w.value) ? { value: w.value, expansion: true } : w))]
  if (raw.length === 0) return ALLOW
  return judgeCommandWords(raw.map(wordToken), 'powershell', { ...ctx, depth: ctx.depth + 1 })
}

const EVERY_WORD_SKIP = new Set([
  'which', 'whereis', 'type', 'man', 'tldr', 'info', 'whatis', 'apropos', 'help', 'read', 'read-host', 'command', 'find', '~',
  'sed', 'gsed', 'awk', 'gawk', 'mawk', 'nawk', 'findstr', 'sls', 'ugrep', 'ast-grep',
  'ls', 'stat', 'tail', 'less', 'more', 'diff', 'cmp', 'realpath', 'readlink', 'file', 'wc', 'du', 'mkdir', 'rmdir', 'rm', 'touch',
  'chmod', 'chown', 'code', 'pgrep', 'pkill', 'killall', 'head', 'cp', 'mv', 'basename', 'dirname', 'nl', 'od', 'xxd', 'sha256sum',
  'shasum', 'md5sum', 'base64', 'dir', 'get-command', 'gcm', 'stop-process', 'spps', 'get-process', 'gps', 'test-path', 'get-content', 'gc',
  'get-childitem', 'gci', 'get-item', 'gi', 'remove-item', 'ri', 'del', 'copy-item', 'cpi', 'move-item', 'mi', 'get-help',
])
const INSTALLERS = new Set(['brew', 'apt', 'apt-get', 'aptitude', 'choco', 'scoop', 'winget', 'pacman', 'dnf', 'yum', 'apk', 'port', 'snap', 'zypper'])
const INSTALLER_VERBS = new Set(['install', 'uninstall', 'reinstall', 'remove', 'purge', 'upgrade', 'update', 'info', 'show', 'search', 'list', 'add', 'del'])

function installerQuery(name: string, after: Word[]): boolean {
  if (!INSTALLERS.has(name)) return false
  const verb = after.find((w) => isDynamicWord(w) || !w.value.startsWith('-') || name === 'pacman')
  if (verb === undefined) return false
  return INSTALLER_VERBS.has(verb.value) || (name === 'pacman' && /^-[SRQ][a-z]*$/.test(verb.value))
}
const ARGUMENT_DB_SKIP = new Set(['migrate'])
const MYSQL_CLIENTS = new Set(['mysql', 'mariadb', 'mysqlsh'])
const RUN_ALL_PROGRAMS = new Set(['npm-run-all', 'npm-run-all2', 'run-s', 'run-p'])
const CONCURRENT_SCRIPT = /^(npm|yarn|pnpm|bun):([\s\S]+)$/

type LaunchSpec = {
  sub?: ReadonlySet<string>
  values?: ReadonlySet<string>
  text?: ReadonlySet<string>
  positionals?: number
  afterDash?: true
  dir?: true
  candidates?: 2
  user?: true
}
type Launch = { at: number[]; texts: Word[]; dir?: Word }

const LAUNCHERS: ReadonlyMap<string, LaunchSpec> = new Map<string, LaunchSpec>([
  ['setsid', {}],
  ['flock', { values: new Set(['-w', '--timeout', '-E', '--conflict-exit-code']), text: new Set(['-c', '--command']), positionals: 1 }],
  ['unbuffer', {}],
  ['caffeinate', { values: new Set(['-t', '-w']) }],
  ['chronic', {}],
  ['pkexec', { values: new Set(['--user']) }],
  ['runuser', { values: new Set(['-u', '--user', '-g', '--group', '-G', '--supp-group', '-s', '--shell', '-w', '--whitelist-environment']), text: new Set(['-c', '--command', '--session-command']), user: true }],
  ['firejail', {}],
  ['faketime', { values: new Set(['--date-prog', '-p']), positionals: 1 }],
  ['nvm', { sub: new Set(['exec']), candidates: 2 }],
  ['mise', { sub: new Set(['exec', 'x']), values: new Set(['-j', '--jobs', '-C', '--cd', '-E', '--env']), text: new Set(['-c', '--command']), afterDash: true }],
  ['op', { sub: new Set(['run']), values: new Set(['--env-file', '--account', '--config', '--encoding', '--session']) }],
  ['direnv', { sub: new Set(['exec']), positionals: 1, dir: true }],
  ['aws-vault', { sub: new Set(['exec']), values: new Set(['-d', '--duration', '-t', '--mfa-token', '-r', '--region', '--prompt', '--backend']), positionals: 1 }],
])
const WATCH_VALUES = new Set(['-n', '--interval', '-q', '--equexit'])
const PARALLEL_VALUES = new Set([
  '-j', '--jobs', '-P', '-S', '--sshlogin', '--sshloginfile', '--slf', '-a', '--arg-file', '--colsep', '-C', '-d', '--delimiter',
  '-E', '-I', '--joblog', '--results', '--res', '--tmpdir', '--tempdir', '-n', '--max-args', '-N', '-L', '--max-lines', '-l',
  '--timeout', '--delay', '--retries', '--memfree', '--load', '--halt', '--halt-on-error', '--env', '--workdir', '--wd',
  '--basefile', '--bf', '--return', '--transferfile', '--tf', '--tagstring', '--tag-string', '--rpl', '--block', '--block-size',
  '--nice', '--profile', '-J', '--header', '--limit', '--ssh',
])
const PARALLEL_SOURCES = new Set([':::', '::::', ':::+', '::::+'])

type JudgedWords = { states: Map<string, number>; plain: Set<string>; database: Set<string>; lines: Set<string> }

function freshJudged(): JudgedWords {
  return { states: new Map(), plain: new Set(), database: new Set(), lines: new Set() }
}

function habitVerdict(words: Word[], main: number, dialect: ShellDialect, ctx: Ctx, priorUnit: ScriptUnit, judged?: JudgedWords): TerminalVerdict {
  if (main === -1) return ALLOW
  if (isDynamicWord(words[main]!)) return ALLOW
  const plain = wordCtx(ctx)
  const name = programName(words[main]!.value)
  const after = words.slice(main + 1)
  const launched = launcherVerdict(name, after, dialect, ctx)
  if (isDeny(launched)) return launched
  if (name === 'find') return findVerdict(after, dialect, { ...ctx, unit: priorUnit })
  const reader = scriptReaderVerdict(name, after, ctx)
  if (isDeny(reader)) return reader
  if (TEXT_ONLY_PROGRAMS.has(name) || SELF_JUDGED_PROGRAMS.has(name) || SHELL_BUILTINS.has(name) || DISTRO_LAUNCHERS.test(name) || EVERY_WORD_SKIP.has(name)) return ALLOW
  if (managerCall(name, after) !== null || installerQuery(name, after)) return ALLOW
  if (dialect === 'powershell' && name.startsWith('write-')) return ALLOW
  if (dialect === 'powershell' && (POWERSHELL_EXIT_WORDS.has(name) || (after[0] !== undefined && !isDynamicWord(after[0]) && after[0].value === '='))) return ALLOW
  if (name === 'git') return gitConfigCommands(after).map((c) => judgeText(c, 'bash', plain)).find(isDeny) ?? ALLOW
  return everyWordVerdict(words, main, plain, judged)
}

function wordCtx(ctx: Ctx): Ctx {
  const plain: Ctx = {
    ...ctx,
    folder: { ...ctx.folder, stack: [...ctx.folder.stack] },
    unit: { wrote: new Set(ctx.unit.wrote), wroteUnknown: ctx.unit.wroteUnknown },
  }
  delete plain.input
  return plain
}

const ARGUMENT_WINDOW = 64
const MAX_WINDOW_UNWRAPS = 64

function everyWordVerdict(words: Word[], main: number, ctx: Ctx, judged?: JudgedWords): TerminalVerdict {
  let mark: StateMark | null = null
  let id = 0
  const once = (kind: 'plain' | 'database' | 'lines', k: number, judge: () => TerminalVerdict): TerminalVerdict => {
    if (judged === undefined) return judge()
    const seen = judged[kind]
    const before = stateMark(ctx)
    if (mark === null || !sameMark(before, mark)) {
      mark = before
      const state = JSON.stringify([wordState(ctx), ctx.folder.keyStack ?? null])
      id = judged.states.get(state) ?? judged.states.size
      judged.states.set(state, id)
    }
    const key = `${id}:${k}`
    if (seen.has(key)) return ALLOW
    const v = judge()
    if (!isDeny(v) && sameMark(stateMark(ctx), before)) seen.add(key)
    return v
  }
  for (let k = main + 1; k < words.length; k++) {
    if (ctx.now() > ctx.workDeadline) return denySlow()
    const w = words[k]!
    if (isDynamicWord(w)) continue
    const name = programName(w.value)
    const after = words.slice(k + 1, k + 1 + ARGUMENT_WINDOW)
    const plain = once('plain', k, () => {
      const reader = scriptReaderVerdict(name, after, ctx)
      if (isDeny(reader)) return reader
      const call = managerCall(name, after)
      return call === null ? ALLOW : wordManagerVerdict(call, ctx)
    })
    if (isDeny(plain)) return plain
    if (ctx.database && !isOptionValue(words, k, main) && !ARGUMENT_DB_SKIP.has(name) && !(DB_CLIENTS.get(name)?.mode === 'sqlite' && !after.some(mayBeSqliteInput))) {
      const v = once('database', k, () => wordDatabaseVerdict(name, MYSQL_CLIENTS.has(name) ? after.filter(isMysqlStatementWord) : after, ctx, w.value, { left: MAX_WINDOW_UNWRAPS }))
      if (isDeny(v)) return v
    }
    if (/\s/.test(w.value)) {
      const v = once('lines', k, () => argumentLineVerdict(w.value, ctx))
      if (isDeny(v)) return v
    }
  }
  return ALLOW
}

type StateMark = [number, boolean, string | undefined, string | undefined, unknown, unknown, unknown]

function stateMark(ctx: Ctx): StateMark {
  const f = ctx.folder
  return [ctx.unit.wrote.size, ctx.unit.wroteUnknown, f.current, f.start, f.stack, f.keyBases, f.keyStack]
}

function sameMark(a: StateMark, b: StateMark): boolean {
  return a.every((x, i) => x === b[i])
}

function internedId(pkg: PackageState, of: object, full: boolean, content: () => string): number {
  const known = pkg.idsOf.get(of) ?? {}
  const kind = full ? 'full' : 'script'
  let id = known[kind]
  if (id === undefined) {
    const key = content()
    id = pkg.ids.get(key)
    if (id === undefined) pkg.ids.set(key, (id = pkg.ids.size + 1))
    known[kind] = id
    pkg.idsOf.set(of, known)
  }
  return id
}

function textKey(text: string): string {
  return text.length < 4096 ? `t${text}` : `h${text.length}:${createHash('sha256').update(text).digest('base64')}`
}

function unitId(unit: ShellUnit, full: boolean, pkg: PackageState): number {
  return internedId(pkg, unit, full, () => `${full ? `u${unit.dialect}${unit.chain === true ? 'c' : ''}` : 's'}${unit.arithmetic === true ? 'a' : ''}\u0002${textKey(unit.text)}`)
}

function unitsId(units: readonly ShellUnit[], full: boolean, pkg: PackageState): number {
  return internedId(pkg, units, full, () => `${full ? 'L' : 'S'}${units.map((u) => unitId(u, full, pkg)).join(',')}`)
}

const objectIds = new WeakMap<object, number>()
let lastObjectId = 0

function objectId(o: object): number {
  let id = objectIds.get(o)
  if (id === undefined) objectIds.set(o, (id = ++lastObjectId))
  return id
}

function fitsKey(values: Iterable<string | undefined>, count: number): boolean {
  if (count > MAX_KEY_ITEMS) return false
  let n = 0
  for (const v of values) if ((n += (v?.length ?? 0) + 1) > MAX_KEY_CHARS) return false
  return true
}

function wroteKey(unit: ScriptUnit): string {
  const unknown = unit.wroteUnknown ? '?' : ''
  return fitsKey(unit.wrote, unit.wrote.size) ? `c${JSON.stringify([...unit.wrote].sort())}${unknown}` : `o${objectId(unit.wrote)}:${unit.wrote.size}${unknown}`
}

function stackKey(stack: Array<string | undefined>): string {
  return fitsKey(stack, stack.length) ? `c${JSON.stringify(stack)}` : `o${objectId(stack)}`
}

function folderKey(folder: string | undefined): string | null {
  return folder === undefined ? null : textKey(folder)
}

function wordState(ctx: Ctx): string {
  return JSON.stringify([folderKey(ctx.folder.current), folderKey(ctx.folder.start), stackKey(ctx.folder.stack), wroteKey(ctx.unit), ctx.foreign ?? null, folderKey(ctx.foreignAt?.folder), ctx.foreignAt?.units ?? null, ctx.reading ?? null, keyState(ctx)])
}

function keyState(ctx: Ctx): string {
  return JSON.stringify([ctx.feeds === true, ctx.captured === true, ctx.pipeRoots ?? null, ctx.blockItems ?? null, ctx.folder.keyBases ?? null])
}

function wordManagerVerdict(call: ManagerCall, ctx: Ctx): TerminalVerdict {
  const before = wordState(ctx)
  const key = textKey(JSON.stringify(['words', call, ctx.pkg.running, ctx.depth, ctx.aliasDepth, unitsId(ctx.units, true, ctx.pkg), before]))
  const known = ctx.pkg.memo.get(key)
  if (known !== undefined && known !== null) return known
  const v = judgeManager(call, ctx, false)
  if (wordState(ctx) === before) ctx.pkg.memo.set(key, v)
  return v
}

function argumentLineVerdict(text: string, ctx: Ctx): TerminalVerdict {
  for (const c of splitCommands(lex(text, 'bash').tokens)) {
    const words = wordsOf(c.tokens)
    const program = words.findIndex((x) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(x.value) && !SHELL_KEYWORDS.has(x.value))
    if (program === -1) continue
    const values = words.map((w) => w.value)
    const main = programPositions(values, program, 'bash').at.lastIndexOf(true)
    const ends = new Set([main, ...programEnds(values, program)])
    if (ends.size > MAX_RUNNER_READINGS + 1) return denyReadings()
    const last = Math.max(...ends)
    const unwraps = { left: MAX_UNWRAP_ENTRIES }
    for (let k = Math.min(...ends); k < words.length; k++) {
      if (ctx.now() > ctx.workDeadline) return denySlow()
      const w = words[k]!
      if (isDynamicWord(w)) continue
      const name = programName(w.value)
      const window = words.slice(k + 1, k + 1 + ARGUMENT_WINDOW)
      const whole = ends.has(k)
      const tail = whole ? words.slice(k + 1) : window
      const cut = whole && k !== main && window.length < tail.length
      const views: Array<[Word[], boolean]> = cut ? [[tail, false], [window, k > main]] : [[tail, k >= main]]
      for (const [after, asBefore] of views) {
        const here = asBefore ? ctx : folderApart(ctx)
        const reader = scriptReaderVerdict(name, after, here)
        if (isDeny(reader)) return reader
        const call = managerCall(name, after)
        if (call !== null) {
          const v = wordManagerVerdict(call, here)
          if (isDeny(v)) return v
        }
      }
      if (!ctx.database) continue
      const statements = MYSQL_CLIENTS.has(name) ? window.filter(isMysqlStatementWord) : null
      if (whole) {
        const v = wordDatabaseVerdict(name, tail, ctx, w.value, unwraps)
        if (isDeny(v)) return v
      }
      if ((!whole || (k !== main && (cut || statements !== null))) && !isOptionValue(words, k, last) && !ARGUMENT_DB_SKIP.has(name)) {
        const v = wordDatabaseVerdict(name, statements ?? window, ctx, w.value, { left: MAX_WINDOW_UNWRAPS })
        if (isDeny(v)) return v
      }
    }
  }
  return ALLOW
}

function isOptionValue(words: Word[], k: number, main: number): boolean {
  const prev = words[k - 1]
  return k - 1 > main && prev !== undefined && !isDynamicWord(prev) && /^-./.test(prev.value) && prev.value !== '--' && !prev.value.includes('=')
}

function mayBeSqliteInput(w: Word): boolean {
  if (isDynamicWord(w)) return true
  if (w.value.startsWith('-')) return /^--?(?:init|cmd)(?:=|$)/.test(w.value)
  return !/^[\w.\/~][\w.\/+@:,=~-]*$/.test(w.value)
}

function isMysqlStatementWord(w: Word): boolean {
  return isDynamicWord(w) || !w.value.startsWith('--') || /^--(?:execute|init-command)(?:=|$)/.test(w.value)
}

function wordDatabaseVerdict(name: string, args: Word[], ctx: Ctx, programWord: string, unwraps?: UnwrapBudget): TerminalVerdict {
  for (const u of dbUnwrap(name, args, scriptPathOf(programWord), 0, new Set(), unwraps)) {
    if (u.tooMany === true) return denyReadings()
    if (u.tooDeep === true || u.dynamic !== undefined) continue
    const v = knownToolVerdict(u, [], false, ctx)
    if (isDeny(v)) return v
  }
  return ALLOW
}

function gitConfigCommands(args: Word[]): string[] {
  const values = args.map((w) => w.value)
  const out: string[] = []
  for (let k = 0; k < args.length; k++) {
    if (isDynamicWord(args[k]!)) continue
    if (values[k] === '-c' && args[k + 1] !== undefined && !isDynamicWord(args[k + 1]!)) out.push(values[k + 1]!.replace(/^[^=]*=/, ''))
    else if (/^-c./.test(values[k]!)) out.push(values[k]!.slice(2).replace(/^[^=]*=/, ''))
  }
  const at = gitGlobalEnd(values)
  if (values[at]?.toLowerCase() === 'config') out.push(...args.slice(at + 1).filter((w) => !isDynamicWord(w) && !w.value.startsWith('-')).map((w) => w.value))
  return out.map((v) => v.replace(/^!/, ''))
}

function scriptReaderVerdict(name: string, args: Word[], ctx: Ctx): TerminalVerdict {
  const named: Array<{ manager: Manager; word: Word; script: string }> = []
  if (RUN_ALL_PROGRAMS.has(name)) {
    for (const w of args) {
      if (!isDynamicWord(w)) {
        if (w.value === '--') break
        if (w.value.startsWith('-')) continue
      }
      named.push({ manager: 'npm', word: w, script: w.value })
    }
  } else if (name === 'concurrently') {
    for (const w of args) {
      const m = CONCURRENT_SCRIPT.exec(w.value)
      if (m !== null) named.push({ manager: m[1] as Manager, word: w, script: m[2]! })
    }
  }
  for (const n of named) {
    if (isDynamicWord(n.word) && !isLiteralGlob(n.word)) return deny('a package script named by a variable or a substitution cannot be read, so the command was refused — write the script name out')
    const script = n.script.trim().split(/\s+/)[0] ?? ''
    if (script === '') continue
    const call: ManagerCall = { manager: n.manager, args: [{ value: 'run', expansion: false }, { value: script, expansion: false }], exec: false, globs: true }
    const v = judgeManager(call, ctx, false)
    if (isDeny(v)) return v
  }
  return ALLOW
}

function isLiteralGlob(w: Word): boolean {
  return (w.glob === true || w.value.includes('{')) && w.spliced !== true && !/[$`]/.test(w.value)
}

function launcherVerdict(name: string, args: Word[], dialect: ShellDialect, ctx: Ctx): TerminalVerdict {
  let launch: Launch | null
  if (name === 'watch') launch = watchLaunch(args)
  else if (name === 'parallel') {
    const p = parallelLaunch(args, ctx.pkg)
    if (p === 'large') return deny(`the commands \`parallel\` builds here are over ${MAX_COMMAND_BYTES / 1024} KiB together with the command, too long to judge in time; the developer runs it`)
    if (p === 'file') return deny('`parallel` here runs commands it reads from a file; the guard cannot read them, so the command was refused — write the commands out')
    if (p === 'reads') {
      if (ctx.input?.pipe === true || ctx.input?.file === true) return denyReader('parallel')
      const plain = wordCtx(ctx)
      return (ctx.input?.bodies ?? []).map((body) => judgeText(body, 'bash', plain)).find(isDeny) ?? ALLOW
    }
    launch = p
  } else if (name === 'wmic') launch = wmicLaunch(args)
  else launch = specLaunch(name, args)
  if (launch === null || (launch.at.length === 0 && launch.texts.length === 0)) return ALLOW
  if (ctx.depth >= MAX_DEPTH) return deny('the command nests shells or substitutions too deeply to be read; write it out plainly')
  const base = ctx.folder.current ?? ctx.folder.start
  const folder: Folder =
    launch.dir === undefined
      ? { ...ctx.folder, stack: [...ctx.folder.stack] }
      : { start: ctx.folder.start, current: isDynamicWord(launch.dir) ? undefined : resolveFolder(base, launch.dir.value), stack: [] }
  const inner: Ctx = { ...ctx, depth: ctx.depth + 1, folder }
  for (const t of launch.texts) {
    if (isDynamicWord(t)) return deny(`a command passed to ${name} from a variable or a substitution cannot be read, so the command was refused — write the command out`)
    const v = judgeText(t.value, 'bash', inner)
    if (isDeny(v)) return v
  }
  for (const p of launch.at) {
    if (p >= args.length) continue
    const v = judgeCommandWords(args.slice(p).map(wordToken), dialect, inner)
    if (isDeny(v)) return v
  }
  return ALLOW
}

function specLaunch(name: string, args: Word[]): Launch | null {
  const spec = LAUNCHERS.get(name)
  if (spec === undefined) return null
  let k = 0
  if (spec.sub !== undefined) {
    while (k < args.length && !isDynamicWord(args[k]!) && args[k]!.value.startsWith('-')) k++
    if (k >= args.length || isDynamicWord(args[k]!) || !spec.sub.has(args[k]!.value)) return null
    k++
  }
  const launch: Launch = { at: [], texts: [] }
  for (let j = k; j < args.length && spec.text !== undefined; j++) {
    const w = args[j]!
    if (isDynamicWord(w) && !w.value.startsWith('-')) continue
    const eq = w.value.indexOf('=')
    if (eq > 0 && spec.text.has(w.value.slice(0, eq))) launch.texts.push({ value: w.value.slice(eq + 1), expansion: w.expansion })
    else if (spec.text.has(w.value) && args[j + 1] !== undefined) launch.texts.push(args[++j]!)
  }
  let positionals = (spec.positionals ?? 0) + (spec.user === true && !args.some((w) => !isDynamicWord(w) && /^(?:-u|--user)(?:=|$)/.test(w.value)) ? 1 : 0)
  let dashed = false
  for (; k < args.length; k++) {
    const w = args[k]!
    if (!isDynamicWord(w)) {
      if (w.value === '--') {
        dashed = true
        k++
        break
      }
      if (w.value.startsWith('-') && w.value !== '-') {
        if (!w.value.includes('=') && (spec.values?.has(w.value) === true || spec.text?.has(w.value) === true)) k++
        continue
      }
    }
    if (spec.afterDash === true) continue
    if (positionals > 0) {
      if (spec.dir === true && launch.dir === undefined) launch.dir = w
      positionals--
      continue
    }
    break
  }
  if (k < args.length) {
    const version = spec.candidates === 2 && !dashed && k + 1 < args.length
    if (!version || !isDynamicWord(args[k]!)) launch.at.push(k)
    if (version) launch.at.push(k + 1)
  }
  return launch
}

function wmicLaunch(args: Word[]): Launch | null {
  const lower = args.map((w) => w.value.toLowerCase())
  const call = lower.indexOf('call')
  if (call === -1 || lower[call + 1] !== 'create' || args[call + 2] === undefined) return null
  return { at: [], texts: [args[call + 2]!] }
}

function watchLaunch(args: Word[]): Launch {
  let k = 0
  for (; k < args.length; k++) {
    const w = args[k]!
    if (isDynamicWord(w) || !w.value.startsWith('-') || w.value === '-') break
    if (w.value === '--') {
      k++
      break
    }
    if (WATCH_VALUES.has(w.value)) k++
  }
  if (k >= args.length) return { at: [], texts: [] }
  return { at: [k], texts: [{ value: args.slice(k).map((w) => w.value).join(' '), expansion: false }] }
}

function parallelLaunch(args: Word[], pkg: PackageState): Launch | 'reads' | 'file' | 'large' {
  let k = 0
  let argFile = false
  for (; k < args.length; k++) {
    const w = args[k]!
    if (isDynamicWord(w) || !w.value.startsWith('-') || w.value === '-') break
    if (w.value === '--') {
      k++
      break
    }
    if (/^(?:-a.|--arg-file=)/.test(w.value)) argFile = true
    if (PARALLEL_VALUES.has(w.value)) {
      if (w.value === '-a' || w.value === '--arg-file') argFile = true
      k++
    }
  }
  const isSource = (w: Word): boolean => !isDynamicWord(w) && PARALLEL_SOURCES.has(w.value)
  let end = k
  while (end < args.length && !isSource(args[end]!)) end++
  const command = args.slice(k, end).map((w) => w.value).join(' ')
  const sources: Word[] = []
  let fromFile = false
  for (let j = end; j < args.length; j++) {
    const w = args[j]!
    if (isSource(w)) {
      fromFile = w.value.startsWith('::::')
      continue
    }
    if (!fromFile) sources.push(w)
  }
  if (command === '') {
    if (argFile) return 'file'
    if (end >= args.length) return 'reads'
    if (args.slice(end).some((w) => isSource(w) && w.value.startsWith('::::'))) return 'file'
    return { at: [], texts: sources }
  }
  const texts: Word[] = [{ value: command, expansion: false }]
  const commandBytes = Buffer.byteLength(command, 'utf8')
  const holes = command.split('{}').length - 1
  for (const s of sources) {
    const valueBytes = Buffer.byteLength(s.value, 'utf8')
    pkg.bytes += holes > 0 ? commandBytes + holes * (valueBytes - 2) : commandBytes + 1 + valueBytes
    if (pkg.bytes > MAX_COMMAND_BYTES) return 'large'
    const filled = holes > 0 ? command.split('{}').join(s.value) : `${command} ${s.value}`
    texts.push({ value: filled, expansion: false })
  }
  return { at: [], texts }
}

function findVerdict(args: Word[], dialect: ShellDialect, ctx: Ctx): TerminalVerdict {
  if (ctx.depth >= MAX_DEPTH) return deny('the command nests shells or substitutions too deeply to be read; write it out plainly')
  const values = args.map((a) => a.value)
  let k = 0
  while (k < args.length && !isDynamicWord(args[k]!) && /^-(?:[HLP]+|D|O\d*)$/.test(values[k]!)) k += values[k] === '-D' ? 2 : 1
  const roots: Word[] = []
  while (k < args.length && (isDynamicWord(args[k]!) || !/^[-(!),]/.test(values[k]!))) roots.push(args[k++]!)
  if (roots.length === 0) roots.push({ value: '.', expansion: false })
  const base = ctx.folder.current ?? ctx.folder.start
  for (; k < args.length; k++) {
    if (isDynamicWord(args[k]!) || !FIND_EXEC.has(values[k]!)) continue
    let end = k + 1
    while (end < args.length && (isDynamicWord(args[end]!) || (values[end] !== ';' && values[end] !== '+'))) end++
    const span = args.slice(k + 1, end).map(wordToken)
    if (span.length > 0) {
      const folders: Folder[] = values[k]!.endsWith('dir')
        ? roots.map((r) => ({ start: isDynamicWord(r) ? ctx.folder.start : resolveFolder(base, r.value), current: undefined, stack: [] }))
        : [{ ...ctx.folder, stack: [...ctx.folder.stack] }]
      for (const folder of folders) {
        const v = judgeCommandWords(span, dialect, { ...ctx, depth: ctx.depth + 1, folder })
        if (isDeny(v)) return v
      }
    }
    k = end
  }
  return ALLOW
}

function changeFolder(name: string, args: Word[], dialect: ShellDialect, folder: Folder): void {
  if (name === 'popd' || name === 'pop-location') {
    if (folder.stack.length > 0) {
      folder.current = folder.stack[folder.stack.length - 1]
      folder.stack = folder.stack.slice(0, -1)
    }
    return
  }
  const target = folderTarget(args, dialect)
  if (name === 'pushd' || name === 'push-location') folder.stack = [...folder.stack, folder.current]
  if (target === undefined) {
    if (name === 'pushd') folder.current = undefined
    else if (name !== 'push-location') folder.current = homedir()
  } else if (target.value === '-' || isDynamicWord(target)) folder.current = undefined
  else {
    const next = resolveFolder(folder.current, target.value)
    folder.current = next !== undefined && next.length <= MAX_FOLDER_LENGTH ? next : undefined
  }
}

function folderTarget(args: Word[], dialect: ShellDialect): Word | undefined {
  for (let k = 0; k < args.length; k++) {
    const a = args[k]!.value
    if (a === '--') return args[k + 1]
    if (a.startsWith('-') && a !== '-') {
      const joined = dialect === 'powershell' ? /^-([A-Za-z]+):([\s\S]+)$/.exec(a) : null
      if (joined !== null && isFolderParam(joined[1]!.toLowerCase())) return { ...args[k]!, value: joined[2]!, keyValue: keyText(args[k]!).slice(joined[1]!.length + 2) }
      if (dialect === 'powershell' && /^-stackname$/i.test(a)) k++
      continue
    }
    return args[k]
  }
  return undefined
}

function keyText(w: Word): string {
  return w.keyValue ?? w.value
}

const PIPE_ITEM = /^\$(?:_|PSItem)(?:\.(?:FullName|PSPath|Path|ProviderPath))?$/i
const PATH_MEMBER = /^\.(?:FullName|PSPath|Path|ProviderPath)$/i

function isPipeItem(w: Word): boolean {
  const raw = keyText(w)
  return PIPE_ITEM.test(raw) || (raw === DYNAMIC_KEY && PIPE_ITEM.test(w.value))
}

function keyArgs(words: Word[], blockItems: string[] | undefined, merge = true, item?: string): string[] {
  const out: string[] = []
  for (const w of words) {
    const raw = keyText(w)
    const value = blockItems !== undefined && isPipeItem(w) ? (item ?? blockItems.join(',')) : raw
    if (merge && w.listed === true && out.length > 0) out[out.length - 1] += `,${value}`
    else out.push(value)
  }
  return out
}

function isFolderParam(name: string): boolean {
  return (name.length >= 3 && 'path'.startsWith(name)) || 'literalpath'.startsWith(name) || (name.length >= 2 && 'pspath'.startsWith(name)) || name === 'lp'
}

function copyDestination(args: string[]): string {
  const flag = args.findIndex((a) => /^-(destination|t)$/i.test(a) || a === '--target-directory')
  if (flag !== -1) return args[flag + 1] ?? ''
  const attached = args.find((a) => a.startsWith('--target-directory='))
  if (attached !== undefined) return attached.slice('--target-directory='.length)
  const positional = args.filter((a) => !a.startsWith('-'))
  return positional[positional.length - 1] ?? ''
}

function recordWrite(ctx: Ctx, rel: string | undefined): void {
  const folder = rel === undefined ? ctx.folder.current : resolveFolder(ctx.folder.current, rel)
  if (folder === undefined) ctx.unit.wroteUnknown = true
  else ctx.unit.wrote.add(folder)
}

function recordPackageWrites(command: Token[], values: string[], bodies: string[], at: boolean[], ctx: Ctx): void {
  for (const t of command) {
    if (t.kind === 'word' && t.redirect === true && PACKAGE_FILE_NAME.test(t.value)) recordWrite(ctx, dirname(t.value))
  }
  const main = at.lastIndexOf(true)
  if (main === -1) return
  const args = values.slice(main + 1)
  const inBodies = bodies.some((b) => PACKAGE_FILE_NAME.test(b))
  const named = args.find((a) => PACKAGE_FILE_NAME.test(a))
  if (!inBodies && named === undefined) return
  const name = programName(values[main]!)
  if (READ_ONLY_PROGRAMS.has(name) || MANAGERS.has(name) || EXEC_RUNNERS.has(name)) return
  if (name === 'git' && GIT_READ_VERBS.has(args[gitGlobalEnd(args)]?.toLowerCase() ?? '')) return
  if (COPY_PROGRAMS.has(name)) {
    if (inBodies) return
    const dest = copyDestination(args)
    recordWrite(ctx, PACKAGE_FILE_NAME.test(basename(dest)) ? dirname(dest) : dest)
    return
  }
  recordWrite(ctx, inBodies || named === undefined ? undefined : dirname(named))
}

function wroteInto(ctx: Ctx, folder: string): boolean {
  return ctx.unit.wroteUnknown || ctx.unit.wrote.has(folder)
}

type ManagerCall = { manager: Manager; args: Word[]; exec: boolean; globs?: true }
type ScriptPlan = ManagerPlan & { globs?: true }

function managerCall(name: string, after: Word[]): ManagerCall | null {
  const manager = MANAGERS.get(name)
  if (manager !== undefined) return { manager, args: after, exec: false }
  if (EXEC_RUNNERS.has(name)) return { manager: 'npm', args: after, exec: true }
  if (name === 'corepack' && after[0] !== undefined) {
    const inner = MANAGERS.get(programName(after[0].value).replace(/@.*$/, ''))
    if (inner !== undefined) return { manager: inner, args: after.slice(1), exec: false }
  }
  if (name === 'php') {
    const at = scriptIndex(after.map((w) => w.value), INTERPRETER_FLAGS.get('php')!)
    const script = after[at]
    if (script !== undefined && MANAGERS.get(programName(script.value)) === 'composer') return { manager: 'composer', args: after.slice(at + 1), exec: false }
  }
  return null
}

function wordToken(w: Word): Token {
  return {
    kind: 'word',
    value: w.value,
    ...(w.keyValue !== undefined ? { keyValue: w.keyValue } : {}),
    expansion: w.expansion,
    ...(w.spliced ? { spliced: true as const } : {}),
    ...(w.member ? { member: true as const } : {}),
    ...(w.listed ? { listed: true as const } : {}),
    ...(w.quoted ? { quoted: true as const } : {}),
    ...(w.glob ? { glob: true as const } : {}),
  }
}

function judgeManager(call: ManagerCall, ctx: Ctx, piped: boolean): TerminalVerdict {
  const values = call.args.map((w) => w.value)
  const planned = call.exec ? null : planManager(call.manager, values)
  const plan: ScriptPlan | null = planned !== null && call.globs === true ? { ...planned, globs: true } : planned
  const exec = plan ?? planExecRunner(values)
  for (const code of exec.execCode) {
    if (isDynamicWord(call.args[code.at]!)) return deny('code passed to a package manager from a variable or a substitution cannot be read, so the command was refused — write the code out')
    const v = judgeText(code.value, 'bash', ctx)
    if (isDeny(v)) return v
    const cmd = judgeCmdTexts([{ text: code.value, source: 'script' }], ctx)
    if (isDeny(cmd)) return cmd
  }
  if (exec.execAt !== null && ctx.database && isDynamicProgramWord(call.args[exec.execAt]!)) {
    const v = dynamicProgramVerdict(call.args[exec.execAt]!, call.args.slice(exec.execAt + 1), piped)
    if (isDeny(v)) ctx.late.verdict ??= v
  }
  if (exec.execAt !== null && !isDynamicWord(call.args[exec.execAt]!)) {
    const v = judgeCommandWords(call.args.slice(exec.execAt).map(wordToken), 'bash', { ...ctx, depth: ctx.depth + 1 }, piped)
    if (isDeny(v)) return v
  }
  if (plan === null) return ALLOW
  if (plan.versionCommit) return denyVersion(call.manager)
  const base = ctx.folder.current ?? ctx.folder.start
  if (plan.writesPackage) {
    recordWrite(ctx, base === undefined ? undefined : '.')
    return ALLOW
  }
  if (plan.global) return ALLOW
  if (plan.nameAt.some((at) => isDynamicWord(call.args[at]!))) {
    return deny('a package script named by a variable or a substitution cannot be read, so the command was refused — write the script name out')
  }
  if (plan.names.length === 0) return ALLOW
  const options = plan.folders.filter((f) => !isDynamicWord(call.args[f.at]!))
  const dirs = options.length === 0 ? [base] : options.map((f) => resolveFolder(base, f.value))
  if (ctx.foreign !== undefined && call.manager === 'composer' && plan.named) {
    const entry = ctx.foreign === 'wsl' ? ctx.foreignAt?.folder : undefined
    const unread =
      entry === undefined ||
      !enterableFolder(entry) ||
      plan.folders.length > 0 ||
      call.args.some((a) => /^(?:-d.|--working-dir)/.test(a.value)) ||
      movedUnderMarker(ctx) ||
      dirs.some((d) => d !== entry || findUp(d, plan.file, ctx.pkg.read) === null)
    if (unread) return denyForeignScript(ctx.foreign)
  }
  for (const dir of new Set(dirs)) {
    if (dir === undefined) continue
    const v = judgePackageScripts(call.manager, plan, dir, ctx)
    if (isDeny(v)) return v
  }
  if (ctx.folder.current === undefined && ctx.folder.start !== undefined) {
    const v = judgePackagesUnder(call.manager, plan, ctx.folder.start, ctx)
    if (isDeny(v)) ctx.late.verdict ??= v
  }
  return ALLOW
}

function judgePackagesUnder(manager: Manager, plan: ScriptPlan, root: string, ctx: Ctx): TerminalVerdict {
  const key = `${root}\u0000${plan.file}`
  let listing = ctx.pkg.lists.get(key)
  if (listing === undefined) {
    listing = ctx.pkg.list(root, plan.file)
    ctx.pkg.lists.set(key, listing)
  }
  if (!listing.complete) {
    return deny(`this command runs a package script in a folder the guard cannot tell, and ${root} holds more package files than the guard reads, so it was refused — change into the package folder by name, or the developer runs it`)
  }
  const flat: ScriptPlan = { ...plan, workspaces: false }
  for (const path of listing.files) {
    if (ctx.now() > ctx.workDeadline) return denySlow()
    const v = judgePackageScripts(manager, flat, dirname(path), ctx)
    if (isDeny(v)) return v
  }
  return ALLOW
}

function scriptsLike(json: Record<string, unknown>, pattern: string): string[] {
  const scripts = json.scripts
  if (scripts === null || typeof scripts !== 'object') return []
  const names = Object.keys(scripts)
  const globs = pattern.length > MAX_SCRIPT_PATTERN ? null : expandBraces(pattern)
  if (globs === null) return names
  return names.filter((k) => globs.some((g) => globMatches(g, k)))
}

const MAX_BRACE_GLOBS = 256
const MAX_SCRIPT_PATTERN = 512

function expandBraces(pattern: string): string[] | null {
  let at = 0
  const group = (inner: boolean): string[] | null => {
    const alts: string[] = []
    let seq = ['']
    while (at < pattern.length) {
      const ch = pattern[at++]!
      if (ch === '{') {
        const sub = group(true)
        if (sub === null || seq.length * sub.length > MAX_BRACE_GLOBS) return null
        seq = seq.flatMap((a) => sub.map((b) => a + b))
      } else if (ch === '}') {
        if (!inner) return null
        return [...alts, ...seq]
      } else if (ch === ',') {
        if (!inner) return null
        alts.push(...seq)
        seq = ['']
      } else seq = seq.map((a) => a + ch)
    }
    return inner ? null : [...alts, ...seq]
  }
  const out = group(false)
  return out === null || out.length > MAX_BRACE_GLOBS ? null : out
}

function globMatches(glob: string, name: string): boolean {
  let g = 0
  let n = 0
  let star = -1
  let mark = 0
  while (n < name.length) {
    if (g < glob.length && (glob[g] === '?' || glob[g] === name[n])) {
      g++
      n++
    } else if (g < glob.length && glob[g] === '*') {
      star = g++
      mark = n
    } else if (star !== -1) {
      g = star + 1
      n = ++mark
    } else return false
  }
  while (g < glob.length && glob[g] === '*') g++
  return g === glob.length
}

function judgePackageScripts(manager: Manager, plan: ScriptPlan, dir: string, ctx: Ctx): TerminalVerdict {
  if (ctx.now() > ctx.workDeadline) return denySlow()
  if (wroteInto(ctx, resolve(dir))) return denyWriteThenRun()
  const found = findUp(dir, plan.file, ctx.pkg.read)
  if (found === null) return ALLOW
  if (wroteInto(ctx, dirname(found.path))) return denyWriteThenRun()
  const first = parsePackage(found.path, found.read)
  if (!first.ok) return denyPackage(first.reason)
  const files = [{ path: found.path, json: first.json }]
  if (plan.workspaces) {
    const root = repoRoot(dirname(found.path), ctx.pkg.read) ?? dirname(found.path)
    const listing = ctx.pkg.list(root, plan.file)
    if (!listing.complete) {
      return deny(`this command runs a package script in every workspace, and ${root} holds more package files than the guard reads, so it was refused — run the script in one package, or the developer runs it`)
    }
    for (const path of listing.files) {
      if (resolve(path) === resolve(found.path)) continue
      if (ctx.now() > ctx.workDeadline) return denySlow()
      const read = ctx.pkg.read(path)
      if (read.kind === 'missing') continue
      const parsed = parsePackage(path, read)
      if (!parsed.ok) return denyPackage(parsed.reason)
      files.push({ path, json: parsed.json })
    }
  }
  for (const f of files) {
    for (const name of plan.names) {
      for (const each of plan.globs === true && /[*?{]/.test(name) ? scriptsLike(f.json, name) : [name]) {
        const v = judgeScriptName(manager, f.path, f.json, each, ctx)
        if (isDeny(v)) return v
      }
    }
  }
  return ALLOW
}

function judgeScriptName(manager: Manager, path: string, json: Record<string, unknown>, name: string, ctx: Ctx): TerminalVerdict {
  const running = `${path}\u0000${name}`
  const key = `${running}\u0000${unitsId(ctx.units, false, ctx.pkg)}\u0000${inputKey(ctx)}\u0000${ctx.foreign ?? ''}\u0000${folderKey(ctx.foreignAt?.folder) ?? ''}\u0000${ctx.foreignAt?.units ?? ''}\u0000${keyState(ctx)}`
  if (ctx.pkg.memo.has(key)) return ctx.pkg.memo.get(key) ?? ALLOW
  const texts = scriptTexts(manager, json, name)
  if (ctx.pkg.memo.has(running)) return texts.some((t) => /\b(?:init|init-db|clone)\b/.test(t)) ? judgePlantingNames('init or clone', ctx.units) : ALLOW
  if (texts.length === 0) return ALLOW
  ctx.pkg.memo.set(running, null)
  ctx.pkg.running.push(running)
  const lateBefore = ctx.late.verdict
  const v = judgeScriptTexts(texts, dirname(path), ctx)
  const late = ctx.late.verdict
  if (lateBefore === null && late !== null && isDeny(late)) ctx.late.verdict = deny(`the ${basename(path)} script '${name}' that this command runs is refused (${path}): ${late.reason}`)
  ctx.pkg.memo.delete(running)
  ctx.pkg.running.pop()
  const verdict = isDeny(v) ? deny(`the ${basename(path)} script '${name}' that this command runs is refused (${path}): ${v.reason}`) : ALLOW
  ctx.pkg.memo.set(key, verdict)
  return verdict
}

function judgeScriptTexts(texts: string[], dir: string, ctx: Ctx): TerminalVerdict {
  for (const text of texts) {
    ctx.pkg.bytes += Buffer.byteLength(text, 'utf8')
    if (ctx.pkg.bytes > MAX_COMMAND_BYTES) {
      return deny(`the command and the package scripts it runs are over ${MAX_COMMAND_BYTES / 1024} KiB together, too long to judge in time; the developer runs it`)
    }
    const unit: ScriptUnit = { wrote: new Set(), wroteUnknown: false }
    const scriptCtx: Ctx = { ...ctx, unit, folder: { start: dir, current: dir, stack: [] }, reading: 'guessed' }
    for (const variant of text.includes('^') ? [text, text.replace(/\^(.)/gs, '$1')] : [text]) {
      const v = judgeText(variant, 'bash', scriptCtx)
      if (isDeny(v)) return v
    }
    const cmd = judgeCmdTexts([{ text, source: 'script' }], scriptCtx)
    if (isDeny(cmd)) return cmd
    const ps = judgeText(text, 'powershell', scriptCtx)
    if (isDeny(ps)) return ps
  }
  return ALLOW
}

function denyForeignScript(kind: Foreign): TerminalVerdict {
  return deny(
    `this composer script is refused: it runs ${kind === 'ssh' ? 'on another machine through ssh' : 'inside WSL'}, where the guard cannot read the composer.json it runs from, ` +
      'so it cannot tell whether the script runs the test suite or another refused command. The developer runs it themselves.',
  )
}

function denyVersion(manager: Manager): TerminalVerdict {
  return deny(`\`${manager} version\` with a new version commits and tags with git, so it is refused from the terminal: add --no-git-tag-version and commit with rsct_request_commit, or the developer runs it in their own terminal`)
}

function denyPackage(reason: string): TerminalVerdict {
  return deny(`the package file this command runs scripts from could not be read (${reason}), so the command was refused — fix the file, or the developer runs the command`)
}

function denyWriteThenRun(): TerminalVerdict {
  return deny('this command changes a package file and runs package scripts in the same go; the guard reads the scripts before anything runs, so it cannot judge the changed ones — make the change and run the scripts in separate commands')
}

function joinWords(words: string[], dialect: ShellDialect): string {
  return words
    .map((w) => {
      if (w.length > 0 && !/[\s'"\\$`;&|<>(){}#]/.test(w)) return w
      return dialect === 'powershell' ? "'" + w.replace(/'/g, "''") + "'" : "'" + w.replace(/'/g, "'\\''") + "'"
    })
    .join(' ')
}

function flagValues(rest: string[], flag: CodeFlag, dynamic: boolean[] = []): Array<{ text: string; dynamic: boolean; at: number }> {
  const found: Array<{ text: string; dynamic: boolean; at: number }> = []
  for (let k = 0; k < rest.length; k++) {
    const x = rest[k]!
    if (flag.separate.test(x)) found.push({ text: rest[k + 1] ?? '', dynamic: dynamic[k + 1] === true, at: k })
    else {
      const m = flag.attached.exec(x)
      if (m) found.push({ text: m[1]!, dynamic: /^\$(\{[^}]*\}|[A-Za-z_]\w*|[@*#?$!0-9-])$/.test(m[1]!), at: k })
    }
  }
  return found
}

function scriptIndex(rest: string[], flag: CodeFlag, valueOptions?: RegExp): number {
  for (let k = 0; k < rest.length; k++) {
    const x = rest[k]!
    if (x === '-m') return k + 1
    if (flag.separate.test(x) || INTERPRETER_VALUE_OPTIONS.has(x) || valueOptions?.test(x) === true) {
      k++
      continue
    }
    if (x.startsWith('-')) {
      if (flag.switches && x.length === 2 && !flag.switches.test(x)) k++
      continue
    }
    return k
  }
  return rest.length
}

function envSplitStrings(rest: string[]): string[] {
  const found: string[] = []
  for (let k = 0; k < rest.length; k++) {
    const x = rest[k]!
    if (ENV_SPLIT_FLAG.separate.test(x)) {
      found.push(rest[k + 1] ?? '')
      k++
      continue
    }
    const m = ENV_SPLIT_FLAG.attached.exec(x)
    if (m) found.push(m[1]!)
    else if (/^(-[a-zA-Z0]*[uC]|--unset|--chdir)$/.test(x)) k++
    else if (!x.startsWith('-') && !/^[A-Za-z_][A-Za-z0-9_]*=/.test(x)) break
  }
  return found
}

function judgeCode(code: string): TerminalVerdict {
  const m = CODE_GIT_TEXT.exec(code) ?? CODE_GIT_ARGV.exec(code)
  if (m) return denyGit(m[1]!.toLowerCase())
  if (CODE_GH_MERGE.test(code) || CODE_GH_ARGV.test(code)) return denyGhMerge()
  return ALLOW
}

function denyGit(verb: string): TerminalVerdict {
  if (verb === 'pull') {
    return deny('`git pull` from the terminal is refused unless it is fast-forward only: a pull that merges or rebases creates commits only the developer approves. Run `git pull --ff-only` or `git fetch`; if the branches diverged, ask the developer')
  }
  const tool = BLOCKED_GIT_VERBS.get(verb) ?? 'the RSCT tools'
  const how =
    tool === 'rsct_request_commit' && verb !== 'commit'
      ? `make the change by editing the files and commit it with ${tool}`
      : `call ${tool} instead — it shows the developer the approval dialog`
  return deny(`\`git ${verb}\` from the terminal is refused: ${how}. If the developer wants to run it by hand, they run it in their own terminal`)
}

function denyGhMerge(): TerminalVerdict {
  return deny('`gh pr merge` from the terminal is refused: the developer merges the pull request on GitHub or in their own terminal')
}

function isAllowedForm(verb: string, globals: string[], rest: string[], restDynamic: boolean[] = []): boolean {
  if (verb === 'pull') return isSafePull(globals, rest, restDynamic)
  return RECOVERY_VERBS.has(verb) && rest.length > 0 && rest.every((r) => RECOVERY_FLAGS.has(r))
}

const PULL_SAFE_FLAGS = new Set(['--ff-only', '-q', '--quiet', '-v', '--verbose', '--prune', '-p', '--no-rebase', '--rebase=false', '--tags', '--no-tags', '--stat', '--no-stat', '-n'])
const PULL_CONFIG = /^(?:pull|branch|rebase)\./i

function isSafePull(globals: string[], rest: string[], restDynamic: boolean[]): boolean {
  for (let k = 0; k < globals.length; k++) {
    const g = globals[k]!
    if (g === '-c' && PULL_CONFIG.test(globals[k + 1] ?? '')) return false
    if (g.startsWith('-c') && g.length > 2 && PULL_CONFIG.test(g.slice(2))) return false
  }
  if (restDynamic.some(Boolean) || !rest.includes('--ff-only')) return false
  let positional = 0
  for (const r of rest) {
    if (r.startsWith('-')) {
      if (!PULL_SAFE_FLAGS.has(r)) return false
      continue
    }
    positional += 1
    if (positional === 1 && isLocalRepository(r)) return false
  }
  return true
}

function isLocalRepository(r: string): boolean {
  return r === '.' || r === '..' || /^\.{1,2}[\\/]/.test(r) || /^[\\/]/.test(r) || /^[A-Za-z]:/.test(r) || /^file:/i.test(r)
}

function scanGitOptions(args: string[]): { verbIndex: number; gitDir: string | null; aliases: Record<string, string> } {
  const aliases: Record<string, string> = {}
  let gitDir: string | null = null
  let j = 0
  while (j < args.length) {
    const a = args[j]!
    if (a === '-C') {
      gitDir = args[j + 1] ?? null
      j += 2
      continue
    }
    if (GIT_VALUE_OPTIONS.has(a)) {
      if (a === '-c') {
        const kv = args[j + 1] ?? ''
        const m = /^alias\.([^=]+)=(.*)$/is.exec(kv)
        if (m) aliases[m[1]!.toLowerCase()] = m[2]!
      }
      j += 2
      continue
    }
    if (a.startsWith('-')) {
      j++
      continue
    }
    break
  }
  return { verbIndex: j, gitDir, aliases }
}

const PROGRAM_CONFIG_SECTIONS = new Set([
  'core', 'include', 'includeif', 'url', 'init', 'rebase', 'filter', 'merge', 'diff', 'gpg', 'commit', 'push',
  'credential', 'remote', 'protocol', 'submodule', 'gc', 'receive', 'uploadpack', 'sequence', 'hook',
])
const CONFIG_LONG_OPTIONS = [
  'global', 'system', 'local', 'worktree', 'file', 'blob', 'get', 'get-all', 'get-regexp', 'get-urlmatch', 'replace-all', 'add',
  'unset', 'unset-all', 'rename-section', 'remove-section', 'list', 'fixed-value', 'type', 'no-type', 'bool', 'int', 'bool-or-int',
  'path', 'expiry-date', 'null', 'name-only', 'includes', 'no-includes', 'show-origin', 'show-scope', 'get-color', 'get-colorbool',
  'edit', 'default', 'comment', 'value', 'url', 'all', 'regexp',
]
const CONFIG_VALUE_LONG = new Set(['file', 'blob', 'type', 'default', 'comment', 'value', 'url'])
const CONFIG_WRITE_LONG = new Set(['replace-all', 'add', 'unset', 'unset-all', 'rename-section', 'remove-section'])
const CONFIG_READ_LONG = new Set(['get', 'get-all', 'get-regexp', 'get-urlmatch', 'get-color', 'get-colorbool', 'list'])
const CONFIG_WRITE_SUBCOMMANDS = new Set(['set', 'unset', 'rename-section', 'remove-section'])
const CONFIG_READ_SUBCOMMANDS = new Set(['get', 'list'])
const PLANTING_OPTIONS = ['template', 'separate-git-dir', 'config', 'config-env']
const SHORT_VALUE_FLAGS = new Set(['c', 'o', 'b', 'u', 'j'])
const HOME_NAMES = 'HOME|XDG_CONFIG_HOME|USERPROFILE|HOMEDRIVE|HOMEPATH'
const PLANTING_HOME = new RegExp(
  [
    `(?<![\\w$:])(${HOME_NAMES})\\s*\\+?=`,
    `\\$env:(${HOME_NAMES})\\s*\\+?=`,
    `\\bexport\\s+(?:-\\w+\\s+)*(${HOME_NAMES})\\b`,
    `(?<!\\$)\\benv:[\\\\/]?(${HOME_NAMES})\\b`,
    `SetEnvironmentVariable\\s*\\(\\s*\\(*\\s*['"](${HOME_NAMES})['"]`,
    `\\$\\{(${HOME_NAMES}):?=`,
  ].join('|'),
  'i',
)
const PLANTING_VARIABLE = /\b(GIT_TEMPLATE_DIR|GIT_CONFIG_PARAMETERS|GIT_CONFIG_COUNT|GIT_CONFIG_KEY_\d+|GIT_CONFIG_VALUE_\d+|GIT_CONFIG_GLOBAL|GIT_CONFIG_SYSTEM)\b/i
const HOME_READERS = /\b(?:read|mapfile|readarray|getopts|declare|typeset|local|readonly|for|select)\b/
const HOME_READ_NAME = new RegExp(`(?<![\\w\\$\\{:/.\\\\-])(${HOME_NAMES})\\b`)
const PRINTF_TO = new RegExp(`-v\\s*['"]?(${HOME_NAMES})\\b`)
const POWERSHELL_JOIN = /(['"])\s*\+\s*(['"])/g
const POWERSHELL_ITEM = /^\s*[(&.]*\s*(?:(?:new|set|rename|copy|move)-item(?:property)?|ni|si|cpi|mi|rni|sp|cpp|mp|rnp|copy|cp|move|mv|ren)\b/i
const ENV_DRIVE = /(?<!\$)\benv:/i
const HOME_WORD = new RegExp(`(?<![\\w$:\\\\/])(${HOME_NAMES})\\b`, 'i')
const GLUED_PREFIX = /\b(?:GIT_|HO|XDG_|USERP)\w*[$`{?*[]/i
const GLUED_SUFFIX = /[$`}\])?*]\w*?(?:TEMPLATE_DIR|_DIR|CONFIG_\w+|HOME|OME|PROFILE|DRIVE|PATH)['"]?\s*\+?=/i

function homeRead(text: string): string | undefined {
  for (const segment of text.split(/[;&|\n]/)) {
    const reader = HOME_READERS.exec(segment)
    const found = reader === null ? undefined : HOME_READ_NAME.exec(segment.slice(reader.index))?.[1]
    if (found !== undefined) return found
    const printf = /\bprintf\b/.exec(segment)
    const target = printf === null ? undefined : PRINTF_TO.exec(segment.slice(printf.index))?.[1]
    if (target !== undefined) return target
  }
  return undefined
}

function powershellItemName(text: string): string | undefined {
  for (const statement of text.split(/[;|\n]/)) {
    if (!POWERSHELL_ITEM.test(statement) || !ENV_DRIVE.test(statement)) continue
    const found = HOME_WORD.exec(statement)?.[1]
    if (found !== undefined) return found
  }
  return undefined
}

function plantingName(unit: ShellUnit): string | undefined {
  const joined = unit.dialect === 'powershell' ? [unit.text.replace(POWERSHELL_JOIN, '')] : []
  for (const s of [unit.text, unit.words, ...joined]) {
    const found =
      PLANTING_VARIABLE.exec(s)?.[1] ??
      PLANTING_HOME.exec(s)?.slice(1).find((n) => n !== undefined) ??
      (unit.dialect === 'bash' ? homeRead(s) : powershellItemName(s))
    if (found !== undefined) return found
  }
  return undefined
}

function gluedName(text: string): string | undefined {
  return (GLUED_PREFIX.exec(text) ?? GLUED_SUFFIX.exec(text))?.[0]
}

type PlantingFact = { variable: string } | { glued: string } | null

const plantingMemo = new WeakMap<ShellUnit, PlantingFact>()

function plantingFact(units: readonly ShellUnit[]): PlantingFact {
  for (const unit of units) {
    const fact = unitPlantingFact(unit)
    if (fact !== null) return fact
  }
  return null
}

function unitPlantingFact(unit: ShellUnit): PlantingFact {
  const known = plantingMemo.get(unit)
  if (known !== undefined) return known
  const variable = plantingName(unit)
  const glued = variable === undefined && unit.dialect === 'bash' ? gluedName(unit.text) : undefined
  const fact = variable !== undefined ? { variable } : glued !== undefined ? { glued } : null
  plantingMemo.set(unit, fact)
  return fact
}

function judgePlantingNames(verb: string, units: readonly ShellUnit[]): TerminalVerdict {
  const fact = plantingFact(units)
  if (fact === null) return ALLOW
  if ('variable' in fact) return deny(`\`git ${verb}\` in a command that sets ${fact.variable} can plant hooks or configuration that git then runs inside RSCT's approved git calls; that is the developer's own command, in their own terminal`)
  return deny(`\`git ${verb}\` in a command that builds a git or home folder variable name around a variable, a substitution, or a brace or glob pattern ('${fact.glued}') cannot be read, and that variable could plant hooks or configuration; write the name out, or the developer runs it in their own terminal`)
}

function sectionOf(key: string): string {
  return (key.split('.')[0] ?? '').toLowerCase()
}

function longOption(word: string, known: readonly string[]): { name: string | null; glued: boolean; matches: string[] } {
  const body = word.slice(2)
  const eq = body.indexOf('=')
  const typed = (eq === -1 ? body : body.slice(0, eq)).toLowerCase()
  const glued = eq !== -1
  if (known.includes(typed)) return { name: typed, glued, matches: [typed] }
  const matches = known.filter((o) => o.startsWith(typed))
  return { name: matches.length === 1 ? matches[0]! : null, glued, matches }
}

function denyConfigWrite(key: string): TerminalVerdict {
  return deny(`\`git config\` would change '${key}', in a section whose keys can make git run programs (hooks, filters, ssh, credential helpers) inside RSCT's approved git calls; that is the developer's own edit, in their own terminal`)
}

const DENY_CONFIG_EDIT = "`git config --edit` opens the whole configuration, whose keys can make git run programs inside RSCT's approved git calls; that is the developer's own edit, in their own terminal"

function judgeConfigWrite(rest: string[], dynamic: boolean[]): TerminalVerdict {
  let at = 0
  let write = false
  let read = false
  let sections = false
  const head = rest[0]?.toLowerCase()
  if (head === 'edit') return deny(DENY_CONFIG_EDIT)
  if (head !== undefined && CONFIG_WRITE_SUBCOMMANDS.has(head)) {
    write = true
    sections = head.endsWith('-section')
    at = 1
  } else if (head !== undefined && CONFIG_READ_SUBCOMMANDS.has(head)) {
    return ALLOW
  }
  const positional: Array<{ value: string; dynamic: boolean }> = []
  for (let k = at; k < rest.length; k++) {
    const a = rest[k]!
    if (a === '--') {
      for (let m = k + 1; m < rest.length; m++) positional.push({ value: rest[m]!, dynamic: dynamic[m] === true })
      break
    }
    if (a.startsWith('--')) {
      const { name, glued, matches } = longOption(a, CONFIG_LONG_OPTIONS)
      if (name === 'edit') return deny(DENY_CONFIG_EDIT)
      if (matches.length > 0 && matches.every((m) => CONFIG_WRITE_LONG.has(m))) write = true
      if (matches.some((m) => m.endsWith('-section'))) sections = true
      if (name !== null && CONFIG_READ_LONG.has(name)) read = true
      if (name !== null && CONFIG_VALUE_LONG.has(name) && !glued) k++
      continue
    }
    if (a.startsWith('-') && a.length > 1) {
      const cluster = a.slice(1)
      for (let c = 0; c < cluster.length; c++) {
        const flag = cluster[c]!
        if (flag === 'e') return deny(DENY_CONFIG_EDIT)
        if (flag === 'l') read = true
        if (flag === 'f' || flag === 't') {
          if (c === cluster.length - 1) k++
          break
        }
      }
      continue
    }
    positional.push({ value: a, dynamic: dynamic[k] === true })
  }
  if (!write && (read || positional.length < 2)) return ALLOW
  for (const p of positional.slice(0, sections ? 2 : 1)) {
    if (p.dynamic) return deny(`\`git config\` writes a key built from a variable ('${p.value}'), which cannot be read, so the command was refused — write the key out`)
  }
  for (const p of positional) {
    if (p.dynamic || (!sections && !p.value.includes('.'))) continue
    if (PROGRAM_CONFIG_SECTIONS.has(sectionOf(p.value))) return denyConfigWrite(p.value)
  }
  return ALLOW
}

function plantingOption(values: readonly string[]): string | null {
  for (let k = 0; k < values.length; k++) {
    const a = values[k]!
    if (a.startsWith('--')) {
      const typed = a.slice(2).split('=')[0]!.toLowerCase()
      if (typed.length > 0 && PLANTING_OPTIONS.some((o) => o.startsWith(typed))) {
        const item = a.includes('=') ? a.slice(a.indexOf('=') + 1) : (values[k + 1] ?? '')
        if (!'config'.startsWith(typed) && !'config-env'.startsWith(typed)) return a
        if (PROGRAM_CONFIG_SECTIONS.has(sectionOf(item.split('=')[0] ?? ''))) return `${a} ${item}`
      }
      continue
    }
    const item = shortConfigValue(a, values[k + 1])
    if (item !== undefined && PROGRAM_CONFIG_SECTIONS.has(sectionOf(item.split('=')[0] ?? ''))) return `-c ${item}`
  }
  return null
}

function shortConfigValue(word: string, next: string | undefined): string | undefined {
  if (!word.startsWith('-') || word.length < 2) return undefined
  for (let c = 1; c < word.length; c++) {
    const flag = word[c]!
    if (!SHORT_VALUE_FLAGS.has(flag)) continue
    if (flag !== 'c') return undefined
    return c === word.length - 1 ? next : word.slice(c + 1)
  }
  return undefined
}

function judgeGitPlanting(verb: string, globals: string[], rest: string[], dynamic: boolean[], units: readonly ShellUnit[]): TerminalVerdict {
  if (verb === 'config') return judgeConfigWrite(rest, dynamic)
  if (verb === 'init' || verb === 'init-db' || verb === 'clone') {
    const named = judgePlantingNames(verb, units)
    if (isDeny(named)) return named
    const planted = plantingOption([...globals, ...rest])
    if (planted !== null) return deny(`\`git ${verb}\` with '${planted}' can plant hooks or configuration, or move the git folder, that git then runs inside RSCT's approved git calls; that is the developer's own command, in their own terminal`)
    return ALLOW
  }
  if (verb === 'remote' && (rest[0] === 'add' || rest[0] === 'set-url')) {
    const url = rest.slice(1).filter((a) => !a.startsWith('-')).find((a) => helperUrl(a))
    if (url !== undefined) {
      return deny(`\`git remote ${rest[0]}\` with '${url}' names a transport helper, a program git runs on every fetch and push; that is the developer's own command, in their own terminal`)
    }
  }
  return ALLOW
}

function judgeGit(args: string[], ctx: Ctx, inlineAliases: Record<string, string>, dynamic: boolean[] = []): TerminalVerdict {
  const flags = args.map((_, k) => dynamic[k] === true)
  const scan = scanGitOptions(args)
  const aliases = { ...inlineAliases, ...scan.aliases }
  const gitDir = scan.gitDir
  const j = scan.verbIndex
  const verbWord = args[j]
  if (verbWord === undefined) return ALLOW
  if (flags[j]) {
    return deny(`a git subcommand built from a variable, a substitution or a brace or glob pattern ('${verbWord}') cannot be read, so the command was refused — write the subcommand out`)
  }
  const verb = verbWord.toLowerCase()
  const rest = args.slice(j + 1)

  if (BLOCKED_GIT_VERBS.has(verb)) {
    if (isAllowedForm(verb, args.slice(0, j), rest, flags.slice(j + 1))) return ALLOW
    return denyGit(verb)
  }
  if (verb === 'submodule' && rest[0] === 'foreach') return judgeText(rest.slice(1).filter((r) => !r.startsWith('--')).join(' '), 'bash', ctx)
  if (verb === 'bisect' && rest[0] === 'run') return judgeText(joinWords(rest.slice(1), 'bash'), 'bash', ctx)
  const planting = judgeGitPlanting(verb, args.slice(0, j), rest, flags.slice(j + 1), ctx.units)
  if (isDeny(planting)) return planting
  if (GIT_BUILTINS.has(verb)) return ALLOW

  if (ctx.aliasDepth >= MAX_ALIAS_DEPTH) return deny(`the git alias '${verbWord}' expands through too many other aliases to be read; run the full git command`)
  const judgeAlias = (value: string): TerminalVerdict => {
    const deeper: Ctx = { ...ctx, aliasDepth: ctx.aliasDepth + 1 }
    if (value.trimStart().startsWith('!')) return judgeText(value.trimStart().slice(1), 'bash', deeper)
    const expanded = wordsOf(lex(value, 'bash').tokens).map((w) => w.value)
    return judgeGit([...args.slice(0, j), ...expanded, ...rest], deeper, aliases, [...flags.slice(0, j), ...expanded.map(() => false), ...flags.slice(j + 1)])
  }
  const inline = aliases[verb]
  if (inline !== undefined) return judgeAlias(inline)
  const left = ctx.deadline - ctx.now()
  if (left <= 0) return deny(`the git alias '${verbWord}' could not be resolved in time; the command was refused — run the full git command`)
  const found = ctx.resolveAlias(verbWord, gitDir, ctx.cwd, left)
  if ('error' in found) return deny(`the git alias '${verbWord}' could not be resolved (${found.error}); the command was refused — run the full git command`)
  const today = found.found ? judgeAlias(found.value) : ALLOW
  if (isDeny(today)) return today
  const here = ctx.folder.current
  if (here !== undefined && here !== ctx.cwd) {
    const late = reachedAliasVerdict(verbWord, gitDir, here, judgeAlias, ctx)
    if (isDeny(late)) ctx.late.verdict ??= late
  }
  return ALLOW
}

function reachedAliasVerdict(verbWord: string, gitDir: string | null, here: string, judgeAlias: (value: string) => TerminalVerdict, ctx: Ctx): TerminalVerdict {
  const left = ctx.deadline - ctx.now()
  if (left <= 0) return deny(`the git alias '${verbWord}' could not be resolved in time in ${here}, the folder this command reaches; the command was refused — run the full git command`)
  const there = ctx.resolveAlias(verbWord, gitDir, here, left)
  if ('error' in there) {
    if (!existsSync(here)) return ALLOW
    return deny(`the git alias '${verbWord}' could not be resolved in ${here}, the folder this command reaches (${there.error}); the command was refused — run the full git command`)
  }
  return there.found ? judgeAlias(there.value) : ALLOW
}

function judgeGh(args: string[], dynamic: boolean[] = []): TerminalVerdict {
  const flags = args.map((_, k) => dynamic[k] === true)
  const positional: string[] = []
  for (let j = 0; j < args.length; j++) {
    const a = args[j]!
    if (GH_VALUE_OPTIONS.has(a)) {
      j++
      continue
    }
    if (a.startsWith('-')) continue
    if (flags[j] && (positional.length === 0 || positional[0] === 'pr')) {
      return deny(`a gh subcommand built from a variable, a substitution or a brace or glob pattern ('${a}') cannot be read, so the command was refused — write the subcommand out`)
    }
    positional.push(a.toLowerCase())
    if (positional.length === 2) {
      if (positional[0] === 'alias' && positional[1] === 'set') {
        const definition = args.slice(j + 1).join(' ')
        if (/\bpr\s+merge\b/i.test(definition) || CODE_GIT_TEXT.test(definition)) {
          return deny('a gh alias that runs `gh pr merge` or a refused git verb is refused: the developer merges the pull request on GitHub or in their own terminal')
        }
      }
      break
    }
  }
  if (positional[0] === 'pr' && positional[1] === 'merge') return denyGhMerge()
  return ALLOW
}

function judgeShellRunner(args: string[], bodies: string[], ctx: Ctx): TerminalVerdict {
  let command = false
  let stdin = false
  for (let j = 0; j < args.length; j++) {
    const a = args[j]!
    if (a.startsWith('--command=')) return judgeText(a.slice('--command='.length), 'bash', ctx)
    if (a === '--command') {
      command = true
      continue
    }
    if (a === '--rcfile' || a === '--init-file') {
      j++
      continue
    }
    if (/^[-+][a-zA-Z]+$/.test(a)) {
      if (a.startsWith('-') && a.includes('c')) command = true
      if (a.startsWith('-') && a.includes('s')) stdin = true
      if (/[oO]/.test(a)) j++
      continue
    }
    if (a.startsWith('-')) continue
    if (command) return judgeText(a, 'bash', ctx)
    if (stdin || STDIN_SCRIPTS.has(a)) break
    return ALLOW
  }
  for (const b of bodies) {
    const v = judgeText(b, 'bash', asScript(ctx))
    if (isDeny(v)) return v
  }
  return ALLOW
}

function takesPowerShellValue(arg: string): boolean {
  if (!arg.startsWith('-')) return false
  const name = arg.slice(1)
  if (POWERSHELL_VALUE_ALIASES.has(name)) return true
  return name.length >= 3 && POWERSHELL_VALUE_OPTIONS.some((o) => o.startsWith(name))
}

function judgePowerShellRunner(args: string[], dynamic: boolean[], bodies: string[], ctx: Ctx, bareIsCommand: boolean): TerminalVerdict {
  const command = (from: number): TerminalVerdict =>
    dynamic.slice(from).some(Boolean)
      ? deny('a PowerShell command built from a variable cannot be read, so the command was refused — write the command out')
      : judgeText(args.slice(from).join(' '), 'powershell', ctx)
  for (let j = 0; j < args.length; j++) {
    const a = args[j]!.toLowerCase()
    if (a.length >= 2 && '-command'.startsWith(a)) return command(j + 1)
    if (a.length >= 2 && ('-encodedcommand'.startsWith(a) || a === '-ec' || a === '-enc')) {
      let decoded = ''
      try {
        decoded = Buffer.from(args[j + 1] ?? '', 'base64').toString('utf16le')
      } catch {
        return deny('an encoded PowerShell command could not be decoded, so it was refused')
      }
      return judgeText(decoded, 'powershell', ctx)
    }
    if (a === '-file' || a === '-f') break
    if (takesPowerShellValue(a)) {
      j++
      continue
    }
    if (bareIsCommand && !a.startsWith('-')) return command(j)
  }
  for (const b of bodies) {
    const v = judgeText(b, 'powershell', ctx)
    if (isDeny(v)) return v
  }
  return ALLOW
}

function judgeCmdRunner(args: string[], bodies: string[], ctx: Ctx, source: CmdSource | null): TerminalVerdict {
  const at = args.findIndex((a) => /^\/\/?[ck]$/i.test(a))
  if (at !== -1) {
    const v = judgeText(args.slice(at + 1).join(' '), 'bash', { ...ctx, reading: 'guessed' })
    if (isDeny(v)) return v
  }
  if (source === null) return ALLOW
  const found = cmdCommandText(args)
  const texts: CmdText[] = found.afterSwitch === null ? [] : cmdLines(found.afterSwitch).map((text) => ({ text, source }))
  if (found.innerSwitch !== null) texts.push(...cmdLines(found.innerSwitch).map((text): CmdText => ({ text, source })))
  if (found.plain !== null) texts.push(...cmdLines(found.plain).map((text): CmdText => ({ text, source: 'uncertain' })))
  if (found.bodiesAreCommands) texts.push(...bodies.map((text): CmdText => ({ text, source: source === 'switch' ? 'stdin' : source })))
  return judgeCmdTexts(texts, ctx)
}

type CmdText = { text: string; source: CmdSource }

const CMD_VALUE = /\$RSCT_CMD_VALUE/g

function judgeCmdTexts(texts: CmdText[], ctx: Ctx): TerminalVerdict {
  if (ctx.depth > MAX_DEPTH) return deny('the command nests shells or substitutions too deeply to be read; write it out plainly')
  for (const t of texts) {
    const key = cmdMemoKey(t, ctx)
    const known = ctx.pkg.memo.get(key)
    if (known !== undefined && known !== null) {
      if (isDeny(known)) return known
      continue
    }
    const v = judgeCmdText(t, ctx)
    ctx.pkg.memo.set(key, v)
    if (isDeny(v)) return v
  }
  return ALLOW
}

function cmdMemoKey(t: CmdText, ctx: Ctx): string {
  return textKey(JSON.stringify(['cmd', t.source, textKey(t.text), ctx.depth, ctx.aliasDepth, folderKey(ctx.folder.current), folderKey(ctx.folder.start), plantingFact(ctx.units), wroteKey(ctx.unit), inputKey(ctx), ctx.database && ctx.databaseTestGuard ? lineEnvKey(ctx.units) : null, ctx.foreign ?? null, folderKey(ctx.foreignAt?.folder), ctx.foreignAt?.units ?? null, ctx.reading ?? null, keyState(ctx)]))
}

const inputKeys = new WeakMap<Input, string>()

function inputKey(ctx: Ctx): string {
  const input = ctx.input
  if (input === undefined) return ''
  let key = inputKeys.get(input)
  if (key === undefined) inputKeys.set(input, (key = textKey(JSON.stringify([input.pipe, input.file, input.bodies, input.script === true]))))
  return key
}

function judgeCmdText({ text, source }: CmdText, ctx: Ctx): TerminalVerdict {
  const seen = new Set<string>()
  const spend = (bytes: number, kind: 'fill' | 'read'): string | null => {
    if (kind === 'read') {
      ctx.pkg.readBytes += bytes
      return ctx.pkg.readBytes > MAX_CMD_READING_BYTES ? `the ways cmd may read the text in this command are over ${MAX_CMD_READING_BYTES / 1024 / 1024} MiB together, too long to judge in time; the developer runs it` : null
    }
    ctx.pkg.bytes += bytes
    return ctx.pkg.bytes > MAX_COMMAND_BYTES ? `the commands a cmd \`for\` line fills in here are over ${MAX_COMMAND_BYTES / 1024} KiB together with the command, too long to judge in time; the developer runs it` : null
  }
  for (const r of cmdReadings(text, source, () => ctx.now() > ctx.workDeadline, spend)) {
    if ('deny' in r) return deny(r.deny)
    if (seen.has(r.bash)) continue
    seen.add(r.bash)
    const v = judgeText(r.bash, 'bash', { ...ctx, reading: 'guessed' })
    if (isDeny(v)) return deny(v.reason.replace(CMD_VALUE, 'a cmd variable (`%…%` or `!…!`)'))
  }
  return ALLOW
}

function cmdReadsPipe(args: string[]): boolean {
  return !args.some((v) => /^\/[ckCK]$/.test(v)) || cmdCommandText(args).bodiesAreCommands
}

function cmdWordSource(w: Word, values: string[], program: number, i: number, dialect: ShellDialect): CmdSource | null {
  let first = program
  if (dialect === 'powershell') {
    while (first !== -1 && /^(?:\[[^\]]*\])*\$/.test(values[first] ?? '') && /^(?:\?\?|[-+*/%])?=$/.test(values[first + 1] ?? '')) first += 2
  }
  while (first !== -1 && (programName(values[first] ?? '') === 'command' || programName(values[first] ?? '') === 'builtin')) first++
  if (first !== -1 && i > first && TEXT_ONLY_PROGRAMS.has(programName(values[first] ?? ''))) return null
  if (/[\\/]/.test(w.value) && /^[\w.-]/.test(w.value) && !/^[a-z]:/i.test(w.value) && !/(?:^|[\\/])(?:system32|syswow64|sysnative)[\\/]/i.test(w.value) && !followsCmdLauncher(values, program, i, dialect) && !followsCmdLauncher(values, first, i, dialect)) return null
  return 'switch'
}

const launchedMemo = new WeakMap<string[], Map<string, Set<number>>>()

function followsCmdLauncher(values: string[], program: number, i: number, dialect: ShellDialect): boolean {
  if (program === -1 || i <= program) return false
  return launchedPositions(values, program, dialect).has(i)
}

function launchedPositions(values: string[], program: number, dialect: ShellDialect): Set<number> {
  let known = launchedMemo.get(values)
  if (known === undefined) launchedMemo.set(values, (known = new Map()))
  const key = `${dialect}:${program}`
  const memo = known.get(key)
  if (memo !== undefined) return memo
  const out = new Set<number>()
  const roots = [program]
  const seen = new Set(roots)
  const walked = new Set<number>()
  for (let q = 0; q < roots.length; q++) {
    programPositions(values, roots[q]!, dialect, true, walked).at.forEach((at, k) => {
      if (!at) return
      out.add(k)
      if (programName(values[k]!) !== 'start') return
      let found = 0
      for (let j = k + 1; j < values.length && found < 2; j++) {
        const x = values[j]!
        if (x.startsWith('/') && !x.includes('/', 1)) {
          if (START_VALUE_SWITCHES.has(x.toLowerCase())) j++
          continue
        }
        if (!x.startsWith('/')) found++
        if (!seen.has(j)) {
          seen.add(j)
          roots.push(j)
        }
      }
    })
  }
  known.set(key, out)
  return out
}

function isComSpecWord(w: Word): boolean {
  return w.expansion && /^(?:\$\{?comspec\}?|\$\{env:comspec\}|\$env:comspec)$/i.test(w.value)
}

function reachesCmd(w: Word, rest: string[], runs: boolean): boolean {
  return runs && w.expansion && rest[0]?.startsWith('/') === true && cmdCommandText(rest).afterSwitch !== null
}

function asScript(ctx: Ctx): Ctx {
  return ctx.input === undefined || ctx.input.bodies.length === 0 ? ctx : { ...ctx, input: { ...ctx.input, script: true } }
}

function remoteCtx(ctx: Ctx): Ctx {
  return { ...ctx, folder: { start: undefined, current: undefined, stack: [] }, ...(ctx.foreignAt === undefined ? {} : { foreignAt: { ...ctx.foreignAt, folder: undefined } }) }
}

function scriptBodies(bodies: string[], judge: (body: string) => TerminalVerdict, ctx: Ctx): TerminalVerdict {
  const v = bodies.map(judge).find(isDeny)
  if (v !== undefined) ctx.late.verdict ??= v
  return ALLOW
}

function joinedVerdict(args: string[], judge: (text: string) => TerminalVerdict): TerminalVerdict {
  const plain = args.join(' ')
  const v = judge(plain)
  if (isDeny(v)) return v
  const quoted = joinWords(args, 'bash')
  return quoted === plain ? v : judge(quoted)
}

function judgeWslRunner(name: string, args: string[], ctx: Ctx, bodies: string[] | null): TerminalVerdict {
  const today = wslReading(name, args, ctx, false, WSL_VALUE_OPTIONS, bodies)
  if (isDeny(today)) return today
  if (args.some((a) => a === '~' || WSL_GUID.test(a))) {
    const skipped = wslReading(name, args, ctx, true, WSL_VALUE_OPTIONS, bodies)
    if (isDeny(skipped)) return skipped
  }
  if (!args.includes('--parent-console')) return today
  return wslReading(name, args, ctx, true, WSL_LATER_VALUE_OPTIONS, bodies)
}

function wslReading(name: string, args: string[], ctx: Ctx, later: boolean, valueOptions: ReadonlySet<string>, bodies: string[] | null): TerminalVerdict {
  let j = 0
  let cwdChanged = false
  while (j < args.length) {
    const a = args[j]!
    if (later && (a === '~' || WSL_GUID.test(a))) {
      if (a === '~') cwdChanged = true
      j++
      continue
    }
    const inner = cwdChanged ? remoteCtx(ctx) : ctx
    if (a === '-e' || a === '--exec') return judgeText(joinWords(args.slice(j + 1), 'bash'), 'bash', inner)
    if (a === '--') return joinedVerdict(args.slice(j + 1), (t) => judgeText(t, 'bash', inner))
    if (valueOptions.has(a)) {
      if (a === '--cd') cwdChanged = true
      j += 2
      continue
    }
    if (a.startsWith('-')) {
      j++
      continue
    }
    return joinedVerdict(args.slice(j), (t) => judgeText(t, 'bash', inner))
  }
  if (bodies === null) return ALLOW
  const inner = cwdChanged ? remoteCtx(ctx) : ctx
  if (ctx.input?.pipe === true) ctx.late.verdict ??= denyReader(name)
  return scriptBodies(bodies, (b) => judgeText(b, 'bash', asScript(inner)), ctx)
}

function sshTextVerdict(text: string, remote: Ctx): TerminalVerdict {
  const v = judgeText(text, 'bash', remote)
  if (isDeny(v)) return v
  const cmd = judgeCmdTexts([{ text, source: 'uncertain' }], remote)
  if (isDeny(cmd)) return cmd
  return judgeText(text, 'powershell', remote)
}

function judgeSshRunner(args: string[], ctx: Ctx, bodies: string[] | null): TerminalVerdict {
  let j = 0
  while (j < args.length) {
    const a = args[j]!
    if (SSH_VALUE_OPTIONS.has(a)) {
      j += 2
      continue
    }
    if (a.startsWith('-')) {
      j++
      continue
    }
    const remote = inForeign(remoteCtx(ctx), 'ssh')
    if (bodies === null) return sshTextVerdict(args.slice(j + 1).join(' '), remote)
    const after = sshCommandStart(args, j + 1)
    if (after > j + 1) {
      const late = after >= args.length ? scriptBodies(bodies, (b) => sshTextVerdict(b, asScript(remote)), ctx) : sshTextVerdict(args.slice(after).join(' '), remote)
      if (isDeny(late)) ctx.late.verdict ??= late
    }
    if (j + 1 >= args.length) return scriptBodies(bodies, (b) => sshTextVerdict(b, asScript(remote)), ctx)
    return sshTextVerdict(args.slice(j + 1).join(' '), remote)
  }
  return ALLOW
}

function sshCommandStart(args: string[], from: number): number {
  let k = from
  while (k < args.length && args[k]!.startsWith('-') && args[k] !== '--') k += SSH_VALUE_OPTIONS.has(args[k]!) || args[k] === '-P' ? 2 : 1
  return args[k] === '--' ? k + 1 : k
}

const SCRIPT_VALUE_OPTIONS = new Set(['-c', '--command', '-F', '-t', '-T', '-E', '-m', '-o', '-B', '-I', '-O'])

function scriptCommand(args: string[]): string[] | null {
  let k = 0
  while (k < args.length && args[k]!.startsWith('-')) k += SCRIPT_VALUE_OPTIONS.has(args[k]!) ? 2 : 1
  return k + 1 < args.length ? args.slice(k + 1) : null
}

function loginShellReading(name: string, args: string[], bodies: string[], piped: boolean, ctx: Ctx): void {
  const takes = RUNNER_VALUE_OPTIONS.get(name) ?? new Set<string>()
  let shell = false
  for (let k = 0; k < args.length; k++) {
    const a = args[k]!
    if (!a.startsWith('-') || a === '--') return
    if (a === '--login' || a === '--shell' || /^-[a-zA-Z]*[is]/.test(a)) shell = true
    if (takes.has(a) || (/^-[a-zA-Z]{2,}$/.test(a) && takes.has(`-${a.slice(-1)}`))) k++
  }
  if (!shell) return
  if (piped) ctx.late.verdict ??= denyReader(name)
  scriptBodies(bodies, (b) => judgeText(b, 'bash', asScript(ctx)), ctx)
}

function denyKeyFolder(): TerminalVerdict {
  return deny("a command that names the folder where RSCT keeps keys (~/.rsct/keys) is refused: the agent must not read, copy or change those keys. Ask the developer; they run it in their own terminal")
}

const ITEM_PASSERS = new Set(['where-object', 'where', '?', 'select-object', 'select', 'sort-object', 'sort', 'foreach-object', 'foreach', '%', 'tee-object', 'tee'])

function pathMember(tokens: Token[]): boolean {
  const own = wordsOf(tokens)
  return own.length === 1 && PATH_MEMBER.test(keyText(own[0]!))
}

function itemRootsOf(tokens: Token[], fed: string[] | null): string[] | null {
  const own = wordsOf(tokens)
  const words = keyArgs(own, undefined)
  if (words.length === 0) return null
  const first = own[0] as WordToken
  if (first.string === true || first.value.startsWith('$')) {
    const items = keyArgs(own, undefined, false)
    return items.some((v) => !isOpaque(v)) ? items : null
  }
  const name = programName(words[0]!)
  return fed !== null && ITEM_PASSERS.has(name) ? fed : pipedItemRoots(name, words.slice(1), fed)
}

function folderAt(start: string | undefined, current: string | undefined, keyBases: string[] | undefined): Folder {
  return keyBases === undefined ? { start, current, stack: [] } : { start, current, stack: [], keyBases }
}

function keyBases(folder: Folder): Array<string | undefined> {
  const bases = [...new Set([...(folder.current !== undefined ? [folder.current] : []), ...(folder.keyBases ?? [])])]
  return bases.length > 0 ? bases : [undefined]
}

function keyWordsVerdict(command: Token[], values: string[], dialect: ShellDialect, ctx: Ctx): TerminalVerdict {
  if (splitsKeyFolder(values)) return denyKeyFolder()
  const bases = keyBases(ctx.folder)
  for (const t of command) {
    if (t.kind !== 'word') continue
    if (ctx.now() > ctx.workDeadline) return denySlow()
    const raw = keyText(t)
    const eq = raw.startsWith('-') ? raw.search(dialect === 'powershell' ? /[=:]/ : /=/) : -1
    const assigned = ASSIGNED.exec(raw)
    const values = assigned !== null ? assignedValues(assigned[1]!) : [raw.startsWith('-') ? (eq === -1 ? '' : raw.slice(eq + 1)) : raw]
    for (const value of values) {
      if (value.length > 0 && bases.some((base) => reachesKeyFolder(value, base, ctx.keyFolders))) return denyKeyFolder()
    }
  }
  return ALLOW
}

const ASSIGNED = /^[A-Za-z_][A-Za-z0-9_]*(?:\[[^\]]*\])?\+?=([\s\S]*)$/

function assignedValues(value: string): string[] {
  if (!value.startsWith('(') || !value.endsWith(')')) return [value]
  return value.slice(1, -1).split(/\s+/).map((e) => e.replace(/["']/g, '')).filter((e) => e.length > 0)
}

function keyRunVerdict(name: string, after: Word[], dialect: ShellDialect, command: Token[], ctx: Ctx, wrapped = false): TerminalVerdict {
  const bases = keyBases(ctx.folder)
  const args = keyArgs(after, ctx.blockItems)
  if ((dialect === 'bash' ? BASH_FOLDER_CHANGES : POWERSHELL_FOLDER_CHANGES).has(name)) {
    const v = keyFolderChange(name, after, dialect, bases, ctx, wrapped)
    if (isDeny(v)) return v
  }
  const each = ctx.blockItems !== undefined && after.some(isPipeItem) ? ctx.blockItems : []
  const grouped = dialect === 'powershell' && args.some((a) => /^["']|,/.test(a)) ? [args.flatMap(listItems)] : []
  const readings = [args, ...grouped, ...each.map((item) => keyArgs(after, ctx.blockItems, true, item))]
  if (!readings.some((a) => keyTraversalReaches(name, a, dialect, command, ctx, bases))) return ALLOW
  return deny(`'${name}' here would read, copy or pass on what is under a folder that holds RSCT's keys folder (~/.rsct/keys), which the agent must not read. Name a folder that does not contain ~/.rsct, or ask the developer to run it in their own terminal`)
}

function listItems(value: string): string[] {
  return value.split(',').map((v) => v.trim().replace(/^(["'])([\s\S]*)\1$/, '$2')).filter((v) => v.length > 0)
}

function keyTraversalReaches(name: string, args: string[], dialect: ShellDialect, command: Token[], ctx: Ctx, bases: Array<string | undefined>): boolean {
  const t = traversalOf(name, args, dialect, ctx.pipeRoots)
  if (t === null) return false
  if (t.lists && listsToScreen(args, dialect, command, ctx)) return false
  return t.roots.some((r) => bases.some((base) => coversRsctFolder(r, base, ctx.keyFolders)))
}

function denyRsctFolderChange(): TerminalVerdict {
  return deny("a change of folder into ~/.rsct is refused: from there RSCT's keys folder (~/.rsct/keys) is one relative path away, and the agent must not read those keys. Name the file you need under ~/.rsct from where you are, or ask the developer")
}

function keyFolderChange(name: string, after: Word[], dialect: ShellDialect, bases: Array<string | undefined>, ctx: Ctx, wrapped = false): TerminalVerdict {
  const folder = ctx.folder
  const kept = bases.filter((b): b is string => b !== undefined)
  if (name === 'popd' || name === 'pop-location') {
    const stack = folder.keyStack ?? []
    if (stack.length > 0) {
      const popped = stack[stack.length - 1]
      setKeyBases(folder, wrapped ? [...new Set([...kept, ...(popped ?? [])])] : popped)
      if (!wrapped) folder.keyStack = stack.slice(0, -1)
    }
    return ALLOW
  }
  const named = folderTarget(after, dialect)
  const marker = named?.value === '$RSCT_CMD_VALUE'
  const hint = marker ? after[after.indexOf(named) + 1] : undefined
  if (hint !== undefined && ctx.reading === 'guessed') return keyFolderMaybe(hint.value, bases, ctx)
  const bare = marker && hint === undefined
  const target = hint !== undefined ? keyText(hint) : named === undefined || bare ? undefined : keyText(named)
  if (target !== undefined && bases.some((base) => entersRsctFolder(target, base, ctx.keyFolders))) return denyRsctFolderChange()
  const pushes = name === 'pushd' || name === 'push-location'
  if (pushes && !wrapped) folder.keyStack = [...(folder.keyStack ?? []), kept]
  if (target === undefined && dialect === 'powershell' && pushes) return ALLOW
  const home = target === undefined && !pushes && !(bare && ctx.reading === 'guessed')
  const moved = home ? [...ctx.keyFolders.homes] : target === undefined || target === '-' ? undefined : (nextKeyBases(target, bases, ctx.keyFolders) ?? undefined)
  const stays = wrapped || hint !== undefined || bare || (home && dialect === 'powershell') || (dialect === 'bash' && named !== undefined && after.indexOf(named) + 1 < after.length)
  setKeyBases(folder, stays ? [...new Set([...kept, ...(moved ?? [])])] : moved)
  return ALLOW
}

function keyFolderMaybe(place: string, bases: Array<string | undefined>, ctx: Ctx): TerminalVerdict {
  if (bases.some((base) => entersRsctFolder(place, base, ctx.keyFolders))) return denyRsctFolderChange()
  const drive = /^[a-z]:/i.exec(place)?.[0].toLowerCase()
  const next = bases.flatMap((base) => {
    const moved = nextKeyBases(place, [base], ctx.keyFolders) ?? []
    if (base === undefined || drive === undefined) return moved
    const here = /^[a-z]:/i.exec(base)?.[0].toLowerCase()
    return here === drive ? moved : here === undefined ? [base, ...moved] : [base]
  })
  setKeyBases(ctx.folder, next.length > 0 ? [...new Set(next)] : undefined)
  return ALLOW
}

const MAX_KEY_BASES = 64
const RUNS_IN_THIS_SHELL = new Set(['command', 'builtin', 'time', '&', '.'])

function setKeyBases(folder: Folder, bases: string[] | undefined): void {
  if (bases === undefined || bases.length > MAX_KEY_BASES) delete folder.keyBases
  else folder.keyBases = bases
}

function listsToScreen(args: string[], dialect: ShellDialect, command: Token[], ctx: Ctx): boolean {
  if (ctx.feeds === true || ctx.captured === true) return false
  if (command.some((x) => x.kind === 'word' && x.redirect === true && x.stdin !== true && x.side !== true && !isNullTarget(x.value))) return false
  if (dialect !== 'powershell') return true
  return !(ctx.units[ctx.units.length - 1]?.words ?? '').includes('\n') && !args.some((a) => POWERSHELL_CAPTURE.test(a))
}

const POWERSHELL_CAPTURE = /^-(?:outv[a-z]*|ov|pi[a-z]*|pv)(?::|$)/i

function denyHooksOff(): TerminalVerdict {
  return deny('a command that mentions disableAllHooks is refused: switching Claude Code hooks off is the developer\'s own edit')
}

export function defaultAliasResolver(name: string, gitDir: string | null, cwd: string | undefined, timeoutMs: number): AliasLookup {
  const args = [...(gitDir ? ['-C', gitDir] : []), 'config', '--get', `alias.${name}`]
  const r = spawnGitSync(args, {
    cwd,
    encoding: 'utf8',
    timeout: Math.max(1, Math.floor(timeoutMs)),
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  if (r.error) return { error: r.error.message }
  if (r.status === 0) return { found: true, value: (r.stdout ?? '').trim() }
  if (r.status === 1) return { found: false }
  return { error: `git config exited ${r.status ?? r.signal}` }
}

export function judgeCommand(text: string, options: JudgeOptions = {}): TerminalVerdict {
  if (Buffer.byteLength(text, 'utf8') > MAX_COMMAND_BYTES) {
    return deny(`a command over ${MAX_COMMAND_BYTES / 1024} KiB is refused: the guard cannot judge it in time. Write long text to a file with the Write tool and run a short command`)
  }
  const now = options.now ?? Date.now
  const start = now()
  const ctx: Ctx = {
    depth: 0,
    aliasDepth: 0,
    cwd: options.cwd,
    resolveAlias: options.resolveAlias ?? defaultAliasResolver,
    deadline: start + (options.aliasBudgetMs ?? DEFAULT_ALIAS_BUDGET_MS),
    workDeadline: start + (options.workBudgetMs ?? WORK_BUDGET_MS),
    now,
    folder: { start: options.cwd, current: options.cwd, stack: [] },
    unit: { wrote: new Set(), wroteUnknown: false },
    pkg: {
      read: options.readPackage ?? defaultPackageReader,
      list: options.listPackages ?? defaultPackageLister,
      memo: new Map(),
      lists: new Map(),
      bytes: Buffer.byteLength(text, 'utf8'),
      readBytes: 0,
      running: [],
      ids: new Map(),
      idsOf: new WeakMap(),
    },
    database: options.database ?? false,
    databaseTestGuard: options.databaseTestGuard ?? true,
    units: [],
    late: { verdict: null },
    platform: options.platform ?? process.platform,
    hostDialect: options.dialect ?? 'bash',
    keyFolders: keyFolders(options.homes ?? defaultKeyHomes(), options.platform ?? process.platform),
  }
  let v: TerminalVerdict
  try {
    v = judgeText(text, options.dialect ?? 'bash', ctx)
  } catch (err) {
    if (err instanceof RangeError && /call stack/i.test(err.message)) return deny('the command nests shells, substitutions or parentheses too deeply to be read; write it out plainly')
    throw err
  }
  return isDeny(v) ? v : (ctx.late.verdict ?? ALLOW)
}

const NO_PROGRAM = new Set(['for', 'done', 'fi', 'true', ':', 'pwd', 'exit'])

export function commandOnlyReads(text: string, dialect: ShellDialect, depth = 0): boolean {
  if (depth > MAX_DEPTH) return false
  const lexed = lex(text, dialect)
  if (!lexed.nested.every((n) => commandOnlyReads(n.text, n.dialect, depth + 1))) return false
  const moves = dialect === 'powershell' ? POWERSHELL_FOLDER_CHANGES : BASH_FOLDER_CHANGES
  return splitCommands(lexed.tokens).every((command) => {
    if (command.tokens.some((t) => t.kind === 'word' && t.redirect === true && t.stdin !== true && !isNullTarget(t.value))) return false
    const program = wordsOf(command.tokens).find((w) => !SHELL_KEYWORDS.has(w.value) && !(dialect === 'bash' && ASSIGNED.test(w.value)))
    if (program === undefined) return true
    const name = programName(program.value)
    return READ_ONLY_PROGRAMS.has(name) || moves.has(name) || NO_PROGRAM.has(name)
  })
}

function denySlow(): TerminalVerdict {
  return deny(DENY_SLOW)
}

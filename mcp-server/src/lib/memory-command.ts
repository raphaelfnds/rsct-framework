import { dirname } from 'node:path'
import { defaultPackageReader, findUp, parsePackage } from './package-scripts.js'
import { compileExtraPatterns, someLineLooksSecret } from './secrets.js'

export interface HookDecision {
  exitCode: 0 | 2
  message: string | null
  ask?: string
}

export interface HookCall {
  mode: unknown
  transcript: unknown
}

export interface MemoryProject {
  root: string
  holdsSecret: (text: string) => boolean
}

const ANSWERS_WITHOUT_THE_DEVELOPER = new Set(['dontAsk', 'auto'])
const CLAUDE_FOLDER = /(?:\.claude|claude_config_dir)[}/]*projects|(?:claude_config_dir|(?:~|(?<![\w-])(?:home(?:dir)?|userprofile|xdg_config_home))(?:[\s/+%(){}\]]|-childpath|\.joinpath)+\.claude)\}*\/?(?![\w./}-])/
const PROJECTS_FOLDER = /(?<![\w.-])projects(?![\w.-])/
const MEMORY_FOLDER = /(?<![\w.-])memory(?:\.md)?(?![\w.-])/

export function askOutput(reason: string): string {
  return JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: reason } })
}

export function remembers(text: string): Record<string, unknown> | null {
  const parsed = parsePackage('.rsct.json', { kind: 'text', text })
  return parsed.ok && (parsed.json.memory as { enabled?: unknown } | null | undefined)?.enabled === true ? parsed.json : null
}

export function projectWithMemory(start: string): MemoryProject | null {
  const found = findUp(start, '.rsct.json', defaultPackageReader)
  const config = found?.read.kind === 'text' ? remembers(found.read.text) : null
  if (found === null || config === null) return null
  const listed = config.secrets_extra_patterns
  const extra = compileExtraPatterns(Array.isArray(listed) ? listed.filter((item): item is string => typeof item === 'string') : []).compiled
  return { root: dirname(found.path), holdsSecret: (text) => someLineLooksSecret(text, extra) }
}

function flat(text: string): string {
  return text
    .replace(/["']/g, '')
    .replace(/[\\/]+/g, '/')
    .replace(/, ?| \/ /g, '/')
    .toLowerCase()
    .replace(/\b([a-z]):\//g, '/$1/')
}

function withOwnFolder(text: string, transcript: unknown): string {
  const own = typeof transcript === 'string' ? flat(transcript) : ''
  const at = own.lastIndexOf('/projects/')
  if (at < 1) return text
  const config = own.slice(0, at)
  const [above, name] = config.split('/').slice(-2)
  const known = text.replaceAll(config, '~/.claude')
  return name === '.claude' ? known : known.replaceAll(`/${above}/${name}`, '/~/.claude').replaceAll(`/${name}`, '/.claude')
}

function fromClaudeFolder(text: string): string {
  const at = text.search(CLAUDE_FOLDER)
  return at === -1 ? '' : text.slice(at)
}

export function namesClaudeMemory(command: string, cwd: string, transcript: unknown): boolean {
  const text = `${fromClaudeFolder(withOwnFolder(flat(cwd), transcript))}\n${withOwnFolder(flat(command), transcript)}`
  return MEMORY_FOLDER.test(text) && PROJECTS_FOLDER.test(fromClaudeFolder(text))
}

export function askBeforeMemoryCommand(command: string, session: string, call: HookCall): HookDecision | null {
  const project = projectWithMemory(session)
  if (project === null) return null
  if (project.holdsSecret(command)) {
    return { exitCode: 2, message: "[rsct] Terminal command blocked: it names Claude Code's memory and looks like it holds a credential, and the project memory never keeps one. Write it without the value; if it is not a credential, the developer runs it in their own terminal." }
  }
  if (typeof call.mode === 'string' && ANSWERS_WITHOUT_THE_DEVELOPER.has(call.mode)) {
    const way = call.mode === 'auto' ? 'To write, use the Write or Edit tool, which asks the developer; to read, use the Read tool. Or the developer changes the mode for this step.' : 'The developer changes the mode for this step, or runs it in their own terminal.'
    return { exitCode: 2, message: `[rsct] Terminal command blocked: it names Claude Code's project folders and a memory, and a change to that memory needs the developer's answer while the project memory is on, and this session's permission mode (${call.mode}) can answer without them. ${way} If the memory it names is something else, run that part as a command of its own.` }
  }
  return { exitCode: 0, message: null, ask: "[rsct] Project memory: this command names Claude Code's project folders and a memory, and later sessions read that memory as true. Approve it only if you want what it does there to stay." }
}

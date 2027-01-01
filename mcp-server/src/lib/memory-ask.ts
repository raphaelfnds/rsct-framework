import { readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { DIALOG_PATH_LIMIT, dialogList, specLabel } from './dialog-text.js'
import { asTheClientReads, nativeScopePaths } from './edit-guard.js'
import { headFileReader, headUnreadable, type HeadPlace } from './git.js'
import { projectWithMemory, remembers, type HookCall, type HookDecision, type MemoryProject } from './memory-command.js'
import { pathComponents } from './protected-paths.js'
import { canonicalPath, unconfirmedDetail, worktreeTopOf } from './repo-anchor.js'

const DIALOG_FILES_SHOWN = 5

export function isMemoryDocument(path: string): boolean {
  const parts = pathComponents(path)
  if (/^(?:documentation|docs)\/decisions\.md$/.test(parts.slice(-2).join('/'))) return true
  return parts.some((part, i) => part === 'documentation' && parts[i + 1] === 'knowledge')
}

function holdsMemoryDocuments(path: string): boolean {
  return isMemoryDocument(path) || /(?:^|\/)(?:documentation|docs)$/i.test(path)
}

export interface CommittedMemory {
  files: string[]
  offByHand: boolean
}

function textOrNull(path: string): string | null {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

type Switches = { copy: boolean; head: boolean }

interface MemoryUnreadable {
  unreadable: string
}

function memoryUnreadable(because: string): MemoryUnreadable {
  return { unreadable: `the project memory switch could not be read, because ${because}, so the memory files this commit carries cannot be listed — the commit is refused rather than let through unchecked; retry, or the developer commits this by hand in their own terminal` }
}

function memorySwitches(place: HeadPlace): (dir: string) => Switches | MemoryUnreadable {
  const top = place.top
  const readHead = headFileReader(place)
  const known = new Map<string, Switches | MemoryUnreadable>()
  const on = (text: string | null): boolean => text !== null && remembers(text) !== null
  const read = (dir: string): Switches | MemoryUnreadable => {
    const hit = known.get(dir)
    if (hit !== undefined) return hit
    const file = join(dir, '.rsct.json')
    const head = readHead(relative(top, file).replace(/\\/g, '/'))
    const last = relative(top, dir) === '' || dirname(dir) === dir
    const above = last ? { copy: false, head: false } : read(dirname(dir))
    const both =
      head.state === 'failed'
        ? memoryUnreadable(headUnreadable(head.said))
        : 'unreadable' in above
          ? above
          : { copy: on(textOrNull(file)) || above.copy, head: (head.state === 'present' && on(head.text)) || above.head }
    known.set(dir, both)
    return both
  }
  return (dir) => read(canonicalPath(dir))
}

export function committedMemory(projectRoot: string, paths: () => string[] | null): CommittedMemory | MemoryUnreadable | null {
  const listed = paths()
  const documents = (listed ?? []).filter(holdsMemoryDocuments)
  if (listed !== null && documents.length === 0) return { files: [], offByHand: false }
  const where = worktreeTopOf(projectRoot)
  if (where.state === 'unknown') return memoryUnreadable(unconfirmedDetail(where))
  const switches = memorySwitches(where)
  const session = switches(projectRoot)
  if ('unreadable' in session) return session
  if (listed === null) return session.copy || session.head ? null : { files: [], offByHand: false }
  const judged: { path: string; own: Switches }[] = []
  for (const path of documents) {
    const own = switches(dirname(join(where.top, path)))
    if ('unreadable' in own) return own
    judged.push({ path, own })
  }
  const on = judged.filter(({ own }) => session.copy || session.head || own.copy || own.head)
  return { files: on.map(({ path }) => path), offByHand: !session.copy && on.every(({ own }) => !own.copy) }
}

export function committedMemoryLines({ files, offByHand }: CommittedMemory): string[] {
  if (files.length === 0) return []
  const off = offByHand ? ' (the memory is not on in your copy of .rsct.json, and still on in the last commit)' : ''
  return [`Project memory in this commit, read as true by later sessions: ${files.length} file(s)${off}`, dialogList(files, DIALOG_FILES_SHOWN)]
}

function below(root: string, file: string): string | null {
  const base = pathComponents(root)
  const parts = pathComponents(file)
  return parts.length > base.length && base.every((part, i) => parts[i] === part) ? parts.slice(base.length).join('/') : null
}

function claudeProjects(transcript: unknown): string[] | null {
  if (typeof transcript !== 'string') return null
  const parts = pathComponents(transcript)
  const at = parts.lastIndexOf('projects')
  return at === -1 ? null : parts.slice(0, at + 1)
}

function inClaudeMemory(file: string, transcript: unknown): boolean {
  const parts = pathComponents(file)
  const own = claudeProjects(transcript)
  return parts.some(
    (part, i) =>
      part === 'projects' && parts[i + 2] === 'memory' && i + 3 < parts.length &&
      (parts[i - 1] === '.claude' || (own !== null && own.length === i + 1 && own.every((piece, k) => parts[k] === piece))),
  )
}

function memoryProjectOf(file: string, session: string, transcript: unknown): MemoryProject | null {
  const spellings = [resolve(file), canonicalPath(file)]
  if (spellings.some((path) => inClaudeMemory(path, transcript))) return projectWithMemory(session)
  if (!spellings.some(isMemoryDocument)) return null
  for (const project of [projectWithMemory(session), projectWithMemory(dirname(resolve(file)))]) {
    if (project === null) continue
    const inside = [below(resolve(project.root), spellings[0]!), below(canonicalPath(project.root), spellings[1]!)]
    if (inside.some((path) => path !== null && isMemoryDocument(path))) return project
  }
  return null
}

function whyNotAsked(file: string, folders: readonly string[], call: HookCall): string | null {
  if (call.mode === 'dontAsk') return "this session's permission mode (dontAsk) asks nothing"
  if (call.mode !== 'auto' || inClaudeMemory(resolve(file), call.transcript) || inClaudeMemory(canonicalPath(file), call.transcript)) return null
  const inside = folders.some((folder) => below(canonicalPath(folder), canonicalPath(file)) !== null)
  return inside ? null : "in this session's permission mode (auto) Claude Code judges by itself a file outside the folder it works in"
}

export function askBeforeMemoryEdit(files: readonly string[], session: string, cwd: string, call: HookCall, added: (file: string) => string): HookDecision | null {
  for (const file of files.map((given) => asTheClientReads(given, nativeScopePaths))) {
    const project = memoryProjectOf(file, session, call.transcript)
    if (project === null) continue
    const label = specLabel(file, DIALOG_PATH_LIMIT)
    if (project.holdsSecret(added(file))) {
      return { exitCode: 2, message: `[rsct] Edit blocked (project_memory): the text this write adds to ${label} looks like it holds a credential, and the project memory never keeps one. Write it without the value; if it is not a credential, the developer makes the edit.` }
    }
    const why = whyNotAsked(file, [session, cwd], call)
    if (why !== null) {
      return { exitCode: 2, message: `[rsct] Edit blocked (project_memory): ${label} is project memory, which needs the developer's answer, and ${why}. The developer changes the mode for this step, or makes the edit.` }
    }
    return { exitCode: 0, message: null, ask: `[rsct] Project memory: this write changes ${label}, which later sessions read as true. Approve it only if you want it to stay.` }
  }
  return null
}

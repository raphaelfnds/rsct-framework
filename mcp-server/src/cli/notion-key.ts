import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { getGovernedUniverse, notionPage } from '../lib/governance-source.js'
import { NotionClient, notionFailureMessage, type NotionTransport } from '../lib/notion-api.js'
import { seenIds, walkGovernance, type WalkResult } from '../lib/notion-governance.js'
import { resolveProjectRoot } from '../lib/project-root.js'
import { NOTION_KEY_SHAPE, canonicalNotionId, notionHome, readNotionKey, updateStoredIds, writeNotionKey } from '../lib/notion-store.js'

const WALK_BUDGET = 20_000
const WALK_DEADLINE_MS = 6 * 60 * 60 * 1000
const WALK_INTERVAL_MS = 1_000
const TEST_DEADLINE_MS = 30_000

export interface KeyInput {
  isTTY?: boolean
  setRawMode?: (mode: boolean) => unknown
  on(event: 'data', listener: (chunk: Buffer | string) => void): unknown
  removeListener(event: 'data', listener: (chunk: Buffer | string) => void): unknown
  resume(): unknown
  pause(): unknown
}

export interface TextOutput {
  isTTY?: boolean
  write(text: string): unknown
}

export interface NotionKeyIO {
  stdin: KeyInput & NodeJS.ReadableStream
  stdout: TextOutput
  stderr: TextOutput
  env: NodeJS.ProcessEnv
  platform: NodeJS.Platform
  cwd: string
  home: string
  universeRoot: (cwd: string) => string | null
  transport?: NotionTransport
  nodeVersion?: string
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  random?: () => number
}

const USAGE = [
  'Usage: rsct-mcp notion-key [<link or id of the governance root page>]',
  '       rsct-mcp notion-key --refresh [<link or id of the governance root page>]',
  '',
  'Saves the Notion key RSCT reads governance with, then walks the governance tree for ids.',
  '--refresh walks the tree again with the key already saved.',
  'Without a link, it uses the governance root of the universe linked to this folder.',
  '',
].join('\n')

export function universeRootFor(cwd: string): string | null {
  try {
    let dir = resolve(cwd)
    while (!existsSync(join(dir, '.rsct.json'))) {
      const parent = dirname(dir)
      if (parent === dir) return null
      dir = parent
    }
    const resolution = resolveProjectRoot(dir)
    const governance = getGovernedUniverse(resolution.config, resolution.root).governance
    return governance !== null && governance.source === 'notion' ? governance.rootId : null
  } catch {
    return null
  }
}

function rootFrom(text: string): string | null {
  return canonicalNotionId(text) ?? notionPage(text.trim())?.id ?? null
}

const ESCAPE = String.fromCharCode(27)
const PASTE_MARK = new RegExp(`${ESCAPE}\\[20[01]~`, 'g')
const ESCAPE_SEQUENCE = new RegExp(`${ESCAPE}\\[[0-9;]*[A-Za-z~]|${ESCAPE}O.|${ESCAPE}`, 'g')
const OPEN_ESCAPE = new RegExp(`${ESCAPE}(\\[[0-9;]*)?$|${ESCAPE}O$`)

export function readHidden(input: KeyInput, prompt: TextOutput, text: string): Promise<string | null> {
  prompt.write(text)
  return new Promise((done) => {
    let typed = ''
    let carry = ''
    const finish = (value: string | null): void => {
      input.removeListener('data', onData)
      input.setRawMode?.(false)
      input.pause()
      prompt.write('\n')
      done(value)
    }
    const onData = (chunk: Buffer | string): void => {
      let piece = carry + (typeof chunk === 'string' ? chunk : chunk.toString('utf8'))
      carry = ''
      const open = OPEN_ESCAPE.exec(piece)
      if (open !== null) {
        carry = piece.slice(open.index)
        piece = piece.slice(0, open.index)
      }
      for (const ch of piece.replace(PASTE_MARK, '').replace(ESCAPE_SEQUENCE, '')) {
        if (ch === '\u0003') return finish(null)
        if (ch === '\u0004') return finish(typed === '' ? null : typed)
        if (ch === '\r' || ch === '\n') return finish(typed)
        if (ch === '\u007f' || ch === '\b') {
          typed = typed.slice(0, -1)
          continue
        }
        if (/^[A-Za-z0-9_]$/.test(ch)) typed += ch
      }
    }
    input.setRawMode?.(true)
    input.on('data', onData)
    input.resume()
  })
}

async function askLine(io: NotionKeyIO, text: string): Promise<string | null> {
  const rl = createInterface({ input: io.stdin, output: io.stderr as NodeJS.WritableStream, terminal: false })
  try {
    return await new Promise<string | null>((resolve) => {
      rl.once('close', () => resolve(null))
      rl.question(text).then(resolve, () => resolve(null))
    })
  } finally {
    rl.close()
  }
}

function clientFor(io: NotionKeyIO, key: string, budget: number, deadlineMs: number, minIntervalMs?: number): NotionClient {
  return new NotionClient({
    key,
    budget,
    deadlineMs,
    concurrency: 1,
    env: io.env,
    ...(minIntervalMs !== undefined ? { minIntervalMs } : {}),
    ...(io.transport !== undefined ? { transport: io.transport } : {}),
    ...(io.nodeVersion !== undefined ? { nodeVersion: io.nodeVersion } : {}),
    ...(io.now !== undefined ? { now: io.now } : {}),
    ...(io.sleep !== undefined ? { sleep: io.sleep } : {}),
    ...(io.random !== undefined ? { random: io.random } : {}),
  })
}

async function testKey(io: NotionKeyIO, key: string, root: string): Promise<string | null> {
  const client = clientFor(io, key, 4, TEST_DEADLINE_MS)
  const r = await client.get(`/blocks/${root}`)
  if (r.ok) return r.json.in_trash === true ? 'the root page is in the Notion trash' : null
  if (r.failure === 'not_found') {
    return 'Notion answered 404: the root page is not shared with the connection this key belongs to. In Notion, open the root page, then its ... menu > Connections, and add the connection'
  }
  const refused = client.refusedPlan
  return refused !== null ? notionFailureMessage(refused.failure, refused.detail) : notionFailureMessage(r.failure)
}

function counted(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`
}

function walkSummary(walk: WalkResult): string[] {
  const count = (reason: string): number => walk.notRead.filter((r) => r.reason === reason).length
  const lines = [`Found ${counted(walk.nodes.length, 'item', 'items')} in the governance tree, the root included (pages, databases, data sources, rows and blocks), with ${counted(walk.requests, 'request', 'requests')}.`]
  const noAccess = count('no_access')
  if (noAccess > 0) lines.push(`${counted(noAccess, 'item is', 'items are')} not shared with the key's connection (Notion answered 404); ${noAccess === 1 ? 'its id is' : 'their ids are'} kept.`)
  const trashed = count('in_trash')
  if (trashed > 0) lines.push(`${counted(trashed, 'item is', 'items are')} in the Notion trash.`)
  const unfinished = count('cap') + count('error') + count('incomplete_query')
  if (unfinished > 0) lines.push(`${counted(unfinished, 'item', 'items')} could not be walked.`)
  return lines
}

async function walkIds(io: NotionKeyIO, key: string, root: string): Promise<number> {
  io.stdout.write('Walking the governance tree for ids, about one request per second. Ctrl+C stops it and leaves the saved list as it was.\n')
  const client = clientFor(io, key, WALK_BUDGET, WALK_DEADLINE_MS, WALK_INTERVAL_MS)
  const live = io.stderr.isTTY === true
  const walk = await walkGovernance(client, root, {
    keepText: false,
    onProgress: (read, waiting) => {
      if (live) io.stderr.write(`\r${read} read, ${waiting} waiting   `)
      else if (read % 25 === 0) io.stderr.write(`${read} read, ${waiting} waiting\n`)
    },
  })
  if (live) io.stderr.write('\n')
  if (walk.rootFailure !== null) {
    const why = walk.rootFailure === 'in_trash' ? 'the root page is in the Notion trash' : notionFailureMessage(walk.rootFailure)
    io.stderr.write(`Could not read the root page: ${why}. The saved id list was not changed.\n`)
    return 1
  }
  for (const line of walkSummary(walk)) io.stdout.write(`${line}\n`)
  if (walk.stoppedBy !== null) io.stdout.write(`The walk stopped early: ${notionFailureMessage(walk.stoppedBy)}.\n`)
  const saved = updateStoredIds(root, { seen: seenIds(walk), complete: walk.treeComplete, rootParents: walk.rootParent?.ids ?? [] }, io.home)
  if (!saved.ok) {
    io.stderr.write(`The id list was not saved (${saved.reason}).${walk.treeComplete ? '' : ' The first list needs a complete walk: run `rsct-mcp notion-key --refresh` again later.'}\n`)
    return 1
  }
  if (saved.corruptMovedTo !== null) io.stdout.write(`The old id list could not be read and was moved aside to ${saved.corruptMovedTo}.\n`)
  io.stdout.write(`Saved ${counted(Object.keys(saved.record.ids).length, 'id', 'ids')} to ${saved.path}.\n`)
  if (walk.rootParent !== null) {
    const holder = walk.rootParent.page ? 'the page' : 'the block or database'
    io.stdout.write(`The governance root is not at the top of the workspace: it sits under ${holder} with id ${walk.rootParent.id}. Deleting, moving or rewriting what holds it takes the governance along, and RSCT refuses that only on that one id: move the root to the top of the workspace where you can.\n`)
  }
  if (!walk.treeComplete) {
    io.stdout.write(`The walk was not complete: the ids it found were added, and the list keeps its last complete walk (${saved.record.last_complete_walk ?? 'none'}). Run \`rsct-mcp notion-key --refresh\` again later.\n`)
    return 1
  }
  io.stdout.write(`Last complete walk: ${saved.record.last_complete_walk}.\n`)
  return 0
}

export async function runNotionKey(args: readonly string[], io: NotionKeyIO): Promise<number> {
  const flags = args.filter((a) => a.startsWith('-'))
  const positional = args.filter((a) => !a.startsWith('-'))
  if (flags.includes('--help') || flags.includes('-h')) {
    io.stdout.write(USAGE)
    return 0
  }
  const unknown = flags.filter((f) => f !== '--refresh')
  if (unknown.length > 0 || positional.length > 1) {
    io.stderr.write(`${unknown.length > 0 ? `Unknown option ${unknown[0]}.` : 'Too many arguments.'}\n${USAGE}`)
    return 2
  }
  const refresh = flags.includes('--refresh')

  if (io.stdin.isTTY !== true || typeof io.stdin.setRawMode !== 'function') {
    const gitBash = typeof io.env.MSYSTEM === 'string' && io.env.MSYSTEM !== ''
    io.stderr.write(
      'rsct-mcp notion-key needs a terminal: run it yourself, in your own terminal, never through the agent.\n' +
        (gitBash ? 'In Git Bash, run it from PowerShell or cmd as `rsct-mcp.cmd notion-key`, or here as `winpty rsct-mcp.cmd notion-key`.\n' : ''),
    )
    return 1
  }

  const linked = io.universeRoot(io.cwd)
  let root: string | null
  if (positional.length === 1) {
    root = rootFrom(positional[0]!)
    if (root === null) {
      io.stderr.write('That is not the link or id of a Notion page.\n')
      return 2
    }
  } else if (linked !== null) {
    root = linked
  } else {
    const line = await askLine(io, 'Link of the governance root page in Notion: ')
    if (line === null) {
      io.stderr.write('Cancelled. Nothing was saved.\n')
      return 130
    }
    root = rootFrom(line)
    if (root === null) {
      io.stderr.write('That is not the link or id of a Notion page. Nothing was saved.\n')
      return 2
    }
  }
  if (linked !== null && linked !== root) {
    io.stdout.write(`Note: ${root} is not the governance root of the universe linked to this folder (${linked}).\n`)
  }

  let key: string
  if (refresh) {
    const saved = readNotionKey(root, io.home)
    if (saved.kind !== 'key') {
      io.stderr.write(`No usable key is saved for ${root} (${saved.path}). Run \`rsct-mcp notion-key\` without --refresh first.\n`)
      return 1
    }
    key = saved.key
  } else {
    io.stdout.write('Use the key of a Notion connection that has only "Read content" and "No user information". RSCT does not check whether the key can also write.\n')
    const typed = await readHidden(io.stdin, io.stderr, 'Paste the Notion key (it is not shown) and press Enter: ')
    if (typed === null) {
      io.stderr.write('Cancelled. Nothing was saved.\n')
      return 130
    }
    if (!NOTION_KEY_SHAPE.test(typed)) {
      io.stderr.write('That is not a Notion key (ntn_ or secret_ followed by 40 or more letters and digits). Nothing was saved.\n')
      return 1
    }
    const problem = await testKey(io, typed, root)
    if (problem !== null) {
      io.stderr.write(`The key was not saved: ${problem}.\n`)
      return 1
    }
    let path: string
    try {
      path = writeNotionKey(root, typed, io.home)
    } catch (err) {
      io.stderr.write(`The key could not be saved: ${err instanceof Error ? err.message : String(err)}.\n`)
      return 1
    }
    io.stdout.write(`Saved the key to ${path}.\n`)
    const envHome = io.env.HOME
    if (io.platform === 'win32' && typeof envHome === 'string' && envHome !== '' && resolve(envHome) !== resolve(io.home)) {
      io.stdout.write(`HOME is set to ${envHome}, but RSCT keeps keys under ${io.home}, the profile folder.\n`)
    }
    key = typed
  }
  return walkIds(io, key, root)
}

export function processNotionKeyIO(): NotionKeyIO {
  return {
    stdin: process.stdin,
    stdout: process.stdout,
    stderr: process.stderr,
    env: process.env,
    platform: process.platform,
    cwd: process.cwd(),
    home: notionHome(),
    universeRoot: universeRootFor,
  }
}

import {
  SUBAGENT_DEFAULT_CONTEXT,
  auditorApprovalHash,
  auditorHome,
  isAuditorConfigApproved,
  isSubagentContextApproved,
  keyFingerprint,
  readAuditorConfig,
  readAuditorKey,
  readAuditorRemoval,
  readSubagentContext,
  recordAuditorApproval,
  recordSubagentApproval,
  type AuditorConfig,
  type BaseUrl,
} from './auditor-store.js'
import { promptYesNo, type DialogOptions, type DialogResult } from './os-dialog.js'

export type ApprovedConfig =
  | { ok: true; config: AuditorConfig; target: BaseUrl; hash: string; key: string | null; asked: boolean }
  | { ok: false; failure: 'unconfigured' | 'invalid_config' | 'key_unreadable' | 'declined' | 'no_channel' | 'approval_store'; detail: string }

export interface ApprovalOptions {
  home?: string
  promptFn?: (options: DialogOptions) => Promise<DialogResult>
  now?: Date
}

export function approvalDialog(config: AuditorConfig, target: BaseUrl, key: string | null): DialogOptions {
  const lines = [
    'Approve the auditor configuration on this machine?',
    '',
    `Provider: ${config.provider}`,
    `Address: ${config.base_url} (${target.local ? 'this machine or a host marked as local' : 'another machine on the network'})`,
    `Model: ${config.model}`,
    `Key: ${keyLine(key)}`,
    `Output mode: ${config.output ?? 'json_schema (native)'}`,
    `Temperature: ${config.temperature === null ? 'not sent (provider default)' : String(config.temperature)}`,
    `Context window: ${config.context_tokens} tokens`,
    `Time limit: ${config.timeout_s} s per call`,
    `Daily limit: ${config.daily_limit} calls`,
    `Hosts marked as local: ${config.local_hosts.length === 0 ? 'none' : config.local_hosts.join(', ')}`,
    '',
    'After a Yes, RSCT sends to this address the audit package (project rules, plan and change) of every project that turns the auditor on, and, when `rsct-mcp auditor eval` runs, the public cases of the evaluation set and, after some failures, the fixed request of `rsct-mcp auditor test`, with no project data. This Yes covers this exact configuration and key, even if the files are changed by hand and changed back, until at the latest `rsct-mcp auditor set` saves a configuration, or `off` runs, after this window closes.',
    'Approve only if you set this up yourself with `rsct-mcp auditor set`. If you did not, answer No: nothing is sent; an audit goes on without this auditor and RSCT records that it was not used, and an evaluation stops.',
  ]
  return { title: 'RSCT: approve the auditor', message: lines.join('\n') }
}

export function keyLine(key: string | null): string {
  const print = keyFingerprint(key)
  return print === null ? 'none' : `saved (fingerprint ${print.slice(0, 12)})`
}

export type AuditorMachineState = 'approved' | 'not_approved' | 'unconfigured' | 'invalid_config' | 'key_unreadable'

export function auditorMachineState(home: string = auditorHome()): { state: AuditorMachineState; removed_at: string | null } {
  const removal = readAuditorRemoval(home)
  const removed_at = removal === null ? null : removal.at
  const read = readAuditorConfig(home)
  if (read.kind === 'absent') return { state: 'unconfigured', removed_at }
  if (read.kind === 'invalid') return { state: 'invalid_config', removed_at }
  const keyRead = readAuditorKey(home)
  if (keyRead.kind === 'invalid' || keyRead.kind === 'unreadable') return { state: 'key_unreadable', removed_at }
  const hash = auditorApprovalHash(read.config, keyRead.kind === 'key' ? keyRead.key : null)
  return { state: isAuditorConfigApproved(hash, home) ? 'approved' : 'not_approved', removed_at }
}

export async function approvedAuditorConfig(opts: ApprovalOptions = {}): Promise<ApprovedConfig> {
  const home = opts.home ?? auditorHome()
  const read = readAuditorConfig(home)
  if (read.kind === 'absent') return { ok: false, failure: 'unconfigured', detail: 'no auditor is configured on this machine' }
  if (read.kind === 'invalid') return { ok: false, failure: 'invalid_config', detail: `the auditor configuration is invalid (${read.reason})` }
  const keyRead = readAuditorKey(home)
  if (keyRead.kind === 'invalid' || keyRead.kind === 'unreadable') return { ok: false, failure: 'key_unreadable', detail: 'the saved auditor key could not be read' }
  const key = keyRead.kind === 'key' ? keyRead.key : null
  const again = readAuditorConfig(home)
  if (again.kind !== 'config' || auditorApprovalHash(again.config, key) !== auditorApprovalHash(read.config, key)) {
    return { ok: false, failure: 'invalid_config', detail: 'the auditor configuration changed while it was being read' }
  }
  const hash = auditorApprovalHash(read.config, key)
  const approved = { ok: true as const, config: read.config, target: read.target, hash, key }
  if (isAuditorConfigApproved(hash, home)) return { ...approved, asked: false }
  const dialog = await (opts.promptFn ?? promptYesNo)(approvalDialog(read.config, read.target, key))
  if (dialog.response === 'no') return { ok: false, failure: 'declined', detail: 'the developer declined the auditor configuration' }
  if (dialog.response !== 'yes') return { ok: false, failure: 'no_channel', detail: `the approval window could not be shown (${dialog.error ?? 'no answer'})` }
  const saved = recordAuditorApproval(hash, home, opts.now)
  if (!saved.ok) return { ok: false, failure: 'approval_store', detail: `the approval could not be saved (${saved.reason})` }
  return { ...approved, asked: true }
}

export interface SubagentContext {
  tokens: number
  approved: boolean
  source: 'approved' | 'default'
  detail: string
}

export interface SubagentContextOptions extends ApprovalOptions {
  canPrompt: boolean
}

export function subagentDialog(tokens: number): DialogOptions {
  const lines = [
    'Approve the context window of the auditor subagent on this machine?',
    '',
    `Context window: ${tokens} tokens`,
    '',
    'RSCT hands the audit package to the Claude Code subagent only when the package fits this window.',
    'Too small: the subagent level is skipped for big changes, and the audit falls to the next level.',
    'Too large: the package may not fit the real model, which then sees only part of the change or fails.',
    '',
    'Approve only if you ran the command yourself.',
    `The command is \`rsct-mcp auditor subagent --context ${tokens}\`. If you did not run it, answer No: RSCT uses ${SUBAGENT_DEFAULT_CONTEXT} tokens and asks again next time.`,
  ]
  return { title: 'RSCT: approve the subagent context window', message: lines.join('\n') }
}

function defaultContext(detail: string): SubagentContext {
  return { tokens: SUBAGENT_DEFAULT_CONTEXT, approved: false, source: 'default', detail: `${detail}; ${SUBAGENT_DEFAULT_CONTEXT} tokens are used` }
}

export async function subagentContextTokens(opts: SubagentContextOptions): Promise<SubagentContext> {
  const home = opts.home ?? auditorHome()
  const read = readSubagentContext(home)
  if (read.kind === 'absent') return defaultContext('no subagent context window is set on this machine')
  if (read.kind === 'bad') return defaultContext(`the subagent context window at ${read.path} is not used (${read.reason})`)
  const approved: SubagentContext = { tokens: read.tokens, approved: true, source: 'approved', detail: `the subagent context window of ${read.tokens} tokens is approved on this machine` }
  if (isSubagentContextApproved(read.canonical, home)) return approved
  if (!opts.canPrompt) return defaultContext(`the subagent context window of ${read.tokens} tokens is not approved yet, and no window may be opened here`)
  const dialog = await (opts.promptFn ?? promptYesNo)(subagentDialog(read.tokens))
  if (dialog.response === 'no') return defaultContext('the developer declined the subagent context window, and the window asks again next time')
  if (dialog.response !== 'yes') return defaultContext(`the approval window could not be shown (${dialog.error ?? 'no answer'})`)
  const saved = recordSubagentApproval(read.canonical, home, opts.now)
  if (!saved.ok) return defaultContext(`the approval could not be saved (${saved.reason})`)
  return approved
}

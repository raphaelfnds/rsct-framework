import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { approvalDialog, approvedAuditorConfig, subagentContextTokens } from '../../src/lib/auditor-approval.js'
import {
  auditorApprovalHash,
  auditorDir,
  isAuditorConfigApproved,
  isSubagentContextApproved,
  keyFingerprint,
  parseBaseUrl,
  readSubagentContext,
  recordSubagentApproval,
  writeAuditorConfig,
  writeSubagentContext,
  type AuditorConfig,
} from '../../src/lib/auditor-store.js'
import type { DialogOptions, DialogResult } from '../../src/lib/os-dialog.js'
import { ANTHROPIC_CONFIG, API_KEY, LOCAL_CONFIG, OPENAI_CONFIG, cleanHomes, tempHome } from './auditor-fixture.js'

const swap = vi.hoisted(() => ({ on: false }))

vi.mock('../../src/lib/auditor-store.js', async (original) => {
  const real = await original<typeof import('../../src/lib/auditor-store.js')>()
  const fixture = await import('./auditor-fixture.js')
  return {
    ...real,
    readAuditorKey: (home?: string) => {
      const read = real.readAuditorKey(home)
      if (swap.on) {
        swap.on = false
        real.writeAuditorConfig(fixture.LOCAL_CONFIG, null, home)
      }
      return read
    },
  }
})

afterEach(() => {
  swap.on = false
  cleanHomes()
})

function answering(response: DialogResult['response']): { promptFn: (o: DialogOptions) => Promise<DialogResult>; shown: DialogOptions[] } {
  const shown: DialogOptions[] = []
  return {
    shown,
    promptFn: async (o) => {
      shown.push(o)
      return response === 'yes' || response === 'no' ? { response, channel: 'linux-zenity' } : { response, channel: 'none', error: 'no display' }
    },
  }
}

describe('approvalDialog', () => {
  it('shows every field that changes the call, never the key', () => {
    const config: AuditorConfig = { ...OPENAI_CONFIG, local_hosts: ['172.20.0.1'] }
    const t = parseBaseUrl(config.base_url, config.local_hosts)
    if (!t.ok) throw new Error(t.reason)
    const text = approvalDialog(config, t.value, API_KEY).message
    for (const line of [
      'Provider: openai-compatible',
      'Address: https://api.example.test/v1 (another machine on the network)',
      'Model: model-a',
      `Key: saved (fingerprint ${keyFingerprint(API_KEY)!.slice(0, 12)})`,
      'Output mode: json_schema_strict',
      'Temperature: 0',
      'Context window: 128000 tokens',
      'Time limit: 120 s per call',
      'Daily limit: 50 calls',
      'Hosts marked as local: 172.20.0.1',
    ]) {
      expect(text, `mutation: ${line} left out of the window`).toContain(line)
    }
    expect(text).not.toContain(API_KEY)
    const a = parseBaseUrl(ANTHROPIC_CONFIG.base_url, [])
    if (!a.ok) throw new Error(a.reason)
    expect(approvalDialog(ANTHROPIC_CONFIG, a.value, null).message).toContain('Temperature: not sent (provider default)')
    expect(approvalDialog(ANTHROPIC_CONFIG, a.value, null).message).toContain('Key: none')
  })

  it('says that one Yes covers the audits and the evaluation, and what a No does in each', () => {
    const t = parseBaseUrl(OPENAI_CONFIG.base_url, [])
    if (!t.ok) throw new Error(t.reason)
    const text = approvalDialog(OPENAI_CONFIG, t.value, API_KEY).message
    expect(text, 'mutation: the window no longer says the audits send the project').toContain('the audit package (project rules, plan and change) of every project that turns the auditor on')
    expect(text, 'mutation: the window hides that the evaluation uses the same Yes').toContain('when `rsct-mcp auditor eval` runs, the public cases of the evaluation set')
    expect(text, 'mutation: the window hides the fixed request the evaluation also sends').toContain('the fixed request of `rsct-mcp auditor test`, with no project data')
    expect(text, 'mutation: the window says any set ends the Yes, even one that saves nothing').toContain('`rsct-mcp auditor set` saves a configuration, or `off` runs, after this window closes.')
    expect(text, 'mutation: the window says a set or off while it is open ends the Yes given in it').toContain('after this window closes')
    expect(text, 'mutation: the window says only a set or off ends the Yes, which the list of approvals does not keep').toContain('until at the latest')
    expect(text, 'mutation: the window says a change by hand ends the Yes, which the approvals kept do not do').not.toContain('until the configuration or the key changes')
    expect(text, 'mutation: the window hides that a configuration changed back by hand is used with no window').toContain('even if the files are changed by hand and changed back')
    expect(text, 'mutation: the window promises the Yes lasts until set or off, which the list of approvals does not keep').not.toContain('stays until')
    expect(text, 'mutation: the window says a No never stops anything').toContain('answer No: nothing is sent; an audit goes on without this auditor and RSCT records that it was not used, and an evaluation stops.')
    expect(text).not.toContain('the work is not blocked')
  })
})

describe('approvedAuditorConfig', () => {
  it('asks once per configuration, saves the Yes, and asks again when any field changes', async () => {
    const h = tempHome()
    writeAuditorConfig(OPENAI_CONFIG, API_KEY, h)
    const yes = answering('yes')
    expect(await approvedAuditorConfig({ home: h, promptFn: yes.promptFn })).toMatchObject({ ok: true, key: API_KEY, asked: true, hash: auditorApprovalHash(OPENAI_CONFIG, API_KEY) })
    expect(yes.shown).toHaveLength(1)
    expect(await approvedAuditorConfig({ home: h, promptFn: yes.promptFn })).toMatchObject({ ok: true, asked: false })
    expect(yes.shown, 'mutation: the window on every use').toHaveLength(1)
    writeAuditorConfig(OPENAI_CONFIG, `${API_KEY}2`, h)
    expect(await approvedAuditorConfig({ home: h, promptFn: yes.promptFn })).toMatchObject({ ok: true, asked: true })
    expect(yes.shown, 'mutation: a new key under the same configuration not asked about').toHaveLength(2)
    writeAuditorConfig({ ...OPENAI_CONFIG, temperature: null }, API_KEY, h)
    const no = answering('no')
    expect(await approvedAuditorConfig({ home: h, promptFn: no.promptFn }), 'mutation: a changed temperature reuses the old approval').toMatchObject({ ok: false, failure: 'declined' })
    expect(no.shown).toHaveLength(1)
  })

  it('a loopback server is asked about too', async () => {
    const h = tempHome()
    writeAuditorConfig(LOCAL_CONFIG, null, h)
    const yes = answering('yes')
    expect(await approvedAuditorConfig({ home: h, promptFn: yes.promptFn })).toMatchObject({ ok: true, key: null, asked: true })
    expect(yes.shown, 'mutation: loopback approved without asking').toHaveLength(1)
  })

  it('No, no window and a failed window approve nothing', async () => {
    for (const response of ['no', 'no-channel', 'failed'] as const) {
      const h = tempHome()
      writeAuditorConfig(OPENAI_CONFIG, API_KEY, h)
      const r = await approvedAuditorConfig({ home: h, promptFn: answering(response).promptFn })
      expect(r).toMatchObject({ ok: false, failure: response === 'no' ? 'declined' : 'no_channel' })
      expect(isAuditorConfigApproved(auditorApprovalHash(OPENAI_CONFIG, API_KEY), h), `mutation: ${response} saved as approval`).toBe(false)
    }
  })

  it('a configuration that changes while it is read opens no window', async () => {
    const h = tempHome()
    writeAuditorConfig(OPENAI_CONFIG, API_KEY, h)
    const never = answering('yes')
    swap.on = true
    expect(await approvedAuditorConfig({ home: h, promptFn: never.promptFn }), 'mutation: an old configuration shown with a new key').toMatchObject({ ok: false, failure: 'invalid_config' })
    expect(never.shown).toHaveLength(0)
  })

  it('nothing configured, a broken configuration or an unreadable key never opens a window', async () => {
    const never = answering('yes')
    expect(await approvedAuditorConfig({ home: tempHome(), promptFn: never.promptFn })).toMatchObject({ ok: false, failure: 'unconfigured' })
    const broken = tempHome()
    mkdirSync(auditorDir(broken), { recursive: true })
    writeFileSync(join(auditorDir(broken), 'config.json'), '{}')
    expect(await approvedAuditorConfig({ home: broken, promptFn: never.promptFn })).toMatchObject({ ok: false, failure: 'invalid_config' })
    const badKey = tempHome()
    writeAuditorConfig(OPENAI_CONFIG, API_KEY, badKey)
    writeFileSync(join(auditorDir(badKey), 'key'), 'x y')
    expect(await approvedAuditorConfig({ home: badKey, promptFn: never.promptFn })).toMatchObject({ ok: false, failure: 'key_unreadable' })
    expect(never.shown).toHaveLength(0)
  })
})

describe('subagentContextTokens', () => {
  const NOW = new Date('2026-12-25T10:00:00Z')
  const approvalFile = (h: string) => join(auditorDir(h), 'subagent-approved.json')
  const canonicalOf = (h: string): string => {
    const read = readSubagentContext(h)
    if (read.kind !== 'present') throw new Error('not set')
    return read.canonical
  }

  it('a value never set gives 200000 and opens no window, even where one may open', async () => {
    const h = tempHome()
    const never = answering('yes')
    expect(await subagentContextTokens({ home: h, now: NOW, promptFn: never.promptFn, canPrompt: true })).toEqual({ tokens: 200_000, approved: false, source: 'default', detail: 'no subagent context window is set on this machine; 200000 tokens are used' })
    expect(never.shown, 'mutation: a window for a value never set').toHaveLength(0)
    expect(existsSync(join(h, '.rsct')), 'mutation: the key folder created by a read').toBe(false)
  })

  it('a bad file gives 200000 with its reason, opens no window and is left as it is', async () => {
    const h = tempHome()
    mkdirSync(auditorDir(h), { recursive: true })
    const text = '{"format":1,"context_tokens":3000000}'
    writeFileSync(join(auditorDir(h), 'subagent.json'), text)
    const never = answering('yes')
    const r = await subagentContextTokens({ home: h, now: NOW, promptFn: never.promptFn, canPrompt: true })
    expect(r, 'mutation: a value out of range used').toMatchObject({ tokens: 200_000, approved: false, source: 'default' })
    expect(r.detail, 'mutation: the reason left out').toContain('is not used (field context_tokens')
    expect(never.shown, 'mutation: a window for a bad file').toHaveLength(0)
    expect(readdirSync(auditorDir(h)), 'mutation: a bad file moved or an approval created').toEqual(['subagent.json'])
    expect(readFileSync(join(auditorDir(h), 'subagent.json'), 'utf8')).toBe(text)
  })

  it('an approved value is used with no window', async () => {
    const h = tempHome()
    writeSubagentContext(150_000, h)
    recordSubagentApproval(canonicalOf(h), h)
    const never = answering('no')
    expect(await subagentContextTokens({ home: h, promptFn: never.promptFn, canPrompt: true }), 'mutation: an approved value ignored').toMatchObject({ tokens: 150_000, approved: true, source: 'approved' })
    expect(never.shown, 'mutation: the window on every use').toHaveLength(0)
  })

  it('a value not approved gives 200000 and never opens a window when the caller cannot prompt', async () => {
    const h = tempHome()
    writeSubagentContext(150_000, h)
    const yes = answering('yes')
    expect(await subagentContextTokens({ home: h, promptFn: yes.promptFn, canPrompt: false }), 'mutation: a value not approved used').toMatchObject({ tokens: 200_000, approved: false, source: 'default' })
    expect(yes.shown, 'mutation: a window opened by a caller that cannot prompt').toHaveLength(0)
    expect(existsSync(approvalFile(h))).toBe(false)
  })

  it('Yes in the forced window saves the approval, and the value is used from then on without a window', async () => {
    const h = tempHome()
    writeSubagentContext(150_000, h)
    const yes = answering('yes')
    expect(await subagentContextTokens({ home: h, now: NOW, promptFn: yes.promptFn, canPrompt: true })).toEqual({ tokens: 150_000, approved: true, source: 'approved', detail: 'the subagent context window of 150000 tokens is approved on this machine' })
    expect(yes.shown).toHaveLength(1)
    expect(yes.shown[0]!.title).toBe('RSCT: approve the subagent context window')
    for (const line of ['Context window: 150000 tokens', 'the subagent level is skipped for big changes', 'the package may not fit the real model', 'Approve only if you ran the command yourself.']) {
      expect(yes.shown[0]!.message, `mutation: ${line} left out of the window`).toContain(line)
    }
    expect(isSubagentContextApproved(canonicalOf(h), h), 'mutation: the Yes not saved').toBe(true)
    expect(JSON.parse(readFileSync(approvalFile(h), 'utf8')).at, 'mutation: the time of the approval not the one given').toBe('2026-12-25T10:00:00.000Z')
    expect(await subagentContextTokens({ home: h, promptFn: yes.promptFn, canPrompt: false })).toMatchObject({ tokens: 150_000, approved: true })
    expect(yes.shown).toHaveLength(1)
  })

  it('No, no window and a failed window give 200000 for this call, save nothing, and the window comes back', async () => {
    for (const response of ['no', 'no-channel', 'failed'] as const) {
      const h = tempHome()
      writeSubagentContext(150_000, h)
      const r = await subagentContextTokens({ home: h, promptFn: answering(response).promptFn, canPrompt: true })
      expect(r, `mutation: ${response} taken as Yes`).toMatchObject({ tokens: 200_000, approved: false, source: 'default' })
      expect(r.detail).toContain(response === 'no' ? 'the developer declined' : 'the approval window could not be shown (no display)')
      expect(existsSync(approvalFile(h)), `mutation: ${response} saved as approval`).toBe(false)
      const again = answering('yes')
      expect(await subagentContextTokens({ home: h, promptFn: again.promptFn, canPrompt: true })).toMatchObject({ tokens: 150_000, approved: true })
      expect(again.shown, `mutation: ${response} remembered, so the window does not come back`).toHaveLength(1)
    }
  })

  it('a value changed while the window was open is not approved', async () => {
    const h = tempHome()
    writeSubagentContext(150_000, h)
    const promptFn = async (): Promise<DialogResult> => {
      writeSubagentContext(1_500_000, h)
      return { response: 'yes', channel: 'linux-zenity' }
    }
    expect(await subagentContextTokens({ home: h, promptFn, canPrompt: true }), 'mutation: a Yes for one value approves another').toMatchObject({ tokens: 200_000, approved: false, source: 'default', detail: expect.stringContaining('the approval could not be saved') })
    expect(existsSync(approvalFile(h))).toBe(false)
  })
})

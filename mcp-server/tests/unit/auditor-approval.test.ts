import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { approvalDialog, approvedAuditorConfig } from '../../src/lib/auditor-approval.js'
import { auditorApprovalHash, auditorDir, isAuditorConfigApproved, keyFingerprint, parseBaseUrl, writeAuditorConfig, type AuditorConfig } from '../../src/lib/auditor-store.js'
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

import { describe, expect, it } from 'vitest'

import { overlayEnv } from './env.js'

describe('overlayEnv', () => {
  it('drops every spelling of an overridden key, so the child never gets two PATHs', () => {
    const env = overlayEnv({ Path: 'C:\\inherited', HOME: '/h', other: 'o' }, { PATH: '/stub' })
    expect(env, 'mutation: the key comparison became case-sensitive').toEqual({ HOME: '/h', other: 'o', PATH: '/stub' })
  })

  it('removes an inherited key that an override clears', () => {
    const env = overlayEnv({ rsct_skip_mcp: '1', KEEP: 'k' }, { RSCT_SKIP_MCP: undefined })
    expect(Object.keys(env).sort(), 'mutation: inherited keys were no longer filtered').toEqual(['KEEP', 'RSCT_SKIP_MCP'])
    expect(env.RSCT_SKIP_MCP).toBeUndefined()
  })

  it('keeps the base untouched', () => {
    const base = { PATH: '/a' }
    overlayEnv(base, { PATH: '/b' })
    expect(base, 'mutation: the overrides were written into the base object').toEqual({ PATH: '/a' })
  })
})

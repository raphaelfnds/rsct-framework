import { homedir } from 'node:os'
import { join } from 'node:path'
import type { MachineSecret } from './auditor-records.js'
import { readRegular } from './notion-store.js'

const SECRET_BYTES_LIMIT = 4096

export function parseMachineSecret(value: unknown): MachineSecret | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
  const v = value as Record<string, unknown>
  if (v.format !== 1 || typeof v.id !== 'string' || !/^[0-9a-f]{16}$/.test(v.id)) return null
  if (typeof v.secret !== 'string' || !/^[0-9a-f]{64}$/.test(v.secret)) return null
  return { id: v.id, secret: Buffer.from(v.secret, 'hex') }
}

export function readMachineSecret(home: string = homedir()): { ok: true; secret: MachineSecret } | { ok: false; reason: string } {
  const read = readRegular(join(home, '.rsct', 'keys', 'auditor', 'secret'), SECRET_BYTES_LIMIT)
  if (read.kind === 'absent') return { ok: false, reason: 'there is no machine secret yet' }
  if (read.kind === 'too_large') return { ok: false, reason: 'the machine secret file is too large' }
  if (read.kind === 'unreadable') return { ok: false, reason: `the machine secret could not be read (${read.reason})` }
  let parsed: unknown
  try {
    parsed = JSON.parse(read.text)
  } catch {
    return { ok: false, reason: 'the machine secret file is not valid' }
  }
  const found = parseMachineSecret(parsed)
  return found === null ? { ok: false, reason: 'the machine secret file is not valid' } : { ok: true, secret: found }
}

let current: { name: string; version: string } | null = null

export function setClientInfo(info: { name?: unknown; version?: unknown } | undefined): void {
  current = info !== undefined && typeof info.name === 'string' && typeof info.version === 'string' ? { name: info.name, version: info.version } : null
}

export function getClientInfo(): { name: string; version: string } | null {
  return current
}

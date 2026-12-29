export type Env = Record<string, string | undefined>

export function overlayEnv(base: Env, overrides: Env): Env {
  const replaced = new Set(Object.keys(overrides).map((key) => key.toLowerCase()))
  const kept = Object.entries(base).filter(([key]) => !replaced.has(key.toLowerCase()))
  return { ...Object.fromEntries(kept), ...overrides }
}

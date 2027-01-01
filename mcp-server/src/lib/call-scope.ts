import { AsyncLocalStorage } from 'node:async_hooks'

const scope = new AsyncLocalStorage<object>()

export function inCallScope<T>(run: () => T): T {
  return scope.run({}, run)
}

export interface CallMemo<V> {
  get(key: string): V | undefined
  set(key: string, value: V): void
}

export function callMemo<V>(): CallMemo<V> {
  const byCall = new WeakMap<object, Map<string, V>>()
  return {
    get(key) {
      const call = scope.getStore()
      return call === undefined ? undefined : byCall.get(call)?.get(key)
    },
    set(key, value) {
      const call = scope.getStore()
      if (call === undefined) return
      const kept = byCall.get(call) ?? new Map<string, V>()
      kept.set(key, value)
      byCall.set(call, kept)
    },
  }
}

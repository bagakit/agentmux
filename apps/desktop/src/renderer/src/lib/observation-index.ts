import type { HostConfig } from '../../../shared/contracts'

/** Share one lookup per immutable observation across rows and surfaces. */
export function byId<T extends { id: string }>() {
  const indexes = new WeakMap<readonly T[], Map<string, T>>()
  return (items: readonly T[]): ReadonlyMap<string, T> => {
    let index = indexes.get(items)
    if (!index) {
      index = new Map(items.map(item => [item.id, item]))
      indexes.set(items, index)
    }
    return index
  }
}

export const hostIndex = byId<HostConfig>()

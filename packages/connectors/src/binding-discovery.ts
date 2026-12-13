import type { RoomBinding, RoomBindingListInput, RoomBindingResultMap } from '@agentmux/core/connections'

type Page = RoomBindingResultMap['connection.binding.ls']
export type BindingDiscovery = (input: RoomBindingListInput) => Page

/** Only for discovery. An incomplete enumeration never proves absence or authorizes an effect. */
export function discoverBindings(ids: () => string[], read: (id: string) => RoomBinding | null): Page {
  const page: Page = { bindings: [] }
  for (const id of ids()) {
    try {
      const binding = read(id)
      if (binding?.bindingId === id) page.bindings.push(binding)
      else page.bindingsUnconfirmed = true
    } catch { page.bindingsUnconfirmed = true }
  }
  return page
}

export function combineBindings(...sources: BindingDiscovery[]): BindingDiscovery {
  return input => {
    const bindings = new Map<string, RoomBinding | null>()
    let partial = false
    for (const source of sources) {
      try {
        const page = source(input)
        if (page.bindingsUnconfirmed) partial = true
        for (const item of page.bindings) {
          if (bindings.has(item.bindingId)) { partial = true; bindings.set(item.bindingId, null) }
          else bindings.set(item.bindingId, item)
        }
      } catch { partial = true }
    }
    return { bindings: [...bindings.values()].filter((b): b is RoomBinding => !!b), ...(partial ? { bindingsUnconfirmed: true } : {}) }
  }
}

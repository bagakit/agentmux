/**
 * An initial Attachment can hold a complete replay in both Main and Renderer.
 * Keep two background reads per Host so one slow Run cannot serialize its peers.
 * Visible and explicitly requested reads never borrow this capacity.
 */
const background = new Map<string, { active: number; waiting: Set<() => void> }>()
const parallelReads = 2

export function backgroundTerminalOpening(hostId: string) {
  const host = background.get(hostId) ?? { active: 0, waiting: new Set<() => void>() }
  background.set(hostId, host)
  let active = false
  let wake!: () => void
  const ready = new Promise<void>(resolve => { wake = resolve })

  function admit() {
    host.waiting.delete(admit)
    host.active++
    active = true
    wake()
  }
  if (host.active < parallelReads) admit()
  else host.waiting.add(admit)

  function promote() {
    if (host.waiting.delete(admit)) wake()
  }
  function release() {
    promote()
    if (!active) return
    active = false
    host.active--
    host.waiting.values().next().value?.()
    if (!host.active) background.delete(hostId)
  }
  return { ready, promote, release }
}

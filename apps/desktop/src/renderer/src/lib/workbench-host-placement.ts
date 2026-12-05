type Placement = {
  slot: Element | null
  listeners?: Set<() => void>
}

// A portal can have a different physical parent than its React owner. Its
// retained host exists before the children's layout effects, even in parking.
const placements = new WeakMap<Element, Placement>()

export function createWorkbenchHostPlacement(host: Element) {
  const placement: Placement = { slot: null }
  placements.set(host, placement)
  return (slot: Element | null) => {
    if (placement.slot === slot) return
    placement.slot = slot
    // Rebinding an observer may change its chain while delivering this move.
    if (placement.listeners?.size) for (const notify of [...placement.listeners]) notify()
  }
}

/** Follow just the retained hosts containing this element, including outer
 * Tab and window moves that leave the nearest Region's own slot unchanged. */
export function observeWorkbenchHostPlacement(element: Element, changed: (placed: boolean) => void) {
  const chain: Placement[] = []
  const release = () => {
    for (const placement of chain) placement.listeners?.delete(rebind)
    chain.length = 0
  }
  function rebind() {
    release()
    let placed = true
    for (let host = element.parentElement; host; host = host.parentElement) {
      const placement = placements.get(host)
      if (!placement) continue
      chain.push(placement)
      placement.listeners ??= new Set()
      placement.listeners.add(rebind)
      if (!placement.slot || placement.slot !== host.parentElement) placed = false
    }
    changed(placed)
  }
  rebind()
  return release
}

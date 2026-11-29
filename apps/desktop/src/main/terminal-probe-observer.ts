import type { Terminal } from '@xterm/xterm'

type Hook = { memoizedState?: { current?: Terminal }; next?: Hook }
type Fiber = { memoizedState?: Hook; child?: Fiber; sibling?: Fiber }

// Both private probes serialize this standalone function for the original Renderer.
// React internals are diagnostic only. Unavailable readers never grant input authority.
export function findVisibleTerminal(regionId: string): Terminal | null {
  const region = document.querySelector('[data-workbench-region-id="' + regionId + '"]')
  const element = region?.querySelector('.xterm')
  if (!region || !element?.getClientRects().length || element.closest('[hidden],[inert],.terminal-view__xterm--hydrating')) return null
  const key = Object.keys(region).find(name => name.startsWith('__reactFiber$'))
  if (!key) return null
  const stack: Fiber[] = [Reflect.get(region, key)]
  while (stack.length) {
    const fiber = stack.pop()
    if (!fiber) continue
    for (let hook = fiber.memoizedState; hook && typeof hook === 'object'; hook = hook.next) {
      const terminal = hook.memoizedState?.current
      if (terminal && terminal.element === element && terminal.buffer?.active) return terminal
    }
    for (let child = fiber.child; child; child = child.sibling) stack.push(child)
  }
  return null
}

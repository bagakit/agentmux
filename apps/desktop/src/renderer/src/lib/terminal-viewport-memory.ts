import type { Terminal } from '@xterm/xterm'

export type TerminalViewportMemory =
  | { kind: 'latest' }
  | { kind: 'line'; line: number }

export type TerminalViewportRestoreTarget =
  | { kind: 'latest' }
  | { kind: 'line'; line: number }

/** Programmatic scrolling and replay do not supersede the user's reading position. */
export function observeTerminalReadingIntent(host: HTMLElement, changed: (event: Event) => void): () => void {
  const events = ['wheel', 'pointerdown', 'keydown', 'touchstart'] as const
  const options = { capture: true, passive: true }
  for (const event of events) host.addEventListener(event, changed, options)
  return () => { for (const event of events) host.removeEventListener(event, changed, options) }
}

/** Interaction cancels late positioning. Replacing a saved line needs a
 * viewport move on the same grid, or an explicit return to following output. */
export function observeTerminalReadingChoice(host: HTMLElement, terminal: Terminal,
  changed: (choice: 'interacted' | 'moved') => void): () => void {
  let finish: (() => void) | undefined
  const release = observeTerminalReadingIntent(host, event => {
    finish?.()
    changed('interacted')
    const buffer = terminal.buffer.active
    if (buffer.type !== 'normal') return
    const window = host.ownerDocument.defaultView!
    if (event instanceof window.KeyboardEvent && ['Shift', 'Control', 'Alt', 'Meta'].includes(event.key)) return
    const { baseY } = buffer
    let line = buffer.viewportY
    const { cols, rows } = terminal
    const wheel = event instanceof window.WheelEvent
    if (wheel) {
      if (Math.abs(event.deltaY) <= Math.abs(event.deltaX) || event.ctrlKey || event.shiftKey ||
          event.metaKey || event.altKey || terminal.modes.mouseTrackingMode !== 'none') return
      if (line === baseY && event.deltaY > 0) return changed('moved')
    }
    const endEvents = wheel ? [] : event.type === 'pointerdown' ? ['pointerup', 'pointercancel', 'lostpointercapture']
      : event.type === 'touchstart' ? ['touchend', 'touchcancel'] : ['keyup']
    const end = () => {
      if (finish !== end) return
      finish = undefined
      scroll.dispose()
      for (const name of endEvents) window.removeEventListener(name, end, true)
      window.removeEventListener('blur', end)
    }
    let dispatching = true
    const scroll = terminal.onScroll(() => {
      if (wheel && !dispatching && event.eventPhase === Event.NONE) return end()
      if (buffer !== terminal.buffer.active || buffer.baseY !== baseY || cols !== terminal.cols || rows !== terminal.rows) return end()
      if (buffer.viewportY === line) return
      line = buffer.viewportY
      changed('moved')
    })
    finish = end
    if (wheel) {
      // Native dispatch can run a microtask between capture and xterm's handler.
      queueMicrotask(() => {
        dispatching = false
        if (event.eventPhase === Event.NONE) end()
      })
    } else {
      window.addEventListener('blur', end)
      for (const name of endEvents) window.addEventListener(name, end, true)
    }
  })
  return () => { finish?.(); release() }
}

function safeLine(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0
}

/** Records the user's terminal reading intent without retaining an xterm instance or buffer. */
export function rememberTerminalViewport(
  viewportY: number,
  baseY: number
): TerminalViewportMemory {
  const viewport = safeLine(viewportY)
  const base = safeLine(baseY)
  return viewport >= base ? { kind: 'latest' } : { kind: 'line', line: viewport }
}

/** Resolves a remembered line against the current buffer after output or reflow changed its size. */
export function restoreTerminalViewport(
  memory: TerminalViewportMemory,
  baseY: number
): TerminalViewportRestoreTarget {
  if (memory.kind === 'latest') return memory
  return { kind: 'line', line: Math.min(safeLine(memory.line), safeLine(baseY)) }
}

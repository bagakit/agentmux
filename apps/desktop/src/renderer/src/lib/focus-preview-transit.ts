import type { PointerRestGate } from './pointer-rest-gate'

// Removing a timeline preview can uncover a different card under the stationary
// pointer. Let that card start its own hover only on the next pointer action.
export function holdRevealedCard(surface: HTMLElement, gate: PointerRestGate, source: string) {
  if (!surface.matches(':hover')) return
  const doc = surface.ownerDocument
  const resume = () => {
    doc.removeEventListener('pointermove', resume, true)
    doc.removeEventListener('pointerdown', resume, true)
    doc.removeEventListener('visibilitychange', resume)
    doc.defaultView?.removeEventListener('blur', resume)
    gate.end(source)
  }
  gate.begin(source)
  doc.addEventListener('pointermove', resume, true)
  doc.addEventListener('pointerdown', resume, true)
  doc.addEventListener('visibilitychange', resume)
  doc.defaultView?.addEventListener('blur', resume)
}

type MarkerExit = { currentTarget: HTMLElement; clientX: number; clientY: number }

const closeDelay = 160

// The preview is above the entire timeline. Keep the path from the exit
// point to its lower edge open while moving up, even across other markers.
// Sample layout once per crossing. No overlay, hit interception or per-move timers.
function watchTransit({ currentTarget, clientX: x, clientY: y }: MarkerExit) {
  const doc = currentTarget.ownerDocument
  const controlled = currentTarget.getAttribute('aria-controls')
  const popup = controlled ? doc.getElementById(controlled)?.closest('.recent-focus__event-preview')
    : doc.getElementById(currentTarget.getAttribute('aria-describedby') ?? '')
  if (!popup || (!controlled && popup.getAttribute('role') !== 'tooltip')) return
  const { bottom, left, right, height } = popup.getBoundingClientRect()
  if (!height || bottom >= y) return
  let highest = y, until = 0
  const options = { capture: true }
  const stop = () => {
    doc.removeEventListener('pointermove', move, options)
    until = 0
  }
  const move = (event: PointerEvent) => {
    const progress = (y - event.clientY) / (y - bottom)
    if (event.clientY > highest + 5 || event.clientX < x + (left - x) * progress - 8 ||
        event.clientX > x + (right - x) * progress + 8) return stop()
    if (event.clientY < highest) {
      highest = event.clientY
      until = Date.now() + closeDelay
    }
  }
  doc.addEventListener('pointermove', move, options)
  return { stop, remaining: () => until - Date.now() }
}

/** A crossed marker can replace the preview only if the pointer rests there. */
export function createFocusPreviewTransit() {
  let timer: ReturnType<typeof setTimeout> | undefined
  let pending: { id: string; track?: string | undefined } | undefined
  let transit: ReturnType<typeof watchTransit>
  const cancel = () => {
    clearTimeout(timer)
    pending = undefined
    transit?.stop()
    transit = undefined
  }
  const schedule = (delay: number, action: () => void) => {
    clearTimeout(timer)
    const finish = () => {
      const remaining = transit?.remaining() ?? 0
      if (remaining > 0) { timer = setTimeout(finish, remaining); return }
      cancel()
      action()
    }
    timer = setTimeout(finish, delay)
  }
  return {
    cancel,
    get eventTrack() { return pending?.track },
    enter(id: string, open: () => void, track?: string) {
      pending = { id, track }
      schedule(180, open)
    },
    leave(id: string, close: () => void, exit?: MarkerExit) {
      if (pending && pending.id !== id) return
      pending = undefined
      if (exit) {
        transit?.stop()
        transit = watchTransit(exit)
      }
      schedule(closeDelay, close)
    }
  }
}

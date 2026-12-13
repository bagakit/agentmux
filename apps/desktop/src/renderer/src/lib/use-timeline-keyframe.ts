import { useLayoutEffect, type RefObject } from 'react'
import { api } from './api'
import { keyframeEpoch, saveKeyframe, useKeyframesEnabled } from './timeline-keyframes'

// One admission when a report becomes readable. A foreground working terminal
// also gets two later samples, without listening to bytes or painting on input.
export function observeKeyframeTarget(target: HTMLElement, owner: string, source: string, current?: () => boolean) {
  const doc = target.ownerDocument, view = doc.defaultView!
  const terminal = current !== undefined
  const region = target.closest('[data-workbench-region-reference]') ?? target.closest('.terminal-view')
  let visible = false, active = false, step = 0, token: string | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const eligible = () => visible && target.isConnected && !doc.hidden && doc.hasFocus() &&
    (!terminal || (!!region?.contains(doc.activeElement) && current()))
  function cancel() {
    active = false
    clearTimeout(timer)
    if (token && target.dataset.timelineCapture === token) delete target.dataset.timelineCapture
    token = undefined
  }
  async function sample() {
    const epoch = keyframeEpoch()
    if (epoch === null || !active || !eligible()) { cancel(); return }
    const id = token = crypto.randomUUID()
    target.dataset.timelineCapture = id
    const at = Date.now()
    try {
      const bytes = await api.ui.captureTimelineKeyframe(id)
      if (bytes && token === id && target.dataset.timelineCapture === id && eligible()) {
        await saveKeyframe(epoch, owner, source, at, bytes)
      }
    } catch { /* Missing imagery leaves all original reading and navigation available. */ }
    finally {
      if (target.dataset.timelineCapture === id) delete target.dataset.timelineCapture
      if (token === id) {
        token = undefined
        if (terminal && ++step < 3) timer = setTimeout(sample, step === 1 ? 15000 : 45000)
      }
    }
  }
  function reconsider() {
    if (!eligible()) { cancel(); return }
    if (active) return
    active = true
    step = 0
    timer = setTimeout(sample, terminal ? 1200 : 650)
  }
  const observer = new view.IntersectionObserver(([entry]) => {
    visible = !!entry?.isIntersecting && entry.intersectionRect.width >= 48 && entry.intersectionRect.height >= 24
    reconsider()
  }, { threshold: [0, .05, .5, 1] })
  observer.observe(target)
  doc.addEventListener('visibilitychange', reconsider)
  doc.addEventListener('focusin', reconsider)
  view.addEventListener('focus', reconsider)
  view.addEventListener('blur', cancel)
  return () => {
    cancel()
    observer.disconnect()
    doc.removeEventListener('visibilitychange', reconsider)
    doc.removeEventListener('focusin', reconsider)
    view.removeEventListener('focus', reconsider)
    view.removeEventListener('blur', cancel)
  }
}

export function useReportKeyframe(root: RefObject<HTMLElement | null>, owner: string, source: string | undefined) {
  const enabled = useKeyframesEnabled()
  useLayoutEffect(() => {
    if (enabled && source && root.current) return observeKeyframeTarget(root.current, owner, source)
  }, [enabled, root, owner, source])
}

export function useTerminalKeyframe(root: RefObject<HTMLElement | null>, terminal: RefObject<{
  buffer: { active: { viewportY: number; baseY: number } }
} | null>, sessionId: string | undefined, runId: string) {
  const enabled = useKeyframesEnabled()
  useLayoutEffect(() => {
    if (!enabled || !sessionId) return
    const screen = root.current?.querySelector<HTMLElement>('.xterm-screen')
    if (!screen) return
    return observeKeyframeTarget(screen, 'terminal:' + sessionId, runId, () => {
      const buffer = terminal.current?.buffer.active
      return !!buffer && buffer.viewportY === buffer.baseY && !!root.current?.contains(screen)
    })
  }, [enabled, root, terminal, sessionId, runId])
}

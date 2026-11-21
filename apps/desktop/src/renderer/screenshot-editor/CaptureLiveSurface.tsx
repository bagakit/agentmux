import { useLayoutEffect, useRef, useState } from 'react'
import type { CaptureSurfaceApi, CaptureSurfaceEvent, CaptureSurfaceInput } from '../../shared/capture-surface'
import type { CaptureSequenceApi } from '../../shared/capture-sequence'
import './capture-live-surface.css'

const chromeInset = 8
const phaseLabels = { ready: 'Ready', recording: 'Scrolling', stopping: 'Stopping', review: 'Stopped' }
const primaryLabels = { ready: 'Start capture', recording: 'Stop', stopping: 'Review', review: 'Review' }

/** The original screenshot overlay becomes transparent; only its toolbar accepts input. */
export function CaptureLiveSurface({ capture, surfaceApi, live }: {
  capture: CaptureSurfaceInput; surfaceApi: CaptureSurfaceApi; live: Extract<CaptureSurfaceEvent, { kind: 'scrolling' }>
}) {
  const api = (window as unknown as { captureSequence: CaptureSequenceApi }).captureSequence
  const { state, frameCount: count } = live.input
  const [error, setIssue] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const { width, height } = capture.frame
  const { selection, toolbar: anchor } = live
  const { y: anchorY } = anchor
  const right = Math.max(chromeInset, width - anchor.x - anchor.width)
  const topInset = Math.max(chromeInset, capture.safeTop)
  const toolbar = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const element = toolbar.current
    if (!element) return
    let previous: { x: number; y: number; width: number; height: number } | undefined
    let active = true
    const updateBounds = () => {
      const rect = element.getBoundingClientRect()
      const x = Math.max(chromeInset, width - right - rect.width)
      const y = Math.max(topInset, Math.min(anchorY, height - chromeInset - rect.height))
      if (previous?.x === x && previous.y === y && previous.width === rect.width && previous.height === rect.height) return
      const bounds = { x, y, width: rect.width, height: rect.height }
      previous = bounds
      element.style.left = `${x}px`
      element.style.top = `${y}px`
      void surfaceApi.liveInput(capture.requestId, bounds).catch(error => {
        if (active && previous === bounds) setIssue(String(error))
      })
    }
    const observer = new ResizeObserver(updateBounds)
    observer.observe(element)
    updateBounds()
    return () => {
      active = false
      observer.disconnect()
    }
  }, [surfaceApi, capture.requestId, right, anchorY, topInset, width, height])

  async function act(action: () => Promise<unknown>) {
    if (busy) return
    setBusy(true)
    setIssue(null)
    try { await action() }
    catch (error) { setIssue(String(error)) }
    finally { setBusy(false) }
  }
  const start = () => api.start(live.input.requestId, 2)
  const stop = () => api.stop(live.input.requestId)
  const primaryLabel = state === 'recording' ? 'Stop scrolling capture' : state === 'ready' ? undefined : 'Review capture'
  const gap = chromeInset
  const availableRight = capture.frame.width - selection.x - selection.width - gap * 2
  const availableLeft = selection.x - gap * 2
  const outside = Math.max(availableRight, availableLeft) >= 72
  const previewWidth = Math.min(outside ? Math.max(availableRight, availableLeft) : selection.width / 3, 128)
  const previewLeft = outside && availableRight >= availableLeft ? selection.x + selection.width + gap
    : outside ? selection.x - previewWidth - gap : Math.max(gap, selection.x + selection.width - previewWidth - gap)
  const previewHeight = Math.min(256, Math.max(32, selection.height - 2 * gap), capture.frame.height - capture.safeTop - gap * 2)
  const previewTop = Math.max(capture.safeTop + gap, Math.min(selection.y + gap, capture.frame.height - previewHeight - gap))
  return <main className="capture-surface capture-surface--live">
    {live.input.preview && <div className="capture-live-preview" style={{ left: previewLeft, top: previewTop, width: previewWidth, maxHeight: previewHeight }}>
      <img src={live.input.preview} alt="Stitched screenshot preview" style={{ maxHeight: previewHeight }} />
    </div>}
    <div className="capture-live-region" style={{ left: selection.x, top: selection.y, width: selection.width, height: selection.height }} />
    <nav ref={toolbar} className="capture-live-toolbar" aria-label="Scrolling capture" style={{ maxHeight: height - topInset - chromeInset }}>
      <div className="capture-live-toolbar__controls">
        <span className="capture-live-toolbar__status" role="status">{phaseLabels[state]} · {count} {count === 1 ? 'frame' : 'frames'}</span>
        <div className="capture-live-toolbar__actions">
          <button aria-disabled={busy} onClick={() => void act(() => api.cancel(live.input.requestId))}>Cancel</button>
          {state === 'review' && <button aria-label="Retry capture" aria-disabled={busy} onClick={() => void act(start)}>Retry</button>}
          <button className="primary-button" aria-label={primaryLabel}
            aria-disabled={busy} onClick={() => void act(state === 'ready' ? start : stop)}>{primaryLabels[state]}</button>
        </div>
      </div>
      {(live.input.issue || error) && <div className="capture-live-toolbar__issue" role="status" tabIndex={0}>
        {live.input.issue && <p>{live.input.issue}</p>}
        {error && error !== live.input.issue && <p>{error}</p>}
      </div>}
    </nav>
  </main>
}

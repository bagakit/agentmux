import { ipcRenderer, webFrame } from 'electron'
import { NATIVE_OVERLAY_WHEEL_CHANNEL, type NativeOverlayWheel } from '../shared/native-overlay'

// No page API. The native bitmap does not scroll, the original Renderer does.
if (process.isMainFrame) window.addEventListener('wheel', event => {
  if (!event.isTrusted || !event.deltaX && !event.deltaY) return
  const zoom = webFrame.getZoomFactor()
  // WheelEvent's positive delta scrolls down. Electron's sendInputEvent uses
  // the motion of the content, in the opposite direction on both axes.
  const unit = event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? window.innerHeight
    : event.deltaMode === WheelEvent.DOM_DELTA_LINE ? parseFloat(getComputedStyle(document.documentElement).fontSize) : 1
  ipcRenderer.send(NATIVE_OVERLAY_WHEEL_CHANNEL, {
    x: event.clientX * zoom, y: event.clientY * zoom,
    deltaX: -event.deltaX * zoom * unit, deltaY: -event.deltaY * zoom * unit,
    shift: event.shiftKey, control: event.ctrlKey, alt: event.altKey, meta: event.metaKey
  } satisfies NativeOverlayWheel)
}, { passive: true })

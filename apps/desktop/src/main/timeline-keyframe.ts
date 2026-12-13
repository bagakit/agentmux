import type { BrowserWindow, IpcMainInvokeEvent, Rectangle } from 'electron'

const FRAME_TOKEN = /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i
const MAX_BYTES = 128 * 1024
const MAX_PIXELS = 2_400_000
const WORLD = 997

type VisibleTarget = { x: number; y: number; right: number; bottom: number; scale: number; terminal: boolean; bounds: number[] }

/** Read visibility from Chromium, including ancestor clipping and paint occlusion.
 * Use an isolated wrapper to check the exact same node again after readback. */
async function measure(window: BrowserWindow, token: string, verify: boolean): Promise<VisibleTarget | null> {
  const code = `(async () => {
    const selector = '[data-timeline-capture="${token}"]'
    const nodes = document.querySelectorAll(selector)
    const node = nodes[0]
    if (nodes.length !== 1 || !node.matches('.xterm-screen, .goal-delivery__report[data-goal-delivery-report]') ||
        node.closest('[hidden],[inert]') || !document.hasFocus() || document.hidden || visualViewport.scale !== 1) return null
    if (${verify} && globalThis.target?.deref() !== node) return null
    globalThis.target = ${verify} ? undefined : new WeakRef(node)
    const entry = await new Promise(resolve => {
      const done = value => { observer.disconnect(); clearTimeout(timer); resolve(value) }
      const observer = new IntersectionObserver(([entry]) => done(entry), { trackVisibility: true, delay: 100 })
      const timer = setTimeout(() => done(null), 500)
      observer.observe(node)
    })
    if (!entry?.isVisible || !node.isConnected || !node.matches(selector) || !document.hasFocus() || document.hidden) return null
    const {x,y,right,bottom} = entry.intersectionRect
    const r = entry.boundingClientRect
    return {x,y,right,bottom,scale:devicePixelRatio,terminal:node.matches('.xterm-screen'),
      bounds:[r.x,r.y,r.width,r.height,scrollX,scrollY]}
  })()`
  return window.webContents.executeJavaScriptInIsolatedWorld(WORLD, [{ code }])
}

function crop(target: VisibleTarget, zoom: number): Rectangle | null {
  // DOM rectangles use CSS pixels, capturePage uses DIPs and the backing store
  // may have several physical pixels per DIP. Round inwards at both edges.
  const scale = Math.max(1, target.scale / zoom)
  const x = Math.ceil(target.x * zoom), top = Math.ceil(target.y * zoom), bottom = Math.floor(target.bottom * zoom)
  const width = Math.min(Math.floor(target.right * zoom) - x, Math.floor(2400 / scale))
  const height = Math.min(bottom - top, Math.floor(MAX_PIXELS / (width * scale * scale)), Math.floor(1600 / scale))
  if (!(width >= 48 && height >= 24)) return null
  return { x, y: target.terminal ? bottom - height : top, width, height }
}

/** Called only through handleWithEvent's original app-document admission.
 * Never raise the window, wake a hidden page, or composite other native views. */
export function createTimelineKeyframeCapture(window: BrowserWindow) {
  let busy = false, nextAt = 0
  return async (event: IpcMainInvokeEvent, token: unknown): Promise<Uint8Array | null> => {
    if (busy || typeof token !== 'string' || !FRAME_TOKEN.test(token) || performance.now() < nextAt) return null
    busy = true
    try {
      const contents = event.sender, frame = event.senderFrame
      if (!frame || contents !== window.webContents || frame !== contents.mainFrame) return null
      const zoom = contents.getZoomFactor(), [width, height] = window.getContentSize()
      const current = () => !window.isDestroyed() && window.isVisible() && !window.isMinimized() && window.isFocused() &&
        !contents.isDestroyed() && contents.mainFrame === frame && !frame.isDestroyed() &&
        contents.getZoomFactor() === zoom && window.getContentSize().every((size, i) => size === (i ? height : width))
      if (!current()) return null
      nextAt = performance.now() + 1000
      const target = await measure(window, token, false)
      if (!target) return null
      const rect = crop(target, zoom)
      if (!rect || rect.x < 0 || rect.y < 0 || rect.x + rect.width > width! || rect.y + rect.height > height!) return null
      const unobscured = () => current() && !window.contentView.children.some(child => {
        if (!child.getVisible() || ('webContents' in child && child.webContents === contents)) return false
        const b = child.getBounds()
        return b.x < rect.x + rect.width && b.y < rect.y + rect.height && rect.x < b.x + b.width && rect.y < b.y + b.height
      })
      if (!unobscured()) return null
      const image = await contents.capturePage(rect)
      if (image.isEmpty() || !unobscured()) return null
      const after = await measure(window, token, true)
      if (!unobscured() || JSON.stringify(target) !== JSON.stringify(after)) return null
      const ratio = Math.min(1, 560 / rect.width, 400 / rect.height)
      const thumbnail = image.resize({ width: Math.floor(rect.width * ratio), height: Math.floor(rect.height * ratio), quality: 'good' })
      let jpeg = thumbnail.toJPEG(76)
      if (jpeg.length > MAX_BYTES) jpeg = thumbnail.toJPEG(60)
      return jpeg.length && jpeg.length <= MAX_BYTES ? jpeg : null
    } catch {
      // Optional imagery must not disturb a document being replaced or closed.
      return null
    } finally { busy = false }
  }
}

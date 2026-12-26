import { BrowserWindow, screen } from 'electron'

/** A separate, passive child surface stays out of renderer and Browser layer pixels. */
export async function showCaptureNotice(parent: BrowserWindow, agent: boolean, signal?: AbortSignal): Promise<boolean> {
  const available = () => !signal?.aborted && !parent.isDestroyed() && parent.isVisible() && !parent.isMinimized()
  if (!available()) return false
  let banner: BrowserWindow | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const close = () => { if (banner && !banner.isDestroyed()) banner.destroy() }
  try {
    const bounds = parent.getContentBounds()
    const width = 268, height = 46
    const x = Math.round(bounds.x + (bounds.width - width) / 2), y = bounds.y + 14
    const fits = () => {
      const current = parent.getContentBounds()
      const visible = screen.getDisplayMatching({x,y,width,height}).workArea
      return [current, visible].every(r => r.x <= x && r.y <= y && r.x + r.width >= x + width && r.y + r.height >= y + height)
    }
    if (!fits()) return false
    banner = new BrowserWindow({ parent, width, height, x, y, show: false, frame: false, transparent: true,
      resizable: false, focusable: false, skipTaskbar: true, acceptFirstMouse: false,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } })
    const notice = banner
    signal?.addEventListener('abort', close, { once: true })
    notice.setIgnoreMouseEvents(true)
    const html = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline'">
      <style>
        body { margin: 3px; height: 38px; border: 1px solid #ffffff30; border-radius: 13px; background: #242932; color: #f8fafc;
          font: 500 13px system-ui; display: flex; align-items: center; justify-content: center; gap: 10px; white-space: nowrap }
        svg { color: #8ce2c7 } strong { font-weight: 620 }
      </style>
      <body><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round">
      <path d="M3 7h4l2-3h6l2 3h4a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1Z"/><circle cx="12" cy="13" r="4"/></svg>
      <strong>AgentMux</strong><span>${agent ? 'Agent 正在截取页面' : '正在截取应用画面'}</span></body>`
    const show = async () => {
      await notice.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html))
      if (!available() || notice.isDestroyed() || !fits()) return false
      notice.showInactive()
      const rendered = await notice.webContents.executeJavaScript(`new Promise(resolve =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve(
          document.visibilityState === 'visible' && document.body.scrollWidth <= document.body.clientWidth &&
          document.body.getBoundingClientRect().bottom <= innerHeight))))`)
      if (!rendered || !available() || notice.isDestroyed() || !notice.isVisible() || !fits()) return false
      // Keep the notice readable without delaying capture or compositing it into the image.
      setTimeout(close, 1800).unref()
      return true
    }
    // A background or suspended renderer may never paint. Bound only this presentation attempt.
    const shown = await Promise.race([show(), new Promise<false>(resolve => { timer = setTimeout(() => resolve(false), 3000) })])
    if (!shown) close()
    return shown
  } catch {
    close()
    return false
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', close)
  }
}

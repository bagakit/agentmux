// Only the owning App and SettingsPanel publish these facts. A new epoch even
// when A → B → A prevents an intervening private page from passing a frame check.
let epoch = 0

// Layout effects run before paint. Invalidate the old receipt immediately and
// leave a full rendering opportunity before advertising the new surface.
export function afterCapturePaint(root: HTMLElement, pending: 'capturePagePending' | 'captureSettingsPending',
  publish: () => () => void) {
  const view = root.ownerDocument.defaultView
  root.dataset[pending] = 'true'
  let closed = false, release: (() => void) | undefined
  let frame = view?.requestAnimationFrame(() => {
    if (closed) return
    frame = view.requestAnimationFrame(() => {
      if (closed || !root.isConnected || root.ownerDocument.defaultView !== view) return
      release = publish()
      delete root.dataset[pending]
    })
  })
  return () => {
    closed = true
    if (frame !== undefined) view?.cancelAnimationFrame(frame)
    release?.()
    delete root.dataset[pending]
  }
}

export function publishCapturePage(root: HTMLElement, page: { surface: string; settings: boolean; ready: boolean },
  visible?: () => boolean) {
  const original = ++epoch
  // Observe only on request. A late child mount or an independent modal need
  // not have changed any of the App's route state since the previous read.
  const observe = () => {
    let ready = false
    try { ready = page.ready && (!visible || visible()) }
    catch { /* An unavailable presentation cannot confirm the requested surface. */ }
    root.dataset.capturePage = JSON.stringify({ ...page, ready, epoch: original })
  }
  observe()
  if (visible) root.addEventListener('agentmux-capture-observe', observe)
  return () => {
    if (visible) root.removeEventListener('agentmux-capture-observe', observe)
    delete root.dataset.capturePage
  }
}

export function publishCaptureSettings(root: HTMLElement, section: { group?: string; connectorIdentity?: string } | undefined,
  active: string, personalSummary = false) {
  const personal = section?.group === 'human-context' || section?.connectorIdentity === 'human' ||
    active === 'context-subscriptions' || active === 'profile' || personalSummary
  root.dataset.captureSettings = JSON.stringify({ personal, epoch: ++epoch })
  return () => { delete root.dataset.captureSettings }
}

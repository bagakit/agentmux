import type { BrowserWindow, WebContents } from 'electron'
import { geometryFromWindowState } from './window-geometry.js'
import type { WindowGeometryStore } from './window-geometry-store.js'

/**
 * Persist window-owned durable state as the window changes and before it goes away. Two jobs, both of
 * which only the main process can do, and both of which the fixed-1480×940 / no-flush code skipped:
 *
 * 1. Capture the window's geometry (size / position / maximized) into the durable store, so the next
 *    launch reopens where the user left it instead of at the literal default.
 * 2. On close, ask Chromium to flush storage. This void API is a request, not a disk-write receipt.
 *    Ordinary application quit separately awaits the renderer's pending batch before owner disposal.
 *
 * Returns a disposer that removes every listener, mirroring registerWindowResizeEvents so the two
 * window-owner registrations tear down the same way.
 */
export function registerWindowStatePersistence(
  window: BrowserWindow,
  geometryStore: WindowGeometryStore
): () => void {
  let disposed = false

  const captureGeometry = (): void => {
    if (disposed || window.isDestroyed()) return
    // Fire-and-forget: a failed geometry write is a nicety lost, never a reason to block teardown or
    // surface an error to the user.
    void geometryStore.save(currentGeometry(window)).catch(() => {})
  }

  const flushRendererStorage = (): void => {
    if (window.webContents.isDestroyed()) return
    // Chromium exposes no disk ACK for this request. Restart evidence reads the closed database.
    window.webContents.session.flushStorageData()
  }

  const onClose = (): void => {
    captureGeometry()
    flushRendererStorage()
  }

  const dispose = (): void => {
    if (disposed) return
    disposed = true
    window.removeListener('resized', captureGeometry)
    window.removeListener('moved', captureGeometry)
    window.removeListener('maximize', captureGeometry)
    window.removeListener('unmaximize', captureGeometry)
    window.removeListener('enter-full-screen', captureGeometry)
    window.removeListener('leave-full-screen', captureGeometry)
    window.removeListener('close', onClose)
    window.removeListener('closed', dispose)
  }

  // 'resized' / 'moved' are the settled end-of-gesture events (not the continuous 'resize' / 'move'),
  // so a normal drag records geometry once. 'close' is the definitive capture for the graceful path.
  window.on('resized', captureGeometry)
  window.on('moved', captureGeometry)
  window.on('maximize', captureGeometry)
  window.on('unmaximize', captureGeometry)
  window.on('enter-full-screen', captureGeometry)
  window.on('leave-full-screen', captureGeometry)
  window.on('close', onClose)
  window.once('closed', dispose)

  return dispose
}

function currentGeometry(window: BrowserWindow) {
  return geometryFromWindowState({
    bounds: window.getBounds(),
    normalBounds: window.getNormalBounds(),
    maximized: window.isMaximized()
  })
}

/**
 * Quit writes the window's final geometry and waits for every geometry write already started, including
 * the 'close' capture of a window closed earlier. The window's own 'close' capture fires after this,
 * while the process is exiting; the closed store ignores it, so no write is cut off between its temp
 * file and rename. A failed write never blocks quitting.
 */
export async function persistWindowGeometryForQuit(window: BrowserWindow | null, geometryStore: WindowGeometryStore): Promise<void> {
  await geometryStore.closeWith(window && !window.isDestroyed() ? currentGeometry(window) : null).catch(() => {})
}

/** One bounded checkpoint of this actual workbench; failure does not establish Renderer death. */
export async function prepareWindowWorkbench(window: BrowserWindow, intent: 'reload' | 'quit'): Promise<void> {
  if (window.isDestroyed() || window.webContents.isDestroyed() || window.webContents.isCrashed()) return
  await checkpoint(window.webContents, intent)
}

/** A staged update needs a positive receipt from the serving document, even after a crash. */
export async function prepareWindowWorkbenchForUpdate(window: BrowserWindow): Promise<void> {
  if (window.isDestroyed() || window.webContents.isDestroyed() || window.webContents.isCrashed()) {
    throw new Error('The interface is unavailable. Recover the workbench before updating.')
  }
  const contents = window.webContents
  await checkpoint(contents, 'update')
  contents.session.flushStorageData()
}

async function checkpoint(contents: WebContents, intent: 'reload' | 'quit' | 'update'): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  let onGone: () => void = () => {}
  const rendererGone = new Promise<void>((resolve, reject) => {
    onGone = intent === 'update' ? () => reject(new Error('The interface stopped during saving. Recover the workbench before updating.')) : resolve
  })
  let onReplaced: () => void = () => {}
  const replaced = new Promise<never>((_resolve, reject) => {
    onReplaced = () => reject(new Error('The interface document changed during saving. Retry saving the current workbench.'))
  })
  contents.once('render-process-gone', onGone)
  if (intent === 'update') contents.once('destroyed', onGone)
  contents.once('did-navigate', onReplaced)
  try {
    // Electron's executeJavaScript rejection can omit the original Renderer error.
    // Return its message as a value; Main still treats it as a failed checkpoint.
    const script = `Promise.resolve().then(() => window.agentmuxPrepareRendererUpdate(${JSON.stringify(intent === 'update' ? 'reload' : intent)}))
      .then(() => null, error => String(error?.message ?? error).slice(0, 2048))`
    const pending = [
      contents.executeJavaScript(script).then((failure: string | null) => {
        if (failure !== null) throw new Error(failure || 'The workbench save failed.')
      }).catch((error: unknown) => {
        if (intent !== 'update' && (contents.isDestroyed() || contents.isCrashed())) return
        throw error
      }),
      rendererGone,
      replaced
    ]
    if (intent !== 'update') pending.push(new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error('The workbench save request did not respond within five seconds.')), 5_000)
    }))
    await Promise.race(pending)
  } finally {
    clearTimeout(timer)
    contents.removeListener('render-process-gone', onGone)
    if (intent === 'update') contents.removeListener('destroyed', onGone)
    contents.removeListener('did-navigate', onReplaced)
  }
}

/** Ordinary Quit keeps its existing checkpoint before IPC or Runtime disposal. */
export function prepareWindowWorkbenchForQuit(window: BrowserWindow): Promise<void> {
  return prepareWindowWorkbench(window, 'quit')
}

/**
 * Closing the workbench window without quitting (macOS keeps the app running) discards its
 * Renderer, and with it any user state still batched there. Hold the first close until the same
 * checkpoint Quit uses has saved it, then close. A save that fails keeps the window open with the
 * existing save warning; closing it again closes it. Quit owns its own checkpoint, so a close that
 * is part of quitting passes straight through.
 */
export function registerWindowCloseCheckpoint(window: BrowserWindow, quitting: () => boolean): () => void {
  const contents = window.webContents
  let document = 0
  let state: 'open' | 'saving' | 'closing' = 'open'
  let reportReplacement = false
  const onReplaced = (): void => {
    if (state === 'saving') reportReplacement = true
    document++
    state = 'open'
  }
  const onLoaded = (): void => {
    if (!reportReplacement || quitting()) return
    reportReplacement = false
    reportCloseMessage(window, 'The window stayed open because the interface changed during saving. Close again to save the current workbench before closing.')
  }
  const onClose = (event: { preventDefault(): void; readonly defaultPrevented: boolean }): void => {
    // Another owner that keeps the window (hiding it while detached windows remain) keeps its Renderer too.
    if (state === 'closing' || quitting() || event.defaultPrevented) return
    event.preventDefault()
    if (state === 'saving') return
    reportReplacement = false
    state = 'saving'
    const original = document
    void prepareWindowWorkbench(window, 'quit').then(
      () => {
        if (document !== original) return
        state = 'closing'
        if (!window.isDestroyed()) window.close()
      },
      (error: unknown) => {
        if (document !== original) return
        state = 'closing'
        reportWorkbenchCloseFailure(window, error)
      })
  }
  window.on('close', onClose)
  contents.on('did-navigate', onReplaced)
  contents.on('did-finish-load', onLoaded)
  const dispose = (): void => {
    window.removeListener('close', onClose)
    window.removeListener('closed', dispose)
    contents.removeListener('did-navigate', onReplaced)
    contents.removeListener('did-finish-load', onLoaded)
  }
  window.once('closed', dispose)
  return dispose
}

function reportWorkbenchCloseFailure(window: BrowserWindow, error: unknown): void {
  const detail = error instanceof Error ? error.message : String(error)
  const message = `The window was kept open because saving the workbench is unconfirmed. Agent input was not disabled by this save request. Restore storage access or retry saving; closing the window again closes it without this save. ${detail}`
  reportCloseMessage(window, message)
}

function reportCloseMessage(window: BrowserWindow, message: string): void {
  process.stderr.write(`${message}\n`)
  if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
    void window.webContents.executeJavaScript(
      `window.dispatchEvent(new CustomEvent('agentmux-workbench-save-error', { detail: ${JSON.stringify(message)} }))`
    ).catch(() => {})
  }
}

/** Keep the original window and healthy Runs when the presentation save step is unconfirmed. */
export function reportWorkbenchQuitFailure(window: BrowserWindow, error: unknown): void {
  const detail = error instanceof Error ? error.message : String(error)
  const message = `Quitting was paused because saving the workbench is unconfirmed. Your original window was kept; Agent input was not disabled by this save request. Restore storage access or wait for the current save, retry saving, then try Quit again. ${detail}`
  process.stderr.write(`${message}\n`)
  if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
    void window.webContents.executeJavaScript(
      `window.dispatchEvent(new CustomEvent('agentmux-workbench-save-error', { detail: ${JSON.stringify(message)} }))`
    ).catch(() => {})
  }
}

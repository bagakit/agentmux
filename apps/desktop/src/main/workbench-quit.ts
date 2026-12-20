import type { App, BrowserWindow } from 'electron'
import { crashRecordFrom, type CrashRecord } from './crash-capture.js'
import { reportQuitDisposalFailure } from './quit-disposal-failure.js'
import { persistWindowGeometryForQuit, prepareWindowWorkbenchForQuit, reportWorkbenchQuitFailure } from './window-state-persistence.js'
import type { WindowGeometryStore } from './window-geometry-store.js'
import type { WorkbenchWindows } from './workbench-windows.js'

/** Electron does not await event listeners. Hold each native transition until
 * its own work completes, keeping IPC available through Renderer unload. */
export function registerWorkbenchQuit(io: {
  app: Pick<App, 'on' | 'quit' | 'getVersion'>
  window(): BrowserWindow | null
  windows(): Pick<WorkbenchWindows, 'prepareQuit' | 'cancelQuit'> | null
  geometry: WindowGeometryStore
  disposeOwners(): Promise<void>
  persistDiagnostic(record: CrashRecord): void
  stderr: { write(chunk: string): unknown }
  pid: number
}): () => boolean {
  let state: 'open' | 'saving' | 'closing' | 'disposing' | 'done' = 'open'
  let closingWindows: ReturnType<typeof io.windows> = null
  const prepare = async () => {
    const window = io.window(), windows = io.windows()
    let phase: 'renderer-save' | 'window-save' = 'window-save'
    let rendererAttempted = false
    const saveRenderer = async () => {
      rendererAttempted = true
      phase = 'renderer-save'
      if (window) await prepareWindowWorkbenchForQuit(window)
      if (io.window() !== window) throw new Error('The workbench window changed during saving. Retry Quit to save the current workbench.')
      phase = 'window-save'
    }
    try {
      if (windows) await windows.prepareQuit(saveRenderer)
      else await saveRenderer()
    } catch (error) {
      // A failed native arrangement cannot skip the current document's independent
      // checkpoint, or qualify a different window for the original Quit request.
      if (!rendererAttempted && window && io.window() === window) {
        await prepareWindowWorkbenchForQuit(window).catch(() => {}) // report the original failure
      }
      state = 'open'
      try {
        io.persistDiagnostic(crashRecordFrom({ kind: 'quit-save-failure', phase, error, appVersion: io.app.getVersion(), pid: io.pid }, Date.now()))
      } catch { /* The live workbench still reports the original save failure. */ }
      const current = io.window()
      if (current) reportWorkbenchQuitFailure(current, error)
      return
    }
    closingWindows = windows
    state = 'closing'
    io.app.quit()
  }
  const finish = async () => {
    try { await io.disposeOwners() }
    catch (error) {
      reportQuitDisposalFailure(error, {
        persistDiagnostic: io.persistDiagnostic, stderr: io.stderr, appVersion: io.app.getVersion(), pid: io.pid
      })
    }
    // The window close handler captured the final geometry before destruction.
    await persistWindowGeometryForQuit(null, io.geometry)
    state = 'done'
    io.app.quit()
  }
  io.app.on('before-quit', event => {
    if (state === 'done') return
    if (state === 'closing') {
      // A review window can veto this native Quit after our listener ran.
      // Only this attempt owns the permission to close the workbench.
      queueMicrotask(() => {
        if (state !== 'closing' || !event.defaultPrevented) return
        closingWindows?.cancelQuit()
        closingWindows = null
        state = 'open'
      })
      return
    }
    if (event.defaultPrevented) return
    event.preventDefault()
    if (state !== 'open') return
    state = 'saving'
    void prepare()
  })
  io.app.on('will-quit', event => {
    if (state === 'done') return
    event.preventDefault()
    if (state !== 'closing') return
    state = 'disposing'
    void finish()
  })
  return () => state === 'closing' || state === 'disposing' || state === 'done'
}

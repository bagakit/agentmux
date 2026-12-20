import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { app, type BrowserWindow } from 'electron'
import { expect, it, vi } from 'vitest'
import { pngFromBytes } from '@agentmux/native-desktop/image'
import { CaptureSequenceOwner } from '../src/main/capture-sequence'
import { registerWorkbenchQuit } from '../src/main/workbench-quit'
import { CAPTURE_SEQUENCE_CLOSE_REQUESTED } from '../src/shared/capture-sequence'

const capture = vi.hoisted(() => ({ review: undefined as BrowserWindow | undefined, loaded: false }))
vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  const app = Object.assign(new EventEmitter(), { getVersion: () => 'test', quit: vi.fn() })
  return { app, nativeTheme: { shouldUseDarkColors: true }, screen: { getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 800, height: 600 } }) },
    BrowserWindow: class extends EventEmitter {
      constructor() { super(); capture.review = this as unknown as BrowserWindow; app.emit('browser-window-created', {}, this) }
      webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler: vi.fn(), ipc: { handle: vi.fn() }, send: vi.fn() })
      setContentProtection() {}
      isDestroyed = () => false
      async loadFile() { capture.loaded = true }
      async loadURL() { capture.loaded = true }
      close() {
        const event = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true } }
        this.emit('close', event)
        if (!event.defaultPrevented) this.emit('closed')
      }
    }
  }
})

it('a scrolling capture review cancels Quit without spending the next workbench checkpoint', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'capture-review-quit-'))
  try {
    const executeJavaScript = vi.fn(async () => null)
    const webContents = Object.assign(new EventEmitter(), { isDestroyed: () => false, isCrashed: () => false, executeJavaScript })
    const window = { isDestroyed: () => false, webContents } as unknown as BrowserWindow
    const disposeOwners = vi.fn(async () => {})
    const windows = { prepareQuit: async (save?: () => Promise<void>) => { await save?.() }, cancelQuit: vi.fn() }
    const closing = registerWorkbenchQuit({ app, window: () => window, windows: () => windows,
      geometry: { closeWith: async () => {} } as never, disposeOwners, pid: 1, persistDiagnostic: vi.fn(), stderr: process.stderr })
    const before = () => {
      const event = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true } }
      app.emit('before-quit', event)
      return event.defaultPrevented
    }
    const owner = new CaptureSequenceOwner({ directory, home: directory, appearance: () => ({ terminalTheme: 'graphite' }),
      native: () => { throw new Error('No live capture') }, select: async () => null })
    const image = pngFromBytes(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lGQAAAAASUVORK5CYII=', 'base64'))
    const editing = owner.edit('scroll', { image, source: { rect: { x: 0, y: 0, width: 1, height: 1 }, scale: 1, capturedAt: 1 } })
    await vi.waitFor(() => expect(capture.loaded).toBe(true))
    const review = capture.review!
    const nativeClose = vi.spyOn(review, 'close')
    vi.mocked(app.quit).mockImplementation(() => { if (!before()) review.close() })
    expect(before()).toBe(true)
    await vi.waitFor(() => expect(review.webContents.send).toHaveBeenCalledWith(CAPTURE_SEQUENCE_CLOSE_REQUESTED))
    expect(nativeClose).not.toHaveBeenCalled()
    const invoke = vi.mocked(review.webContents.ipc.handle).mock.calls[0]![1]
    const event = { sender: review.webContents, senderFrame: review.webContents.mainFrame } as never
    const stored = await invoke(event, 'load')
    await invoke(event, 'cancel', { requestId: stored.requestId })
    await editing
    expect(closing()).toBe(false)
    expect(windows.cancelQuit).toHaveBeenCalledTimes(1)
    expect(disposeOwners).not.toHaveBeenCalled()
    vi.mocked(app.quit).mockImplementation(() => {})
    expect(before()).toBe(true)
    await vi.waitFor(() => expect(executeJavaScript).toHaveBeenCalledTimes(2))
  } finally { await rm(directory, { recursive: true, force: true }) }
})

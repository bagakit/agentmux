import { EventEmitter } from 'node:events'
import type { BrowserWindow } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import { persistWindowGeometryForQuit, prepareWindowWorkbenchForQuit, prepareWindowWorkbenchForUpdate, registerWindowStatePersistence } from '../src/main/window-state-persistence.js'
import { WindowGeometryStore } from '../src/main/window-geometry-store.js'
import type { WindowGeometry } from '../src/main/window-geometry.js'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * The window-owner registration that (1) captures geometry as the window changes and on close, and
 * (2) forces the renderer's localStorage to disk on close — the hard-shutdown flush path. Both are
 * main-process capabilities the old fixed-size / no-flush window skipped.
 *
 * Mutation intent:
 *  - deleting the flushStorageData() call must fail 'forces a renderer storage flush on close'.
 *  - dropping the 'close' geometry capture must fail 'captures geometry on close'.
 */

function fakeWindow() {
  const emitter = new EventEmitter()
  const flushStorageData = vi.fn()
  const bounds = { width: 1300, height: 900, x: 5, y: 7 }
  const window = Object.assign(emitter, {
    isDestroyed: () => false,
    isMaximized: () => false,
    getBounds: () => bounds,
    getNormalBounds: () => bounds,
    webContents: {
      isDestroyed: () => false,
      session: { flushStorageData }
    }
  }) as unknown as BrowserWindow
  return { emitter, flushStorageData, window, bounds }
}

function fakeStore() {
  const saved: WindowGeometry[] = []
  const store = {
    save: vi.fn(async (geometry: WindowGeometry) => { saved.push(geometry) })
  } as unknown as WindowGeometryStore
  return { store, saved }
}

describe('window state persistence owner', () => {
  it('forces a renderer storage flush on close so a hard shutdown keeps the last write', () => {
    const { emitter, flushStorageData, window } = fakeWindow()
    const { store } = fakeStore()
    registerWindowStatePersistence(window, store)

    emitter.emit('close')

    // This is the flush path criterion 3 asserts EXISTS: the renderer's localStorage is forced to
    // disk on unload. Deleting the flushStorageData() call makes this zero.
    expect(flushStorageData).toHaveBeenCalledTimes(1)
  })

  it('captures geometry on close', async () => {
    const { emitter, window } = fakeWindow()
    const { store, saved } = fakeStore()
    registerWindowStatePersistence(window, store)

    emitter.emit('close')
    await vi.waitFor(() => expect(saved.length).toBeGreaterThan(0))
    expect(saved.at(-1)).toEqual({ width: 1300, height: 900, x: 5, y: 7, maximized: false })
  })

  it('captures geometry on settled resize and move gestures', async () => {
    const { emitter, window } = fakeWindow()
    const { store, saved } = fakeStore()
    registerWindowStatePersistence(window, store)

    emitter.emit('resized')
    emitter.emit('moved')
    await vi.waitFor(() => expect(saved.length).toBeGreaterThanOrEqual(2))
  })

  it('removes every owned listener when the window closes', () => {
    const { emitter, flushStorageData, window } = fakeWindow()
    const { store } = fakeStore()
    registerWindowStatePersistence(window, store)

    emitter.emit('closed')
    for (const event of ['resized', 'moved', 'maximize', 'unmaximize', 'close']) {
      expect(emitter.listenerCount(event)).toBe(0)
    }

    emitter.emit('close')
    expect(flushStorageData).not.toHaveBeenCalled()
  })
})

describe('window geometry at quit', () => {
  it('writes the final geometry once and leaves no temp file when the later close capture fires', async () => {
    const root = await mkdtemp(join(tmpdir(), 'agentmux-quit-geometry-'))
    try {
      const store = new WindowGeometryStore(join(root, 'window-geometry.json'))
      const { emitter, window, bounds } = fakeWindow()
      registerWindowStatePersistence(window, store)
      await persistWindowGeometryForQuit(window, store)
      // Electron emits 'close' after quit preparation; the process may already be exiting.
      // A different geometry at that moment would show up in the file if the late capture wrote.
      Object.assign(bounds, { width: 640, height: 480, x: 50, y: 60 })
      const save = vi.spyOn(store, 'save')
      emitter.emit('close')
      await vi.waitFor(() => expect(save).toHaveBeenCalled())
      await save.mock.results[0]!.value
      expect(JSON.parse(await readFile(join(root, 'window-geometry.json'), 'utf8')))
        .toEqual({ width: 1300, height: 900, x: 5, y: 7, maximized: false })
      expect((await readdir(root)).filter(name => name.endsWith('.tmp'))).toEqual([])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('waits for the close capture of a window closed before quit, then writes nothing later', async () => {
    const root = await mkdtemp(join(tmpdir(), 'agentmux-quit-geometry-'))
    try {
      const store = new WindowGeometryStore(join(root, 'window-geometry.json'))
      const { emitter, window } = fakeWindow()
      registerWindowStatePersistence(window, store)
      // macOS keeps the app alive after its window closes; quit later finds no window.
      emitter.emit('close')
      await persistWindowGeometryForQuit(null, store)
      expect(JSON.parse(await readFile(join(root, 'window-geometry.json'), 'utf8')))
        .toEqual({ width: 1300, height: 900, x: 5, y: 7, maximized: false })
      expect((await readdir(root)).filter(name => name.endsWith('.tmp'))).toEqual([])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

describe('window geometry write failure at quit', () => {
  it('a failed final write with an open window still lets quit continue', async () => {
    const root = await mkdtemp(join(tmpdir(), 'agentmux-quit-geometry-'))
    try {
      // The parent of the geometry path is a file, so every write fails.
      await writeFile(join(root, 'blocked'), 'not a directory')
      const store = new WindowGeometryStore(join(root, 'blocked', 'window-geometry.json'))
      const { window } = fakeWindow()
      await expect(store.closeWith({ width: 1, height: 1, x: 0, y: 0, maximized: false }), 'the store itself reports the failure').rejects.toThrow()
      const fresh = new WindowGeometryStore(join(root, 'blocked', 'window-geometry.json'))
      await expect(persistWindowGeometryForQuit(window, fresh)).resolves.toBeUndefined()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

describe('window workbench quit preparation', () => {
  function quitWindow() {
    const contentsEvents = new EventEmitter()
    let crashed = false
    const flushStorageData = vi.fn()
    const checkpoint = vi.fn(async () => {})
    const executeJavaScript = vi.fn((script: string): Promise<string | null> =>
      new Function('window', 'return ' + script)({ agentmuxPrepareRendererUpdate: checkpoint }))
    const window = {
      isDestroyed: () => false,
      webContents: Object.assign(contentsEvents, {
        session: { flushStorageData },
        isDestroyed: () => false,
        isCrashed: () => crashed,
        executeJavaScript
      })
    } as unknown as BrowserWindow
    return { window, contentsEvents, executeJavaScript, checkpoint, flushStorageData,
      crash: () => { crashed = true; contentsEvents.emit('render-process-gone') } }
  }

  it('does not demand impossible JavaScript persistence from a crashed Renderer', async () => {
    const f = quitWindow()
    f.crash()
    await expect(prepareWindowWorkbenchForQuit(f.window)).resolves.toBeUndefined()
    expect(f.executeJavaScript).not.toHaveBeenCalled()
  })

  it('completes ordinary persistence while the Renderer is alive', async () => {
    const f = quitWindow()
    await prepareWindowWorkbenchForQuit(f.window)
    expect(f.checkpoint).toHaveBeenCalledWith('quit')
    expect(f.contentsEvents.listenerCount('render-process-gone')).toBe(0)
  })

  it('keeps a live Renderer save failure visible rather than pretending it died', async () => {
    const f = quitWindow()
    f.checkpoint.mockRejectedValueOnce(new Error('Storage is unavailable'))
    await expect(prepareWindowWorkbenchForQuit(f.window)).rejects.toThrow('Storage is unavailable')
    expect(f.executeJavaScript).toHaveBeenCalledTimes(1)
    expect(f.contentsEvents.listenerCount('render-process-gone')).toBe(0)
  })

  it('releases a pending impossible save immediately when the Renderer actually goes away', async () => {
    const f = quitWindow()
    f.executeJavaScript.mockImplementationOnce(() => new Promise(() => {}))
    const preparing = prepareWindowWorkbenchForQuit(f.window)
    expect(f.executeJavaScript).toHaveBeenCalledTimes(1)
    f.crash()
    await preparing
    expect(f.contentsEvents.listenerCount('render-process-gone')).toBe(0)
  })

  it('rejects a replaced document’s pending quit save and accepts only a fresh checkpoint', async () => {
    const f = quitWindow()
    let finish!: () => void
    f.executeJavaScript.mockImplementationOnce(() => new Promise<null>(resolve => { finish = () => resolve(null) }))
    const preparing = prepareWindowWorkbenchForQuit(f.window)
    f.contentsEvents.emit('did-navigate')
    finish()
    await expect(preparing).rejects.toThrow('document changed')
    expect(f.contentsEvents.listenerCount('did-navigate')).toBe(0)
    expect(f.contentsEvents.listenerCount('render-process-gone')).toBe(0)
    await prepareWindowWorkbenchForQuit(f.window)
    expect(f.executeJavaScript).toHaveBeenCalledTimes(2)
  })

  it('keeps a timed-out live renderer available for a new checkpoint and ignores the late receipt', async () => {
    const f = quitWindow()
    let finish!: () => void
    f.executeJavaScript.mockImplementationOnce(() => new Promise<null>(resolve => { finish = () => resolve(null) }))
    vi.useFakeTimers()
    try {
      const preparing = expect(prepareWindowWorkbenchForQuit(f.window)).rejects.toThrow('five seconds')
      await vi.advanceTimersByTimeAsync(5000)
      await preparing
      expect(f.contentsEvents.listenerCount('did-navigate')).toBe(0)
      expect(f.contentsEvents.listenerCount('render-process-gone')).toBe(0)
      finish()
      await prepareWindowWorkbenchForQuit(f.window)
      expect(f.executeJavaScript).toHaveBeenCalledTimes(2)
    } finally { vi.useRealTimers() }
  })

  it('waits for the actual hot update save beyond the quit observation deadline before flushing storage', async () => {
    const f = quitWindow()
    let finish!: () => void
    f.checkpoint.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve }))
    vi.useFakeTimers()
    try {
      const update = prepareWindowWorkbenchForUpdate(f.window).then(() => null, (error: unknown) => error)
      await vi.advanceTimersByTimeAsync(6000)
      expect(f.checkpoint).toHaveBeenCalledWith('reload')
      expect(f.flushStorageData).not.toHaveBeenCalled()
      finish()
      expect(await update).toBeNull()
      expect(f.flushStorageData).toHaveBeenCalledOnce()
    } finally { vi.useRealTimers() }
  })

  it.each(['already gone', 'gone during save', 'replaced', 'destroyed'])('refuses a hot update when the saving document is %s', async cause => {
    const f = quitWindow()
    let finish!: () => void
    f.executeJavaScript.mockImplementationOnce(() => new Promise<null>(resolve => { finish = () => resolve(null) }))
    if (cause === 'already gone') f.crash()
    const update = prepareWindowWorkbenchForUpdate(f.window)
    if (cause === 'gone during save') f.crash()
    if (cause === 'replaced') f.contentsEvents.emit('did-navigate')
    if (cause === 'destroyed') f.contentsEvents.emit('destroyed')
    await expect(update).rejects.toThrow(/interface/)
    finish?.()
    expect(f.flushStorageData).not.toHaveBeenCalled()
    for (const event of ['render-process-gone', 'did-navigate', 'destroyed']) expect(f.contentsEvents.listenerCount(event)).toBe(0)
  })
})

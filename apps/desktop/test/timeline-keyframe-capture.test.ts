import type { BrowserWindow, IpcMainInvokeEvent } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import { createTimelineKeyframeCapture } from '../src/main/timeline-keyframe'

const token = '11111111-1111-4111-8111-111111111111'

function fixture() {
  const target = { x: 40.2, y: 15.2, right: 900.4, bottom: 820.6, scale: 2.5, terminal: true, bounds: [10, 15, 1200, 1550] }
  const frame = { isDestroyed: () => false }
  const toJPEG = vi.fn((_quality: number) => Buffer.from([0xff, 0xd8]))
  const resize = vi.fn(() => ({ toJPEG }))
  const image = { isEmpty: () => false, resize }
  const measure = vi.fn(async (): Promise<typeof target | null> => ({ ...target }))
  const contents = {
    mainFrame: frame, isDestroyed: () => false, getZoomFactor: () => 1.25,
    executeJavaScriptInIsolatedWorld: measure, capturePage: vi.fn(async () => image)
  }
  const overlay = { getVisible: () => true, getBounds: () => ({ x: 60, y: 580, width: 75, height: 75 }) }
  const window = {
    webContents: contents, isVisible: () => true, isDestroyed: () => false, isFocused: () => true, isMinimized: () => false,
    getContentSize: () => [1240, 1100], contentView: { children: [] as typeof overlay[] }
  }
  const event = { sender: contents, senderFrame: frame } as unknown as IpcMainInvokeEvent
  const capture = createTimelineKeyframeCapture(window as unknown as BrowserWindow)
  return { window, target, overlay, contents, image, measure, resize, toJPEG, event, capture }
}

describe('foreground timeline keyframe IPC', () => {
  it('rounds the visible clip inward in DIPs and bounds retina readback and output for both crops', async () => {
    for (const terminal of [true, false]) {
      const f = fixture()
      f.target.terminal = terminal
      expect(await f.capture(f.event, token)).toEqual(Buffer.from([0xff, 0xd8]))
      // ceil(40.2 × 1.25) = 51, floor(900.4 × 1.25) = 1125.
      // The 2× backing surface admits at most floor(2.4 MP / (1074 × 4)) rows.
      expect(f.contents.capturePage).toHaveBeenCalledWith({ x: 51, y: terminal ? 467 : 19, width: 1074, height: 558 })
      expect(f.resize).toHaveBeenCalledWith({ width: 560, height: 290, quality: 'good' })
      expect(f.measure).toHaveBeenCalledTimes(2)
    }
  })

  it('never reads arbitrary selectors, untrusted frames, unfocused or hidden workfaces', async () => {
    const f = fixture()
    for (const invalid of [null, 0, {}, '[data-timeline-capture]', token + 'x']) expect(await f.capture(f.event, invalid)).toBeNull()
    expect(await f.capture({ ...f.event, senderFrame: null }, token)).toBeNull()
    expect(await f.capture({ ...f.event, sender: { ...f.event.sender } as typeof f.event.sender }, token)).toBeNull()
    f.window.isFocused = () => false
    expect(await f.capture(f.event, token)).toBeNull()
    f.window.isFocused = () => true
    f.window.isVisible = () => false
    expect(await f.capture(f.event, token)).toBeNull()
    expect(f.measure).not.toHaveBeenCalled()
    expect(f.contents.capturePage).not.toHaveBeenCalled()
  })

  it('drops missing, off-screen and overlapped targets before pixel access', async () => {
    for (const mode of ['missing', 'outside', 'covered'] as const) {
      const f = fixture()
      if (mode === 'missing') f.measure.mockResolvedValueOnce(null)
      if (mode === 'outside') f.target.x = -100
      if (mode === 'covered') f.window.contentView.children.push(f.overlay)
      expect(await f.capture(f.event, token)).toBeNull()
      expect(f.contents.capturePage).not.toHaveBeenCalled()
    }
  })

  it('rejects stale pixels when navigation, geometry, focus, occlusion or zoom changes during readback', async () => {
    for (const mode of ['navigate', 'move', 'blur', 'overlay', 'zoom', 'removed', 'throw']) {
      const f = fixture()
      f.contents.capturePage.mockImplementationOnce(async () => {
        if (mode === 'navigate') f.contents.mainFrame = { ...f.contents.mainFrame }
        if (mode === 'move') f.target.bounds = [10, 14, 1200, 1550]
        if (mode === 'blur') f.window.isFocused = () => false
        if (mode === 'overlay') f.window.contentView.children.push(f.overlay)
        if (mode === 'zoom') f.contents.getZoomFactor = () => 1.15
        if (mode === 'removed') f.measure.mockResolvedValueOnce(null)
        if (mode === 'throw') throw Error('closed')
        return f.image
      })
      expect(await f.capture(f.event, token), mode).toBeNull()
      expect(f.contents.capturePage).toHaveBeenCalledTimes(1)
      expect(f.resize).not.toHaveBeenCalled()
    }
  })

  it('allows one in-flight read, drops bursts, and admits the next eligible request', async () => {
    vi.useFakeTimers()
    try {
      const f = fixture()
      const first = f.capture(f.event, token)
      vi.advanceTimersByTime(5000)
      const burst = Array.from({ length: 500 }, () => f.capture(f.event, token))
      expect(await Promise.all(burst)).toEqual(Array(500).fill(null))
      expect(await first).toBeTruthy()
      expect(f.contents.capturePage).toHaveBeenCalledTimes(1)
      expect(await f.capture(f.event, token)).toBeTruthy()
      vi.advanceTimersByTime(999)
      expect(await f.capture(f.event, token)).toBeNull()
      vi.advanceTimersByTime(1)
      expect(await f.capture(f.event, token)).toBeTruthy()
      expect(f.contents.capturePage).toHaveBeenCalledTimes(3)
    } finally { vi.useRealTimers() }
  })

  it('compresses at most twice and refuses to transfer oversize images', async () => {
    const f = fixture()
    f.toJPEG.mockReturnValue(Buffer.alloc(128 * 1024 + 1))
    expect(await f.capture(f.event, token)).toBeNull()
    expect(f.toJPEG.mock.calls).toEqual([[76], [60]])
  })
})

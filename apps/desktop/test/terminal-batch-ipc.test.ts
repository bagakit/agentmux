// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { bridge, owningBridge } from './fixtures/terminal-observation-bridge'
import { TerminalLiveDelivery } from '../src/renderer/src/lib/terminal-live-delivery'

it('shares one trusted Main wake across hidden readers and bounds the requested delay', async () => {
  const owner = await owningBridge()
  try {
    const api = bridge.api!
    owner.sender.mainFrame.detached = true
    await expect(api.waitForTerminalBatch(17)).rejects.toThrow('Untrusted application')
    owner.sender.mainFrame.detached = false

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    const readers = [new TerminalLiveDelivery(), new TerminalLiveDelivery()]
    for (const reader of readers) {
      reader.admit({ startByte: 0, endByte: 1, dataBytes: Uint8Array.of(65), queryEndBytes: [] }, true)
      reader.take()
    }
    await vi.advanceTimersByTimeAsync(63)
    bridge.invoke.mockClear()
    const wake = vi.fn()
    const pending = readers.map((reader, index) =>
      reader.waitForBatch(document, api.waitForTerminalBatch)!.then(() => wake(index)))
    expect(bridge.invoke).toHaveBeenCalledExactlyOnceWith('terminal:waitForBatch', 17)
    await vi.advanceTimersByTimeAsync(16)
    expect(wake).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(wake.mock.calls).toEqual([[0], [1]])
    await Promise.all(pending)

    const bounded = api.waitForTerminalBatch(500).then(() => wake('bounded'))
    await vi.advanceTimersByTimeAsync(79)
    expect(wake).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(wake).toHaveBeenLastCalledWith('bounded')
    await bounded
  } finally {
    owner.sender.mainFrame.detached = false
    vi.useRealTimers()
    vi.restoreAllMocks()
    try { await owner.dispose() } finally { vi.unstubAllEnvs() }
  }
})

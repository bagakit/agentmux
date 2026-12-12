// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { bridge, owningBridge } from './fixtures/terminal-observation-bridge'
import { TerminalLiveDelivery } from '../src/renderer/src/lib/terminal-live-delivery'

it.each(['shared', 'preempted'])('keeps one trusted Main wake for hidden readers after a %s wait', async mode => {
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
      reader.admit({ startByte: 1, endByte: 2, dataBytes: Uint8Array.of(66), queryEndBytes: [] }, true)
    }
    await vi.advanceTimersByTimeAsync(63)
    bridge.invoke.mockClear()
    const wake = vi.fn()
    const pending = readers.map((reader, index) => {
      const wait = reader.waitForBatch(api.waitForTerminalBatch)
      expect(wait).toBeDefined()
      // An urgent query ends this reader's wait before the next reader joins.
      if (index === 0 && mode === 'preempted') {
        reader.admit({ startByte: 2, endByte: 6, dataBytes: Uint8Array.of(27, 91, 53, 110), queryEndBytes: [6] }, true)
      }
      return wait!.then(() => wake(index))
    })
    expect(bridge.invoke).toHaveBeenCalledExactlyOnceWith('terminal:waitForBatch', 17)
    await vi.advanceTimersByTimeAsync(16)
    expect(wake.mock.calls).toEqual(mode === 'preempted' ? [[0]] : [])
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

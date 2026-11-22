import { describe, expect, it, vi } from 'vitest'
import { hydrateTerminalReplay, TERMINAL_REPLAY_BATCH_BYTES } from '@agentmux/client-ui/terminal/replay'
import { finishTerminalReplayRecovery } from '../src/renderer/src/lib/terminal-replay'

describe('hydrateTerminalReplay', () => {
  it('restores ordered replay bytes through one xterm write', async () => {
    const write = vi.fn(async (_data: Uint8Array) => {})

    const cursor = await hydrateTerminalReplay([
      { dataBytes: new Uint8Array(), endByte: 0 },
      { dataBytes: new TextEncoder().encode('\u001b[2J'), endByte: 4 },
      { dataBytes: new TextEncoder().encode('ready'), endByte: 9 },
      { dataBytes: new TextEncoder().encode('\r\n'), endByte: 11 }
    ], write)

    expect(write).toHaveBeenCalledTimes(1)
    expect(write).toHaveBeenCalledWith(new TextEncoder().encode('\u001b[2Jready\r\n'))
    expect(write.mock.calls[0]![0].buffer.byteLength).toBe(11)
    expect(cursor).toBe(11)
  })

  it('does not schedule an empty replay write', async () => {
    const write = vi.fn(async (_data: Uint8Array) => {})

    await expect(hydrateTerminalReplay([], write)).resolves.toBeNull()
    expect(write).not.toHaveBeenCalled()
  })

  it('splits a large replay into bounded writes and yields between parser batches', async () => {
    const writes: Uint8Array[] = []
    const yields: number[] = []
    const data = new TextEncoder().encode('x'.repeat(TERMINAL_REPLAY_BATCH_BYTES * 2 + 17))

    const cursor = await hydrateTerminalReplay([
      { dataBytes: data, endByte: data.length }
    ], async (chunk) => { writes.push(chunk) }, async () => { yields.push(writes.length) })

    expect(writes.map((chunk) => chunk.length)).toEqual([
      TERMINAL_REPLAY_BATCH_BYTES,
      TERMINAL_REPLAY_BATCH_BYTES,
      17
    ])
    expect(Buffer.concat(writes)).toEqual(Buffer.from(data))
    expect(writes.every(chunk => chunk.buffer === data.buffer)).toBe(true)
    expect(writes.map(chunk => chunk.byteOffset)).toEqual([0, TERMINAL_REPLAY_BATCH_BYTES, TERMINAL_REPLAY_BATCH_BYTES * 2])
    expect(yields).toEqual([1, 2, 3])
    expect(cursor).toBe(data.length)
  })

  it('redraws a running Gap only after replay hands off to ordered live output', async () => {
    const calls: string[] = []

    await expect(finishTerminalReplayRecovery({
      gap: true,
      canControlRun: true,
      startLiveSynchronization: async () => { calls.push('live') },
      releaseLiveOutput: async () => { calls.push('release') },
      finishReplay: () => { calls.push('finish') },
      redrawCurrentScreen: async () => {
        calls.push('redraw')
        return true
      }
    })).resolves.toBe(true)

    expect(calls).toEqual(['release', 'finish', 'live', 'redraw'])
  })

  it('keeps historical Gap replay read-only', async () => {
    const calls: string[] = []

    await expect(finishTerminalReplayRecovery({
      gap: true,
      canControlRun: false,
      startLiveSynchronization: async () => { calls.push('live') },
      releaseLiveOutput: async () => { calls.push('release') },
      finishReplay: () => { calls.push('finish') },
      redrawCurrentScreen: async () => {
        calls.push('redraw')
        return true
      }
    })).resolves.toBe(false)

    expect(calls).toEqual(['release', 'finish'])
  })

  it('keeps an optional redraw failure from turning a successful attach into an attach error', async () => {
    const onRedrawError = vi.fn()

    await expect(finishTerminalReplayRecovery({
      gap: true,
      canControlRun: true,
      startLiveSynchronization: async () => {},
      releaseLiveOutput: async () => {},
      finishReplay: () => {},
      redrawCurrentScreen: async () => { throw new Error('resize unavailable') },
      onRedrawError
    })).resolves.toBe(false)

    expect(onRedrawError).toHaveBeenCalledOnce()
  })

  it('releases live output even when viewport synchronization rejects', async () => {
    const calls: string[] = []
    const onRecoveryError = vi.fn()

    await expect(finishTerminalReplayRecovery({
      gap: false,
      canControlRun: true,
      startLiveSynchronization: async () => {
        calls.push('live')
        throw new Error('resize unavailable')
      },
      releaseLiveOutput: async () => { calls.push('release') },
      finishReplay: () => { calls.push('finish') },
      redrawCurrentScreen: async () => { calls.push('redraw'); return true },
      onRecoveryError
    })).resolves.toBe(false)

    expect(calls).toEqual(['release', 'finish', 'live'])
    expect(onRecoveryError).toHaveBeenCalledOnce()
  })
})

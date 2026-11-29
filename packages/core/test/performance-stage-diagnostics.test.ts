import { describe, expect, it, vi } from 'vitest'
import { AgentMuxClient } from '../src/client.js'
import { createInputPerformanceRecorder } from '../src/performance-diagnostics.js'
import { parseClientPerformanceDiagnostics } from '../src/metrics.js'
import { flushInput, inputDeferred, liveInputCore } from './helpers/input-correlation.js'

describe('process-local input diagnostics', () => {
  it('measures Host preparation and target resolution before FIFO without charging them to queued bytes', async () => {
    const f = await liveInputCore()
    let now = 0
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now)
    const registry = f.core['registry']
    const resolve = registry.resolveMetadata.bind(registry)
    const target = inputDeferred()
    const lookup = vi.spyOn(registry, 'resolveMetadata').mockImplementationOnce(async (...args) => {
      await target.promise
      return resolve(...args)
    })
    const agent = { agentSessionId: 'private-agent', expectedRun: { runId: 'original' } }
    const snapshot = async () => parseClientPerformanceDiagnostics(await f.hosted.clientPerformanceDiagnostics()).input
    f.gates.connect = inputDeferred()
    f.gates.native = inputDeferred()
    try {
      const sending = f.hosted.writeAgent({ ...agent, source: 'user', data: 'input' })
      await flushInput()
      expect(lookup).not.toHaveBeenCalled()
      expect((await snapshot()).started).toBe(0)
      now += 37
      f.gates.connect.resolve()
      await flushInput()
      expect(lookup).toHaveBeenCalledOnce()
      expect((await snapshot()).started).toBe(0)
      now += 19
      target.resolve()
      await flushInput()
      expect((await snapshot()).active).toMatchObject([{ stage: 'native-input',
        phases: { 'runtime-prepare': 37, 'target-resolution': 19, queued: 0 } }])
      now += 11
      f.gates.native.resolve()
      await sending
      const complete = await snapshot()
      expect(complete.recent).toMatchObject([{ result: 'completed', totalMs: 11,
        phases: { 'runtime-prepare': 37, 'target-resolution': 19, 'native-input': 11 } }])
      expect(complete.queueWait).toMatchObject({ count: 1, totalMs: 0 })
      expect(f.received.map(entry => entry.data)).toEqual(['input'])
      const malformed = await f.hosted.clientPerformanceDiagnostics()
      malformed.input.recent[0]!.phases['runtime-prepare'] = -1
      expect(() => parseClientPerformanceDiagnostics(malformed)).toThrow()
      await f.hosted.pasteAgent({ ...agent, text: 'paste', terminalData: 'paste' })
      expect((await snapshot()).recent.at(-1)?.phases).toMatchObject({ 'runtime-prepare': 0, 'target-resolution': 0 })
      const ownership = vi.spyOn(f.store, 'hasAgentRun').mockImplementationOnce(async () => { now += 23; return false })
      await f.hosted.writeTerminalBytes({ runId: 'original-terminal' }, 'shell')
      const shell = (await snapshot()).recent.at(-1)!
      expect(shell).toMatchObject({ totalMs: 23, phases: { 'runtime-prepare': 0, 'target-resolution': 23 } })
      expect(ownership).toHaveBeenCalledExactlyOnceWith({ runId: 'original-terminal' })
      await f.core.writeTerminalBytes({ runId: 'original-terminal' }, '')
      const empty = (await snapshot()).recent.at(-1)!
      expect(empty.phases['runtime-prepare']).toBeUndefined()
      expect(empty.phases['target-resolution']).toBeUndefined()
      expect(ownership).toHaveBeenCalledOnce()
      const operation = { ownerInstanceId: 'original-owner', operationId: 'original-operation', expectedByte: 0, data: 'typed' }
      await expect(f.core.writeTerminal(agent.expectedRun, operation)).rejects.toMatchObject({ code: 'RUN_KIND_MISMATCH' })
      expect((await snapshot()).recent.at(-1)?.phases['target-resolution']).toBeUndefined()
      expect(ownership).toHaveBeenCalledOnce()
      expect(f.input).not.toHaveBeenCalled()
      ownership.mockImplementationOnce(async () => { now += 7; return false })
      await f.core.writeTerminal({ runId: 'original-terminal' }, operation)
      const direct = (await snapshot()).recent.at(-1)!
      expect(direct.phases['runtime-prepare']).toBeUndefined()
      expect(direct.phases['target-resolution']).toBe(7)
      expect(f.input).toHaveBeenCalledExactlyOnceWith('original-terminal', operation)
      const getter = vi.fn(() => { throw new Error('must not read an optional clock') })
      await expect(f.core.writeAgent({ ...agent, data: 'failure', source: 'user' },
        Object.defineProperty({}, 'runtimePreparationMs', { get: getter }))).rejects.toThrow(f.originalError.message)
      expect(getter).not.toHaveBeenCalled()
      const failed = (await snapshot()).recent.at(-1)!
      expect(failed.result).toBe('failed')
      expect(failed.phases['runtime-prepare']).toBeUndefined()
      expect(failed.phases['target-resolution']).toBe(0)
      const before = f.received.length
      vi.mocked(f.core.connectRuntime).mockRejectedValueOnce(f.originalError)
      const started = (await snapshot()).started
      await expect(f.hosted.writeAgent({ ...agent, source: 'user', data: 'never' })).rejects.toThrow(f.originalError.message)
      expect((await snapshot()).started).toBe(started)
      expect(f.received).toHaveLength(before)
    } finally {
      target.resolve(); clock.mockRestore(); lookup.mockRestore(); await f.dispose()
    }
  })

  it('keeps bounded detached evidence, stage times and all category counts without input bodies', async () => {
    let ms = 0
    const recorder = createInputPerformanceRecorder(() => ms, () => 1000 + ms)
    const handles = Array.from({ length: 100 }, (_, i) => recorder.begin({ sessionId: 'session', runId: `run-${i}`,
      kind: i % 2 ? 'protocol' : 'paste', bytes: i }))
    expect(recorder.snapshot()).toMatchObject({ pending: 100, omittedActive: 36, kinds: { protocol: 50, paste: 50 } })
    expect(recorder.snapshot().active).toHaveLength(64)
    ms = 20; handles[0]!.dequeue()
    await handles[0]!.measure('current-run', async () => { ms += 30 })
    await expect(handles[0]!.measure('native-input', async () => { ms += 40; throw new Error('original failure') })).rejects.toThrow('original failure')
    handles.forEach((handle, i) => handle.settle(i !== 0))
    const facts = recorder.snapshot()
    expect(facts).toMatchObject({ started: 100, pending: 0, completed: 99, failed: 1, omittedRecent: 68,
      queueWait: { maxMs: 20 }, currentRun: { maxMs: 30 }, nativeInput: { maxMs: 40 } })
    expect(facts.recent).toHaveLength(32)
    facts.queueWait.maxMs = 0; facts.kinds.paste = 0; facts.recent[0]!.runId = 'mutated'
    expect(recorder.snapshot().queueWait.maxMs).toBe(20)
    expect(recorder.snapshot().kinds.paste).toBe(50)
    expect(recorder.snapshot().recent[0]!.runId).toBe('run-68')
    expect(JSON.stringify(recorder.snapshot())).not.toContain('original failure')
  })

  it('observes actual Core FIFO status/native phases, preserves ordered bytes and errors, and never connects for reads', async () => {
    const f = await liveInputCore(), client = f.core
    const cold = new AgentMuxClient({ store: f.store })
    const coldConnect = vi.spyOn(cold, 'connectRuntime').mockRejectedValue(new Error('Read attempted a connection'))
    const stored = client.agentSession('private-agent')
    // Hosted initialization prepares the Runtime before this observation.
    const setupConnections = vi.mocked(client.connectRuntime).mock.calls.length
    const status = inputDeferred(), native = inputDeferred(), capacity = inputDeferred()
    f.gates.status = status
    f.gates.native = native
    f.waitWritable.mockResolvedValueOnce(undefined).mockImplementationOnce(() => capacity.promise)
    try {
      expect((await cold.clientPerformanceDiagnostics()).input.started).toBe(0)
      expect(coldConnect).not.toHaveBeenCalled()
      expect((await client.clientPerformanceDiagnostics()).input.started).toBe(0)
      const one = client.writeAgent({ agentSessionId: stored.agentSessionId, expectedRun: stored.run, data: 'first', source: 'user' })
      const two = client.writeAgent({ agentSessionId: stored.agentSessionId, expectedRun: stored.run, data: '\u001b[1;2R', source: 'terminal-protocol' })
      const settled = Promise.allSettled([one, two])
      await flushInput()
      const waiting = (await client.clientPerformanceDiagnostics()).input
      expect(waiting.active.map(item => item.stage)).toEqual(['current-run', 'queued'])
      expect(waiting.kinds).toMatchObject({ user: 1, protocol: 1 })
      expect(f.native).not.toHaveBeenCalled()
      status.resolve(); await flushInput()
      expect((await client.clientPerformanceDiagnostics()).input.active.map(item => item.stage)).toEqual(['native-input', 'input-capacity'])
      expect(f.native.mock.calls).toEqual([['first']])
      // Capacity orders sends. The second send need not wait for the first ACK.
      capacity.resolve(); await flushInput()
      expect((await client.clientPerformanceDiagnostics()).input.active.map(item => item.stage)).toEqual(['native-input', 'native-input'])
      expect(f.native.mock.calls).toEqual([['first'], ['\u001b[1;2R']])
      native.resolve()
      expect(await settled).toMatchObject([
        { status: 'fulfilled', value: { appliedByteRange: { startByte: 0, endByte: 5 } } },
        { status: 'fulfilled', value: { appliedByteRange: { startByte: 5, endByte: 11 } } }
      ])
      await expect(client.writeAgent({ agentSessionId: stored.agentSessionId, expectedRun: stored.run, data: 'failure', source: 'user' })).rejects.toBe(f.originalError)
      expect((await client.clientPerformanceDiagnostics()).input).toMatchObject({ started: 3, completed: 2, failed: 1, pending: 0,
        currentRun: { count: 3 }, nativeInput: { count: 3 } })
      expect((await client.clientPerformanceDiagnostics()).input.recent.at(-1)?.stage).toBe('native-input')
      await client.writeAgent({ agentSessionId: stored.agentSessionId, expectedRun: stored.run, data: '', source: 'user' })
      await client.writeAgent({ agentSessionId: stored.agentSessionId, expectedRun: stored.run, data: new Uint8Array(), source: 'terminal-protocol' })
      expect(f.native).toHaveBeenCalledTimes(3)
      expect((await client.clientPerformanceDiagnostics()).input).toMatchObject({ started: 5, completed: 4, failed: 1,
        kinds: { user: 3, protocol: 2, semantic: 0 }, nativeInput: { count: 3 } })
      expect((await client.clientPerformanceDiagnostics()).input.recent.slice(-2).map(entry => entry.bytes)).toEqual([0, 0])
      await client.writeAgent({ agentSessionId: stored.agentSessionId, expectedRun: stored.run, data: '\u001b[<0;10;20M', source: 'user' })
      await client.writeAgent({ agentSessionId: stored.agentSessionId, expectedRun: stored.run, data: '\u001b[<0;10;20Mtext', source: 'user' })
      expect((await client.clientPerformanceDiagnostics()).input).toMatchObject({ kinds: { mouse: 1, user: 4, protocol: 2 } })
      expect((await client.clientPerformanceDiagnostics()).input.recent.slice(-2).map(entry => entry.kind)).toEqual(['mouse', 'user'])
      expect(f.received.map(({ data, startByte }) => [data, startByte])).toEqual([
        ['first', 0], ['\u001b[1;2R', 5], ['failure', 11], ['\u001b[<0;10;20M', 11], ['\u001b[<0;10;20Mtext', 22]
      ])
      expect(client.connectRuntime).toHaveBeenCalledTimes(setupConnections)
    } finally { capacity.resolve(); native.resolve(); status.resolve(); await cold.dispose(); await f.dispose() }
  })
})

import { describe, expect, it, vi } from 'vitest'
import type { AgentMuxHostedClient } from '@agentmux/core/hosted'
import { subscribeTerminalInput } from '@agentmux/client-ui/terminal/input'
import { createMobileTerminalControl, type MobileTerminalControlState } from '../src/terminal/control'
import { deferred, session } from './conversation-fixture'

function harness(backing = new Map<string, string>()) {
  let current = session(), cursor = 0
  const reports: MobileTerminalControlState[] = []
  const write = vi.fn<AgentMuxHostedClient['writeAgent']>(async input => {
    const start = cursor, length = typeof input.data === 'string' ? new TextEncoder().encode(input.data).length : input.data.length
    cursor += length; return { runId: input.expectedRun.runId, appliedByteRange: { startByte: start, endByte: cursor }, acceptedThroughByte: cursor }
  })
  const resize = vi.fn<AgentMuxHostedClient['resizeAgent']>(async (_id, run, cols, rows) => ({ ...run, cols, rows }))
  const storage = { getItem: (key: string) => backing.get(key) ?? null,
    setItem: (key: string, value: string) => { backing.set(key, value) }, removeItem: (key: string) => { backing.delete(key) } }
  const client = { runtimeIdentity: () => ({ hostId: 'local', instanceId: 'runtime-original', buildIdentity: 'fixture', protocolVersion: 1, processId: null }),
    agentSession: () => current, writeAgent: write, resizeAgent: resize }
  const control = createMobileTerminalControl({ client,
    agentSessionId: 'session-original', targetRuntimeId: 'runtime-original', report: state => reports.push(state), storage: () => storage })
  return { control, client, write, resize, reports, backing, storage, setRun: (runId: string) => { current = { ...current, run: { runId } } } }
}
const settle = async () => { for (let index = 0; index < 8; index++) await Promise.resolve() }
const key = 'agentmux-mobile-terminal-intent-v2:["runtime-original","session-original"]'

describe('explicit original Run terminal control', () => {
  it('shares the actual Desktop input source, admits only explicit user control and drops DA/DSR parser replies in either mode', async () => {
    const h = harness()
    expect(h.control.facts().notice).toBeNull()
    let user!: () => void, data!: (value: string) => void, binary!: (value: string) => void
    const disposed = [false, false, false]
    const binding = subscribeTerminalInput({ onUserInput: listener => { user = listener; return { dispose() { disposed[0] = true } } },
      onData: listener => { data = listener; return { dispose() { disposed[1] = true } } },
      onBinary: listener => { binary = listener; return { dispose() { disposed[2] = true } } } }, h.control.send)
    user(); data('watch'); binary('\x80'); data('\x1b[1;1R'); await settle()
    expect(h.write.mock.calls).toEqual([]); expect(h.resize.mock.calls).toEqual([])
    expect(h.control.enable()).toBe(true)
    expect(h.control.facts().notice).toBeNull()
    data('\x1b[1;1R'); data('\x1b[?1;2c'); user(); data('你好'); binary('\x1b[M\x20\x80\xff'); user(); data('')
    await settle()
    expect(h.write.mock.calls.map(([input]) => input)).toEqual([
      { agentSessionId: 'session-original', expectedRun: { runId: 'run-original' }, source: 'user', data: '你好' },
      { agentSessionId: 'session-original', expectedRun: { runId: 'run-original' }, source: 'user', data: Uint8Array.of(27, 91, 77, 32, 128, 255) }
    ])
    expect(h.control.facts().notice).toBeNull()
    binding.dispose(); expect(disposed).toEqual([true, true, true]); h.control.dispose()
  })

  it('holds subsequent user bytes in original order until the exact ACK, without blocking or replacing the original Run', async () => {
    const h = harness(), first = deferred<Awaited<ReturnType<AgentMuxHostedClient['writeAgent']>>>()
    h.write.mockReturnValueOnce(first.promise); h.control.enable()
    h.control.send('a', 'user'); h.control.send('你好', 'user'); h.control.send('c', 'user')
    expect(h.write.mock.calls.map(([input]) => input.data)).toEqual(['a'])
    expect(h.control.facts()).toMatchObject({ phase: 'sending', queuedBytes: 7 })
    first.resolve({ runId: 'run-original', appliedByteRange: { startByte: 20, endByte: 21 }, acceptedThroughByte: 21 }); await settle()
    expect(h.write.mock.calls.map(([input]) => input.data)).toEqual(['a', new TextEncoder().encode('你好c')])
    expect(h.control.facts()).toMatchObject({ phase: 'idle', queuedBytes: 0 }); expect(h.backing.size).toBe(0)
    h.control.dispose()
  })

  it('never repeats unknown dispatched bytes, keeps unsent bytes, and resumes only those after explicit review and control gestures', async () => {
    const h = harness(), first = deferred<Awaited<ReturnType<AgentMuxHostedClient['writeAgent']>>>()
    h.write.mockReturnValueOnce(first.promise); h.control.enable()
    h.control.send('original unknown', 'user'); h.control.send('unsent suffix', 'user')
    first.reject(new Error('Original connection lost after dispatch')); await settle()
    expect(h.control.facts()).toMatchObject({ phase: 'unknown', queuedBytes: 13, pending: { runId: 'run-original', kind: 'input' } })
    expect(h.control.queuedText()).toBe('unsent suffix'); expect(h.control.enable()).toBe(false)
    expect(h.control.facts().notice).toContain('终端操作还没确认送达')
    const notice = h.control.facts().notice
    h.control.watch(); await settle(); expect(h.write.mock.calls.map(([input]) => input.data)).toEqual(['original unknown'])
    expect(h.control.facts().notice).toBe(notice)
    expect(h.control.continueAfterReview()).toBe(true); await settle()
    expect(h.control.facts().notice).toBeNull()
    expect(h.write.mock.calls.map(([input]) => input.data)).toEqual(['original unknown'])
    h.control.enable(); await settle()
    expect(h.write.mock.calls.map(([input]) => input.data)).toEqual(['original unknown', 'unsent suffix'])
    h.control.dispose()
  })

  it('treats a mismatched or incomplete application receipt as unknown rather than as permission to repeat input', async () => {
    const h = harness(); h.write.mockResolvedValueOnce({ runId: 'other-run', appliedByteRange: { startByte: 0, endByte: 1 }, acceptedThroughByte: 1 })
    h.control.enable(); h.control.send('x', 'user'); await settle()
    expect(h.control.facts()).toMatchObject({ phase: 'unknown' }); expect(h.write).toHaveBeenCalledTimes(1)
    expect(h.control.enable()).toBe(false); h.control.dispose()
  })

  it('keeps queued bytes on watch and isolates them from a Core-confirmed replacement Run', async () => {
    const h = harness(), first = deferred<Awaited<ReturnType<AgentMuxHostedClient['writeAgent']>>>()
    h.write.mockReturnValueOnce(first.promise); h.control.enable(); h.control.send('a', 'user'); h.control.send('old Run only', 'user')
    h.control.watch(); h.setRun('new-run')
    first.resolve({ runId: 'run-original', appliedByteRange: { startByte: 0, endByte: 1 }, acceptedThroughByte: 1 }); await settle()
    expect(h.control.enable()).toBe(false); expect(h.control.queuedText()).toBe('old Run only')
    expect(h.control.facts().notice).toContain('未发送输入属于上一次运行')
    expect(h.write.mock.calls.map(([input]) => input.expectedRun)).toEqual([{ runId: 'run-original' }])
    h.control.discardUnsent(); expect(h.control.enable()).toBe(true); expect(h.control.facts().notice).toBeNull()
    h.control.send('new intent', 'user'); await settle()
    expect(h.write.mock.calls.map(([input]) => input.expectedRun)).toEqual([{ runId: 'run-original' }, { runId: 'new-run' }]); h.control.dispose()
  })

  it('resizes only after explicit control and user-selected valid dimensions using the original SDK tuple', async () => {
    const h = harness()
    expect(h.control.resize(52, 18)).toBe(false); h.control.enable()
    expect(h.resize.mock.calls).toEqual([])
    expect(h.control.resize(1, 0)).toBe(false); expect(h.resize.mock.calls).toEqual([])
    expect(h.control.facts().notice).toContain('尺寸尚未提交')
    h.control.send('valid input is unrelated to invalid dimensions', 'user'); await settle()
    expect(h.control.facts().notice).toContain('尺寸尚未提交')
    expect(h.control.resize(52, 18)).toBe(true); await settle()
    expect(h.control.facts().notice).toBeNull()
    expect(h.resize.mock.calls).toEqual([['session-original', { runId: 'run-original' }, 52, 18]])
    h.control.watch(); expect(h.control.resize(80, 24)).toBe(false); h.control.dispose()
  })

  it('restores an unconfirmed intent as unknown without saving secret/input bytes or automatically dispatching after a page restart', async () => {
    const h = harness(), first = deferred<Awaited<ReturnType<AgentMuxHostedClient['writeAgent']>>>()
    h.write.mockReturnValueOnce(first.promise); h.control.enable(); h.control.send('never persist this terminal payload', 'user')
    const saved = h.backing.get(key)!
    expect(JSON.parse(saved)).toEqual({ version: 1, intentId: expect.any(String), runId: 'run-original', kind: 'input', createdAt: expect.any(Number) })
    expect(saved).not.toContain('never persist'); h.control.dispose()
    const restored = harness(h.backing)
    expect(restored.control.facts()).toMatchObject({ mode: 'watch', phase: 'unknown' })
    expect(restored.control.facts().notice).toContain('重启前的终端操作还没确认送达')
    expect(restored.control.enable()).toBe(false); expect(restored.write.mock.calls).toEqual([]); restored.control.dispose()
    first.reject(new Error('Old request ended')); await settle()
  })

  it('retains malformed durable bytes while healthy input remains available with a persistent storage notice', async () => {
    const backing = new Map([[key, '{original bad bytes']]), h = harness(backing)
    expect(h.control.facts().storageIssue).toContain('记录内容保持不变'); h.control.enable(); h.control.send('healthy user input', 'user'); await settle()
    expect(h.write.mock.calls.map(([input]) => input.data)).toEqual(['healthy user input'])
    expect(backing.get(key)).toBe('{original bad bytes'); expect(h.control.facts().storageIssue).toContain('记录内容保持不变'); h.control.dispose()
    expect(h.control.facts().notice).toBeNull()
  })

  it('does not let the unmounted previous instance late ACK clear a different current intent guard', async () => {
    const backing = new Map<string, string>(), old = harness(backing), first = deferred<Awaited<ReturnType<AgentMuxHostedClient['writeAgent']>>>()
    old.write.mockReturnValueOnce(first.promise); old.control.enable(); old.control.send('old input', 'user'); old.control.dispose()
    const next = harness(backing); expect(next.control.continueAfterReview()).toBe(true)
    const second = deferred<Awaited<ReturnType<AgentMuxHostedClient['writeAgent']>>>()
    next.write.mockReturnValueOnce(second.promise); next.control.enable(); next.control.send('current input', 'user')
    const currentBytes = backing.get(key)
    first.resolve({ runId: 'run-original', appliedByteRange: { startByte: 0, endByte: 9 }, acceptedThroughByte: 9 }); await settle()
    expect(backing.get(key)).toBe(currentBytes); expect(JSON.parse(currentBytes!).runId).toBe('run-original')
    next.control.dispose(); second.reject(new Error('Controlled end')); await settle()
  })

  it('rebinds the same semantic owner without dropping unknown intent or its never-called suffix', async () => {
    const h = harness(), first = deferred<Awaited<ReturnType<AgentMuxHostedClient['writeAgent']>>>()
    h.write.mockReturnValueOnce(first.promise); h.control.enable(); h.control.send('uncertain', 'user'); h.control.send('suffix', 'user')
    first.reject(new Error('Lost ACK')); await settle()
    const next = harness(); h.control.rebind(next.client)
    expect(h.control.facts()).toMatchObject({ mode: 'watch', phase: 'unknown', queuedBytes: 6 })
    expect(h.control.queuedText()).toBe('suffix'); expect(next.write.mock.calls).toEqual([])
    expect(h.control.continueAfterReview()).toBe(true); expect(h.control.enable()).toBe(true); await settle()
    expect(h.write.mock.calls.map(([input]) => input.data)).toEqual(['uncertain'])
    expect(next.write.mock.calls.map(([input]) => input.data)).toEqual(['suffix']); h.control.dispose(); next.control.dispose()
  })

  it('rebinds without forwarding retained input to another runtime instance, Session or Run', async () => {
    const h = harness(), first = deferred<Awaited<ReturnType<AgentMuxHostedClient['writeAgent']>>>()
    h.write.mockReturnValueOnce(first.promise); h.control.enable(); h.control.send('uncertain', 'user'); h.control.send('only original owner', 'user')
    first.reject(new Error('Lost ACK')); await settle(); h.control.continueAfterReview()
    const next = harness()
    h.control.rebind({ ...next.client, runtimeIdentity: () => ({ ...next.client.runtimeIdentity(), instanceId: 'other-runtime' }) })
    expect(h.control.enable()).toBe(false); expect(h.control.queuedText()).toBe('only original owner'); expect(next.write.mock.calls).toEqual([])
    expect(h.control.facts().notice).toContain('终端服务已重新启动')
    h.control.rebind({ ...next.client, agentSession: () => ({ ...next.client.agentSession(), agentSessionId: 'another-session' }) })
    expect(h.control.enable()).toBe(false); expect(next.write.mock.calls).toEqual([])
    expect(h.control.facts().notice).toContain('还没确认这个对话')
    next.setRun('another-run'); h.control.rebind(next.client)
    expect(h.control.enable()).toBe(false); expect(next.write.mock.calls).toEqual([])
    expect(h.control.facts().notice).toContain('属于上一次运行')
    h.control.rebind(null); expect(h.control.enable()).toBe(false); expect(h.control.queuedText()).toBe('only original owner')
    expect(h.control.facts().notice).toContain('连接尚未恢复')
    h.control.dispose(); next.control.dispose()
  })

  it('rebinds while the original ACK is in flight without enabling automatic drain on the new port', async () => {
    const h = harness(), first = deferred<Awaited<ReturnType<AgentMuxHostedClient['writeAgent']>>>()
    h.write.mockReturnValueOnce(first.promise); h.control.enable(); h.control.send('a', 'user'); h.control.send('suffix', 'user')
    const next = harness(); h.control.rebind(next.client)
    first.resolve({ runId: 'run-original', appliedByteRange: { startByte: 0, endByte: 1 }, acceptedThroughByte: 1 }); await settle()
    expect(h.control.facts()).toMatchObject({ mode: 'watch', phase: 'idle', queuedBytes: 6 })
    expect(next.write.mock.calls).toEqual([]); expect(h.control.queuedText()).toBe('suffix')
    expect(h.control.enable()).toBe(true); await settle(); expect(next.write.mock.calls.map(([input]) => input.data)).toEqual(['suffix'])
    h.control.dispose(); next.control.dispose()
  })

  it('keeps identity failures visible across watch and rebind until explicit control confirms the same original target', async () => {
    const h = harness()
    h.control.rebind(null)
    expect(h.control.facts().notice).toBeNull()
    expect(h.control.enable()).toBe(false)
    const notice = h.control.facts().notice
    expect(notice).toContain('还没确认这个对话')
    h.control.watch(); h.control.rebind(h.client)
    expect(h.control.facts().notice).toBe(notice)
    expect(h.control.enable()).toBe(true)
    expect(h.control.facts().notice).toBeNull()
    h.control.send('still the original Run', 'user'); await settle()
    expect(h.write.mock.calls.map(([input]) => input.expectedRun)).toEqual([{ runId: 'run-original' }])
    h.control.dispose()
  })

  it('keeps a queued-resize notice through an unrelated input ACK and clears it on the exact resize receipt', async () => {
    const h = harness(), input = deferred<Awaited<ReturnType<AgentMuxHostedClient['writeAgent']>>>(), size = deferred<Awaited<ReturnType<AgentMuxHostedClient['resizeAgent']>>>()
    h.write.mockReturnValueOnce(input.promise); h.resize.mockReturnValueOnce(size.promise)
    h.control.enable(); h.control.send('a', 'user')
    expect(h.control.resize(52, 18)).toBe(true)
    expect(h.control.resize(60, 20)).toBe(false)
    expect(h.control.facts().notice).toContain('上一次改终端大小还在等待确认')
    input.resolve({ runId: 'run-original', appliedByteRange: { startByte: 0, endByte: 1 }, acceptedThroughByte: 1 }); await settle()
    expect(h.control.facts()).toMatchObject({ phase: 'sending', notice: expect.stringContaining('上一次改终端大小还在等待确认') })
    expect(h.resize.mock.calls).toEqual([['session-original', { runId: 'run-original' }, 52, 18]])
    size.resolve({ runId: 'run-original', cols: 52, rows: 18 }); await settle()
    expect(h.control.facts()).toMatchObject({ phase: 'idle', notice: null })
    h.control.dispose()
  })

  it('reports unsent capacity failures without affecting normal subsequent input or introducing another write', async () => {
    const h = harness(); h.control.enable()
    h.control.send('x'.repeat(300 * 1024), 'user')
    expect(h.control.facts()).toMatchObject({ queuedBytes: 0, notice: expect.stringContaining('这次输入没有提交') })
    expect(h.write.mock.calls).toEqual([])
    h.control.send('normal user input', 'user'); await settle()
    expect(h.write.mock.calls.map(([input]) => input.data)).toEqual(['normal user input'])
    expect(h.control.facts().notice).toBeNull()
    h.control.dispose()
  })
})

import { expect, it, vi } from 'vitest'
import { RuntimeController } from '../src/main/runtime-controller.js'
import { AgentMuxMemoryAgentSessionStore } from '@agentmux/core'
import { tmpdir } from 'node:os'
import { DEFAULT_CONFIG } from '../src/main/config-store.js'
vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))
const flush = async () => { for (let i = 0; i < 40; i++) await Promise.resolve() }
it('Agent OSC replies use the same raw input owner and quiescence as keyboard input', async () => {
  const owner = new RuntimeController(new AgentMuxMemoryAgentSessionStore(), async () => { throw Error('Unexpected connection') })
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  const writeAgent = vi.fn(async () => { await pending })
  const connectRuntime = vi.fn(async () => {})
  const client = { writeAgent, connectRuntime, runtimeOwnerIdentity: () => ({ availability: 'connected' }) }
  const inner = owner as any
  const host = { client, executionHost: { kind: 'local', id: 'local' }, activeOperations: 0, operationRevision: 0 }
  inner.hosts.set('local', host)
  inner.hostSignatures.set('local', 'original')
  const run = { runId: 'protocol-run' }
  const data = '\u001b]10;?\u0007'
  const output = (startByte: number) => ({ type: 'terminal-output', run, data, dataBytes: new TextEncoder().encode(data),
    evidence: { source: 'terminal-output', run, observedAt: 1, outputByteRange: { startByte, endByte: startByte + data.length } } })
  try {
    // A query before its Session arrives is delivered through the same owner when bound.
    inner.publish('local', output(0))
    expect(writeAgent).not.toHaveBeenCalled()
    inner.publish('local', { type: 'agent-session', session: { agentSessionId: 'protocol-agent', run } })
    expect(host.activeOperations).toBe(1)
    await flush()
    expect(writeAgent).toHaveBeenCalledWith({ agentSessionId: 'protocol-agent', expectedRun: run,
      source: 'terminal-protocol', data: '\u001b]10;rgb:ffff/ffff/ffff\u001b\\' })
    expect(connectRuntime).not.toHaveBeenCalled()
    await expect(owner.prepare({ ...DEFAULT_CONFIG, hosts: [] })).rejects.toMatchObject({ code: 'SETTING_RESOURCE_IN_USE' })
    release(); await flush()
    expect(host.activeOperations).toBe(0)
    expect(() => inner.assertHostsIdle(['local'])).not.toThrow()
    inner.publish('local', output(data.length))
    await flush()
    expect(writeAgent).toHaveBeenCalledTimes(2)
    expect(connectRuntime).not.toHaveBeenCalled()
  } finally { release(); owner.resourceSampler.dispose() }
})
it('Main raw input tracks original Host work without cursor or full-receipt serialization', async () => {
  const connect = vi.fn(async () => { throw new Error('No connection should be opened') })
  const owner = new RuntimeController(new AgentMuxMemoryAgentSessionStore(), connect)
  let prepare!: () => void, native!: () => void
  const preparation = new Promise<void>(resolve => { prepare = resolve }), pending = new Promise<void>(resolve => { native = resolve })
  const sent: string[] = [], failure = new Error('original native failure')
  const client = { runtimeIdentity: () => ({ instanceId: 'synthetic-owner' }),
    writeTerminalBytes: async (_run: unknown, data: string) => {
      sent.push(data)
      if (data === 'first') await pending
      if (data === 'failure') throw failure
      return { appliedByteRange: { startByte: 0, endByte: data.length }, acceptedThroughByte: data.length }
    }
  }
  const inner = owner as any
  const host = { client, executionHost: { kind: 'local', id: 'local' }, activeOperations: 0, operationRevision: 0 }
  inner.hosts.set('local', host)
  inner.hostSignatures.set('local', 'original')
  inner.connectedClient = async () => { await preparation; return client }
  const control = { kind: 'terminal' as const, hostId: 'local', runId: 'synthetic-run', run: { runId: 'synthetic-run' } }
  const snapshot = async () => (await owner.performanceDiagnostics(new AbortController().signal, 0)).main.input
  try {
    const first = owner.write(control, 'first', 'user'), second = owner.paste(control, 'paste', '\u001b[200~paste\u001b[201~')
    expect(host.activeOperations).toBe(2)
    await expect(owner.prepare({ ...DEFAULT_CONFIG, hosts: [] })).rejects.toMatchObject({ code: 'SETTING_RESOURCE_IN_USE' })
    expect(sent).toEqual([])
    prepare(); await second
    expect(sent).toEqual(['first', '\u001b[200~paste\u001b[201~'])
    expect(host.activeOperations).toBe(1)
    await expect(owner.prepare({ ...DEFAULT_CONFIG, hosts: [] })).rejects.toMatchObject({ code: 'SETTING_RESOURCE_IN_USE' })
    native(); await first
    expect(host.activeOperations).toBe(0)
    expect(() => inner.assertHostsIdle(['local'])).not.toThrow()
    await expect(owner.write(control, 'failure', 'user')).rejects.toBe(failure)
    expect(await snapshot()).toMatchObject({ started: 3, completed: 2, failed: 1, pending: 0,
      currentRun: { count: 0 }, nativeInput: { count: 0 } })
    expect((await snapshot()).recent.at(-1)?.stage).toBe('host-call')
    expect(connect).not.toHaveBeenCalled()
  } finally { prepare(); native(); owner.resourceSampler.dispose() }
})

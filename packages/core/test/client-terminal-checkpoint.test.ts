import './helpers/raw-input-private-state.js'
import { fixturePath } from './helpers/fixture-values.js'
import { afterEach, expect, it, vi } from 'vitest'
import type { AttachedSnapshot, RunInfo } from '@ctxmux/sdk'
import { AgentMuxClient } from '../src/client.js'
import { AgentMuxMemoryAgentSessionStore } from '../src/agent-session-store.js'
import { CtxmuxRunAdapter } from '../src/ctxmux-run-adapter.js'
import { AgentTerminalScreenEvidence } from '../src/agent-terminal-screen.js'
import { terminalContinuationSteps } from '../src/terminal-continuation.js'
import type { AgentMuxAgentSessionRegistry } from '../src/agent-session-registry.js'
import type { AgentMuxStoredAgentSession } from '../src/types.js'

const bytes = (value: string): Uint8Array => new TextEncoder().encode(value)
const clients: AgentMuxClient[] = []
afterEach(async () => { await Promise.all(clients.splice(0).map(client => client.dispose())) })

function runInfo(): RunInfo {
  return { native_service: null, id: 'continuation-run', spec: { program: 'fixture', args: [], cwd: fixturePath("fixture"), env: {},
    initial_size: { cols: 12, rows: 4 }, declared_inputs: [] }, lineage: null, backend: { type: 'native' },
    capabilities: { input: true, resize: true, signal: true, stop: true,
      fork_level_a: false, fork_level_b: false, replay: 'raw_from_start' },
    pid: 1234, state: { type: 'running' }, latest_output_bytes: 103,
    durable_output_bytes: 103, first_available_byte: 90, attachments: 1,
    applied_input_bytes: 0, current_size: { cols: 12, rows: 4 } }
}
function sdkSnapshot(terminal: boolean): AttachedSnapshot {
  const restore = bytes('\x1bcOLD\r\nKEPT\r\n\x1b[?1049h\x1b[?1003h\x1b[?1006h')
  return { run: runInfo(), resize_revision: 2,
    terminal: terminal ? { type: 'basic_vt', checkpoint: { restore_size: { cols: 12, rows: 4 }, restore_scrollback_rows: null, resize_after_restore_bytes: 0, run_id: 'continuation-run', through_byte: 100,
      resize_revision: 2, size: { cols: 12, rows: 4 }, restore_bytes: restore.length }, resizes: [] }
      : { type: 'not_requested' }, terminal_restore: terminal ? restore : new Uint8Array(0),
    replay: { chunks: [{ start_byte: 100, end_byte: 103, data: bytes('new') }],
      first_available_byte: 90, latest_output_bytes: 103, truncated: !terminal } }
}
async function fixture(agent = false) {
  const store = new AgentMuxMemoryAgentSessionStore()
  const stored: AgentMuxStoredAgentSession = { kind: 'agent', agentSessionId: 'continuation-agent',
    providerId: 'codex', executorId: 'codex', hostId: 'local', workspacePath: fixturePath("fixture"),
    run: { runId: 'continuation-run' }, retiredRuns: [], hookBindingId: 'fixture-binding',
    hookToken: 'fixture-token', createdAt: 1, updatedAt: 1 }
  if (agent) await store.compareAndSwap(null, stored)
  const client = new AgentMuxClient({ store }); clients.push(client)
  const inner = client as unknown as { connected: boolean; kernel: CtxmuxRunAdapter; registry: AgentMuxAgentSessionRegistry }
  await inner.registry.load('local'); inner.connected = true
  const detach = vi.fn(async () => {})
  const attachment = (terminal: boolean) => ({ snapshot: sdkSnapshot(terminal), detach, close: vi.fn(),
    async *events() { yield { type: 'exited', state: { type: 'exited', code: 0, signal: null } } } })
  const raw = vi.fn(async (_id: string, _afterByte: number) => attachment(false))
  const terminal = vi.fn(async (_id: string, _afterByte: number) => attachment(true))
  const policy = vi.fn(async (_id: string, _options: { signal?: AbortSignal }) => ({
    observation: { run_id: 'continuation-run', policy: { terminal_history_rows: 7331 } }
  }))
  ;(inner.kernel as unknown as { client: unknown }).client = { attach: raw, attachTerminal: terminal, observeStorage: policy }
  return { client, raw, terminal, detach, stored, policy }
}

it('public terminal attachment selects one SDK representation, keeping seed out of published output', async () => {
  const h = await fixture(); const events: unknown[] = []; h.client.onEvent(event => events.push(event))
  const result = await h.client.attachTerminal('continuation-run', 0, 'terminal')
  expect(h.terminal.mock.calls).toEqual([['continuation-run', 0]])
  expect(h.raw).not.toHaveBeenCalled()
  expect(result.terminal).toMatchObject({ type: 'basic-vt', checkpoint: { throughByte: 100, resizeRevision: 2 } })
  expect(result.gap).toBeNull()
  expect(result.replay.map(chunk => [chunk.startByte, chunk.endByte, chunk.data])).toEqual([[100, 103, 'new']])
  expect(result.resizeRevision).toBe(2)
  expect(result.terminal).toMatchObject({ checkpoint: { historyPolicy: { status: 'observed', scrollbackRows: 7331 } } })
  expect(h.policy).toHaveBeenCalledExactlyOnceWith('continuation-run', { signal: expect.any(AbortSignal) })
  expect(events.filter(event => (event as { type: string }).type === 'terminal-output')).toEqual([])
})

it('keeps a failed optional exact history policy explicit without rejecting the original Attachment', async () => {
  const h = await fixture()
  h.policy.mockRejectedValueOnce(new Error('Original policy observation failed'))
  const result = await h.client.attachTerminal('continuation-run', 0, 'terminal')
  expect(result.terminal).toMatchObject({ type: 'basic-vt', checkpoint: {
    historyPolicy: { status: 'unavailable', message: 'Original policy observation failed' }
  } })
  expect(result.gap).toBeNull()
  expect(result.run.runId).toBe('continuation-run')
  expect(result.replay.map(chunk => chunk.data)).toEqual(['new'])
})
it('Agent reattach exposes authority without changing durable identity', async () => {
  const h = await fixture(true)
  const result = await h.client.reattachAgent(h.stored.agentSessionId, 0, 'terminal')
  expect(h.terminal.mock.calls).toEqual([['continuation-run', 0]])
  expect(result.session.agentSessionId).toBe(h.stored.agentSessionId)
  expect(result.attachment.terminal).toMatchObject({ type: 'basic-vt', checkpoint: { runId: h.stored.run.runId } })
  expect(result.attachment.replay.map(chunk => chunk.data)).toEqual(['new'])
})
it('raw replay remains original bytes and terminal replay uses independent short attachment cleanup', async () => {
  const h = await fixture()
  const raw = await h.client.readRunReplay({ runId: 'continuation-run' }, 0)
  expect(h.raw.mock.calls).toEqual([['continuation-run', 0]])
  expect(raw.terminal).toEqual({ type: 'not-requested' })
  expect(raw.gap).toEqual({ requestedAfterByte: 0, firstAvailableByte: 90 })
  const terminal = await h.client.readRunReplay({ runId: 'continuation-run' }, 0, 'terminal')
  expect(h.terminal.mock.calls).toEqual([['continuation-run', 0]])
  expect(terminal.terminal.type).toBe('basic-vt')
  expect(h.detach).toHaveBeenCalledTimes(2)
})
it('keeps the original raw reader on owners without output.page and returns only the requested bytes', async () => {
  const h = await fixture(true)
  const page = await h.client.readRunReplay(h.stored.run, 100, 'raw', 102)
  expect(page).toEqual({ source: 'raw-attachment', run: h.stored.run, afterByte: 100, throughByte: 102, gap: null,
    replay: [{ type: 'data', runId: h.stored.run.runId, startByte: 100, endByte: 102, dataBytes: bytes('ne') }] })
  expect(h.raw).toHaveBeenCalledExactlyOnceWith(h.stored.run.runId, 100)
  expect(h.detach).toHaveBeenCalledOnce()
  expect(h.terminal).not.toHaveBeenCalled()
})

it('keeps the surviving bytes already returned with a raw Attachment gap on an older owner', async () => {
  const h = await fixture()
  const raw = h.raw.getMockImplementation()!
  h.raw.mockImplementationOnce(async (...args) => {
    const result = await raw(...args)
    result.snapshot.replay.first_available_byte = 100
    return result
  })
  const page = await h.client.readRunReplay(h.stored.run, 95, 'raw', 102)
  expect(page).toMatchObject({ source: 'raw-attachment', gap: { requestedAfterByte: 95, firstAvailableByte: 100 },
    replay: [{ startByte: 100, endByte: 102, dataBytes: bytes('ne') }] })
  expect(h.raw).toHaveBeenCalledExactlyOnceWith(h.stored.run.runId, 95)
  expect(h.detach).toHaveBeenCalledOnce()
})

it('only reports confirmed output eviction and leaves an unknown range available for retry', async () => {
  const h = await fixture()
  const run = h.stored.run
  const page = { id: run.runId, after_byte: 2, through_byte: 8, first_available_byte: 0,
    latest_output_bytes: 9, truncated: true, chunk: null, terminal: null }
  const readOutputRange = vi.fn().mockResolvedValueOnce(page)
    .mockResolvedValueOnce({ ...page, first_available_byte: 4 })
    .mockResolvedValueOnce({ ...page, first_available_byte: 9 })
    .mockResolvedValueOnce({ ...page, id: 'another-run', truncated: false })
    .mockResolvedValueOnce({ ...page, truncated: false, chunk: { start_byte: 2, end_byte: 9, data: bytes('abcdefg') } })
    .mockResolvedValueOnce({ ...page, truncated: false, chunk: { start_byte: 2, end_byte: 5, data: bytes('abc') } })
  const { kernel } = h.client as unknown as { kernel: CtxmuxRunAdapter }
  Object.assign(kernel, { client: { readOutputRange }, runtime: { capabilities: { 'output.page': 2 } } })
  const read = () => h.client.readRunReplay(run, 2, 'raw', 8)
  await expect(h.client.readRunReplay(run, 8, 'raw', 2)).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
  expect(readOutputRange).not.toHaveBeenCalled()
  await expect(read()).rejects.toMatchObject({ code: 'CTXMUX_UNAVAILABLE' })
  for (const firstAvailableByte of [4, 9]) {
    await expect(read()).resolves.toMatchObject({ run, replay: [], gap: { requestedAfterByte: 2, firstAvailableByte } })
  }
  for (let i = 0; i < 2; i++) await expect(read()).rejects.toMatchObject({ code: 'CTXMUX_EVENT_INVALID' })
  await expect(read()).resolves.toMatchObject({ source: 'output-page', run, gap: null, replay: [{ startByte: 2, endByte: 5, dataBytes: bytes('abc') }] })
  expect(readOutputRange.mock.calls).toEqual(Array.from({ length: 6 }, () => [run.runId, 2, 8]))
  expect(h.raw).not.toHaveBeenCalled()
  expect(h.detach).not.toHaveBeenCalled()
})

function orderedSnapshot(): Parameters<typeof terminalContinuationSteps>[0] {
  return { run: { runId: 'ordered', latestOutputBytes: 104 }, resizeRevision: 5,
    terminal: { type: 'basic-vt', checkpoint: { restoreSize: { cols: 12, rows: 4 }, historyPolicy: { status: 'observed' as const, scrollbackRows: 10_000 }, restoreScrollbackRows: null, resizeAfterRestoreBytes: 0, runId: 'ordered', throughByte: 100,
      resizeRevision: 2, size: { cols: 12, rows: 4 } }, restoreBytes: bytes('\x1bc'), resizes: [
      { throughByte: 100, resizeRevision: 3, size: { cols: 8, rows: 4 } },
      { throughByte: 102, resizeRevision: 4, size: { cols: 7, rows: 4 } },
      { throughByte: 102, resizeRevision: 5, size: { cols: 12, rows: 4 } }] },
    replay: [{ startByte: 100, endByte: 104, dataBytes: bytes('界x') }] }
}
it('shared ordering preserves original UTF8 byte slices and both same-byte resizes', () => {
  const snapshot = orderedSnapshot(); const steps = [...terminalContinuationSteps(snapshot)]
  expect(steps.map(step => step.type)).toEqual(['restore', 'resized', 'data', 'resized', 'resized', 'data'])
  expect(steps.filter(step => step.type === 'resized').map(step => step.resizeRevision)).toEqual([3, 4, 5])
  const chunks = steps.filter(step => step.type === 'data')
  expect(chunks.map(chunk => [chunk.startByte, chunk.endByte])).toEqual([[100, 102], [102, 104]])
  expect(Buffer.concat(chunks.map(chunk => Buffer.from(chunk.dataBytes)))).toEqual(Buffer.from('界x'))
  expect(chunks[0]!.dataBytes.buffer).toBe(snapshot.replay[0]!.dataBytes.buffer)
})
it.each(['wrong Run', 'split beyond the seed'] as const)('rejects %s before yielding a restore step', invalid => {
  const snapshot = orderedSnapshot()
  if (snapshot.terminal.type !== 'basic-vt') throw new Error('Expected a checkpoint fixture')
  if (invalid === 'wrong Run') snapshot.terminal.checkpoint.runId = 'different-run'
  else snapshot.terminal.checkpoint.resizeAfterRestoreBytes = snapshot.terminal.restoreBytes.byteLength + 1
  const steps = terminalContinuationSteps(snapshot)
  expect(() => steps.next()).toThrow(expect.objectContaining({ code: 'CTXMUX_EVENT_INVALID' }))
})
it('yields earlier bytes and resizes before a malformed later chunk is reached', () => {
  const snapshot = orderedSnapshot()
  const steps = terminalContinuationSteps({ ...snapshot, run: { ...snapshot.run, latestOutputBytes: 105 },
    replay: [...snapshot.replay, { startByte: 104, endByte: 105, dataBytes: new Uint8Array() }] })
  for (const type of ['restore', 'resized', 'data', 'resized', 'resized', 'data']) {
    expect(steps.next().value).toMatchObject({ type })
  }
  expect(() => steps.next()).toThrow(expect.objectContaining({ code: 'CTXMUX_EVENT_INVALID' }))
})
it('missing resize or discontinuous tail cannot claim complete continuation', () => {
  const snapshot = orderedSnapshot()
  if (snapshot.terminal.type !== 'basic-vt') throw new Error('fixture lost its basic case')
  snapshot.terminal.resizes.splice(1, 1)
  expect(() => [...terminalContinuationSteps(snapshot)]).toThrow('inconsistent byte or geometry')
  const gap = orderedSnapshot(); gap.replay = [{ startByte: 101, endByte: 104, dataBytes: bytes('abc') }]
  expect(() => [...terminalContinuationSteps(gap)]).toThrow('inconsistent byte or geometry')
})
it('seed establishes a screen but cannot fake a fresh original frame or increase raw cursor', async () => {
  const checkpoint = { restoreSize: { cols: 20, rows: 4 }, historyPolicy: { status: 'observed' as const, scrollbackRows: 10_000 }, restoreScrollbackRows: null, resizeAfterRestoreBytes: 0, runId: 'screen', throughByte: 200, resizeRevision: 3, size: { cols: 20, rows: 4 } }
  const evidence = new AgentTerminalScreenEvidence(20, 4, { start: '\x1b[?2026h', end: '\x1b[?2026l' }, 200, false, 3)
  try {
    evidence.accept({ type: 'restore', checkpoint, restoreBytes: bytes('\x1bc\x1b[?2026h› restored\x1b[?2026l') })
    expect(await evidence.wait({ boundaryByte: 200, requireOutputAfterBoundary: false,
      predicate: screen => screen.composerText('›') === 'restored', timeoutMs: 1000,
      timeoutMessage: 'fixture did not restore', terminalMessage: 'fixture stopped' })).toBe(200)
    expect(evidence.lastCompleteFrame).toBeNull()
    const original = bytes('\x1b[?2026h\r\x1b[2K› current\x1b[?2026l')
    evidence.accept({ type: 'data', startByte: 200, endByte: 200 + original.length, dataBytes: original })
    expect(await evidence.wait({ boundaryByte: 200, requireOutputAfterBoundary: true, requireFrameAfterBoundary: true,
      predicate: screen => screen.composerText('›') === 'current', timeoutMs: 1000,
      timeoutMessage: 'fixture did not advance', terminalMessage: 'fixture stopped' })).toBe(200 + original.length)
    expect(evidence.lastCompleteFrame).toEqual({ startByte: 200, endByte: 200 + original.length })
  } finally { evidence.dispose() }
})
it('unknown origin remains untrusted even if supplied suffix starts at zero', async () => {
  const evidence = new AgentTerminalScreenEvidence(20, 4, null, 0, false, 0)
  try {
    const original = bytes('› apparent')
    evidence.accept({ type: 'data', startByte: 0, endByte: original.length, dataBytes: original })
    await expect(evidence.wait({ boundaryByte: 0, requireOutputAfterBoundary: false, predicate: () => true,
      timeoutMs: 1000, timeoutMessage: 'fixture', terminalMessage: 'fixture' })).rejects.toMatchObject({ code: 'OUTPUT_GAP' })
  } finally { evidence.dispose() }
})

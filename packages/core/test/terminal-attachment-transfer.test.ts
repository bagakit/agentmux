import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { setImmediate as nextJob } from 'node:timers/promises'
import { afterEach, expect, it, vi } from 'vitest'
import { RuntimeController } from '../../../apps/desktop/src/main/runtime-controller.js'
import { DEFAULT_CONFIG } from '../../../apps/desktop/src/main/config-store.js'
import type { SessionControl } from '../../../apps/desktop/src/shared/contracts.js'
import { AgentMuxControlServer } from '../src/public-rpc-server.js'
import { HostedAttachmentOpening, splitHostedAttachment } from '../src/hosted-attachment-transfer.js'
import { connectHostedAgentMux } from '../src/hosted-client.js'
import type { AgentMuxHostedStreamValue } from '../src/hosted-client-contract.js'
import { AgentMuxHostedRuntimeService } from '../src/hosted-runtime-service.js'
import { AgentMuxHostedTransferReader, AGENTMUX_HOSTED_TRANSFER_CHUNK_BYTES, AGENTMUX_HOSTED_TRANSFER_MAX_BYTES } from '../src/hosted-value.js'
import { hostedCarrierPerformance } from '../src/performance-diagnostics.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import type { AgentMuxRunDataEvent, AgentMuxTerminalContinuation } from '../src/types.js'
import { hostedTestClient, hostedTestOwner, hostedTestFence } from './helpers/hosted-runtime-port.js'
import { rpcOwnerFixture } from './helpers/public-rpc-owner.js'

vi.mock('../../../apps/desktop/node_modules/electron/index.js', async () => {
  const { tmpdir } = await import('node:os')
  return { app: { getPath: tmpdir } }
})
const cleanup: Array<() => void | Promise<void>> = []
afterEach(async () => {
  const errors: unknown[] = []
  for (const close of cleanup.splice(0).reverse()) {
    try { await close() } catch (error) { errors.push(error) }
  }
  vi.restoreAllMocks()
  if (errors.length) throw new AggregateError(errors, 'Private terminal transfer cleanup failed')
})

it('attaches and refreshes the original Desktop Run when ordered replay exceeds the single Hosted value budget', async () => {
  const f = await rpcOwnerFixture(['original-agent']); cleanup.push(f.close)
  const runId = 'run-original-agent'
  const chunkBytes = 32 * 1024, count = 160
  const replay: AgentMuxRunDataEvent[] = Array.from({ length: count }, (_, index) => {
    const dataBytes = new Uint8Array(chunkBytes).fill(0x1b)
    dataBytes[0] = index
    return { type: 'data', runId, startByte: index * chunkBytes, endByte: (index + 1) * chunkBytes,
      dataBytes, data: new TextDecoder().decode(dataBytes) }
  })
  const size = { cols: 80, rows: 24 }, restoreBytes = new Uint8Array(256 * 1024 + 1).fill(0x61)
  restoreBytes[restoreBytes.byteLength - 1] = 0x62
  const terminal: AgentMuxTerminalContinuation = { type: 'basic-vt', restoreBytes, resizes: [], checkpoint: {
    runId, throughByte: 0, resizeRevision: 7, size, restoreSize: size, restoreScrollbackRows: null,
    resizeAfterRestoreBytes: 0, historyPolicy: { status: 'observed', scrollbackRows: 10000 }
  } }
  const run = { ...f.run(runId), pid: 321, latestOutputBytes: chunkBytes * count }
  const original = { run, terminal, resizeRevision: 7, gap: null, replay }
  // The escaped controls and base64 alone exceed a single logical value. Avoid
  // allocating that value even in the test that guards the opening cost.
  expect(count * ((chunkBytes - 1) * 6 + 4 * Math.ceil(chunkBytes / 3))).toBeGreaterThan(AGENTMUX_HOSTED_TRANSFER_MAX_BYTES)
  const before = hostedCarrierPerformance.snapshot()
  f.inner.kernel.status = vi.fn(async () => run)
  f.inner.kernel.attach = vi.fn(async () => original)
  f.inner.kernel.replay = vi.fn(async () => original)

  const hosted = new AgentMuxHostedRuntimeService(f.client, null, () => hostedTestOwner(f.client)); cleanup.push(() => hosted.dispose())
  const socketPath = join(f.root, 'hosted.sock')
  const server = new AgentMuxControlServer({ coreClients: f.coreClients, hostedRuntime: () => hosted, socketPath })
  cleanup.push(() => server.stop()); await server.start()
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: socketPath } }); cleanup.push(() => rpc.dispose())
  const client = await connectHostedAgentMux({ rpc }); cleanup.push(() => client.dispose())
  const controller = new RuntimeController(f.store, async () => { throw Error('Unexpected replacement of the original Hosted client') })
  cleanup.push(() => controller.dispose())
  const local = { id: 'local', kind: 'local', label: 'Original' } as const
  const config = { ...structuredClone(DEFAULT_CONFIG), hosts: [local], workspaces: [] }
  const main = controller as unknown as { hosts: Map<string, unknown> }
  main.hosts.set('local', { client, config: local, executionHost: { dispose: async () => {} }, unsubscribe: () => {}, historyObservationDisposers: new Set() })
  const control: SessionControl = { kind: 'agent', hostId: 'local', agentSessionId: 'original-agent', run: { runId } }

  const first = await controller.attachSession(17, control, 0, config, undefined, { kind: 'terminal-read' })
  expect(first.session.control).toEqual(control)
  expect(first.session.latestOutputBytes).toBe(run.latestOutputBytes)
  const refresh = await controller.refreshSessionAttachment(17, control, first.attachmentId, 0, config)
  const retained = await client.readRunReplay({ runId }, 0, 'terminal')
  expect(hostedCarrierPerformance.snapshot().rejected).toBe(before.rejected)
  expect(refresh.attachmentId).toBe(first.attachmentId)
  expect(retained.run).toMatchObject({ runId, pid: 321, state: 'running' })
  const digest = (items: readonly Pick<AgentMuxRunDataEvent, 'dataBytes'>[]) => {
    const hash = createHash('sha256')
    for (const item of items) hash.update(item.dataBytes)
    return hash.digest('hex')
  }
  for (const attachment of [first, refresh, retained]) {
    expect(attachment.terminal.type).toBe('basic-vt')
    if (attachment.terminal.type === 'basic-vt') expect(attachment.terminal.restoreBytes).toEqual(restoreBytes)
    expect(attachment.replay.map(item => [item.startByte, item.endByte])).toEqual(replay.map(item => [item.startByte, item.endByte]))
    expect(digest(attachment.replay)).toBe(digest(replay))
    expect(attachment.gap).toBeNull()
  }
  // Core retains semantic text. Desktop terminal frames carry the original bytes only.
  expect(retained.replay.map(item => item.data)).toEqual(replay.map(item => item.data))
  for (const result of [first, refresh]) expect(result.replay.some(item => 'data' in item)).toBe(false)
  expect(f.inner.kernel.stop).not.toHaveBeenCalled()
  expect(f.inner.kernel.input).not.toHaveBeenCalled()
  await controller.detachSession(17, first.attachmentId)
}, 30_000)

it.each(['small', 'paged', 'cancel'] as const)('bounds work before the first write and keeps live output behind the cut (%s)', async mode => {
  const f = await rpcOwnerFixture(['original-agent']); cleanup.push(f.close)
  const runId = 'run-original-agent', size = mode === 'small' ? 2 : 32 * 1024
  const replay = Array.from({ length: 12 }, (_, index) => ({
    type: 'data' as const, runId, startByte: index * size, endByte: (index + 1) * size,
    dataBytes: new Uint8Array(size).fill(0x1b), data: '\u001b'.repeat(size)
  }))
  const end = size * replay.length
  f.inner.kernel.attach = vi.fn(async () => ({ run: { ...f.run(runId), latestOutputBytes: end },
    terminal: { type: 'not-requested' }, gap: null, resizeRevision: 0, replay }))
  const events = vi.spyOn(f.client, 'onEvent')
  const hosted = new AgentMuxHostedRuntimeService(f.client, null, () => hostedTestOwner(f.client)); cleanup.push(() => hosted.dispose())
  let resume!: () => void
  const blocked = new Promise<void>(resolve => { resume = resolve })
  const reader = new AgentMuxHostedTransferReader(), kinds: string[] = []
  const before = hostedCarrierPerformance.snapshot()
  const handle = await hosted.subscribe('runtime.attachment-watch', { consumerId: 'reader-original', fence: hostedTestFence,
    target: { kind: 'run', runId }, view: 'raw', afterByte: 0 }, async event => {
    if (event.type !== 'snapshot') throw Error('Unexpected attachment failure')
    const frame = reader.accept(event.data) as { kind: string; event?: { type: string } } | undefined
    if (frame && (!frame.event || frame.event.type === 'terminal-output')) kinds.push(frame.event?.type ?? frame.kind)
    if (kinds.length === 1) await blocked
  })
  cleanup.push(() => handle.dispose())
  const writing = handle.start!()
  let cancelledAt: number | undefined
  try {
    const first = hostedCarrierPerformance.snapshot()
    expect(first.rejected).toBe(before.rejected)
    expect(first.encodedBytes - before.encodedBytes).toBeLessThanOrEqual(AGENTMUX_HOSTED_TRANSFER_CHUNK_BYTES)
    expect(kinds).toEqual([mode === 'small' ? 'initial' : 'attachment-opening'])
    events.mock.calls[0]![0]({ type: 'terminal-output', run: { runId }, data: 'x', dataBytes: Uint8Array.of(120),
      evidence: { source: 'agentmux', observedAt: 1, outputByteRange: { startByte: end, endByte: end + 1 } } })
    if (mode === 'cancel') {
      await handle.dispose()
      cancelledAt = hostedCarrierPerformance.snapshot().encodedBytes
    }
  } finally {
    resume()
    await writing
  }
  if (mode === 'cancel') expect(hostedCarrierPerformance.snapshot().encodedBytes).toBe(cancelledAt)
  expect(kinds).toEqual(mode === 'cancel' ? ['attachment-opening'] : mode === 'small' ? ['initial', 'terminal-output']
    : ['attachment-opening', ...replay.map(() => 'attachment-replay'), 'attachment-complete', 'terminal-output'])
  expect(f.inner.kernel.stop).not.toHaveBeenCalled()
})

async function collectDrainedOpenings() {
  const { setFlagsFromString } = await import('node:v8')
  const { runInNewContext } = await import('node:vm')
  const exposed = runInNewContext('typeof gc === "function"')
  if (!exposed) setFlagsFromString('--expose-gc')
  try {
    const collect: () => void = runInNewContext('gc')
    for (let i = 0; i < 4; i++) { await nextJob(); collect(); await nextJob() }
  } finally { if (!exposed) setFlagsFromString('--no-expose-gc') }
}

it('releases both drained replays while same-Run readers still share live output', async () => {
  const f = await rpcOwnerFixture(['original-agent']); cleanup.push(f.close)
  const runId = 'run-original-agent', end = 310_001
  const openings: Array<{ source: string; bytes: WeakRef<ArrayBufferLike> }> = []
  // Plain functions keep mock result histories from owning either replay.
  const read = (source: string) => async (id: string, startByte: number) => {
    const dataBytes = new Uint8Array(end - startByte).fill(97)
    openings.push({ source, bytes: new WeakRef(dataBytes.buffer) })
    return { run: { ...f.run(id), latestOutputBytes: end }, terminal: { type: 'not-requested' }, gap: null, resizeRevision: 0,
      replay: [{ type: 'data', runId: id, startByte, endByte: end, dataBytes, data: 'a'.repeat(dataBytes.length) }] }
  }
  f.inner.kernel.attach = read('refresh')
  f.inner.kernel.replay = read('replay')
  const hosted = new AgentMuxHostedRuntimeService(f.client, null, () => hostedTestOwner(f.client)); cleanup.push(() => hosted.dispose())
  const watch = async (consumerId: string, afterByte: number) => {
    const reader = new AgentMuxHostedTransferReader(), initial: number[][] = [], live: string[] = []
    let opening: HostedAttachmentOpening | undefined
    const handle = await hosted.subscribe('runtime.attachment-watch', { consumerId, fence: hostedTestFence,
      target: { kind: 'run', runId }, view: 'raw', afterByte }, event => {
      if (event.type !== 'snapshot') throw Error('Unexpected attachment failure')
      const frame = reader.accept(event.data) as AgentMuxHostedStreamValue | undefined
      if (frame?.kind === 'attachment-opening') opening = new HostedAttachmentOpening(frame)
      else if (frame?.kind === 'attachment-replay' || frame?.kind === 'attachment-complete') {
        const value = opening!.accept(frame)
        if (value && !('attachment' in value)) {
          for (const item of value.replay) initial.push([item.startByte, item.endByte, item.dataBytes.length])
          opening = undefined
        }
      } else if (frame?.kind === 'event' && frame.event.type === 'terminal-output') live.push(new TextDecoder().decode(frame.event.dataBytes))
    })
    await handle.start!()
    expect(initial).toEqual([[afterByte, end, end - afterByte]])
    return { handle, live }
  }
  const first = await watch('reader-first', 0), second = await watch('reader-second', 1)
  expect(openings.map(item => item.source)).toEqual(['refresh', 'replay'])

  await collectDrainedOpenings()
  expect(openings.filter(item => item.bytes.deref()).map(item => item.source)).toEqual([])

  const core = f.client as unknown as { acceptKernelEvent(event: AgentMuxRunDataEvent): void }
  const send = async (startByte: number, data: string) => {
    core.acceptKernelEvent({ type: 'data', runId, startByte, endByte: startByte + 1, data, dataBytes: Buffer.from(data) })
    await nextJob()
  }
  await send(end, 'x')
  expect([first.live, second.live]).toEqual([['x'], ['x']])
  await first.handle.dispose()
  expect(f.inner.kernel.detach).not.toHaveBeenCalled()
  await send(end + 1, 'y')
  expect([first.live, second.live]).toEqual([['x'], ['x', 'y']])
  await second.handle.dispose()
  expect(f.inner.kernel.detach).toHaveBeenCalledExactlyOnceWith(runId)
  expect(f.inner.kernel.stop).not.toHaveBeenCalled()
})

it('releases decoded inline and paged openings while both Hosted client streams remain live', async () => {
  const f = await rpcOwnerFixture(['inline', 'paged']); cleanup.push(f.close)
  const size = { cols: 80, rows: 24 }
  const length = (runId: string) => runId === 'run-inline' ? 17 : 310_001
  f.inner.kernel.list = async () => [f.run('run-inline'), f.run('run-paged')]
  f.inner.kernel.attach = async (runId: string) => {
    const endByte = length(runId)
    return { run: { ...f.run(runId), latestOutputBytes: endByte }, resizeRevision: 0, gap: null,
      terminal: { type: 'basic-vt', restoreBytes: new Uint8Array(endByte).fill(98), resizes: [], checkpoint: {
        runId, throughByte: 0, resizeRevision: 0, size, restoreSize: size, restoreScrollbackRows: null,
        resizeAfterRestoreBytes: 0, historyPolicy: { status: 'observed', scrollbackRows: 10000 }
      } },
      replay: [{ type: 'data', runId, startByte: 0, endByte, data: 'a'.repeat(endByte), dataBytes: new Uint8Array(endByte).fill(97) }] }
  }
  const { sdk, dispose } = await hostedTestClient(f.client); cleanup.push(dispose)
  const live: string[] = []
  sdk.onEvent(event => { if (event.type === 'terminal-output') live.push(event.run.runId + ':' + event.data) })
  // Drop the SDK caller's copy before collecting. Only the live subscriptions remain.
  const read = async (runId: string) => {
    const result = runId === 'run-inline' ? (await sdk.reattachAgent('inline', 0, 'terminal')).attachment
      : await sdk.refreshRunAttachment({ runId }, 0, { kind: 'terminal-read' })
    if (result.terminal.type !== 'basic-vt') throw Error('Missing terminal restore')
    const replay = result.replay[0]!.dataBytes, restore = result.terminal.restoreBytes
    expect([result.run.runId, replay.length, restore.length, replay.at(-1), restore.at(-1)])
      .toEqual([runId, length(runId), length(runId), 97, 98])
    return [new WeakRef(replay.buffer), new WeakRef(restore.buffer)]
  }
  const runs = ['run-inline', 'run-paged']
  const decoded = await Promise.all(runs.map(read))
  await collectDrainedOpenings()
  expect(decoded.map(pair => pair.map(ref => Boolean(ref.deref())))).toEqual([[false, false], [false, false]])
  expect(f.inner.kernel.detach).not.toHaveBeenCalled()
  const core = f.client as unknown as { acceptKernelEvent(event: AgentMuxRunDataEvent): void }
  for (const runId of runs) {
    const startByte = length(runId)
    core.acceptKernelEvent({ type: 'data', runId, startByte, endByte: startByte + 1, data: 'x', dataBytes: Buffer.from('x') })
    await nextJob()
  }
  expect(live).toEqual(['run-inline:x', 'run-paged:x'])
})

it('requires the complete original restore and rejects reordered or mismatched pages', () => {
  const runId = 'original-run'
  const item: AgentMuxRunDataEvent = { type: 'data', runId, startByte: 0, endByte: 2, data: 'ok', dataBytes: Uint8Array.of(111, 107) }
  const snapshot = { run: { runId, latestOutputBytes: 2 }, terminal: { type: 'not-requested' },
    replay: [item], gap: null, resizeRevision: 0 } as Parameters<typeof splitHostedAttachment>[0]
  const { opening } = splitHostedAttachment(snapshot)
  expect(() => new HostedAttachmentOpening(opening).accept({ kind: 'attachment-complete' })).toThrowError(expect.objectContaining({ code: 'CONTROL_PROTOCOL_ERROR' }))
  expect(() => new HostedAttachmentOpening(opening).accept({ kind: 'attachment-replay', index: 1, item })).toThrowError(expect.objectContaining({ code: 'CONTROL_PROTOCOL_ERROR' }))
  expect(() => new HostedAttachmentOpening(opening).accept({ kind: 'attachment-replay', index: 0, item: { ...item, runId: 'another-run' } })).toThrowError(expect.objectContaining({ code: 'CONTROL_PROTOCOL_ERROR' }))
})

import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { RuntimeController } from '../../../apps/desktop/src/main/runtime-controller.js'
import { DEFAULT_CONFIG } from '../../../apps/desktop/src/main/config-store.js'
import type { SessionControl } from '../../../apps/desktop/src/shared/contracts.js'
import { AgentMuxControlServer } from '../src/public-rpc-server.js'
import { HostedAttachmentOpening, splitHostedAttachment } from '../src/hosted-attachment-transfer.js'
import { connectHostedAgentMux } from '../src/hosted-client.js'
import { AgentMuxHostedRuntimeService } from '../src/hosted-runtime-service.js'
import { hostedTransfer } from '../src/hosted-value.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import type { AgentMuxRunDataEvent, AgentMuxTerminalContinuation } from '../src/types.js'
import { hostedTestOwner } from './helpers/hosted-runtime-port.js'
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
  expect(() => hostedTransfer(original, 'legacy-limit')).toThrowError(expect.objectContaining({ code: 'RUNTIME_READER_BUDGET_EXCEEDED' }))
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

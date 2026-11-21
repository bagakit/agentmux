import { fixtureEpoch as reshapeFixtureEpoch } from './fixture-values.js'
import { fixturePath } from './fixture-values.js'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { vi } from 'vitest'
import type { AgentMuxAgentSessionRegistry } from '../../src/agent-session-registry.js'
import type { AgentMuxClient as SourceClient } from '../../src/client.js'
import type { AgentMuxFileAgentSessionStore as SourceStore, AgentMuxAgentSessionStore } from '../../src/agent-session-store.js'
import type { AgentMuxStoredAgentSession } from '../../src/types.js'
import type { CtxmuxAdapterObservationEvent, CtxmuxAdapterRun } from '../../src/ctxmux-run-adapter.js'
import type { AgentMuxClientOptions } from '../../src/client-contract.js'

// The client, durable store and fixture credentials must come from the same
// package. A compiled consumer must not eagerly evaluate the source classes.
const selected = process.env.AGENTMUX_TEST_RPC_CORE_ENTRY
const ownerUrl = selected && (selected.startsWith('file:') ? selected : pathToFileURL(selected).href)
const owner = ownerUrl ? await import(/* @vite-ignore */ ownerUrl) as Pick<typeof import('../../src/index.js'), 'AgentMuxClient' | 'AgentMuxFileAgentSessionStore'> : {
  AgentMuxClient: (await import('../../src/client.js')).AgentMuxClient,
  AgentMuxFileAgentSessionStore: (await import('../../src/agent-session-store.js')).AgentMuxFileAgentSessionStore
}
const { issueAgentCapability, hashAgentCapability } = ownerUrl
  ? await import(/* @vite-ignore */ new URL('agent-capability.js', ownerUrl).href) as typeof import('../../src/agent-capability.js')
  : await import('../../src/agent-capability.js')

/** Real Core registry, authorization and journal; Runtime byte I/O is a deterministic port. */
export async function rpcOwnerFixture<Client extends Pick<SourceClient, 'dispose'> = SourceClient, Store extends AgentMuxAgentSessionStore = SourceStore>(ids = ['caller', 'recipient'], ownerModule?: {
  AgentMuxClient: new (options: { store: AgentMuxAgentSessionStore }) => Client
  AgentMuxFileAgentSessionStore: new (path: string) => Store
}, sessionFacts?: (root: string) => Partial<Pick<AgentMuxStoredAgentSession, 'providerId' | 'executorId' | 'nativeHandle'>>,
  clientOptions?: (root: string) => Omit<AgentMuxClientOptions, 'store'>,
  initializeNamespace?: (store: Store | SourceStore, root: string) => Promise<void>) {
  const Client = ownerModule?.AgentMuxClient ?? owner.AgentMuxClient
  const Store = ownerModule?.AgentMuxFileAgentSessionStore ?? owner.AgentMuxFileAgentSessionStore
  const root = await mkdtemp(fixturePath("tmp/amx-rpc-owner-")), store = new Store(join(root, 'sessions.json'))
  const facts = sessionFacts?.(root) ?? {}
  const capability = issueAgentCapability()
  // Keep harness entry selection so a private compiled CLI is actually consumed.
  for (const [key] of Object.entries(process.env)) if (/^(AGENTMUX_|CTXMUX_)/u.test(key) && !key.startsWith('AGENTMUX_TEST_')) vi.stubEnv(key, undefined)
  vi.stubEnv('AGENTMUX_RUNTIME_DIRECTORY', root); vi.stubEnv('AGENTMUX_STATE_DIRECTORY', join(root, 'state'))
  vi.stubEnv('AGENTMUX_MESSAGE_QUEUE_PATH', join(root, 'messages.ndjson'))
  await initializeNamespace?.(store, root)
  for (const agentSessionId of ids) {
    const record: AgentMuxStoredAgentSession = { kind: 'agent', agentSessionId, providerId: 'codex', executorId: 'codex',
      hostId: 'local', workspacePath: root, run: { runId: 'run-' + agentSessionId }, retiredRuns: [],
      ...facts, hookBindingId: 'fixture-hook', hookToken: 'fixture-token', capabilityHash: hashAgentCapability(capability), createdAt: reshapeFixtureEpoch(0, 0, 1), updatedAt: reshapeFixtureEpoch(0, 0, 1) }
    await store.compareAndSwap(null, record)
  }
  const client = new Client({ store, ...clientOptions?.(root) })
  const inner = client as unknown as { connected: boolean; registry: Pick<AgentMuxAgentSessionRegistry, 'load' | 'refresh'>; kernel: Record<string, unknown> }
  await inner.registry.load('local'); inner.connected = true; inner.kernel.isConnected = () => true
  // The Runtime here is a deterministic port. A real connect would activate a detached ctxmuxd that,
  // by product contract, outlives its client and so outlives this fixture's private root.
  inner.kernel.connect = vi.fn(async () => {})
  const cursors = new Map<string, number>()
  const writes = new Map<string, { data: string; startByte: number; endByte: number }>()
  const run = (runId: string): CtxmuxAdapterRun => ({ runId, lifecycleOperationId: null, program: facts.executorId ?? 'codex', args: [], workspacePath: root,
    pid: null, state: { type: 'running' }, cols: 80, rows: 24, latestOutputBytes: 3, firstAvailableByte: 0, acceptedInputBytes: cursors.get(runId) ?? 0, nativeService: null })
  inner.kernel.status = vi.fn(async (id: string) => run(id))
  inner.kernel.identity = () => ({ daemonInstanceId: 'fixture-runtime', protocolVersion: 1, buildIdentity: 'fixture' })
  inner.kernel.input = vi.fn(async (id: string, input: { operationId: string; expectedByte: number; data: string }) => {
    const key = JSON.stringify([id, input.operationId]), previous = writes.get(key)
    if (previous) {
      if (input.data !== previous.data || input.expectedByte !== previous.startByte) throw new Error('Fixture operation differs from its original byte claim')
      return { run: run(id), appliedByteRange: { startByte: previous.startByte, endByte: previous.endByte } }
    }
    const startByte = cursors.get(id) ?? 0
    if (input.expectedByte !== startByte) throw new Error('Fixture input cursor differs from its original ordered byte claim')
    const endByte = startByte + Buffer.byteLength(input.data)
    writes.set(key, { data: input.data, startByte, endByte }); cursors.set(id, endByte)
    return { run: run(id), appliedByteRange: { startByte, endByte } }
  })
  // The native writer owns raw byte ranges. Record the send synchronously;
  // tests may hold its ACK without holding the next send or inventing a Core cursor.
  const rawInput = vi.fn((id: string, data: string | Uint8Array) => {
    const startByte = cursors.get(id) ?? 0
    const endByte = startByte + (typeof data === 'string' ? Buffer.byteLength(data) : data.byteLength)
    cursors.set(id, endByte)
    return Promise.resolve({ appliedByteRange: { startByte, endByte } })
  })
  const waitWritable = vi.fn(async (_bytes: number, signal?: AbortSignal) => { signal?.throwIfAborted() })
  inner.kernel.openInput = vi.fn(async (id: string) => ({
    run: run(id), waitWritable,
    input: (data: string | Uint8Array) => rawInput(id, data)
  }))
  const observers = new Set<(event: CtxmuxAdapterObservationEvent) => void>(), closes = vi.fn()
  inner.kernel.observeOutput = vi.fn(async (id: string, _after: number, listener: (event: CtxmuxAdapterObservationEvent) => void) => {
    observers.add(listener)
    return { run: run(id), gap: null, terminal: { type: 'not-requested' as const }, resizeRevision: 7, replay: [
      { type: 'data', runId: id, startByte: 0, endByte: 1, data: '', dataBytes: Uint8Array.from([0xe4]) },
      { type: 'data', runId: id, startByte: 0, endByte: 2, data: '', dataBytes: Uint8Array.from([0xe4, 0xb8]) }
    ], close: async () => { observers.delete(listener); closes() } }
  })
  inner.kernel.attach = vi.fn(); inner.kernel.detach = vi.fn(); inner.kernel.stop = vi.fn(async (operation: { runId: string }) => ({ disposition: 'graceful' as const, run: { ...run(operation.runId), state: { type: 'exited', exitCode: 0, signal: null } } }))
  return { root, store, client, inner, run, rawInput, waitWritable, observers, closes, capability,
    coreClients: () => [{ hostId: 'local', client }],
    credentials: { agentSessionId: ids[0]!, capability },
    close: async () => { await client.dispose(); vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }) } }
}

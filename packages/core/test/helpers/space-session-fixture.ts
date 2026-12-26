import { vi } from 'vitest'
import type { AdoptedHostRoute } from '../../src/host-route.js'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { hashAgentCapability } from '../../src/agent-capability.js'
import { AgentMuxClient } from '../../src/client.js'
import { BUILT_IN_AGENT_PROVIDERS } from '../../src/agent-provider.js'
import { AgentMuxMemoryAgentSessionStore } from '../../src/agent-session-store.js'
import { AgentMuxHostedRuntimeService } from '../../src/hosted-runtime-service.js'
import { AgentMuxControlServer } from '../../src/public-rpc-server.js'
import { connectAgentMuxRpc } from '../../src/public-rpc-client.js'
import { AgentMuxSpatialStateStore } from '../../src/spatial-state.js'
import type { AgentMuxAgentSessionRegistry } from '../../src/agent-session-registry.js'
import type { AgentMuxStoredAgentSession } from '../../src/types.js'
import type { AgentMuxRuntimeSubject } from '../../src/runtime.js'
import type { AgentMuxRpcCoreClient } from '../../src/public-rpc-service.js'
import type { AgentMuxRpcFileUploadsOwner } from '../../src/public-rpc-files.js'

type Uploads = Required<AgentMuxRpcFileUploadsOwner>

function isolatedCore(root: string, inputResources?: Uploads) {
  const keys = Object.keys(process.env).filter(key => /^(AGENTMUX_|CTXMUX_)/u.test(key) && !key.startsWith('AGENTMUX_TEST_'))
  const previous = new Map(keys.map(key => [key, process.env[key]]))
  const privateEnvironment = {
    AGENTMUX_STATE_DIRECTORY: join(root, 'state'),
    AGENTMUX_RUNTIME_DIRECTORY: join(root, 'runtime'),
    AGENTMUX_MESSAGE_QUEUE_PATH: join(root, 'messages.ndjson')
  }
  // Core captures its own queue, Runtime and auxiliary writers at construction.
  // Keep caller test instrumentation and restore the ambient environment before yielding.
  try {
    for (const key of keys) delete process.env[key]
    Object.assign(process.env, privateEnvironment)
    return new AgentMuxClient({ store: new AgentMuxMemoryAgentSessionStore(), providers: BUILT_IN_AGENT_PROVIDERS.filter(provider => provider.catalog.id === 'codex'), controlSocketPath: join(root, 'rpc.sock'), ...(inputResources ? { inputResources } : {}) })
  } finally {
    for (const key of Object.keys(privateEnvironment)) delete process.env[key]
    for (const [key, value] of previous) process.env[key] = value
  }
}

async function coreFixture(cleanup: Array<() => unknown | Promise<unknown>>, runtimeId: string, clients: () => AgentMuxRpcCoreClient[] = () => [], authoritySocketPath?: string, uploads?: (directory: string) => Uploads) {
  const root = await mkdtemp(join(tmpdir(), 'amx-space-sessions-')); cleanup.push(() => rm(root, { recursive: true, force: true }))
  const spatial = new AgentMuxSpatialStateStore(join(root, 'spatial.json'))
  const fileUploads = uploads?.(join(root, 'uploads'))
  const core = isolatedCore(root, fileUploads); cleanup.push(() => core.dispose())
  const inner = core as unknown as { registry: AgentMuxAgentSessionRegistry; publishSession(session: AgentMuxStoredAgentSession): void }
  const owner = { runtimeId, ownerInstanceId: runtimeId + '-instance', protocolVersion: 2 as const, processId: process.pid, ctxmux: null, availability: 'connected' as const }
  vi.spyOn(core, 'connectRuntime').mockResolvedValue()
  const inventory = vi.spyOn(core, 'readAgentSessions').mockRejectedValue(Error('A Space reader must not enumerate unrelated Sessions.'))
  const runs = vi.spyOn(core, 'listRuns').mockRejectedValue(Error('A Space reader must not enumerate all Native Runs.'))
  const all = vi.spyOn(core, 'runtimeProjection').mockRejectedValue(Error('A Space reader must not read a whole Runtime projection.'))
  // Native/ctxmux process state is the explicit external leaf in this metadata proof.
  // The separate native driver proves actual Runs and control effects.
  vi.spyOn(core, 'runtimeSubject').mockImplementation(async target => {
    if (target.kind !== 'agent-session') throw Error('Expected the exact selected Session')
    const session = await core.readAgentSession(target.agentSessionId)
    if (!session) throw Error('Exact original Session is absent')
    return { kind: 'agent', subjectId: session.agentSessionId, hostId: 'local', workspacePath: session.workspacePath,
      providerId: session.providerId, executorId: session.executorId, agentSession: session, run: { ...session.run,
        kind: 'agent', nativeService: null, providerId: session.providerId, executorId: session.executorId,
        agentSessionId: session.agentSessionId, workspacePath: session.workspacePath, pid: 10, state: 'running', cols: 80, rows: 24,
        observedAt: 1, latestOutputBytes: 0, acceptedInputBytes: 0 } } as AgentMuxRuntimeSubject
  })
  const hosted = new AgentMuxHostedRuntimeService(core, null, () => owner); cleanup.push(() => hosted.dispose())
  const coreClients = vi.fn((hostId?: string) => [{ hostId: 'local', client: core }, ...clients()]
    .filter(source => hostId === undefined || source.hostId === hostId))
  const serverOptions = { socketPath: join(root, 'rpc.sock'), spatialState: spatial, coreClients, ...(fileUploads ? { fileUploads } : {}), ...(authoritySocketPath ? { forwardingPeer: { authoritySocketPath } } : {}), hostedRuntime: () => hosted }
  let server = new AgentMuxControlServer(serverOptions)
  cleanup.push(() => server.stop()); await server.start()
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } }); cleanup.push(() => rpc.dispose())
  const put = async (id: string, updatedAt = 1, runId = runtimeId + '-run-' + id, workspacePath = '/' + runtimeId + '/home', creation?: AgentMuxStoredAgentSession['creation']) => {
    const session: AgentMuxStoredAgentSession = { kind: 'agent', agentSessionId: id, hostId: 'local', providerId: 'codex', executorId: 'test-executor',
      workspacePath, ...(creation ? { creation } : {}), capabilityHash: hashAgentCapability('private-original-capability'), hookBindingId: 'private-binding', hookToken: 'private-token', run: { runId }, retiredRuns: [], createdAt: 1, updatedAt }
    const previous = await core.readAgentSession(id); await inner.registry.put(session, previous?.run); inner.publishSession(session); return session
  }
  return { root, spatial, core, coreClients, hosted, rpc, get server() { return server }, owner, inventory, runs, all, put,
    disconnect: async () => { await server.stop() },
    reconnect: async () => { owner.ownerInstanceId += '-renewed'; server = new AgentMuxControlServer(serverOptions); await server.start() } }
}
export async function createSpaceSessionsFixture(cleanup: Array<() => unknown | Promise<unknown>>, workspacePath = '/b/project', uploads?: (directory: string) => Uploads) {
  const remotes: AgentMuxRpcCoreClient[] = []
  const b = await coreFixture(cleanup, 'runtime-b', () => remotes)
  const d = await coreFixture(cleanup, 'runtime-d', () => [], b.server.path, uploads)
  remotes.push({ hostId: 'D-in-B', client: { forwardRpc: d.rpc.call.bind(d.rpc), subscribeRpc: d.rpc.subscribe.bind(d.rpc) } } as AgentMuxRpcCoreClient)
  const folder = await b.spatial.registerFolder({ id: 'original-b-project', hostId: 'local', name: 'B project', path: workspacePath })
  const reference = { runtimeId: b.owner.runtimeId, spaceId: folder.spaceId }
  const admit = async (hostId: string, runtimeId: string, sid: string, operationId: string, adoptedRoute?: AdoptedHostRoute, executionWorkspacePath = hostId === 'local' ? workspacePath : '/runtime-d/home') => {
    const admitted = await b.spatial.admitAgentOpen({ request: { schemaVersion: 5, requestId: operationId, operation: 'agent.open',
      content: { kind: 'new-agent', executorId: 'test-executor', ...(hostId === 'local' ? {} : { agentTarget: { hostId, runtimeId, ...(adoptedRoute ? { adoptedRoute } : {}) } }) },
      destination: { spaceId: folder.spaceId, zoneId: folder.zoneId, newTab: true }, focus: false }, agentSessionId: sid,
      execution: { hostId, runtimeId, ...(adoptedRoute ? { adoptedRoute } : {}), executorRevision: 'original-executor-revision', workspacePath: executionWorkspacePath, workspaceId: hostId === 'local' ? 'original-b-project' : null },
      ...(hostId === 'local' ? {} : { placement: { runtimeId: b.owner.runtimeId, hostId: 'local', workspacePath, workspaceId: 'original-b-project' } }), regionResource: {} })
    return admitted.record
  }
  return { b, d, reference, admit }
}

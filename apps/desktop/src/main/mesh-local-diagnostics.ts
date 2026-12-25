import type { LocalRuntimeRecoveryStatus } from '../shared/contracts.js'
import { homedir } from 'node:os'
import { dirname, sep } from 'node:path'
import { compareLocalRuntimePeers, connectAgentMuxRpc, defaultAgentMuxControlSocketPath, inspectLocalRuntimeFiles, inspectLocalFileMetadata, observeLocalDiagnostic as observe } from '@agentmux/core'
import type { MeshNetworkInspection, MeshNetworkSettings } from '@agentmux/core/mesh-network'
import type { DesktopPackageIdentity } from '../shared/client-observation.js'
import type { WorkbenchUserStateStore } from './workbench-user-state.js'
import { localMeshIdentityNamespace } from './local-mesh-namespace.js'

function visiblePath(path: string) {
  const home = homedir()
  return path.startsWith(home + sep) ? '~' + path.slice(home.length) : path
}
const peerLimit = 32
function networkSummary(snapshot: MeshNetworkInspection) {
  const { gateway, network, endpoint } = snapshot
  return {
    owner: snapshot.owner, observedAt: snapshot.observedAt, peerId: snapshot.identity?.peerId ?? null,
    source: snapshot.source, desiredRevision: snapshot.desiredRevision, activeRevision: snapshot.activeRevision,
    apply: snapshot.apply.state, applyCode: snapshot.apply.issue?.code ?? null, gateway: gateway.state,
    listener: gateway.listener ?? null, gatewayCode: gateway.issue?.code ?? null,
    endpoint: endpoint.state === 'available' ? { state: endpoint.state, serverId: endpoint.offer.serverId }
      : { state: endpoint.state, code: endpoint.issue?.code ?? null },
    network: network ? { networkId: network.networkId, state: network.state, peersTotal: network.peers.length,
      peers: network.peers.slice(0, peerLimit).map(({ peerId, state, rttMs }) => ({ peerId, state, rttMs })),
      routesTotal: network.routes.length, routes: network.routes.slice(0, peerLimit).map(({ originPeerId, serverId, hops }) => ({ originPeerId, serverId, hops })) } : null,
    coverage: snapshot.coverage
  }
}
function settingsSummary(settings: MeshNetworkSettings) {
  const c = settings.configuration, operation = settings.operation
  return { owner: settings.owner, revision: settings.revision, role: c.role, networkId: c.networkId,
    lastSave: operation && { operationId: operation.operationId, revision: operation.revision, status: operation.status, updatedAt: operation.updatedAt, code: operation.cause?.code ?? null },
    peersTotal: c.peers.length, peers: c.peers.slice(0, peerLimit).map(({ peerId, endpoints }) =>
      ({ peerId, endpoints: endpoints.slice(0, 8), endpointsTotal: endpoints.length })),
    membersTotal: c.members.length, devicePinsTotal: c.endpointAccess.allowedClientKeys.length,
    advertisedIngress: c.advertisedIngress?.slice(0, 8) ?? [] }
}

type Scope = { profile: string; socketPath: string; storePath: string; environment?: Record<string, string | undefined> }
async function inspectService(scope: Scope, signal: AbortSignal) {
  const client = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: scope.socketPath } })
  try {
    const { owner } = await client.call('runtime.owner.identity', {}, { signal })
    const { runtimeId, ownerInstanceId, availability, processId, protocolVersion, ctxmux } = owner
    const service = { runtimeId, ownerInstanceId, availability, processId, protocolVersion, ctxmux }
    const options = { signal, runtimeFence: { runtimeId, ownerInstanceId } }
    const [settings, meshSnapshot, node, resources, routes, authorityHistory] = await Promise.all([
      observe(async () => settingsSummary(await client.call('settings.mesh.inspect', { observationOnly: true }, options))),
      observe(() => client.call('mesh.inspect', {}, options)),
      observe(async () => { const p = await client.call('node.inspect', { hostId: 'local', expectedRuntimeId: runtimeId, observationOnly: true }, options)
        return { runtimeId: p.node.runtimeId, ownerInstanceId: p.node.ownerInstanceId, alias: p.node.alias, resourcesShared: p.resourcesShared, policyRevision: p.policyRevision } }),
      observe(async () => { const r = await client.call('settings.node.resources', { observationOnly: true }, options)
        return { state: r.status, runtimeId: r.node.runtimeId, observedAt: r.status === 'available' ? r.sample.observedAt : null, code: r.status === 'unavailable' ? r.code : null } }),
      observe(async () => { const r = await client.call('route.edges', { observationOnly: true }, options)
        return { runtimeId: r.identity.runtimeId, observedAt: r.observedAt, savedRelayEdges: r.edges.filter(e => e.kind === 'relay').length } }),
      observe(async () => {
        const page = await client.call('storage.authority.history', { limit: 1 }, options)
        if (page.runtimeId !== runtimeId) throw Object.assign(new Error(), { code: 'RUNTIME_OWNER_MISMATCH' })
        // The copyable report carries coverage and counts only. Full history stays with the original Unix user.
        const last = page.events[0]
        return { history: page.history, observations: page.observations, comparison: page.comparison,
          latest: last ? { kind: last.kind, purpose: last.purpose, observedAt: last.observedAt } : null }
      })
    ])
    // Inspect only configured outbound peers with no confirmed connection. Bound repeat topology reads.
    const mesh = meshSnapshot.state === 'read' ? { state: 'read', value: networkSummary(meshSnapshot.value) } : meshSnapshot
    const connected = new Set(meshSnapshot.state === 'read' ? meshSnapshot.value.network?.peers.filter(p => p.state === 'connected').map(p => p.peerId) : [])
    const candidates = settings.state === 'read' ? settings.value.peers.filter(p => p.endpoints.length && !connected.has(p.peerId)) : []
    const dial = await Promise.all(candidates.slice(0, 3).map(async ({ peerId }) => ({ peerId, observation: await observe(async () => {
      const { peerDial } = await client.call('mesh.inspect', { peerId }, options)
      return peerDial ? { lastFailure: peerDial.lastFailure, guidanceCode: peerDial.guidance?.code ?? null } : null
    }) })))
    return { owner: service, settings, mesh, node, resources, routes, authorityHistory, dial, dialCandidatesInReportedPeers: candidates.length }
  } finally { await client.dispose() }
}
async function inspectScope(scope: Scope, signal: AbortSignal) {
  const [storage, socket, live] = await Promise.all([
    inspectLocalRuntimeFiles({ stateDirectory: dirname(scope.storePath), storePath: scope.storePath }, signal),
    inspectLocalFileMetadata(scope.socketPath, signal),
    observe(() => inspectService(scope, signal))
  ])
  const diskId = storage.durableRuntimeId
  const mismatch = live.state === 'read' && diskId.state === 'read' && diskId.value && diskId.value !== live.value.owner.runtimeId
  const service = mismatch
    ? { state: 'unavailable', codes: ['RUNTIME_OWNER_MISMATCH'], observedOwner: live.value.owner }
    : live
  return { profile: visiblePath(scope.profile), socketPath: visiblePath(scope.socketPath), socket, ...storage, service }
}
type Source = {
  profile: string; storePath: string; build: DesktopPackageIdentity | null; appVersion: string | null; rendererId: string | null
  lastRecoveryCheck: { observedAt: number; result: LocalRuntimeRecoveryStatus } | null
  lastLocalRouteRead: { observedAt: number; state: 'read' | 'unavailable'; codes?: string[] } | null
  savedDevices: WorkbenchUserStateStore['meshDiagnosticSettings']
}
export async function readMeshLocalDiagnostics(source: Source, signal?: AbortSignal) {
  const collectedAt = Date.now()
  const deadline = AbortSignal.timeout(6000)
  const bounded = signal ? AbortSignal.any([signal, deadline]) : deadline
  const [original, separate, savedDevices] = await Promise.all([
    observe(() => inspectScope({ profile: source.profile, socketPath: defaultAgentMuxControlSocketPath(), storePath: source.storePath }, bounded)),
    (async () => {
      const located = await observe(() => localMeshIdentityNamespace(source.profile), bounded)
      if (located.state === 'unavailable') return located
      const scope = located.value
      return await observe(async () => {
        const directory = await inspectLocalFileMetadata(scope.profile, bounded)
        if (directory.state !== 'present') return { profile: visiblePath(scope.profile), directory }
        if (directory.kind !== 'directory' || !directory.ownedByCurrentUser || (parseInt(directory.mode, 8) & 0o077) !== 0)
          return { profile: visiblePath(scope.profile), directory, code: 'MESH_IDENTITY_DIRECTORY_UNCONFIRMED' }
        return await inspectScope(scope, bounded)
      })
    })(),
    observe(() => source.savedDevices(), bounded)
  ])
  signal?.throwIfAborted()
  const identityComparison = compareLocalRuntimePeers(original.state === 'read' ? original.value : undefined,
    separate.state === 'read' && 'meshIdentity' in separate.value ? separate.value : undefined)
  return JSON.stringify({ identityComparison, schema: 'agentmux.mesh-local-diagnostics.v1', collectedAt, finishedAt: Date.now(), build: source.build,
    appVersion: source.appVersion, rendererId: source.rendererId, original, separate, savedDevices,
    lastRecoveryCheck: source.lastRecoveryCheck, lastLocalRouteRead: source.lastLocalRouteRead }, null, 2)
}

import { createRoot } from 'react-dom/client'
import type { SettingsNavigationRequest } from '../../../src/renderer/src/components/SettingsNavigation'
import type { NodeResourceSample, NodeSettings } from '@agentmux/core/node-publishing'
import { mountThemeRuntime, updateThemeSelection } from '@agentmux/client-ui/theme'
import { SettingsPanel } from '../../../src/renderer/src/components/SettingsPanel'
import { DesktopClientUiProvider } from '../../../src/renderer/src/components/DesktopClientUiProvider'
import { useAppStore } from '../../../src/renderer/src/store'
import { api } from '../../../src/renderer/src/lib/api'
import { installWorkbenchRecoveryScenario } from './workbench-recovery'
import { meshPeerCode } from '@agentmux/core/mesh-peer-code'
import { connectionLinkUrl } from '@agentmux/relay/offer'
import type { MeshNetworkInspection, MeshNetworkSettings } from '@agentmux/core/mesh-network'
import { explainMeshDialFailure } from '../../../../../packages/core/src/mesh-connection-guidance'
import { PMO_TEAMS_TOPIC_ID, SCRATCH_WORKSPACE_ID, scratchTopicDirectoryName } from '@agentmux/host/mote-model'
import type { AppConfig } from '../../../src/shared/contracts'
import '../../../src/renderer/src/styles/index.css'
const ids = ['aa11cc22dd33ee44'.repeat(4), 'bb22dd33ee44ff55'.repeat(4), 'cc33ee44ff55aa66'.repeat(4)]
const offlinePeer = 'df77ee88aa66bb55'.repeat(4)
const peer = ids[0]!, target = 'original-mac-publisher-bf8dc3c23ab8'
const own = { peerId: peer, publicKey: 'public-key-fixture', epoch: 3 }
let settings: MeshNetworkSettings = { owner: { runtimeId: 'core-original-review', ownerInstanceId: 'instance-review' }, identity: own, revision: 'saved-8', operation: null,
 configuration: { role: 'gateway', networkId: 'work-machines', endpointAccess: { allowedClientKeys: [] }, members: [], peers: [], publishers: [], listen: { host: '127.0.0.1', port: 8444 }, advertisedIngress: [{ endpoint: 'cn1.example.com', useTls: true }] } }
const originalOffer = { v: 2 as const, serverId: target, daemonPublicKeyB64: 'Hx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8=', relay: { endpoint: 'original-edge.local:7443', useTls: true } }
let state = new URLSearchParams(location.search).get('scenario') ?? 'active'
if (['initial', 'gateway-join', 'runtime-identity', 'signed-quick-pending'].includes(state)) settings = { ...settings, configuration: { ...settings.configuration, role: 'disabled', networkId: 'my-devices', listen: undefined, advertisedIngress: [] } }
if (state === 'signed-quick-connected') settings = { ...settings, configuration: { ...settings.configuration, role: 'participant', group: { authorityPublicKey: 'fixture-issuer' }, listen: undefined, advertisedIngress: [] } }
api.ui.readLocalRuntimeRecovery = async () => state === 'runtime-identity' ? { state: 'connecting', code: 'CONTROL_UNAVAILABLE' }
  : state === 'runtime-identity-blocked' ? { state: 'blocked', code: 'IDENTITY_TARGET_UNCONFIRMED' } : { state: 'unchanged' }
api.ui.retryLocalRuntimeRecovery = () => api.ui.readLocalRuntimeRecovery()
let confirmSeparate: (() => void) | undefined
let gatewayObservation: { pending: Promise<void>; release: () => void } | undefined
function holdGatewayObservation() {
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  gatewayObservation = { pending, release }
}
function releaseGatewayObservation() {
  gatewayObservation?.release()
  gatewayObservation = undefined
}
api.ui.prepareMeshIdentity = async () => {
  await new Promise<void>(resolve => { confirmSeparate = resolve })
  state = 'gateway-join'
  settings = { ...settings, owner: { runtimeId: 'separate-review', ownerInstanceId: 'separate-process' } }
  return settings.owner
}
function observation(): MeshNetworkInspection {
 const record = (originPeerId: string, neighbors: number[], index: number) => ({ version: 1 as const, networkId: 'work-machines', originPeerId, epoch: 3, revision: 8, signature: 'fixture', publishers: index === 2 ? [{ serverId: target, generation: 'generation-original' }] : [], advertisedIngress: [], neighbors: neighbors.map(n => ({ peerId: ids[n]!, peerEpoch: 3, connectionId: `link-${Math.min(index,n)}-${Math.max(index,n)}`, rttMs: 23 })) })
 return { owner: settings.owner, identity: own, source: 'managed', desiredRevision: settings.revision, activeRevision: state === 'failure' ? 'saved-8' : settings.revision, apply: state === 'failure' ? { state: 'unavailable', issue: { code: 'EADDRINUSE', message: 'The new listener address is already in use. The previous listener remains active.' } } : { state: 'active' }, gateway: { state: 'listening', listener: { host: '127.0.0.1', port: 8444, protocol: 'http' } } as never,
 network: { protocol: 1, state: 'active', networkId: 'work-machines', identity: own, peers: state === 'gateway-join' ? [] : [{ peerId: ids[1]!, state: 'connected', connectionId: 'link-0-1', rttMs: 23 }], records: [record(peer,[1],0),record(ids[1]!,[0,2],1),record(ids[2]!,[1],2)], routes: [{ serverId: target, originPeerId: ids[2]!, publisherGeneration: 'generation-original', path: ids, hops: 2, rttMs: 46, advertisedIngress: [] }], circuits: [] },
 endpoint: state === 'endpoint' ? { state: 'available', offer: originalOffer } : { state: 'not-provided' }, observedAt: Date.now(), coverage: { configuredOrigins: 3, observedOrigins: 3, complete: true } }
}
api.mesh.call = (async (method: string, params: any) => {
 if (state === 'runtime-identity' || state === 'runtime-identity-blocked') throw Error('The original Runtime identity is unavailable.')
 if (state === 'unavailable') throw Object.assign(Error('This original Core has no durable Mesh settings owner.'), { code: 'MESH_OWNER_UNAVAILABLE' })
 if (state === 'settings-error' && method === 'settings.mesh.inspect') throw Error('The original settings reader is unavailable. The authenticated network is still observed.')
 if (method === 'mesh.inspect') {
  await gatewayObservation?.pending
  const result = observation()
  if ((state === 'signed-mesh-group' || state === 'signed-quick-connected') && result.network) {
    result.network.membership = { revision: 2, validUntil: Date.now() + 60_000, members: [...ids, offlinePeer] }
    result.network.routes[0]!.endpoint = { runtimeId: 'confirmed-node', daemonPublicKeyB64: originalOffer.daemonPublicKeyB64 }
    result.endpoint = { state: 'available', offer: originalOffer }
  }
  if ((state === 'mesh-device-directory' || state === 'mesh-geography-overlay' || state === 'signed-mesh-group') && result.network) result.network.publishedNodes = [
    { peerId: peer, viaPeerId: peer, runtimeId: result.owner.runtimeId, displayName: 'SampleNode', location: null },
    { peerId: ids[1]!, viaPeerId: ids[1]!, runtimeId: 'confirmed-gateway', displayName: 'LAB-W01', location: null },
    { peerId: ids[2]!, viaPeerId: ids[1]!, runtimeId: 'confirmed-node', displayName: 'LAB-E01', location: null },
  ]
  if ((state === 'mesh-geography-overlay' || state === 'signed-mesh-group') && result.network?.publishedNodes) {
    result.network.publishedNodes[0]!.location = { latitude: 22.3, longitude: 114.1, label: 'Hong Kong', source: 'public-egress', accuracyKm: 100 }
    result.network.publishedNodes[1]!.location = { latitude: 31.2, longitude: 121.5, label: 'Shanghai', source: 'public-egress', accuracyKm: 100 }
    result.network.publishedNodes[2]!.location = { latitude: 1.35, longitude: 103.8, label: 'Singapore', source: 'site' }
  }
  if (params.target) result.owner = { runtimeId: params.target.expectedRuntimeId, ownerInstanceId: 'managed-gateway-instance' }
  if (params.peerId) {
   const endpoint = settings.configuration.peers.find(peer => peer.peerId === params.peerId)?.endpoints[0]
   const lastFailure = state === 'gateway-join' && endpoint
    ? { endpoint, stage: 'websocket-upgrade' as const, httpStatus: 403, observedAt: Date.now() } : null
   result.peerDial = { peerId: params.peerId, lastFailure, guidance: lastFailure ? explainMeshDialFailure(lastFailure) : null }
  }
  return settings.configuration.role === 'disabled' ? { ...result, apply: { state: 'disabled' }, gateway: { state: 'disabled' }, network: null, coverage: { configuredOrigins: 0, observedOrigins: 0, complete: true } } : result
 }
 if (method === 'mesh.group.inspect') {
  const identity = settings.identity, owner = settings.owner
  if (state === 'signed-quick-pending') return { owner, identity, group: null,
    localJoin: { networkId: 'work-machines', operationId: 'fixture-application', status: 'pending' } }
  if (state === 'signed-quick-connected') return { owner, identity, group: {
    authorityPublicKey: 'fixture-issuer', issuer: false, pending: [], approved: [], directory: {
      networkId: 'work-machines', revision: 2, validUntil: Date.now() + 60_000, signature: 'fixture-directory', members: [...ids, offlinePeer].map(peerId => ({ peerId, publicKey: 'fixture-member' }))
    }
  } }
  return { owner, identity, group: null }
 }
 if (method === 'settings.mesh.inspect') return params.target ? { ...settings, owner: { runtimeId: params.target.expectedRuntimeId, ownerInstanceId: 'managed-gateway-instance' } } : settings
 if (method === 'mesh.link') { const offer = { ...params.offer, relay: { endpoint: 'cn1.example.com', useTls: true } }; return { offer, url: connectionLinkUrl('https://cn1.example.com', offer), observation: { owner: settings.owner, identity: own, activeRevision: 'saved-8', observedAt: Date.now(), route: observation().network!.routes[0], ingress: offer.relay } } }
 if (method === 'settings.mesh.configure') {
  settings = { ...settings, revision: 'saved-9', configuration: params.configuration, operation: { operationId: params.operationId, expectedRevision: params.expectedRevision, revision: 'saved-9', status: 'confirmed', updatedAt: Date.now() } }
  return { settings, diskDurability: 'confirmed' }
 }
 throw Error('This visual fixture does not simulate access links. Real Core coverage is recorded separately.')
}) as typeof api.mesh.call
mountThemeRuntime(window, { appAppearance: 'dark' })
const savedHosts: AppConfig['hosts'] = [{ id: 'local', kind: 'local', label: 'This Mac' }, { id: 'studio', kind: 'ssh', label: state === 'workflow-gateway' ? 'Office gateway' : 'Studio', runtimeId: 'managed-gateway', hostname: 'studio.invalid', transport: 'tailcat', tailcat: { address: 'studio-private', keyFile: 'studio-key' } }]
const fixtureConfig = { version: 9, hosts: savedHosts, executors: {}, workspaces: [], appearance: { terminalTheme: 'graphite' }, browser: { toolbar: {} } } as unknown as AppConfig
useAppStore.setState({ config: fixtureConfig, sessions: [], meshSettingsDrafts: {}, meshGatewayCode: '' })
function showHosts(localOnly: boolean) {
 const current = useAppStore.getState().config!
 useAppStore.setState({ config: { ...current, hosts: localOnly ? savedHosts.slice(0, 1) : savedHosts } })
}
const reviewCases: Record<string, SettingsNavigationRequest> = {
  providers: { section: 'agents', field: 'providers' },
  executor: { section: 'agents', field: 'executors' },
  host: { section: 'hosts', field: 'connection', hostId: 'studio' },
  incoming: { section: 'hosts', field: 'incoming', hostId: 'local' },
  mesh: { section: 'hosts', field: 'mesh-configuration' },
  node: { section: 'network-node' },
  remote: { section: 'remote-execution', field: 'prepare' }
}
const render = (request?: SettingsNavigationRequest) => createRoot(document.getElementById('root')!).render(
  <DesktopClientUiProvider><div className="mesh-review-shell">
    <SettingsPanel onClose={() => {}} initialSection={request?.section ?? 'hosts'} navigationRequest={request} />
    <footer className="mesh-review-footer">Visual review fixture · production Settings and theme · controlled observations</footer>
  </div></DesktopClientUiProvider>)
let allDeviceCarriersUnavailable = false
async function mountInputReview() {
  const config = await api.config.get()
  const hosts: AppConfig['hosts'] = [
    { id: 'local', kind: 'local', label: 'This Mac', tailcat: { enabled: true, keyFile: 'review-host-key', allowedClients: [] } },
    { id: 'studio', kind: 'ssh', label: 'Studio Mac', hostname: 'studio.invalid', runtimeId: 'managed-gateway',
      user: 'reviewer', port: 2222, transport: 'ssh' }
  ]
  const node = { runtimeId: 'fixture-node-runtime', ownerInstanceId: 'fixture-node-process', alias: 'studio-review' }
  const policy: NodeSettings = { node, policyRevision: 'fixture-policy', operation: null,
    policy: { alias: node.alias, shareResources: true, allowedPaths: ['/workspace/shared', '/workspace/review'],
      deniedPaths: ['/workspace/shared/private'], defaultPath: '/workspace/shared' } }
  api.nodePublishing.call = async method => (method === 'node.resources'
    ? { node, status: 'withheld' }
    : { node, policyRevision: policy.policyRevision, resourcesShared: true, roots: [], landing: null }) as never
  api.nodePublishing.owner = async () => structuredClone(policy) as never
  const unobserved = { state: 'unavailable', message: 'Service observations are outside this visual fixture.', readAt: Date.now() }
  api.hosts.inspect = async host => ({
    routeHostId: host.id, configuration: host, requestedAt: unobserved.readAt, completedAt: unobserved.readAt, owner: unobserved, nativeIdentity: unobserved, diagnostics: unobserved, resources: unobserved,
    tailcat: { state: 'listening', address: 'private-review-credential' }
  }) as never
  useAppStore.setState({ config: { ...config, hosts }, providerCatalog: await api.providers.list() })
  if (state.startsWith('local-node-')) {
    const available = api.nodePublishing.call
    api.nodePublishing.call = async (...args) => {
      if (state !== 'local-node-healthy') throw Error('Original Node unavailable')
      return available(...args)
    }
    api.ui.readLocalRuntimeRecovery = async () => state === 'local-node-healthy' ? { state: 'unchanged' }
      : state === 'local-node-connecting' ? { state: 'connecting' } : { state: 'connecting', code: 'CONTROL_UNAVAILABLE' }
    api.ui.retryLocalRuntimeRecovery = async () => {
      await new Promise(resolve => setTimeout(resolve, 1700))
      state = 'local-node-healthy'
      return { state: 'restored' }
    }
    render({ section: 'network-node' })
    return
  }
  if (state === 'mesh-geography-overlay') {
    const colocated = ['LAB-W02', 'LAB-W03', 'LAB-W04', 'LAB-E02'].map((label, index): AppConfig['hosts'][number] => ({
      id: `farm-${index}`, kind: 'ssh', label, hostname: `farm-${index}.invalid`,
    }))
    const other = Array.from({ length: 8 }, (_, index): AppConfig['hosts'][number] => ({
      id: `unknown-${index}`, kind: 'ssh', label: `Workshop ${index + 1}`, hostname: `workshop-${index}.invalid`,
    }))
    useAppStore.setState({ config: { ...config, hosts: [...hosts, ...other, ...colocated],
      meshMapLocations: { 'farm-0': '31.2, 121.5', 'farm-1': '31.2, 121.5', 'farm-2': '31.2, 121.5', 'farm-3': '1.35, 103.8' } } })
  } else if (state === 'mesh-device-pairing') {
    const paired = { ...originalOffer, serverId: 'paired-publisher', relay: { endpoint: 'gateway.example', useTls: true } }
    const unconfirmed = { ...originalOffer, serverId: 'unconfirmed-publisher', relay: { endpoint: 'another-gateway.example', useTls: true } }
    const link = connectionLinkUrl('https://gateway.example', paired)
    useAppStore.setState({ meshDeviceLinks: { draft: '', saved: [link, connectionLinkUrl('https://another-gateway.example', unconfirmed)] } })
    api.hostRoutes.call = async () => ({ edges: [] }) as never
    api.nodePublishing.owner = async () => { throw Error('Resource connection unavailable') }
    api.nodePublishing.call = async () => { throw Error('Resource connection unavailable') }
    api.nodePublishing.readDevice = async request => request.link === link && request.method === 'node.inspect'
      ? { node: { runtimeId: 'managed-gateway', ownerInstanceId: 'paired-original', alias: 'studio-mac', displayName: 'Studio Mac' } } as never : null
  } else if (state === 'mesh-device-directory') {
    const identity = { runtimeId: settings.owner.runtimeId, publicKey: 'fixture-route-key', fingerprint: 'fixture-route-fingerprint' }
    api.hostRoutes.call = async () => ({ identity, actor: { source: identity, kind: 'user', id: 'visual-review' }, observedAt: Date.now(),
      edges: [
        { edgeId: 'studio-relay', kind: 'relay', label: 'Studio gateway', runtimeId: 'managed-gateway' },
        { edgeId: 'studio-backup-relay', kind: 'relay', label: 'Backup gateway', runtimeId: 'managed-gateway' },
      ] }) as never
    const originalCall = api.nodePublishing.call
    const nodeFor = (hostId: string) => ({
      runtimeId: hostId === 'studio' ? 'managed-gateway' : `resources-${hostId}`,
      ownerInstanceId: 'resource-sample-instance', alias: hostId,
    })
    api.nodePublishing.call = async (method, input, signal) => {
      if (method === 'node.inspect' || method === 'node.resources') {
        const hostId = 'hostId' in input ? input.hostId : 'local'
        return { node: nodeFor(hostId), policyRevision: policy.policyRevision, status: 'withheld' } as never
      }
      return await originalCall(method, input, signal)
    }
    const samples = new Map<string, number>()
    const observedAt = Date.now() - 60_000
    api.nodePublishing.owner = async (target, method) => {
      const hostId = target.hostId
      const node = target.separateMeshIdentity
        ? { ...nodeFor(hostId), runtimeId: target.expectedRuntimeId, displayName: 'SampleNode' }
        : nodeFor(hostId)
      if (method !== 'settings.node.resources') return structuredClone(target.separateMeshIdentity
        ? { ...policy, node, policy: { ...policy.policy, displayName: 'SampleNode', shareMeshProfile: true } } : policy) as never
      if (hostId === 'datacenter') return { node, policyRevision: policy.policyRevision, status: 'withheld' } as never
      const step = (samples.get(hostId) ?? 0) + 1, local = hostId === 'local'
      samples.set(hostId, step)
      const sample: NodeResourceSample = { node, policyRevision: policy.policyRevision, processId: 4832, observedAt: observedAt + step * 1000,
        system: { state: 'available', value: { platform: 'darwin', architecture: 'arm64', uptimeSeconds: local ? 67400 : 193482 } },
        cpu: { state: 'available', value: { logicalCpus: local ? 8 : 10, userMs: (local ? 140 : 290) * step,
          niceMs: 0, systemMs: 50 * step, idleMs: (local ? 810 : 660) * step, irqMs: 0, loadAverage: [1, 2, 3] } },
        memory: { state: 'available', value: { totalBytes: (local ? 24 : 32) * 1024 ** 3, freeBytes: (local ? 14 : 12) * 1024 ** 3 } },
        filesystem: { state: 'available', value: { root: null, totalBytes: 980 * 1024 ** 3, availableBytes: (local ? 577 : 334) * 1024 ** 3 } },
        process: { state: 'available', value: { cpuUserMicros: 1000 * step, cpuSystemMicros: 50 * step, rssBytes: 118 * 1024 ** 2,
          heapUsedBytes: 1, heapTotalBytes: 2, externalBytes: 1, uptimeSeconds: 100 } },
      }
      return { node, policyRevision: sample.policyRevision, status: 'available', sample } as never
    }
    const relay = { v: 2 as const, serverId: 'review-remote-device', daemonPublicKeyB64: 'Hx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8=', relay: { endpoint: 'gateway.example', useTls: true } }
    const url = connectionLinkUrl('https://gateway.example', relay)
    useAppStore.setState(current => ({ config: { ...current.config!, hosts: [...hosts,
      { id: 'datacenter', kind: 'ssh', label: 'Compute host, Singapore', hostname: '', transport: 'tailcat', tailcat: { address: 'review-tailcat', keyFile: 'review-key' } }] },
      meshDeviceLinks: { draft: '', saved: [url] } }))
    const relayNode = { runtimeId: 'relay-review-runtime', ownerInstanceId: 'relay-original', alias: 'Workshop Mac' }
    api.nodePublishing.readDevice = async request => (request.method === 'node.inspect' ? { node: relayNode }
      : { node: relayNode, policyRevision: policy.policyRevision, status: 'withheld' }) as never
    api.ui.openMeshDevice = async target => {
      if (typeof target === 'object' && 'candidates' in target && allDeviceCarriersUnavailable) return {
        unavailable: 'The saved connections could not confirm the original workface. Try an individual connection from Devices.',
        failures: [{ candidate: 0, phase: 'transport', outcome: 'failed' }, { candidate: 1, phase: 'workface-access', outcome: 'failed' }],
      }
      if (typeof target === 'object' && 'candidates' in target) return {
        runtimeId: target.expectedRuntimeId, candidate: 1, failures: [{ candidate: 0, phase: 'transport', outcome: 'failed' }]
      }
      throw Error('This Mac’s device key needs approval. Ask the owner to approve it in Mesh.')
    }
  }
  render(reviewCases[new URLSearchParams(location.search).get('case') ?? ''])
}
const workflowCode = meshPeerCode({ identity: { peerId: ids[1]!, publicKey: 'fixture-public-peer', epoch: 1 }, configuration: { ...settings.configuration, networkId: 'work-machines', advertisedIngress: [{ endpoint: 'gateway.example', useTls: true }] } })
const workflowDeviceCode = meshPeerCode({ identity: { peerId: ids[2]!, publicKey: 'fixture-device-public-peer', epoch: 1 }, configuration: settings.configuration }, false)
if (state.startsWith('local-node-') || state === 'settings-inputs' || state === 'cluster-settings' || state === 'mesh-device-directory' || state === 'mesh-device-pairing' || state === 'mesh-geography-overlay') void mountInputReview()
else if (state.startsWith('workbench-recovery-')) {
  installWorkbenchRecoveryScenario(state)
  render({ section: 'overview' })
}
else if (new URLSearchParams(location.search).has('local-diagnostics')) {
  api.ui.readMeshLocalDiagnostics = async () => JSON.stringify({ fixture: true, observed: state })
  api.ui.writeClipboardText = async () => {}
  render(state === 'runtime-identity' ? { section: 'network-node', field: 'mesh-configuration' } : { section: 'hosts' })
}
else if (state === 'remote-landing') render({ section: 'remote-execution', field: 'prepare' })
else if (state === 'gateway-join') void useAppStore.getState().initialize().then(() => {
  const scratch = { id: SCRATCH_WORKSPACE_ID, hostId: 'local', name: 'Motes', path: '/review/motes' } as AppConfig['workspaces'][number]
  const topics = [PMO_TEAMS_TOPIC_ID, 'launcher:network-helper'].map((id, index) => {
    const directoryPath = scratchTopicDirectoryName(id)
    return { id, title: index ? 'Network helper' : 'Mote', summary: '', collaborators: [], kind: 'mote' as const,
      directoryPath, topicPath: directoryPath + '/topic.md', soul: { path: directoryPath + '/SOUL.md', content: 'Helper', version: 'v1' } }
  })
  useAppStore.setState({ config: { ...fixtureConfig, workspaces: [scratch] }, meshSettingsDrafts: {}, meshGatewayCode: '',
    scratchTopicSnapshots: { [scratch.id]: { scope: JSON.stringify([scratch.hostId, scratch.path]), revision: 0, reading: false, error: null, topics } },
    refreshScratchTopics: async () => {} })
  render()
})
else render()
Object.assign(window, { meshFixture: { originalOffer, workflowCode, workflowDeviceCode, confirmSeparate: () => confirmSeparate?.(), seedGatewayCode: () => useAppStore.setState({ meshGatewayCode: workflowCode ?? '' }), confirmGateway: () => { state = 'gateway-connected' }, holdGatewayObservation, releaseGatewayObservation, endpoint: () => { state = 'endpoint' }, localOnly: () => showHosts(true), allHosts: () => showHosts(false), theme: (mode: 'dark' | 'light') => updateThemeSelection({ appAppearance: mode }), failDeviceCarriers: (value: boolean) => { allDeviceCarriersUnavailable = value }, failure: () => { state = 'failure'; settings = { ...settings, revision: 'saved-9' } } } })
Object.assign((window as unknown as { meshFixture: object }).meshFixture, {
  selectSeparateNode: () => useAppStore.setState({ meshGatewayRuntimeId: settings.owner.runtimeId }),
})

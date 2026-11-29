import { isAbsolute } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { parseConnectionOffer, parseConnectionOfferUrl, type ConnectionOffer } from '@agentmux/relay/offer'
import { parseRelayGatewayConfiguration, parseRelayMeshEndpoint, parseRelayMeshRoute, parseRelayMeshObservation, parseRelayMeshDialFailure, relayMeshPeerId } from '@agentmux/relay/gateway'
import type { RelayPublisherGrant, RelayMeshConfiguration, RelayMeshDialFailure, RelayMeshObservation, RelayMeshRoute } from '@agentmux/relay'
import { AgentMuxError } from './errors.js'
import { rpcRecord, rpcString } from './rpc-data.js'
import { parseAgentMuxRelayInspection } from './public-rpc-relay-gateway.js'
import type { AgentMuxRelayGatewayObservation } from './public-rpc-relay-contract.js'
import { MESH_GROUP_METHODS, isMeshGroupMethod, parseMeshGroupParams, parseMeshGroupResult, parseMeshGroupTrust,
  type MeshGroupParams, type MeshGroupResults, type MeshGroupTrust } from './mesh-group-rpc.js'
import type { MeshConnectionGuidance } from './mesh-connection-guidance.js'

/** Network roles do not grant Node publication, Runtime or device permissions. */
export type MeshNetworkConfiguration = Pick<RelayMeshConfiguration, 'networkId' | 'members' | 'peers' | 'advertisedIngress'> & {
  group?: MeshGroupTrust
  role: 'disabled' | 'participant' | 'gateway'
  endpointAccess: { allowedClientKeys: readonly string[] }
  publishers: readonly RelayPublisherGrant[]
  listen?: { host: string; port: number; tls?: { keyPath: string; certPath: string } }
}
export type MeshPublicIdentity = { peerId: string; publicKey: string; epoch: number }
export type MeshOwner = { runtimeId: string; ownerInstanceId: string }
export type MeshDeviceApproval = {
  authorityPublicKey: string; peerId: string; runtimeId: string; epoch: number; revision: number; keyFingerprint: string
}
export type MeshOwnerTarget = { hostId: string; expectedRuntimeId: string; expectedOwnerInstanceId?: string }
export type MeshSelected = { target?: MeshOwnerTarget; domain?: string }
export type MeshSaveOperation = { operationId: string; expectedRevision: string; revision: string; status: 'confirmed' | 'unknown'; updatedAt: number; cause?: { code: string; message: string } }
export type MeshNetworkSettings = { owner: MeshOwner; domain?: string; identity: MeshPublicIdentity | null; revision: string; configuration: MeshNetworkConfiguration; operation: MeshSaveOperation | null }
export type MeshApplyObservation = { state: 'disabled' | 'starting' | 'active' | 'unavailable'; issue?: { code: string; message: string } }
export type MeshNetworkSummary = { domain: string; role: MeshNetworkConfiguration['role']; mode: 'manual' | 'signed'; apply: MeshApplyObservation }
export type MeshNetworkList = { owner: MeshOwner; originalDomain?: string; networks: MeshNetworkSummary[]; issues?: { code: string; message: string }[] }
export type MeshEndpointObservation = { state: 'not-provided' | 'starting' | 'unavailable'; issue?: { code: string; message: string } } | { state: 'available'; offer: ConnectionOffer }
export type MeshNetworkInspection = {
  owner: MeshOwner; domain?: string; identity: MeshPublicIdentity | null; desiredRevision: string | null; activeRevision: string | null
  source: 'none' | 'static' | 'managed'; apply: MeshApplyObservation; gateway: AgentMuxRelayGatewayObservation
  network: RelayMeshObservation | null; endpoint: MeshEndpointObservation; observedAt: number
  peerDial?: MeshPeerDial
  /** Coverage is only the configured origin advertisements, never fleet/Native health. */
  coverage: { configuredOrigins: number; observedOrigins: number; complete: boolean }
}
export type MeshPeerDial = { peerId: string; lastFailure: RelayMeshDialFailure | null; guidance: MeshConnectionGuidance | null }
export type MeshNetworkLink = { offer: ConnectionOffer; url: string; observation: {
  owner: MeshOwner; domain?: string; identity: MeshPublicIdentity; activeRevision: string; observedAt: number
  route: RelayMeshRoute; ingress: { endpoint: string; useTls: boolean }
} }
export const MESH_NETWORK_METHODS = { ...MESH_GROUP_METHODS, 'settings.mesh.inspect': 'short', 'settings.mesh.configure': 'long', 'mesh.networks': 'short', 'mesh.inspect': 'short', 'mesh.link': 'short' } as const
export type MeshNetworkMethod = keyof typeof MESH_NETWORK_METHODS
export type MeshNetworkParams = MeshGroupParams & {
  'settings.mesh.inspect': MeshSelected & { operationId?: string; observationOnly?: true }
  'settings.mesh.configure': MeshSelected & { expectedRevision: string; operationId: string; configuration: MeshNetworkConfiguration; deviceApproval?: MeshDeviceApproval }
  'mesh.networks': { target?: MeshOwnerTarget }
  'mesh.inspect': MeshSelected & { peerId?: string; deviceAccess?: true }
  'mesh.link': MeshSelected & { offer: ConnectionOffer; ingress?: ConnectionOffer['relay'] }
}
export type MeshNetworkResults = MeshGroupResults & {
  'settings.mesh.inspect': MeshNetworkSettings
  'settings.mesh.configure': { settings: MeshNetworkSettings; diskDurability: 'confirmed' | 'unknown' }
  'mesh.networks': MeshNetworkList
  'mesh.inspect': MeshNetworkInspection
  'mesh.link': MeshNetworkLink
}
export type MeshNetworkPort = { call<M extends MeshNetworkMethod>(method: M, input: MeshNetworkParams[M], current?: () => Promise<void>): Promise<MeshNetworkResults[M]> }
export const isMeshNetworkMethod = (method: unknown): method is MeshNetworkMethod => typeof method === 'string' && Object.hasOwn(MESH_NETWORK_METHODS, method)
/** The owner attaches this only before dispatching a configuration replacement. */
export function meshConfigurationNotApplied(error: unknown): AgentMuxError {
  const original = error instanceof AgentMuxError ? error : undefined
  return new AgentMuxError(original?.message ?? 'Mesh save preparation failed before a configuration replacement was dispatched.', original?.code ?? 'MESH_SAVE_PREPARATION_UNAVAILABLE', original?.detail, { disposition: 'not_applied', confirmedInputBytes: null }, original?.logId, original?.creationFailure, original?.storageFailure, original?.executionFailure)
}
const invalid = (): never => { throw new AgentMuxError('Mesh network data is malformed or belongs to another original operation.', 'CONTROL_PROTOCOL_ERROR') }
function count(value: unknown, minimum = 0): number { if (!Number.isSafeInteger(value) || Number(value) < minimum) invalid(); return Number(value) }
function list(value: unknown): unknown[] { if (!Array.isArray(value)) invalid(); return value as unknown[] }
function owner(value: unknown): MeshOwner { const p = rpcRecord(value, ['runtimeId', 'ownerInstanceId']); return { runtimeId: rpcString(p.runtimeId, 'Original Runtime'), ownerInstanceId: rpcString(p.ownerInstanceId, 'Original Core instance') } }
function identity(value: unknown): MeshPublicIdentity | null {
  if (value === null) return null
  const p = rpcRecord(value, ['peerId', 'publicKey', 'epoch']), publicKey = rpcString(p.publicKey, 'Mesh public key')
  if (relayMeshPeerId(publicKey) !== p.peerId) invalid()
  return { peerId: rpcString(p.peerId, 'Mesh peer'), publicKey, epoch: count(p.epoch) }
}
function issue(value: unknown) { const p = rpcRecord(value, ['code', 'message']); return { code: rpcString(p.code, 'Mesh issue'), message: rpcString(p.message, 'Mesh issue detail') } }
function applyObservation(value: unknown): MeshApplyObservation {
  const a = rpcRecord(value, ['state', 'issue'])
  if (a.state !== 'disabled' && a.state !== 'starting' && a.state !== 'active' && a.state !== 'unavailable' || (a.state === 'unavailable') !== (a.issue !== undefined)) return invalid()
  return { state: a.state, ...(a.issue === undefined ? {} : { issue: issue(a.issue) }) }
}
export function meshResultDomain(value: unknown, expected?: string): { domain?: string } {
  const domain = value === undefined ? undefined : rpcString(value, 'Observed Mesh domain')
  if (expected !== undefined && domain !== expected) return invalid()
  return domain === undefined ? {} : { domain }
}
export function defaultMeshNetworkConfiguration(networkId = 'default'): MeshNetworkConfiguration { return { role: 'disabled', endpointAccess: { allowedClientKeys: [] }, networkId, members: [], peers: [], advertisedIngress: [], publishers: [] } }
export function parseMeshNetworkConfiguration(value: unknown): MeshNetworkConfiguration {
  const p = rpcRecord(value, ['role', 'endpointAccess', 'networkId', 'members', 'peers', 'advertisedIngress', 'publishers', 'listen', 'group'])
  if (p.role !== 'disabled' && p.role !== 'participant' && p.role !== 'gateway') invalid()
  const access = rpcRecord(p.endpointAccess, ['allowedClientKeys'])
  const allowedClientKeys = list(access.allowedClientKeys).map(value => { const key = rpcString(value, 'Original allowed device public key'), bytes = Buffer.from(key, 'base64'); if (bytes.length !== 32 || bytes.toString('base64') !== key) invalid(); return key })
  if (new Set(allowedClientKeys).size !== allowedClientKeys.length) invalid()
  const members = list(p.members).map(value => { const m = rpcRecord(value, ['peerId', 'publicKey']), publicKey = rpcString(m.publicKey, 'Mesh member public key'); if (relayMeshPeerId(publicKey) !== m.peerId) invalid(); return { peerId: rpcString(m.peerId, 'Mesh member'), publicKey } })
  const group = p.group === undefined ? undefined : parseMeshGroupTrust(p.group)
  const pins = new Set(members.map(member => member.peerId))
  if (pins.size !== members.length || group && members.length) invalid()
  const peers = list(p.peers).map(value => { const peer = rpcRecord(value, ['peerId', 'endpoints']), peerId = rpcString(peer.peerId, 'Mesh peer'); if (group ? !/^[0-9a-f]{64}$/u.test(peerId) : !pins.has(peerId)) invalid(); return { peerId, endpoints: list(peer.endpoints).map(parseRelayMeshEndpoint) } })
  if (new Set(peers.map(peer => peer.peerId)).size !== peers.length) invalid()
  const advertisedIngress = p.advertisedIngress === undefined ? [] : list(p.advertisedIngress).map(parseRelayMeshEndpoint)
  const publishers = parseRelayGatewayConfiguration({ port: 0, publishers: p.publishers }).publishers
  let listen: MeshNetworkConfiguration['listen']
  if (p.listen !== undefined) {
    const l = rpcRecord(p.listen, ['host', 'port', 'tls']), host = rpcString(l.host, 'Mesh listener'), port = count(l.port)
    if (port > 65535 || p.role !== 'gateway') invalid()
    let tls: NonNullable<typeof listen>['tls']
    if (l.tls !== undefined) { const t = rpcRecord(l.tls, ['keyPath', 'certPath']), keyPath = rpcString(t.keyPath, 'Original TLS key path'), certPath = rpcString(t.certPath, 'Original TLS certificate path'); if (!isAbsolute(keyPath) || !isAbsolute(certPath)) invalid(); tls = { keyPath, certPath } }
    listen = { host, port, ...(tls ? { tls } : {}) }
  }
  if (p.role !== 'gateway' && advertisedIngress.length) invalid()
  return { role: p.role as MeshNetworkConfiguration['role'], endpointAccess: { allowedClientKeys }, networkId: rpcString(p.networkId, 'Mesh network'), members, peers, advertisedIngress, publishers, ...(listen ? { listen } : {}), ...(group ? { group } : {}) }
}
export function parseMeshNetworkParams<M extends MeshNetworkMethod>(method: M, value: unknown): MeshNetworkParams[M] {
  const groupFields = ['target', 'domain', 'operationId', 'peerId', 'expectedRevision', 'configuration', 'invitation', 'validUntil', 'networkId', 'runtimeId', 'serverId', 'daemonPublicKeyB64']
  const p = rpcRecord(value, isMeshGroupMethod(method) ? groupFields : ['target', ...(method === 'mesh.networks' ? [] : ['domain']),
    ...(method === 'settings.mesh.configure' ? ['expectedRevision', 'operationId', 'configuration', 'deviceApproval'] : method === 'settings.mesh.inspect' ? ['operationId', 'observationOnly'] : method === 'mesh.link' ? ['offer', 'ingress'] : method === 'mesh.inspect' ? ['peerId', 'deviceAccess'] : [])])
  let target: MeshOwnerTarget | undefined
  if (p.target !== undefined) {
    const route = rpcRecord(p.target, ['hostId', 'expectedRuntimeId', 'expectedOwnerInstanceId'])
    target = { hostId: rpcString(route.hostId, 'Exact saved Mesh Host'), expectedRuntimeId: rpcString(route.expectedRuntimeId, 'Expected original Mesh Runtime'),
      ...(route.expectedOwnerInstanceId === undefined ? {} : { expectedOwnerInstanceId: rpcString(route.expectedOwnerInstanceId, 'Expected Mesh Core instance') }) }
  }
  const domain = p.domain === undefined ? undefined : rpcString(p.domain, 'Selected Mesh domain')
  const selected: MeshSelected = { ...(target ? { target } : {}), ...(domain === undefined ? {} : { domain }) }
  if (isMeshGroupMethod(method)) return parseMeshGroupParams(method, p, selected) as MeshNetworkParams[M]
  if (method === 'settings.mesh.configure') {
    const configuration = parseMeshNetworkConfiguration(p.configuration)
    if (domain !== undefined && configuration.networkId !== domain) invalid()
    const deviceApproval = p.deviceApproval === undefined ? undefined : parseMeshDeviceApproval(p.deviceApproval)
    return { ...selected, expectedRevision: rpcString(p.expectedRevision, 'Original Mesh revision'), operationId: rpcString(p.operationId, 'Original Mesh save'), configuration, ...(deviceApproval ? { deviceApproval } : {}) } as MeshNetworkParams[M]
  }
  if (method === 'settings.mesh.inspect') {
    if (p.observationOnly !== undefined && p.observationOnly !== true) invalid()
    return { ...selected, ...(p.operationId === undefined ? {} : { operationId: rpcString(p.operationId, 'Original Mesh save') }),
      ...(p.observationOnly === true ? { observationOnly: true } : {}) } as MeshNetworkParams[M]
  }
  if (method === 'mesh.link') return { ...selected, offer: parseConnectionOffer(p.offer), ...(p.ingress === undefined ? {} : { ingress: parseRelayMeshEndpoint(p.ingress) }) } as MeshNetworkParams[M]
  if (method === 'mesh.inspect') {
    const peerId = p.peerId === undefined ? undefined : rpcString(p.peerId, 'Selected outbound Mesh peer')
    if (peerId !== undefined && !/^[0-9a-f]{64}$/u.test(peerId) || p.deviceAccess !== undefined && p.deviceAccess !== true) invalid()
    return { ...selected, ...(peerId ? { peerId } : {}), ...(p.deviceAccess ? { deviceAccess: true } : {}) } as MeshNetworkParams[M]
  }
  return selected as MeshNetworkParams[M]
}
export function parseMeshDeviceApproval(value: unknown): MeshDeviceApproval {
  const p = rpcRecord(value, ['authorityPublicKey', 'peerId', 'runtimeId', 'epoch', 'revision', 'keyFingerprint'])
  const authorityPublicKey = rpcString(p.authorityPublicKey, 'Original Mesh authority key')
  const peerId = rpcString(p.peerId, 'Original Mesh peer'), keyFingerprint = rpcString(p.keyFingerprint, 'Original device key fingerprint')
  relayMeshPeerId(authorityPublicKey)
  if (!/^[0-9a-f]{64}$/u.test(peerId) || !/^sha256:[0-9a-f]{64}$/u.test(keyFingerprint)) invalid()
  return { authorityPublicKey, peerId, keyFingerprint, runtimeId: rpcString(p.runtimeId, 'Original device Runtime'),
    epoch: count(p.epoch, 1), revision: count(p.revision, 1) }
}
function settings(value: unknown, expectedDomain?: string): MeshNetworkSettings {
  const p = rpcRecord(value, ['owner', 'domain', 'identity', 'revision', 'configuration', 'operation'])
  let operation: MeshSaveOperation | null = null
  if (p.operation !== null) { const o = rpcRecord(p.operation, ['operationId', 'expectedRevision', 'revision', 'status', 'updatedAt', 'cause']); if (o.status !== 'confirmed' && o.status !== 'unknown' || o.status === 'confirmed' && o.cause !== undefined) invalid(); operation = { operationId: rpcString(o.operationId, 'Mesh save'), expectedRevision: rpcString(o.expectedRevision, 'Mesh previous revision'), revision: rpcString(o.revision, 'Mesh saved revision'), status: o.status as MeshSaveOperation['status'], updatedAt: count(o.updatedAt), ...(o.cause === undefined ? {} : { cause: issue(o.cause) }) } }
  const configuration = parseMeshNetworkConfiguration(p.configuration), scope = meshResultDomain(p.domain, expectedDomain)
  if (scope.domain !== undefined && scope.domain !== configuration.networkId) invalid()
  return { owner: owner(p.owner), ...scope, identity: identity(p.identity), revision: rpcString(p.revision, 'Mesh revision'), configuration, operation }
}
export function parseMeshNetworkResult<M extends MeshNetworkMethod>(method: M, value: unknown, input: MeshNetworkParams[M], expectedOwner?: MeshOwner): MeshNetworkResults[M] {
  try {
    const originalOwner = (value: unknown): MeshOwner => {
      const result = owner(value)
      if (input.target && (result.runtimeId !== input.target.expectedRuntimeId || input.target.expectedOwnerInstanceId && result.ownerInstanceId !== input.target.expectedOwnerInstanceId) || expectedOwner && (result.runtimeId !== expectedOwner.runtimeId || result.ownerInstanceId !== expectedOwner.ownerInstanceId)) invalid()
      return result
    }
    if (isMeshGroupMethod(method)) return parseMeshGroupResult(method, value, input as MeshGroupParams[typeof method], originalOwner) as MeshNetworkResults[M]
    if (method === 'mesh.networks') {
      const p = rpcRecord(value, ['owner', 'originalDomain', 'networks', 'issues'])
      const networks = list(p.networks).map((value): MeshNetworkSummary => {
        const n = rpcRecord(value, ['domain', 'role', 'mode', 'apply'])
        if (n.role !== 'disabled' && n.role !== 'participant' && n.role !== 'gateway' || n.mode !== 'manual' && n.mode !== 'signed') return invalid()
        return { domain: rpcString(n.domain, 'Mesh domain'), role: n.role, mode: n.mode, apply: applyObservation(n.apply) }
      })
      if (new Set(networks.map(network => network.domain)).size !== networks.length) invalid()
      const originalDomain = p.originalDomain === undefined ? undefined : rpcString(p.originalDomain, 'Original Mesh domain')
      if (originalDomain !== undefined && !networks.some(network => network.domain === originalDomain)) invalid()
      return { owner: originalOwner(p.owner), networks, ...(originalDomain === undefined ? {} : { originalDomain }),
        ...(p.issues === undefined ? {} : { issues: list(p.issues).map(issue) }) } as MeshNetworkResults[M]
    }
    const expectedDomain = (input as MeshSelected).domain
    if (method === 'settings.mesh.inspect' || method === 'settings.mesh.configure') {
      const outer = method === 'settings.mesh.configure' ? rpcRecord(value, ['settings', 'diskDurability']) : null
      const result = settings(outer ? outer.settings : value, expectedDomain), expected = input as MeshNetworkParams['settings.mesh.inspect'] & Partial<MeshNetworkParams['settings.mesh.configure']>
      originalOwner(result.owner)
      if (expected.operationId && result.operation?.operationId !== expected.operationId && !(method === 'settings.mesh.inspect' && result.operation === null)) invalid()
      if (method === 'settings.mesh.configure') {
        if (!result.operation || result.operation.expectedRevision !== expected.expectedRevision || !['confirmed', 'unknown'].includes(outer!.diskDurability as string) || outer!.diskDurability !== result.operation.status) invalid()
        return { settings: result, diskDurability: outer!.diskDurability } as MeshNetworkResults[M]
      }
      return result as MeshNetworkResults[M]
    }
    if (method === 'mesh.inspect') {
      const p = rpcRecord(value, ['owner', 'domain', 'identity', 'desiredRevision', 'activeRevision', 'source', 'apply', 'gateway', 'network', 'endpoint', 'observedAt', 'coverage', 'peerDial'])
      if (p.source !== 'none' && p.source !== 'static' && p.source !== 'managed') invalid()
      const apply = applyObservation(p.apply)
      const c = rpcRecord(p.coverage, ['configuredOrigins', 'observedOrigins', 'complete']), configuredOrigins = count(c.configuredOrigins), observedOrigins = count(c.observedOrigins)
      if (typeof c.complete !== 'boolean' || c.complete !== (configuredOrigins === observedOrigins) || observedOrigins > configuredOrigins) invalid()
      const ep = rpcRecord(p.endpoint, ['state', 'offer', 'issue'])
      let endpoint: MeshEndpointObservation
      if (ep.state === 'available') { if (ep.issue !== undefined) invalid(); endpoint = { state: ep.state, offer: parseConnectionOffer(ep.offer) } }
      else { if (ep.state !== 'not-provided' && ep.state !== 'starting' && ep.state !== 'unavailable' || ep.offer !== undefined) invalid(); endpoint = { state: ep.state as 'not-provided' | 'starting' | 'unavailable', ...(ep.issue === undefined ? {} : { issue: issue(ep.issue) }) } }
      const peerId = (input as MeshNetworkParams['mesh.inspect']).peerId, observedAt = count(p.observedAt)
      let peerDial: MeshNetworkInspection['peerDial']
      if (peerId) {
        const dial = rpcRecord(p.peerDial, ['peerId', 'lastFailure', 'guidance'])
        if (dial.peerId !== peerId) invalid()
        const lastFailure = dial.lastFailure === null ? null : parseRelayMeshDialFailure(dial.lastFailure)
        const guidance = dial.guidance === null ? null : (() => {
          const g = rpcRecord(dial.guidance, ['code', 'summary', 'recommendation'])
          return { code: rpcString(g.code, 'Mesh diagnostic code'), summary: rpcString(g.summary, 'Mesh diagnostic summary'),
            recommendation: rpcString(g.recommendation, 'Mesh diagnostic recommendation') }
        })()
        if (lastFailure && !guidance) invalid()
        peerDial = { peerId, lastFailure, guidance }
      } else if (p.peerDial !== undefined) invalid()
      const network = p.network === null ? null : parseRelayMeshObservation(p.network), scope = meshResultDomain(p.domain, expectedDomain)
      if (scope.domain !== undefined && network && network.state === 'active' && network.networkId !== scope.domain) invalid()
      return { owner: originalOwner(p.owner), ...scope, identity: identity(p.identity), desiredRevision: p.desiredRevision === null ? null : rpcString(p.desiredRevision, 'Desired Mesh revision'), activeRevision: p.activeRevision === null ? null : rpcString(p.activeRevision, 'Active Mesh revision'), source: p.source, apply, gateway: parseAgentMuxRelayInspection({ gateway: p.gateway }).gateway, network, endpoint, observedAt, coverage: { configuredOrigins, observedOrigins, complete: configuredOrigins === observedOrigins }, ...(peerDial ? { peerDial } : {}) } as MeshNetworkResults[M]
    }
    const p = rpcRecord(value, ['offer', 'url', 'observation']), o = rpcRecord(p.observation, ['owner', 'domain', 'identity', 'activeRevision', 'observedAt', 'route', 'ingress'])
    const offer = parseConnectionOffer(p.offer), original = (input as MeshNetworkParams['mesh.link']).offer, publicIdentity = identity(o.identity)
    const ingress = parseRelayMeshEndpoint(o.ingress)
    const requested = (input as MeshNetworkParams['mesh.link']).ingress
    if (requested && !isDeepStrictEqual(ingress, requested)) invalid()
    const route = parseRelayMeshRoute(o.route)
    if (route.path.at(-1) !== route.originPeerId || !publicIdentity || offer.serverId !== original.serverId || offer.daemonPublicKeyB64 !== original.daemonPublicKeyB64 || route.serverId !== original.serverId || route.path[0] !== publicIdentity.peerId || !isDeepStrictEqual(offer.relay, ingress)) invalid()
    const url = rpcString(p.url, 'Complete Mesh offer URL'), parsed = new URL(url)
    if (!isDeepStrictEqual(parseConnectionOfferUrl(url), offer) || parsed.host !== ingress.endpoint || parsed.protocol !== (ingress.useTls ? 'https:' : 'http:')) invalid()
    return { offer, url, observation: { owner: originalOwner(o.owner), ...meshResultDomain(o.domain, expectedDomain), identity: publicIdentity, activeRevision: rpcString(o.activeRevision, 'Active Mesh revision'), observedAt: count(o.observedAt), route, ingress } } as MeshNetworkResults[M]
  } catch { return invalid() }
}

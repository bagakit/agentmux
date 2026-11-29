import { parseRelayMeshAdmissionReceipt, parseRelayMeshDirectory, parseRelayMeshEndpoint, relayMeshPeerId } from '@agentmux/relay/gateway'
import type { RelayMeshAdmissionReceipt, RelayMeshDirectory, RelayMeshEndpoint } from '@agentmux/relay'
import { AgentMuxError } from './errors.js'
import { rpcRecord, rpcString } from './rpc-data.js'
import { meshResultDomain, parseMeshNetworkConfiguration, type MeshNetworkConfiguration, type MeshNetworkLink, type MeshOwner, type MeshSelected, type MeshPublicIdentity } from './mesh-network.js'
import { parseConnectionOffer, parseConnectionOfferUrl } from '@agentmux/relay/offer'
import { parseRelayMeshRoute } from '@agentmux/relay/gateway'
import type { MeshGroupPending } from './mesh-group-store.js'

export const MESH_GROUP_METHODS = {
  'mesh.group.link': 'short', 'mesh.group.inspect': 'short', 'mesh.group.create': 'long', 'mesh.group.join': 'long',
  'mesh.group.approve': 'long', 'mesh.group.revoke': 'long', 'mesh.group.renew': 'long',
} as const
export type MeshGroupMethod = keyof typeof MESH_GROUP_METHODS
export const isMeshGroupMethod = (method: string): method is MeshGroupMethod => Object.hasOwn(MESH_GROUP_METHODS, method)
export type MeshGroupTrust = { authorityPublicKey: string; issuer?: RelayMeshEndpoint }
export type MeshGroupInvitation = MeshGroupTrust & { entryPeerId: string; entry: RelayMeshEndpoint }
type Selected = MeshSelected
type Configure = Selected & { operationId: string; expectedRevision: string; configuration: MeshNetworkConfiguration }
type Decision = Selected & { operationId: string; peerId: string }
export type MeshGroupParams = {
  'mesh.group.link': Selected & { networkId: string; peerId: string; runtimeId: string; serverId: string; daemonPublicKeyB64: string }
  'mesh.group.inspect': Selected
  'mesh.group.create': Configure & { validUntil: number }
  'mesh.group.join': Configure & { invitation: MeshGroupInvitation }
  'mesh.group.approve': Decision
  'mesh.group.revoke': Decision
  'mesh.group.renew': Selected & { validUntil: number }
}
export type MeshGroupInspection = { owner: MeshOwner; domain?: string; identity: MeshPublicIdentity | null; group: null | {
  authorityPublicKey: string; directory: RelayMeshDirectory; issuer: boolean; pending: MeshGroupPending[]; approved: MeshGroupPending[]
}; localJoin?: { operationId: string; networkId: string; status: 'pending' | 'approved' | 'revoked' } }
export type MeshGroupJoinResult = { owner: MeshOwner; domain?: string; receipt: RelayMeshAdmissionReceipt; configuration: 'unchanged' | 'confirmed' | 'unknown' }
export type MeshGroupResults = {
  'mesh.group.link': MeshNetworkLink
  'mesh.group.inspect': MeshGroupInspection
  'mesh.group.create': MeshGroupInspection
  'mesh.group.join': MeshGroupJoinResult
  'mesh.group.approve': MeshGroupInspection
  'mesh.group.revoke': MeshGroupInspection
  'mesh.group.renew': MeshGroupInspection
}

function invalid(): never { throw new AgentMuxError('Mesh group data is malformed or belongs to another original operation.', 'CONTROL_PROTOCOL_ERROR') }
function revision(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) return invalid()
  return value
}
function id(value: unknown, field: string): string {
  const original = rpcString(value, field)
  if (original.length > 128) invalid()
  return original
}
function peer(value: unknown): string {
  const peerId = id(value, 'Original Mesh peer')
  if (!/^[0-9a-f]{64}$/u.test(peerId)) invalid()
  return peerId
}
function key(value: unknown): string {
  const publicKey = rpcString(value, 'Original Mesh authority key')
  relayMeshPeerId(publicKey)
  return publicKey
}
export function parseMeshGroupTrust(value: unknown): MeshGroupTrust {
  const p = rpcRecord(value, ['authorityPublicKey', 'issuer'])
  return { authorityPublicKey: key(p.authorityPublicKey), ...(p.issuer === undefined ? {} : { issuer: parseRelayMeshEndpoint(p.issuer) }) }
}

export function parseMeshGroupParams<M extends MeshGroupMethod>(method: M, value: unknown, selected: MeshSelected): MeshGroupParams[M] {
  const selection = ['target', 'domain']
  if (method === 'mesh.group.link') {
    const p = rpcRecord(value, [...selection, 'networkId', 'peerId', 'runtimeId', 'serverId', 'daemonPublicKeyB64'])
    if (selected.domain !== undefined && selected.domain !== p.networkId) invalid()
    return { ...selected, networkId: id(p.networkId, 'Original Mesh group'), peerId: peer(p.peerId),
      runtimeId: id(p.runtimeId, 'Original Runtime'), serverId: id(p.serverId, 'Original endpoint'),
      daemonPublicKeyB64: key(p.daemonPublicKeyB64) } as MeshGroupParams[M]
  }
  if (method === 'mesh.group.inspect') {
    rpcRecord(value, selection)
    return selected as MeshGroupParams[M]
  }
  if (method === 'mesh.group.renew') {
    const p = rpcRecord(value, [...selection, 'validUntil'])
    return { ...selected, validUntil: revision(p.validUntil) } as MeshGroupParams[M]
  }
  if (method === 'mesh.group.approve' || method === 'mesh.group.revoke') {
    const p = rpcRecord(value, [...selection, 'operationId', 'peerId'])
    return { ...selected, operationId: id(p.operationId, 'Original admission request'), peerId: peer(p.peerId) } as MeshGroupParams[M]
  }
  const p = rpcRecord(value, [...selection, 'operationId', 'expectedRevision', 'configuration', method === 'mesh.group.create' ? 'validUntil' : 'invitation'])
  const configuration = parseMeshNetworkConfiguration(p.configuration)
  if (configuration.group || configuration.members.length || configuration.role === 'disabled' || selected.domain !== undefined && configuration.networkId !== selected.domain) invalid()
  const source = { ...selected, configuration, operationId: id(p.operationId, 'Original admission operation'), expectedRevision: id(p.expectedRevision, 'Original Mesh settings revision') }
  if (method === 'mesh.group.create') {
    if (configuration.role !== 'gateway' || configuration.peers.length) invalid()
    return { ...source, validUntil: revision(p.validUntil) } as MeshGroupParams[M]
  }
  const invite = rpcRecord(p.invitation, ['authorityPublicKey', 'entryPeerId', 'entry', 'issuer'])
  if (configuration.peers.length || configuration.role === 'gateway' && invite.issuer === undefined) invalid()
  const invitation = { authorityPublicKey: key(invite.authorityPublicKey), entryPeerId: peer(invite.entryPeerId), entry: parseRelayMeshEndpoint(invite.entry),
    ...(invite.issuer === undefined ? {} : { issuer: parseRelayMeshEndpoint(invite.issuer) }) }
  return { ...source, invitation } as MeshGroupParams[M]
}

export function parseMeshGroupResult<M extends MeshGroupMethod>(method: M, value: unknown, input: MeshGroupParams[M],
  originalOwner: (value: unknown) => MeshOwner): MeshGroupResults[M] {
  if (method === 'mesh.group.link') {
    const expected = input as MeshGroupParams['mesh.group.link']
    const p = rpcRecord(value, ['offer', 'url', 'observation'])
    const o = rpcRecord(p.observation, ['owner', 'domain', 'identity', 'activeRevision', 'observedAt', 'route', 'ingress'])
    const route = parseRelayMeshRoute(o.route), offer = parseConnectionOffer(p.offer),
      url = rpcString(p.url, 'Original group offer URL'), ingress = parseRelayMeshEndpoint(o.ingress)
    const address = parseConnectionOfferUrl(url), identity = groupIdentity(o.identity)
    if (!identity || route.path[0] !== identity.peerId || route.originPeerId !== expected.peerId || route.serverId !== expected.serverId ||
        route.endpoint?.runtimeId !== expected.runtimeId || route.endpoint?.daemonPublicKeyB64 !== expected.daemonPublicKeyB64 ||
        offer.originPeerId !== expected.peerId || offer.serverId !== route.serverId || offer.daemonPublicKeyB64 !== route.endpoint.daemonPublicKeyB64 ||
        address?.originPeerId !== offer.originPeerId || address.serverId !== offer.serverId || address.daemonPublicKeyB64 !== offer.daemonPublicKeyB64 ||
        address.relay.endpoint !== ingress.endpoint || offer.relay.endpoint !== ingress.endpoint ||
        address.relay.useTls !== ingress.useTls || offer.relay.useTls !== ingress.useTls) return invalid()
    if (o.domain !== undefined && o.domain !== expected.networkId) invalid()
    return { offer, url, observation: { owner: originalOwner(o.owner), ...meshResultDomain(o.domain, expected.domain), identity, activeRevision: id(o.activeRevision, 'Original Mesh revision'),
      observedAt: revision(o.observedAt), route, ingress } } as MeshGroupResults[M]
  }
  if (method === 'mesh.group.join') {
    const p = rpcRecord(value, ['owner', 'domain', 'receipt', 'configuration'])
    const expected = input as MeshGroupParams['mesh.group.join']
    const receipt = rpcRecord(p.receipt, ['networkId', 'operationId', 'peerId', 'challenge', 'state', 'directory', 'signature'])
    if (p.configuration !== 'unchanged' && p.configuration !== 'confirmed' && p.configuration !== 'unknown' ||
        receipt.state !== 'approved' && p.configuration !== 'unchanged') invalid()
    const parsed = parseRelayMeshAdmissionReceipt(receipt, expected.invitation.authorityPublicKey, {
      networkId: expected.configuration.networkId, operationId: expected.operationId, peerId: peer(receipt.peerId),
    })
    if (p.domain !== undefined && p.domain !== parsed.networkId) invalid()
    return { owner: originalOwner(p.owner), ...meshResultDomain(p.domain, expected.domain), receipt: parsed, configuration: p.configuration } as MeshGroupResults[M]
  }
  const p = rpcRecord(value, ['owner', 'domain', 'identity', 'group', 'localJoin'])
  const identity = groupIdentity(p.identity)
  const result: MeshGroupInspection = { owner: originalOwner(p.owner), ...meshResultDomain(p.domain, input.domain), identity, group: null }
  if (p.localJoin !== undefined) {
    const join = rpcRecord(p.localJoin, ['operationId', 'networkId', 'status'])
    if (join.status !== 'pending' && join.status !== 'approved' && join.status !== 'revoked' || result.domain !== undefined && join.networkId !== result.domain) return invalid()
    result.localJoin = { networkId: id(join.networkId, 'Original group'), operationId: id(join.operationId, 'Original group application'), status: join.status }
  }
  if (p.group === null && method === 'mesh.group.inspect') return result as MeshGroupResults[M]
  const group = rpcRecord(p.group, ['authorityPublicKey', 'directory', 'issuer', 'pending', 'approved'])
  const authorityPublicKey = key(group.authorityPublicKey)
  const directory = parseRelayMeshDirectory(group.directory,
    method === 'mesh.group.create' ? (input as MeshGroupParams['mesh.group.create']).configuration.networkId :
      result.domain ?? id((group.directory as { networkId?: unknown } | null)?.networkId, 'Original group'), authorityPublicKey)
  if (typeof group.issuer !== 'boolean' || group.issuer !== (identity?.publicKey === authorityPublicKey) || !Array.isArray(group.pending) ||
      !Array.isArray(group.approved) || !group.issuer && (group.pending.length || group.approved.length) ||
      group.pending.length > 256 || group.approved.length > 4096 || method !== 'mesh.group.inspect' && !group.issuer) invalid()
  const applicant = (value: unknown) => {
    const request = rpcRecord(value, ['operationId', 'peerId', 'publicKey']), publicKey = key(request.publicKey)
    if (relayMeshPeerId(publicKey) !== request.peerId) invalid()
    return { operationId: id(request.operationId, 'Original admission request'), peerId: peer(request.peerId), publicKey }
  }
  const pending = group.pending.map(applicant), approved = group.approved.map(applicant)
  if (method === 'mesh.group.approve' || method === 'mesh.group.revoke') {
    const decision = input as Decision
    if (directory.members.some(member => member.peerId === decision.peerId) !== (method === 'mesh.group.approve')) invalid()
  }
  result.group = { authorityPublicKey, directory, issuer: group.issuer, pending, approved }
  return result as MeshGroupResults[M]
}

function groupIdentity(value: unknown): MeshPublicIdentity | null {
  if (value === null) return null
  const row = rpcRecord(value, ['peerId', 'publicKey', 'epoch']), publicKey = key(row.publicKey)
  if (relayMeshPeerId(publicKey) !== row.peerId || !Number.isSafeInteger(row.epoch) || Number(row.epoch) < 0) invalid()
  return { peerId: peer(row.peerId), publicKey, epoch: Number(row.epoch) }
}

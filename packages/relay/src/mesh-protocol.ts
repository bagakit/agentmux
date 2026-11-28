import nacl from 'tweetnacl';
import { createHash } from 'node:crypto';
export interface RelayMeshEndpoint {
  endpoint: string;
  useTls: boolean;
}
const meshDialSystemCodes = [
  'ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENETUNREACH', 'EHOSTUNREACH', 'EACCES', 'EPERM',
  'ERR_TLS_CERT_ALTNAME_INVALID', 'CERT_HAS_EXPIRED', 'CERT_NOT_YET_VALID', 'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'ERR_SSL_WRONG_VERSION_NUMBER',
] as const;
type MeshDialSystemCode = typeof meshDialSystemCodes[number];
export function relayMeshDialSystemCode(value: unknown): MeshDialSystemCode | undefined {
  return meshDialSystemCodes.find(code => code === value);
}
export type RelayMeshDialIssue =
  | { stage: 'transport'; reason: 'error' | 'timeout' | 'closed'; systemCode?: MeshDialSystemCode }
  | { stage: 'websocket-upgrade'; httpStatus: number }
  | { stage: 'mesh-authentication'; reason: 'timeout' | 'closed' | 'invalid-protocol' };
export type RelayMeshDialFailure = RelayMeshDialIssue & { endpoint: RelayMeshEndpoint; observedAt: number };
export interface RelayMeshIdentity {
  peerId: string;
  publicKey: string;
  secretKey: string;
  epoch: number;
}
export interface RelayMeshMember {
  peerId: string;
  publicKey: string;
}
export interface RelayMeshConfiguration {
  networkId: string;
  identity: RelayMeshIdentity;
  members: readonly RelayMeshMember[];
  peers: readonly {
    peerId: string;
    endpoints: readonly RelayMeshEndpoint[];
  }[];
  advertisedIngress?: readonly RelayMeshEndpoint[];
  membership?: {
    authorityPublicKey: string;
    directory: RelayMeshDirectory;
    acceptMembers: boolean;
  };
}
export type RelayMeshNeighborTransport = { carrier: 'ws' | 'wss'; dialerPeerId: string; observedAt: number };
export type RelayMeshCircuitEdge = { connectionId: string; transport?: RelayMeshNeighborTransport };
export type RelayMeshPublisherEndpoint = { runtimeId: string; daemonPublicKeyB64: string };
export interface RelayMeshRecord {
  version: 1;
  networkId: string;
  originPeerId: string;
  epoch: number;
  revision: number;
  neighbors: {
    peerId: string;
    peerEpoch: number;
    connectionId: string;
    rttMs: number;
    transport?: RelayMeshNeighborTransport;
  }[];
  publishers: {
    serverId: string;
    generation: string;
    endpoint?: RelayMeshPublisherEndpoint;
  }[];
  advertisedIngress: RelayMeshEndpoint[];
  signature: string;
}
export interface RelayMeshRoute {
  serverId: string;
  originPeerId: string;
  publisherGeneration: string;
  path: string[];
  hops: number;
  rttMs: number;
  advertisedIngress: RelayMeshEndpoint[];
  endpoint?: RelayMeshPublisherEndpoint;
}
export type RelayMeshNodeProfile = {
  runtimeId: string;
  displayName: string;
  location: { latitude: number; longitude: number; label: string; source: 'node' | 'site' | 'public-egress'; accuracyKm?: number } | null;
};
export type RelayMeshPublishedNode = RelayMeshNodeProfile & { peerId: string; viaPeerId: string };
export type RelayMeshDeviceAccessIdentity = { runtimeId: string; displayName: string; clientPublicKey: string };
export type MeshDeviceAccessBody = {
  networkId: string; authorityPublicKey: string; peerId: string; epoch: number; revision: number;
  identity: RelayMeshDeviceAccessIdentity | null;
};
export const meshDeviceAccessPurpose = 'agentmux-relay-mesh-device-access/1';
export function verifyMeshDeviceAccess(body: MeshDeviceAccessBody, signature: unknown, group: { networkId: string; authorityPublicKey: string }, memberKey: string): boolean {
  return body.networkId === group.networkId && body.authorityPublicKey === group.authorityPublicKey &&
    verifyMesh({ purpose: meshDeviceAccessPurpose, ...body }, signature, memberKey);
}
export type RelayMeshDeviceAccessCandidate = RelayMeshDeviceAccessIdentity & {
  networkId: string; authorityPublicKey: string; peerId: string; epoch: number; revision: number; keyFingerprint: string;
};
export interface RelayMeshObservation {
  protocol: 1;
  state: 'disabled' | 'active';
  networkId: string | null;
  identity: {
    peerId: string;
    publicKey: string;
    epoch: number;
  } | null;
  peers: {
    peerId: string;
    state: 'connecting' | 'connected' | 'disconnected';
    connectionId: string | null;
    rttMs: number | null;
  }[];
  records: RelayMeshRecord[];
  membership?: { revision: number; validUntil: number; members: string[] };
  publishedNodes?: RelayMeshPublishedNode[];
  deviceAccessCandidates?: RelayMeshDeviceAccessCandidate[];
  routes: RelayMeshRoute[];
  circuits: {
    circuitId: string;
    serverId: string;
    path: string[];
    edges?: RelayMeshCircuitEdge[];
  }[];
}
const fail = (): never => { throw new Error('Invalid Relay Mesh protocol or configuration.'); };
export function parseMeshDeviceAccessIdentity(value: unknown): RelayMeshDeviceAccessIdentity {
  const row = meshObject(value, ['runtimeId', 'displayName', 'clientPublicKey']);
  const { runtimeId, displayName } = parseRelayMeshNodeProfile({ runtimeId: row.runtimeId, displayName: row.displayName, location: null });
  meshBytes(row.clientPublicKey, 32);
  return { runtimeId, displayName, clientPublicKey: meshString(row.clientPublicKey) };
}

export function deviceAccessKeyFingerprint(clientPublicKey: string): string {
  return 'sha256:' + createHash('sha256').update(clientPublicKey).digest('hex');
}
export function parseRelayMeshNodeProfile(value: unknown): RelayMeshNodeProfile {
  const p = meshObject(value, ['runtimeId', 'displayName', 'location']);
  if (typeof p.displayName !== 'string' || p.displayName.length > 96 || /[\u0000-\u001f\u007f]/u.test(p.displayName)) fail();
  const location = p.location === null ? null : ((): NonNullable<RelayMeshNodeProfile['location']> => {
    const l = meshObject(p.location, ['latitude', 'longitude', 'label', 'source', 'accuracyKm']);
    if (typeof l.latitude !== 'number' || !Number.isFinite(l.latitude) || Math.abs(l.latitude) > 90 ||
      typeof l.longitude !== 'number' || !Number.isFinite(l.longitude) || Math.abs(l.longitude) > 180 ||
      typeof l.label !== 'string' || l.label.length > 128 ||
      (l.source !== 'node' && l.source !== 'site' && l.source !== 'public-egress')) return fail();
    return { latitude: l.latitude, longitude: l.longitude, label: l.label, source: l.source,
      ...(l.accuracyKm === undefined ? {} : { accuracyKm: meshInteger(l.accuracyKm, 0) }) };
  })();
  return { runtimeId: meshString(p.runtimeId), displayName: p.displayName as string, location };
}
export function meshObject(value: unknown, fields: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !fields.includes(key)))
    fail();
  return value as Record<string, unknown>;
}
export function meshString(value: unknown): string {
  if (typeof value !== 'string' || !value || /[\0\r\n]/u.test(value))
    fail();
  return value as string;
}
export function meshInteger(value: unknown, minimum = 1): number {
  if (!Number.isSafeInteger(value) || (value as number) < minimum)
    fail();
  return value as number;
}
export function meshList(value: unknown): unknown[] { if (!Array.isArray(value))
  fail(); return value as unknown[]; }
export function meshBytes(value: unknown, size: number): Uint8Array {
  const text = meshString(value), bytes = Buffer.from(text, 'base64');
  if (bytes.byteLength !== size || bytes.toString('base64') !== text)
    fail();
  return bytes;
}
export function relayMeshPeerId(publicKey: string): string {
  return createHash('sha256').update(meshBytes(publicKey, 32)).digest('hex');
}
export function createRelayMeshIdentity(): Omit<RelayMeshIdentity, 'epoch'> {
  const pair = nacl.sign.keyPair(), publicKey = Buffer.from(pair.publicKey).toString('base64');
  return { peerId: relayMeshPeerId(publicKey), publicKey, secretKey: Buffer.from(pair.secretKey).toString('base64') };
}
export function parseRelayMeshEndpoint(value: unknown): RelayMeshEndpoint {
  const p = meshObject(value, ['endpoint', 'useTls']), endpoint = meshString(p.endpoint);
  if (typeof p.useTls !== 'boolean' || /[\s/?#@]/u.test(endpoint))
    fail();
  const url = new URL(`${p.useTls ? 'https' : 'http'}://${endpoint}`);
  if (url.host !== endpoint || !url.hostname)
    fail();
  return { endpoint, useTls: p.useTls as boolean };
}
export function parseRelayMeshDialFailure(value: unknown): RelayMeshDialFailure {
  const p = meshObject(value, ['endpoint', 'observedAt', 'stage', 'reason', 'systemCode', 'httpStatus']);
  const target = { endpoint: parseRelayMeshEndpoint(p.endpoint), observedAt: meshInteger(p.observedAt) };
  if (p.stage === 'websocket-upgrade' && p.reason === undefined && p.systemCode === undefined) {
    const httpStatus = meshInteger(p.httpStatus, 100);
    if (httpStatus > 599 || httpStatus === 101)
      return fail();
    return { ...target, stage: p.stage, httpStatus };
  }
  if (p.stage === 'mesh-authentication' && p.httpStatus === undefined && p.systemCode === undefined &&
      (p.reason === 'timeout' || p.reason === 'closed' || p.reason === 'invalid-protocol'))
    return { ...target, stage: p.stage, reason: p.reason };
  if (p.stage === 'transport' && p.httpStatus === undefined &&
      (p.reason === 'error' || p.reason === 'timeout' || p.reason === 'closed')) {
    const systemCode = relayMeshDialSystemCode(p.systemCode);
    if (p.systemCode !== undefined && (!systemCode || p.reason !== 'error'))
      return fail();
    return { ...target, stage: p.stage, reason: p.reason, ...(systemCode ? { systemCode } : {}) };
  }
  return fail();
}
export function parseRelayMeshConfiguration(value: unknown): RelayMeshConfiguration {
  const p = meshObject(value, ['networkId', 'identity', 'members', 'peers', 'advertisedIngress', 'membership']);
  const i = meshObject(p.identity, ['peerId', 'publicKey', 'secretKey', 'epoch']);
  const publicKey = meshString(i.publicKey), secretKey = meshString(i.secretKey), networkId = meshString(p.networkId);
  const keyPair = nacl.sign.keyPair.fromSeed(meshBytes(secretKey, 64).slice(0, 32));
  if (relayMeshPeerId(publicKey) !== i.peerId || !nacl.verify(keyPair.secretKey, meshBytes(secretKey, 64)) ||
      !nacl.verify(keyPair.publicKey, meshBytes(publicKey, 32)))
    fail();
  const identity = { peerId: meshString(i.peerId), publicKey, secretKey, epoch: meshInteger(i.epoch) };
  const authoredMembers = meshList(p.members).map(parseDirectoryMember);
  let membership: RelayMeshConfiguration['membership'];
  if (p.membership !== undefined) {
    const trusted = meshObject(p.membership, ['authorityPublicKey', 'directory', 'acceptMembers']);
    const authorityPublicKey = meshString(trusted.authorityPublicKey);
    meshBytes(authorityPublicKey, 32);
    if (typeof trusted.acceptMembers !== 'boolean') return fail();
    const directory = parseRelayMeshDirectory(trusted.directory, networkId, authorityPublicKey);
    // A compiled configuration may carry the derived pins through another parser.
    // User-owned pins can never widen a signed group's membership.
    if (authoredMembers.length && meshCanonical(authoredMembers) !== meshCanonical(directory.members)) fail();
    membership = { authorityPublicKey, directory, acceptMembers: trusted.acceptMembers };
  }
  const members = membership?.directory.members ?? authoredMembers;
  const pins = new Map(members.map(m => [m.peerId, m.publicKey]));
  if (pins.size !== members.length || !membership && pins.get(identity.peerId) !== identity.publicKey)
    fail();
  const peers = meshList(p.peers).map(value => {
    const m = meshObject(value, ['peerId', 'endpoints']), peerId = meshString(m.peerId);
    if (peerId === identity.peerId || !membership && !pins.has(peerId))
      fail();
    return { peerId, endpoints: meshList(m.endpoints).map(parseRelayMeshEndpoint) };
  });
  if (new Set(peers.map(m => m.peerId)).size !== peers.length)
    fail();
  return { networkId, identity, members, peers,
    ...(p.advertisedIngress === undefined ? {} : { advertisedIngress: meshList(p.advertisedIngress).map(parseRelayMeshEndpoint) }),
    ...(membership === undefined ? {} : { membership }) };
}
/** Canonical machine encoding; object key order is independent of transport JSON. */
export function meshCanonical(value: unknown): string {
  if (Array.isArray(value))
    return '[' + value.map(meshCanonical).join(',') + ']';
  if (value && typeof value === 'object')
    return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + meshCanonical((value as Record<string, unknown>)[key])).join(',') + '}';
  return JSON.stringify(value);
}
export function signMesh(value: unknown, identity: RelayMeshIdentity): string {
  return Buffer.from(nacl.sign.detached(Buffer.from(meshCanonical(value)), meshBytes(identity.secretKey, 64))).toString('base64');
}
export function verifyMesh(value: unknown, signature: unknown, publicKey: string): boolean {
  try {
    return nacl.sign.detached.verify(Buffer.from(meshCanonical(value)), meshBytes(signature, 64), meshBytes(publicKey, 32));
  }
  catch {
    return false;
  }
}
function parseMeshNeighborTransport(value: unknown): NonNullable<RelayMeshRecord['neighbors'][number]['transport']> {
  const p = meshObject(value, ['carrier', 'dialerPeerId', 'observedAt'])
  if (p.carrier !== 'ws' && p.carrier !== 'wss') return fail()
  const dialerPeerId = meshString(p.dialerPeerId)
  if (!/^[0-9a-f]{64}$/u.test(dialerPeerId)) return fail()
  return { carrier: p.carrier, dialerPeerId, observedAt: meshInteger(p.observedAt) }
}
export function parseRelayMeshRecord(value: unknown): RelayMeshRecord {
  const p = meshObject(value, ['version', 'networkId', 'originPeerId', 'epoch', 'revision', 'neighbors', 'publishers', 'advertisedIngress', 'signature']);
  if (p.version !== 1)
    fail();
  const neighbors = meshList(p.neighbors).map(value => {
    const n = meshObject(value, ['peerId', 'peerEpoch', 'connectionId', 'rttMs', 'transport']);
    return { peerId: meshString(n.peerId), peerEpoch: meshInteger(n.peerEpoch), connectionId: meshString(n.connectionId), rttMs: meshInteger(n.rttMs, 0),
      ...(n.transport === undefined ? {} : { transport: parseMeshNeighborTransport(n.transport) }) };
  });
  const publishers = meshList(p.publishers).map(value => {
    const n = meshObject(value, ['serverId', 'generation', 'endpoint']);
    return { serverId: meshString(n.serverId), generation: meshString(n.generation),
      ...(n.endpoint === undefined ? {} : { endpoint: parsePublisherEndpoint(n.endpoint) }) };
  });
  if (new Set(neighbors.map(n => n.peerId)).size !== neighbors.length || new Set(publishers.map(n => n.serverId)).size !== publishers.length)
    fail();
  meshBytes(p.signature, 64);
  return { version: 1, networkId: meshString(p.networkId), originPeerId: meshString(p.originPeerId), epoch: meshInteger(p.epoch), revision: meshInteger(p.revision), neighbors, publishers,
    advertisedIngress: meshList(p.advertisedIngress).map(parseRelayMeshEndpoint), signature: meshString(p.signature) };
}
export function parseRelayMeshObservation(value: unknown): RelayMeshObservation {
  const p = meshObject(value, ['protocol', 'state', 'networkId', 'identity', 'peers', 'records', 'routes', 'circuits', 'publishedNodes', 'membership', 'deviceAccessCandidates'])
  if (p.protocol !== 1 || !['disabled', 'active'].includes(p.state as string)) fail()
  const identity = p.identity === null ? null : (() => {
    const i = meshObject(p.identity, ['peerId', 'publicKey', 'epoch'])
    const publicKey = meshString(i.publicKey)
    if (relayMeshPeerId(publicKey) !== i.peerId) fail()
    return { peerId: meshString(i.peerId), publicKey, epoch: meshInteger(i.epoch) }
  })()
  const peers = meshList(p.peers).map(value => {
    const i = meshObject(value, ['peerId', 'state', 'connectionId', 'rttMs'])
    if (!['connecting', 'connected', 'disconnected'].includes(i.state as string)) fail()
    const connectionId = i.connectionId === null ? null : meshString(i.connectionId)
    const rttMs = i.rttMs === null ? null : meshInteger(i.rttMs, 0)
    if ((i.state === 'connected') !== (connectionId !== null && rttMs !== null)) fail()
    return { peerId: meshString(i.peerId), state: i.state as RelayMeshObservation['peers'][number]['state'], connectionId, rttMs }
  })
  const records = meshList(p.records).map(parseRelayMeshRecord)
  const routes = meshList(p.routes).map(parseRelayMeshRoute)
  const circuits = meshList(p.circuits).map(value => {
    const i = meshObject(value, ['circuitId', 'serverId', 'path', 'edges'])
    const path = meshList(i.path).map(meshString)
    if (path.length < 2 || new Set(path).size !== path.length) fail()
    const edges = i.edges === undefined ? undefined : meshList(i.edges).map((value, index) => {
      const edge = meshObject(value, ['connectionId', 'transport'])
      const transport = edge.transport === undefined ? undefined : parseMeshNeighborTransport(edge.transport)
      if (transport && transport.dialerPeerId !== path[index] && transport.dialerPeerId !== path[index + 1]) return fail()
      return { connectionId: meshString(edge.connectionId), ...(transport ? { transport } : {}) }
    })
    if (edges && edges.length !== path.length - 1) return fail()
    return { circuitId: meshString(i.circuitId), serverId: meshString(i.serverId), path, ...(edges ? { edges } : {}) }
  })
  const publishedNodes = p.publishedNodes === undefined ? undefined : meshList(p.publishedNodes).map(value => {
    const { peerId, viaPeerId, ...profile } = meshObject(value, ['peerId', 'viaPeerId', 'runtimeId', 'displayName', 'location']);
    return { peerId: meshString(peerId), viaPeerId: meshString(viaPeerId), ...parseRelayMeshNodeProfile(profile) };
  })
  const networkId = p.networkId === null ? null : meshString(p.networkId)
  const membership = p.membership === undefined ? undefined : parseObservedMembership(p.membership)
  let deviceAccessCandidates: RelayMeshDeviceAccessCandidate[] | undefined
  if (p.deviceAccessCandidates !== undefined) {
    if (!membership || !identity || !networkId) return fail()
    const members = new Set(membership.members), epochs = new Map(records.map(r => [r.originPeerId, r.epoch]))
    const reachable = new Set(routes.filter(r => r.endpoint).map(r => JSON.stringify([r.originPeerId, r.endpoint!.runtimeId])))
    deviceAccessCandidates = meshList(p.deviceAccessCandidates).map(value => {
      const { networkId: domain, authorityPublicKey, peerId, epoch, revision, keyFingerprint, ...fields } = meshObject(value,
        ['networkId', 'authorityPublicKey', 'peerId', 'epoch', 'revision', 'keyFingerprint', 'runtimeId', 'displayName', 'clientPublicKey'])
      const device = parseMeshDeviceAccessIdentity(fields), peer = meshString(peerId)
      meshBytes(authorityPublicKey, 32)
      if (domain !== networkId || !members.has(peer) || peer === identity.peerId || epochs.get(peer) !== epoch ||
          !reachable.has(JSON.stringify([peer, device.runtimeId])) || keyFingerprint !== deviceAccessKeyFingerprint(device.clientPublicKey)) return fail()
      return { ...device, networkId, authorityPublicKey: meshString(authorityPublicKey), peerId: peer, epoch: meshInteger(epoch), revision: meshInteger(revision), keyFingerprint }
    })
    if (new Set(deviceAccessCandidates.map(d => d.peerId)).size !== deviceAccessCandidates.length ||
        new Set(deviceAccessCandidates.map(d => d.authorityPublicKey)).size > 1) return fail()
  }
  if (p.state === 'disabled') {
    if (identity !== null || networkId !== null || peers.length || records.length || routes.length || circuits.length || publishedNodes?.length || membership) fail()
  } else if (!identity || !networkId || records.some(r => r.networkId !== networkId) ||
    routes.some(r => r.path[0] !== identity.peerId) || circuits.some(c => !c.path.includes(identity.peerId))) fail()
  for (const ids of [peers.map(x => x.peerId), records.map(x => x.originPeerId), routes.map(x => membership ? x.originPeerId + ':' + x.serverId : x.serverId), circuits.map(x => x.circuitId), publishedNodes?.map(x => x.peerId) ?? []])
    if (new Set(ids).size !== ids.length) fail()
  return { protocol: 1, state: p.state as RelayMeshObservation['state'], networkId, identity, peers, records, routes, circuits, ...(membership ? { membership } : {}), ...(publishedNodes ? { publishedNodes } : {}), ...(deviceAccessCandidates ? { deviceAccessCandidates } : {}) }
}
function parsePublisherEndpoint(value: unknown): RelayMeshPublisherEndpoint {
  const endpoint = meshObject(value, ['runtimeId', 'daemonPublicKeyB64'])
  meshBytes(endpoint.daemonPublicKeyB64, 32)
  return { runtimeId: meshString(endpoint.runtimeId), daemonPublicKeyB64: meshString(endpoint.daemonPublicKeyB64) }
}
export function parseRelayMeshRoute(value: unknown): RelayMeshRoute {
  const i = meshObject(value, ['serverId', 'originPeerId', 'publisherGeneration', 'path', 'hops', 'rttMs', 'advertisedIngress', 'endpoint']);
  const path = meshList(i.path).map(meshString);
  if (!path.length || new Set(path).size !== path.length || i.hops !== path.length - 1 || path.at(-1) !== i.originPeerId)
    fail();
  return { serverId: meshString(i.serverId), originPeerId: meshString(i.originPeerId), publisherGeneration: meshString(i.publisherGeneration), path, hops: meshInteger(i.hops, 0), rttMs: meshInteger(i.rttMs, 0), advertisedIngress: meshList(i.advertisedIngress).map(parseRelayMeshEndpoint),
    ...(i.endpoint === undefined ? {} : { endpoint: parsePublisherEndpoint(i.endpoint) }) };
}

const directoryPurpose = 'agentmux-relay-mesh-membership/1'
const receiptPurpose = 'agentmux-relay-mesh-membership-receipt/1'
const requestPurpose = 'agentmux-relay-mesh-membership-request/1'

export interface RelayMeshDirectory {
  networkId: string
  revision: number
  validUntil: number
  members: readonly RelayMeshMember[]
  signature: string
}

export interface RelayMeshAdmissionRequest {
  networkId: string
  operationId: string
  member: RelayMeshMember
  authorityPublicKey: string
  replyKey: string
  challenge: string
  signature: string
}

export type RelayMeshAdmissionReceipt = {
  networkId: string
  operationId: string
  peerId: string
  challenge: string
  state: 'pending' | 'approved' | 'revoked'
  directory?: RelayMeshDirectory
  signature: string
}

function invalidMembership(): never {
  throw new Error('Invalid Mesh membership data.')
}

function membershipIdentifier(value: unknown): string {
  const id = meshString(value)
  if (id.length > 128) invalidMembership()
  return id
}

function parseDirectoryMember(value: unknown): RelayMeshMember {
  const input = meshObject(value, ['peerId', 'publicKey'])
  const publicKey = meshString(input.publicKey), peerId = relayMeshPeerId(publicKey)
  if (input.peerId !== peerId) invalidMembership()
  return { peerId, publicKey }
}

function parseDirectoryBody(value: Record<string, unknown>): Omit<RelayMeshDirectory, 'signature'> {
  const input = meshList(value.members)
  if (input.length > 4096) invalidMembership()
  const members = input.map(parseDirectoryMember).sort((left, right) => left.peerId.localeCompare(right.peerId))
  if (new Set(members.map(member => member.peerId)).size !== members.length) invalidMembership()
  return { networkId: membershipIdentifier(value.networkId), revision: meshInteger(value.revision), validUntil: meshInteger(value.validUntil), members }
}

export function signRelayMeshDirectory(
  input: Omit<RelayMeshDirectory, 'signature'>,
  authority: RelayMeshIdentity,
): RelayMeshDirectory {
  const directory = parseDirectoryBody(input)
  return { ...directory, signature: signMesh({ purpose: directoryPurpose, ...directory }, authority) }
}

/** Historical signed directories remain readable. Callers check current eligibility separately. */
export function parseRelayMeshDirectory(value: unknown, networkId: string, authorityPublicKey: string): RelayMeshDirectory {
  const fields = meshObject(value, ['networkId', 'revision', 'validUntil', 'members', 'signature'])
  const directory = parseDirectoryBody(fields)
  if (directory.networkId !== networkId ||
    !verifyMesh({ purpose: directoryPurpose, ...directory }, fields.signature, authorityPublicKey)) {
    throw new Error('The directory does not belong to the confirmed Mesh authority.')
  }
  return { ...directory, signature: meshString(fields.signature) }
}

export function compareRelayMeshDirectories(current: RelayMeshDirectory, incoming: RelayMeshDirectory): 'same' | 'newer' | 'older' {
  if (current.networkId !== incoming.networkId) invalidMembership()
  if (incoming.revision < current.revision) return 'older'
  if (incoming.revision > current.revision) return 'newer'
  if (current.signature !== incoming.signature) throw new Error('The Mesh authority returned conflicting directories for the same revision.')
  return 'same'
}

export function signRelayMeshAdmissionRequest(
  networkId: string,
  operationId: string,
  identity: RelayMeshIdentity,
  challenge: string,
  authorityPublicKey: string,
  replyKey: string,
): RelayMeshAdmissionRequest {
  meshBytes(authorityPublicKey, 32)
  meshBytes(replyKey, 32)
  const request = { authorityPublicKey, replyKey, networkId: membershipIdentifier(networkId), operationId: membershipIdentifier(operationId), challenge: meshChallenge(challenge),
    member: parseDirectoryMember({ peerId: identity.peerId, publicKey: identity.publicKey }) }
  return { ...request, signature: signMesh({ purpose: requestPurpose, ...request }, identity) }
}

export function parseRelayMeshAdmissionRequest(value: unknown, networkId: string, authorityPublicKey: string): RelayMeshAdmissionRequest {
  const fields = meshObject(value, ['networkId', 'operationId', 'member', 'challenge', 'signature', 'replyKey', 'authorityPublicKey'])
  meshBytes(fields.replyKey, 32)
  const request = { authorityPublicKey: meshString(fields.authorityPublicKey), replyKey: meshString(fields.replyKey), networkId: membershipIdentifier(fields.networkId), operationId: membershipIdentifier(fields.operationId), challenge: meshChallenge(fields.challenge), member: parseDirectoryMember(fields.member) }
  meshBytes(fields.signature, 64)
  if (request.networkId !== networkId || request.authorityPublicKey !== authorityPublicKey ||
    !verifyMesh({ purpose: requestPurpose, ...request }, fields.signature, request.member.publicKey)) {
    throw new Error('The original Mesh admission request could not be verified.')
  }
  return { ...request, signature: meshString(fields.signature) }
}

export function meshChallenge(value: unknown): string {
  const challenge = meshString(value)
  if (!/^[A-Za-z0-9_-]{32}$/u.test(challenge)) invalidMembership()
  return challenge
}

export function signRelayMeshAdmissionReceipt(
  request: RelayMeshAdmissionRequest,
  state: RelayMeshAdmissionReceipt['state'],
  authority: RelayMeshIdentity,
  directory?: RelayMeshDirectory,
): RelayMeshAdmissionReceipt {
  const { networkId, operationId, member: { peerId }, challenge } = request
  const receipt: Omit<RelayMeshAdmissionReceipt, 'signature'> = { networkId, operationId, peerId, challenge, state, ...(directory ? { directory } : {}) }
  return { ...receipt, signature: signMesh({ purpose: receiptPurpose, ...receipt }, authority) }
}

export function parseRelayMeshAdmissionReceipt(
  value: unknown,
  authorityPublicKey: string,
  expected: { networkId: string; operationId: string; peerId: string; challenge?: string },
): RelayMeshAdmissionReceipt {
  const fields = meshObject(value, ['networkId', 'operationId', 'peerId', 'challenge', 'state', 'directory', 'signature'])
  const { networkId, operationId, peerId } = expected
  if (fields.networkId !== networkId || fields.operationId !== operationId || fields.peerId !== peerId)
    return invalidMembership()
  const challenge = meshChallenge(fields.challenge), { state } = fields
  if ((expected.challenge && challenge !== expected.challenge) ||
      state !== 'pending' && state !== 'approved' && state !== 'revoked') return invalidMembership()
  const directory = state === 'approved' ? parseRelayMeshDirectory(fields.directory, networkId, authorityPublicKey) : undefined
  if ((!directory && fields.directory !== undefined) || (directory && !directory.members.some(member => member.peerId === peerId)))
    return invalidMembership()
  const receipt: Omit<RelayMeshAdmissionReceipt, 'signature'> = { networkId, operationId, peerId, challenge, state, ...(directory ? { directory } : {}) }
  if (!verifyMesh({ purpose: receiptPurpose, ...receipt }, fields.signature, authorityPublicKey)) return invalidMembership()
  return { ...receipt, signature: meshString(fields.signature) }
}

function parseObservedMembership(value: unknown): NonNullable<RelayMeshObservation['membership']> {
  const p = meshObject(value, ['revision', 'validUntil', 'members'])
  const members = meshList(p.members).map(meshString)
  if (members.length > 4096 || new Set(members).size !== members.length || members.some(peer => !/^[0-9a-f]{64}$/u.test(peer))) return fail()
  return { revision: meshInteger(p.revision), validUntil: meshInteger(p.validUntil), members }
}

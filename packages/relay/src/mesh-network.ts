import type { IncomingMessage, Server } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { WebSocket, WebSocketServer } from 'ws';
import { SERVER_SOCKET_MAX_PAYLOAD } from './routing-server.js';
import { meshCanonical, meshInteger, meshList, meshObject, meshString, parseRelayMeshConfiguration, parseRelayMeshRecord, parseRelayMeshRoute, relayMeshDialSystemCode, signMesh, verifyMesh, type RelayMeshConfiguration, type RelayMeshDialFailure, type RelayMeshDialIssue, type RelayMeshEndpoint, type RelayMeshObservation, type RelayMeshRecord, type RelayMeshRoute } from './mesh-protocol.js';
import { compareRelayMeshDirectories, parseRelayMeshDirectory, parseRelayMeshNodeProfile, relayMeshPeerId, type RelayMeshDirectory, type RelayMeshNodeProfile, type RelayMeshPublishedNode, type RelayMeshPublisherEndpoint, type RelayMeshCircuitEdge } from './mesh-protocol.js';
import { createMeshAdmission, MESH_ADMISSION_PATH, type MeshAdmissionDestination } from './mesh-admission.js';
import { deviceAccessKeyFingerprint, meshDeviceAccessPurpose, parseMeshDeviceAccessIdentity, verifyMeshDeviceAccess,
  type MeshDeviceAccessBody, type RelayMeshDeviceAccessCandidate, type RelayMeshDeviceAccessIdentity } from './mesh-protocol.js';
const directoryHeader = 'x-agentmux-mesh-directory';
const deviceAccessHeader = 'x-agentmux-mesh-device-access';
type SignedDeviceAccess = MeshDeviceAccessBody & { signature: string };
type NodeProfileBody = { networkId: string; peerId: string; publicKey: string; epoch: number; revision: number; profile: RelayMeshNodeProfile };
type SignedNodeProfile = NodeProfileBody & { signature: string };
type Hello = {
  type: 'hello';
  networkId: string;
  peerId: string;
  epoch: number;
  nonce: string;
};
type Link = {
  ws: WebSocket;
  peerId: string;
  endpoint?: RelayMeshEndpoint;
  useTls: boolean;
  upgraded: boolean;
  dialIssue?: RelayMeshDialIssue;
  dialCancelled?: boolean;
  local: Hello;
  remote?: Hello;
  active: boolean;
  directory?: true;
  deviceAccess?: true;
  deferredDeviceAccess?: Set<string>;
  confirmedDirectory?: string;
  connectionId: string;
  rttMs: number;
  started: number;
  pingAt: number;
  timer?: NodeJS.Timeout;
  timeout?: NodeJS.Timeout;
};
type Circuit = {
  circuitId: string;
  serverId: string;
  path: string[];
  edges?: RelayMeshCircuitEdge[];
  socket: WebSocket;
};
type Open = {
  circuitId: string;
  route: RelayMeshRoute;
  edges: { connectionId: string; sourceEpoch: number; targetEpoch: number }[];
  index: number;
  signature: string;
};
type Opening = {
  open: Open;
  controller: AbortController;
  current(): void;
  finish(): void;
  cancel(): void;
};
type Reservation = {
  link: Link;
  token: string;
  requestId: string;
  timer: NodeJS.Timeout;
  accept(ws: WebSocket): void;
  fail(error: Error): void;
};
type Pending = {
  link: Link;
  timer: NodeJS.Timeout;
  resolve(token: string): void;
  reject(error: Error): void;
};
export interface RelayMeshPorts {
  publishers(): {
    serverId: string;
    generation: string;
  }[];
  acceptClient(serverId: string, socket: WebSocket): void;
  bridge(source: WebSocket, opening: (signal: AbortSignal) => Promise<WebSocket>): () => void;
  nodeProfile?(): Promise<RelayMeshNodeProfile | null>;
  deviceAccessIdentity?(): Promise<RelayMeshDeviceAccessIdentity | null>;
  publisherEndpoint?(serverId: string): RelayMeshPublisherEndpoint | undefined;
  admission?(): MeshAdmissionDestination | undefined;
  adoptDirectory?(directory: RelayMeshDirectory): Promise<void>;
}
const nonce = () => randomBytes(24).toString('base64url');
const failure = () => new Error('The original Relay Mesh circuit is unavailable; encrypted payload is not replayed.');
const endpointUrl = (endpoint: RelayMeshEndpoint, path: string) => `${endpoint.useTls ? 'wss' : 'ws'}://${endpoint.endpoint}${path}`;
const rawRecord = (record: RelayMeshRecord) => { const { signature: _signature, ...body } = record; return body; };
/** Volatile authenticated topology/circuit owner. Original endpoint bytes stay opaque. */
export class RelayMeshNetwork {
  private config?: RelayMeshConfiguration;
  private readonly admission = createMeshAdmission();
  private adoptingDirectory = false;
  private pendingDirectory: { directory: RelayMeshDirectory; sender: Link } | undefined;
  private routeCache: { exact: Map<string, RelayMeshRoute>; byServer: Map<string, RelayMeshRoute | null> } | undefined;
  private memberPins = new Map<string, string>();
  private directoryAdoption: Promise<void> = Promise.resolve();
  private readonly controls = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024, perMessageDeflate: false });
  private readonly data = new WebSocketServer({ noServer: true, maxPayload: SERVER_SOCKET_MAX_PAYLOAD, perMessageDeflate: false });
  private readonly links = new Map<string, Link>();
  private readonly candidates = new Set<Link>();
  private readonly records = new Map<string, RelayMeshRecord>();
  private readonly nodeProfiles = new Map<string, { from: Link; value: SignedNodeProfile }>();
  private ownNodeProfile?: SignedNodeProfile;
  private profileReading = false;
  private profileDirty = false;
  private profileRevision = 0;
  private readonly deviceAccess = new Map<string, SignedDeviceAccess>();
  private accessReading = false;
  private accessDirty = false;
  private accessRevision = 0;
  private readonly circuits = new Map<string, Circuit>();
  private readonly openings = new Map<string, Opening>();
  private readonly dataDials = new Set<{ socket: WebSocket; current(): void }>();
  private readonly dataSockets = new Map<WebSocket, string>();
  private readonly reservations = new Map<string, Reservation>();
  private readonly pending = new Map<string, Pending>();
  private readonly retries = new Map<string, NodeJS.Timeout>();
  private readonly retryCounts = new Map<string, number>();
  private readonly dialFailures = new Map<string, RelayMeshDialFailure>();
  private readonly attachments = new Set<Server>();
  private readonly chosen = new Map<string, RelayMeshRoute>();
  private revision = 0;
  private stopped = false;
  constructor(private readonly ports: RelayMeshPorts, config?: RelayMeshConfiguration) {
    this.controls.on('headers', (headers, request) => {
      if (request.headers[directoryHeader] === '1') headers.push(directoryHeader + ': 1');
      if (request.headers[deviceAccessHeader] === '1' && this.config?.membership) headers.push(deviceAccessHeader + ': 1');
    });
    if (config) this.configure(config);
  }
  configure(value?: RelayMeshConfiguration): void {
    const next = value === undefined ? undefined : parseRelayMeshConfiguration(value);
    if (this.stopped)
      throw new Error('Relay Mesh is stopped.');
    if (this.config && next && (next.networkId !== this.config.networkId || meshCanonical(next.identity) !== meshCanonical(this.config.identity)))
      throw new Error('Keep the original network identity and reserved boot epoch for this runtime.');
    const previous = this.config;
    if (previous && next && previous.membership?.authorityPublicKey !== next.membership?.authorityPublicKey)
      throw new Error('Keep the original Mesh group authority while its network is active.');
    if (previous?.membership && next?.membership) {
      const change = compareRelayMeshDirectories(previous.membership.directory, next.membership.directory);
      if (change === 'older') throw new Error('The original Mesh directory cannot move to an older revision.');
      if (change === 'newer' && next.members.some(member => member.peerId === next.identity.peerId)) {
        const retained = new Set(next.members.map(member => member.peerId));
        for (const link of this.links.values())
          if (retained.has(link.peerId)) this.sendDirectory(link, next.membership.directory);
      }
    }
    this.config = next;
    this.routeCache = undefined;
    this.memberPins = new Map(next?.members.map(member => [member.peerId, member.publicKey]));
    for (const peer of this.deviceAccess.keys())
      if (!next?.membership || !this.memberPins.has(next.identity.peerId) || !this.memberPins.has(peer)) this.deviceAccess.delete(peer);
    for (const [peerId, failure] of this.dialFailures)
      if (!this.hasDialEndpoint(peerId, failure.endpoint))
        this.dialFailures.delete(peerId);
    for (const [id, timer] of this.retries) {
      clearTimeout(timer);
      this.retries.delete(id);
    }
    for (const link of [...this.candidates]) {
      if (!this.permitsNeighbor(link.peerId, Boolean(link.endpoint))) {
        link.dialCancelled = true;
        if (this.links.get(link.peerId) === link)
          this.links.delete(link.peerId);
        link.ws.terminate();
      }
    }
    this.cancelInvalidOpenings();
    for (const [socket, peerId] of this.dataSockets) if (!this.permitsNeighbor(peerId)) socket.terminate();
    for (const [id] of this.records)
      if (!this.memberPins.has(id))
        this.records.delete(id);
    for (const circuit of this.circuits.values())
      if (!next || circuit.path.some(id => !this.memberPins.has(id)) ||
        circuit.path.some((id, index) => index > 0 && circuit.path[index - 1] === next.identity.peerId && !this.permitsNeighbor(id) || index < circuit.path.length - 1 && circuit.path[index + 1] === next.identity.peerId && !this.permitsNeighbor(id)))
        circuit.socket.terminate();
    if (!next) {
      this.records.clear();
      this.nodeProfiles.clear();
      delete this.ownNodeProfile;
      this.chosen.clear();
      return;
    }
    this.publish();
    this.refreshDeviceAccessIdentity();
    for (const peer of next.peers)
      if (!this.links.has(peer.peerId))
        this.dial(peer.peerId);
  }
  private permitsNeighbor(peerId: string, outgoing = false): boolean {
    const configuration = this.config;
    if (!configuration || peerId === configuration.identity.peerId || !this.memberPins.has(peerId) ||
        !this.memberPins.has(configuration.identity.peerId)) return false;
    return configuration.peers.some(peer => peer.peerId === peerId) ||
      !outgoing && configuration.membership?.acceptMembers === true;
  }
  private currentDirectory(): boolean {
    const directory = this.config?.membership?.directory;
    return !directory || directory.validUntil > Date.now();
  }
  private sendDirectory(link: Link, directory: RelayMeshDirectory): void {
    if (link.confirmedDirectory !== directory.signature) this.send(link, { type: 'group-directory', directory });
  }
  private receiveDirectory(input: unknown, sender: Link): void {
    const membership = this.config?.membership;
    if (!membership) return;
    const directory = parseRelayMeshDirectory(input, membership.directory.networkId, membership.authorityPublicKey);
    const change = compareRelayMeshDirectories(membership.directory, directory);
    const confirm = () => this.send(sender, { type: 'group-directory-ack', signature: directory.signature });
    if (change === 'same') { confirm(); return; }
    if (change === 'older' || !this.ports.adoptDirectory) return;
    const pending = this.pendingDirectory;
    if (pending && compareRelayMeshDirectories(pending.directory, directory) !== 'newer') return;
    this.pendingDirectory = { directory, sender };
    if (this.adoptingDirectory) return;
    this.adoptingDirectory = true;
    this.directoryAdoption = this.drainDirectories();
  }
  private async drainDirectories(): Promise<void> {
    try {
      while (!this.stopped && this.pendingDirectory) {
        const { directory, sender } = this.pendingDirectory;
        this.pendingDirectory = undefined;
        const membership = this.config?.membership;
        if (!membership) continue;
        try {
          const change = compareRelayMeshDirectories(membership.directory, directory);
          if (change === 'older') continue;
          if (change === 'newer') {
            await this.ports.adoptDirectory!(directory);
            if (this.stopped || this.config?.membership?.authorityPublicKey !== membership.authorityPublicKey) continue;
            if (compareRelayMeshDirectories(this.config.membership.directory, directory) === 'newer') this.updateGroupDirectory(directory);
          }
          this.send(sender, { type: 'group-directory-ack', signature: directory.signature });
        } catch { /* Keep the current directory. The neighbor retries any unconfirmed revision. */ }
      }
    } finally { this.adoptingDirectory = false; }
  }
  groupValidUntil(): number | undefined { return this.config?.membership?.directory.validUntil; }
  groupDirectory(): RelayMeshDirectory | undefined { return structuredClone(this.config?.membership?.directory); }
  updateGroupDirectory(directory: RelayMeshDirectory): void {
    const config = this.config, membership = config?.membership;
    if (!config || !membership) throw new Error('The original Mesh group is not active.');
    if (compareRelayMeshDirectories(membership.directory, directory) === 'same') return;
    this.configure({ ...config, members: [], membership: { ...membership, directory } });
  }
  publisherChanged(): void { this.publish(); }
  private hasDialEndpoint(peerId: string, endpoint: RelayMeshEndpoint): boolean {
    return !!this.config?.peers.find(peer => peer.peerId === peerId)?.endpoints.some(item => item.endpoint === endpoint.endpoint && item.useTls === endpoint.useTls);
  }
  inspectDialFailure(peerId: string): RelayMeshDialFailure | null {
    return structuredClone(this.dialFailures.get(peerId) ?? null);
  }
  private send(link: Link, value: unknown): void {
    if (link.ws.readyState !== WebSocket.OPEN)
      return;
    const text = JSON.stringify(value);
    // Control-plane in-flight work only; no lifetime/cumulative stream budget.
    if (Buffer.byteLength(text) > 1024 * 1024 || link.ws.bufferedAmount > 2 * 1024 * 1024) {
      link.ws.close(4008, 'Mesh control reader budget');
      return;
    }
    link.ws.send(text, error => { if (error)
      link.ws.terminate(); });
  }
  private dial(peerId: string): void {
    const config = this.config, peer = config?.peers.find(p => p.peerId === peerId);
    if (!config || !peer || !this.permitsNeighbor(peerId, true) || !this.currentDirectory() || this.stopped || this.links.has(peerId) || [...this.candidates].some(l => l.peerId === peerId && l.endpoint))
      return;
    const attempt = this.retryCounts.get(peerId) ?? 0, endpoint = peer.endpoints[attempt % peer.endpoints.length];
    if (!endpoint)
      return;
    const ws = new WebSocket(endpointUrl(endpoint, '/mesh'), { headers: { 'x-agentmux-mesh-peer': config.identity.peerId, [directoryHeader]: '1',
      ...(config.membership ? { [deviceAccessHeader]: '1' } : {}) }, maxPayload: 1024 * 1024, perMessageDeflate: false });
    const link = this.makeLink(ws, peerId, endpoint);
    ws.once('upgrade', response => {
      if (response.headers[directoryHeader] === '1') link.directory = true;
      if (config.membership && response.headers[deviceAccessHeader] === '1') link.deviceAccess = true;
    });
    ws.once('unexpected-response', (_request, response) => {
      const status = response.statusCode;
      if (status !== undefined && status >= 100 && status <= 599 && status !== 101)
        link.dialIssue = { stage: 'websocket-upgrade', httpStatus: status };
      // Handling this event replaces ws's default rejection of a non-upgrade response.
      ws.terminate();
    });
    ws.once('open', () => { link.upgraded = true; this.begin(link); });
  }
  private retry(peerId: string): void {
    if (this.stopped || !this.permitsNeighbor(peerId, true) || !this.currentDirectory() || this.links.has(peerId) || this.retries.has(peerId))
      return;
    const attempt = this.retryCounts.get(peerId) ?? 0;
    this.retryCounts.set(peerId, attempt + 1);
    const delay = Math.min(1000 * 2 ** Math.min(attempt, 5), 30000) * (0.5 + Math.random() / 2);
    this.retries.set(peerId, setTimeout(() => { this.retries.delete(peerId); this.dial(peerId); }, delay).unref());
  }
  private makeLink(ws: WebSocket, peerId: string, endpoint?: RelayMeshEndpoint, incomingTls = false): Link {
    const config = this.config!;
    const link: Link = { ws, peerId, ...(endpoint ? { endpoint } : {}), useTls: endpoint?.useTls ?? incomingTls, upgraded: !endpoint, local: { type: 'hello', networkId: config.networkId, peerId: config.identity.peerId, epoch: config.identity.epoch, nonce: nonce() }, active: false, connectionId: '', rttMs: 0, started: Date.now(), pingAt: 0 };
    this.candidates.add(link);
    link.timeout = setTimeout(() => {
      link.dialIssue ??= { stage: link.upgraded ? 'mesh-authentication' : 'transport', reason: 'timeout' };
      ws.terminate();
    }, 5000).unref();
    ws.on('error', error => {
      if (!link.upgraded) {
        const systemCode = relayMeshDialSystemCode((error as NodeJS.ErrnoException).code);
        link.dialIssue ??= { stage: 'transport', reason: 'error', ...(systemCode ? { systemCode } : {}) };
      }
      ws.terminate();
    });
    ws.on('message', raw => { try {
      this.receive(link, JSON.parse(raw.toString()));
    }
    catch {
      if (!link.active)
        link.dialIssue = { stage: 'mesh-authentication', reason: 'invalid-protocol' };
      ws.close(4003, 'Invalid authenticated Mesh protocol');
    } });
    ws.on('pong', () => {
      if (!link.active || !link.pingAt)
        return;
      const measured = Math.max(1, Date.now() - link.pingAt), bucket = Math.ceil(measured / 10) * 10;
      link.pingAt = 0;
      if (bucket !== link.rttMs) {
        link.rttMs = bucket;
        this.publish();
      }
    });
    ws.once('close', () => {
      clearTimeout(link.timeout);
      clearInterval(link.timer);
      this.candidates.delete(link);
      for (const [origin, profile] of this.nodeProfiles) if (profile.from === link) this.nodeProfiles.delete(origin);
      if (link.endpoint && !link.dialCancelled && !link.active && !this.stopped && !this.links.has(peerId) && this.hasDialEndpoint(peerId, link.endpoint)) {
        const issue = link.dialIssue ?? { stage: link.upgraded ? 'mesh-authentication' : 'transport', reason: 'closed' };
        this.dialFailures.set(peerId, { ...issue, endpoint: link.endpoint, observedAt: Date.now() });
      }
      if (this.links.get(peerId) === link) {
        this.links.delete(peerId);
        this.publish();
      }
      this.cancelInvalidOpenings();
      for (const [id, pending] of this.pending)
        if (pending.link === link) {
          clearTimeout(pending.timer);
          this.pending.delete(id);
          pending.reject(failure());
        }
      for (const [id, reservation] of this.reservations)
        if (reservation.link === link) {
          clearTimeout(reservation.timer);
          this.reservations.delete(id);
          reservation.fail(failure());
        }
      this.retry(peerId);
    });
    return link;
  }
  private begin(link: Link): void { this.send(link, link.local); }
  private signedInGroup(body: object) {
    const authority = this.config?.membership?.authorityPublicKey;
    return authority ? { ...body, authority } : body;
  }
  private proofBody(link: Link) {
    return this.signedInGroup({ purpose: 'agentmux-relay-mesh-peer/1', hellos: [link.local, link.remote!].sort((a, b) => a.peerId.localeCompare(b.peerId)) });
  }
  private receive(link: Link, value: unknown): void {
    const config = this.config;
    if (!config)
      throw failure();
    if (link.active && this.links.get(link.peerId) === link && typeof value === 'object' && value !== null &&
        'type' in value && value.type === 'device-access') {
      if (link.deviceAccess && config.membership && this.currentDirectory()) {
        try {
          const frame = meshObject(value, ['type', 'record']);
          this.receiveDeviceAccess(frame.record, link, config);
        } catch { /* Optional evidence cannot close an authenticated circuit. */ }
      }
      return;
    }
    const frame = meshObject(value, ['type', 'networkId', 'peerId', 'epoch', 'nonce', 'signature', 'record', 'requestId', 'open', 'token', 'reason', 'directory']);
    if (!link.active) {
      if (frame.type === 'hello' && !link.remote) {
        const hello = meshObject(frame, ['type', 'networkId', 'peerId', 'epoch', 'nonce']);
        if (hello.peerId !== link.peerId || hello.networkId !== config.networkId || !this.permitsNeighbor(link.peerId, Boolean(link.endpoint)) || !this.currentDirectory())
          throw failure();
        const challenge = meshString(hello.nonce);
        if (!/^[A-Za-z0-9_-]{32}$/u.test(challenge))
          throw failure();
        link.remote = { type: 'hello', networkId: config.networkId, peerId: link.peerId, epoch: meshInteger(hello.epoch), nonce: challenge };
        this.send(link, { type: 'proof', signature: signMesh(this.proofBody(link), config.identity) });
        return;
      }
      if (frame.type !== 'proof' || !link.remote || !this.currentDirectory() || !this.permitsNeighbor(link.peerId, Boolean(link.endpoint)) || !verifyMesh(this.proofBody(link), frame.signature, this.memberPins.get(link.peerId) ?? ''))
        throw failure();
      link.connectionId = createHash('sha256').update(meshCanonical(this.proofBody(link))).digest('hex');
      const incumbent = this.links.get(link.peerId);
      if (incumbent && (incumbent.remote!.epoch > link.remote.epoch || incumbent.remote!.epoch === link.remote.epoch && incumbent.connectionId < link.connectionId)) {
        link.ws.close(4009, 'Duplicate Mesh control');
        return;
      }
      this.links.set(link.peerId, link);
      link.active = true;
      this.dialFailures.delete(link.peerId);
      clearTimeout(link.timeout);
      // A duplicate control election never closes independently owned data circuits.
      incumbent?.ws.close(4009, 'Duplicate Mesh control');
      link.rttMs = Math.ceil(Math.max(1, Date.now() - link.started) / 10) * 10;
      this.retryCounts.delete(link.peerId);
      link.timer = setInterval(() => { if (link.pingAt) {
        link.ws.terminate();
        return;
      }
        const membership = this.config?.membership;
        if (membership) this.sendDirectory(link, membership.directory);
        if (link.deferredDeviceAccess?.size) this.sendDeviceAccess(link, link.deferredDeviceAccess);
        link.pingAt = Date.now(); link.ws.ping();
      }, 10000).unref();
      this.publish();
      for (const record of this.records.values())
        this.send(link, { type: 'record', record });
      if (config.membership) this.sendDirectory(link, config.membership.directory);
      if (link.deviceAccess && config.membership) this.sendDeviceAccess(link, this.deviceAccess.keys());
      if (link.directory) {
        if (this.ownNodeProfile) this.sendNodeProfile(link, this.ownNodeProfile);
        for (const { from, value } of this.nodeProfiles.values()) {
          if (from.peerId === value.peerId && this.profileSourceCurrent(from, value))
            this.sendNodeProfile(link, value);
        }
        this.refreshNodeProfile();
      }
      return;
    }
    if (this.links.get(link.peerId) !== link)
      throw failure();
    if (frame.type === 'group-directory-ack') {
      const directory = config.membership?.directory;
      if (directory && frame.signature === directory.signature) link.confirmedDirectory = directory.signature;
      return;
    }
    if (frame.type === 'group-directory') {
      // An incorrect directory offers no authority over the confirmed group or its link.
      try { this.receiveDirectory(frame.directory, link); } catch { /* Keep the current signed directory. */ }
      return;
    }
    if (frame.type === 'record') {
      this.adoptRecord(frame.record, link);
      return;
    }
    if (frame.type === 'node-profile' && link.directory) {
      // An optional display record has no control authority or effect on a healthy circuit.
      try { this.adoptNodeProfile(frame.record, link); } catch { /* unconfirmed metadata is omitted */ }
      return;
    }
    const requestId = meshString(frame.requestId);
    if (frame.type === 'reserved') {
      const pending = this.pending.get(requestId);
      if (!pending || pending.link !== link)
        throw failure();
      clearTimeout(pending.timer);
      this.pending.delete(requestId);
      pending.resolve(meshString(frame.token));
      return;
    }
    if (frame.type === 'failed') {
      const pending = this.pending.get(requestId);
      if (pending?.link === link) {
        clearTimeout(pending.timer);
        this.pending.delete(requestId);
        pending.reject(failure());
      }
      for (const [token, reservation] of this.reservations) if (reservation.link === link && reservation.requestId === requestId) {
        clearTimeout(reservation.timer); this.reservations.delete(token); reservation.fail(failure());
      }
      return;
    }
    if (frame.type !== 'open')
      throw failure();
    let lease: Opening | undefined;
    try {
      const open = this.parseOpen(frame.open, link);
      lease = this.claim(open, link);
      const original = lease;
      if (link.endpoint) {
        const token = meshString(frame.token);
        void this.dialData(link, token, original.controller.signal, original.current).then(ws => this.acceptCircuit(original, ws))
          .catch(() => { original.cancel(); this.send(link, { type: 'failed', requestId }); });
      } else {
        if (frame.token !== undefined) throw failure();
        const token = this.reserve(link, requestId, ws => this.acceptCircuit(original, ws), () => original.cancel(), original.controller.signal);
        this.send(link, { type: 'reserved', requestId, token });
      }
    } catch {
      lease?.cancel();
      // Refuse this exact attempted circuit; do not discard other healthy readers.
      this.send(link, { type: 'failed', requestId });
    }
  }
  private assertOpenCurrent(open: Open, incoming?: Link): void {
    const config = this.config, path = open.route.path, index = open.index;
    if (this.stopped || !config || !this.currentDirectory() || path[index] !== config.identity.peerId || path.some(id => !this.memberPins.has(id))) throw failure();
    for (const edgeIndex of [index - 1, index]) {
      if (edgeIndex < 0 || edgeIndex >= open.edges.length) continue;
      const neighbor = edgeIndex < index ? path[index - 1]! : path[index + 1]!;
      const link = this.links.get(neighbor), edge = open.edges[edgeIndex]!;
      if (!this.permitsNeighbor(neighbor) || !link?.active || link.ws.readyState !== WebSocket.OPEN || link.connectionId !== edge.connectionId ||
        (edgeIndex < index ? edge.targetEpoch !== config.identity.epoch || edge.sourceEpoch !== link.remote!.epoch : edge.sourceEpoch !== config.identity.epoch || edge.targetEpoch !== link.remote!.epoch) ||
        edgeIndex < index && incoming !== undefined && incoming !== link) throw failure();
    }
    if (index === path.length - 1 && !this.ports.publishers().some(p => p.serverId === open.route.serverId && p.generation === open.route.publisherGeneration)) throw failure();
  }
  private claim(open: Open, incoming?: Link): Opening {
    this.assertOpenCurrent(open, incoming);
    if (this.circuits.has(open.circuitId) || this.openings.has(open.circuitId)) throw failure();
    const own = this.config!.identity.peerId;
    const adjacent = open.route.path.filter((_id, index) => Math.abs(index - open.index) === 1);
    for (const id of adjacent) if ([...this.openings.values()].filter(o => {
      const index = o.open.route.path.indexOf(own); return o.open.route.path[index - 1] === id || o.open.route.path[index + 1] === id;
    }).length >= 128) throw failure();
    const controller = new AbortController();
    const lease: Opening = { open, controller,
      current: () => { if (controller.signal.aborted || this.openings.get(open.circuitId) !== lease) throw failure(); this.assertOpenCurrent(open, incoming); },
      finish: () => { if (this.openings.get(open.circuitId) === lease) this.openings.delete(open.circuitId); },
      cancel: () => { lease.finish(); controller.abort(); },
    };
    this.openings.set(open.circuitId, lease);
    return lease;
  }
  private cancelInvalidOpenings(): void {
    for (const lease of this.openings.values()) { try { lease.current(); } catch { lease.cancel(); } }
    for (const dial of this.dataDials) { try { dial.current(); } catch { dial.socket.terminate(); } }
  }
  private publish(): void {
    const config = this.config;
    if (!config || this.stopped)
      return;
    const body = { version: 1 as const, networkId: config.networkId, originPeerId: config.identity.peerId, epoch: config.identity.epoch, revision: ++this.revision,
      neighbors: [...this.links.values()].filter(l => l.active).map(l => ({ peerId: l.peerId, peerEpoch: l.remote!.epoch, connectionId: l.connectionId, rttMs: l.rttMs,
        ...(config.membership ? { transport: { carrier: l.useTls ? 'wss' as const : 'ws' as const,
          dialerPeerId: l.endpoint ? config.identity.peerId : l.peerId, observedAt: l.started } } : {}) })).sort((a, b) => a.peerId.localeCompare(b.peerId)),
      publishers: this.ports.publishers().map(publisher => {
        const endpoint = config.membership && this.ports.publisherEndpoint?.(publisher.serverId);
        return endpoint ? { ...publisher, endpoint } : publisher;
      }).sort((a, b) => a.serverId.localeCompare(b.serverId)), advertisedIngress: [...(config.advertisedIngress ?? [])] };
    const record = { ...body, signature: signMesh(this.signedInGroup(body), config.identity) };
    this.records.set(config.identity.peerId, record);
    this.routeCache = undefined;
    for (const link of this.links.values())
      this.send(link, { type: 'record', record });
  }
  private rememberDeviceAccess(record: SignedDeviceAccess, from?: Link): void {
    this.deviceAccess.set(record.peerId, record);
    for (const link of this.links.values())
      if (link !== from && link.deviceAccess) this.sendDeviceAccess(link, [record.peerId]);
  }
  private sendDeviceAccess(link: Link, peers: Iterable<string>): void {
    if (!this.currentDirectory()) return;
    for (const peer of peers) {
      const record = this.deviceAccess.get(peer);
      if (record && link.ws.bufferedAmount >= 1024 * 1024) {
        // Keep only an origin until the existing control heartbeat can send its newest claim.
        (link.deferredDeviceAccess ??= new Set()).add(peer);
        continue;
      }
      link.deferredDeviceAccess?.delete(peer);
      if (record) this.send(link, { type: 'device-access', record });
    }
  }
  private receiveDeviceAccess(input: unknown, from: Link, config: RelayMeshConfiguration): void {
    const p = meshObject(input, ['networkId', 'authorityPublicKey', 'peerId', 'epoch', 'revision', 'identity', 'signature']);
    const peerId = meshString(p.peerId), pin = this.memberPins.get(peerId);
    if (!pin || peerId === config.identity.peerId) return;
    const epoch = meshInteger(p.epoch), revision = meshInteger(p.revision), previous = this.deviceAccess.get(peerId);
    if (peerId === from.peerId && epoch !== from.remote?.epoch || epoch < (this.records.get(peerId)?.epoch ?? 0) ||
        previous && (epoch < previous.epoch || epoch === previous.epoch && revision <= previous.revision)) return;
    const body: MeshDeviceAccessBody = { networkId: meshString(p.networkId), authorityPublicKey: meshString(p.authorityPublicKey),
      peerId, epoch, revision, identity: p.identity === null ? null : parseMeshDeviceAccessIdentity(p.identity) };
    if (!verifyMeshDeviceAccess(body, p.signature, { networkId: config.networkId, authorityPublicKey: config.membership!.authorityPublicKey }, pin)) return;
    this.rememberDeviceAccess({ ...body, signature: meshString(p.signature) }, from);
  }
  refreshDeviceAccessIdentity(): void {
    const config = this.config, read = this.ports.deviceAccessIdentity;
    if (this.stopped || !config?.membership || !this.currentDirectory() || !this.memberPins.has(config.identity.peerId) || !read) return;
    if (this.accessReading) { this.accessDirty = true; return; }
    this.accessReading = true;
    void Promise.resolve().then(read).then(value => value === null ? null : parseMeshDeviceAccessIdentity(value)).catch(() => null).then(identity => {
      if (this.stopped || this.config !== config || this.accessDirty || !this.currentDirectory()) return;
      const previous = this.deviceAccess.get(config.identity.peerId);
      if (previous && meshCanonical(previous.identity) === meshCanonical(identity)) return;
      const body: MeshDeviceAccessBody = { networkId: config.networkId, authorityPublicKey: config.membership!.authorityPublicKey,
        peerId: config.identity.peerId, epoch: config.identity.epoch, revision: ++this.accessRevision, identity };
      this.rememberDeviceAccess({ ...body, signature: signMesh({ purpose: meshDeviceAccessPurpose, ...body }, config.identity) });
    }).finally(() => {
      this.accessReading = false;
      if (this.accessDirty) { this.accessDirty = false; this.refreshDeviceAccessIdentity(); }
    });
  }
  private deviceAccessCandidates(routes: readonly RelayMeshRoute[]): RelayMeshDeviceAccessCandidate[] {
    const config = this.config, result: RelayMeshDeviceAccessCandidate[] = [];
    if (!config?.membership || !this.currentDirectory() || !this.deviceAccess.size || !this.memberPins.has(config.identity.peerId)) return result;
    const emitted = new Set<string>();
    for (const route of routes) {
      const peer = route.originPeerId, record = this.deviceAccess.get(peer);
      if (!record?.identity || !route.endpoint || record.identity.runtimeId !== route.endpoint.runtimeId ||
          this.records.get(peer)?.epoch !== record.epoch || peer === config.identity.peerId || emitted.has(peer)) continue;
      const { networkId, authorityPublicKey, peerId, epoch, revision, identity } = record;
      result.push({ ...identity, networkId, authorityPublicKey, peerId, epoch, revision, keyFingerprint: deviceAccessKeyFingerprint(identity.clientPublicKey) });
      emitted.add(peer);
    }
    return result;
  }
  refreshNodeProfile(): void {
    const config = this.config, read = this.ports.nodeProfile;
    if (this.stopped || !config || !read) return;
    if (this.profileReading) { this.profileDirty = true; return; }
    this.profileReading = true;
    void Promise.resolve().then(read).then(value => {
      if (!value || this.stopped || this.config !== config) return;
      const profile = parseRelayMeshNodeProfile(value);
      if (!profile.displayName && !profile.location && !this.ownNodeProfile) return;
      if (this.ownNodeProfile && meshCanonical(this.ownNodeProfile.profile) === meshCanonical(profile)) return;
      const body = { networkId: config.networkId, peerId: config.identity.peerId, publicKey: config.identity.publicKey,
        epoch: config.identity.epoch, revision: ++this.profileRevision, profile };
      const signed = { ...body, signature: signMesh(this.signedInGroup(body), config.identity) };
      this.ownNodeProfile = signed;
      for (const link of this.links.values()) this.sendNodeProfile(link, signed);
    }).catch(() => {}).finally(() => {
      this.profileReading = false;
      if (this.profileDirty) { this.profileDirty = false; this.refreshNodeProfile(); }
    });
  }
  private sendNodeProfile(link: Link, record: SignedNodeProfile): void {
    if (link.directory && link.ws.bufferedAmount < 1024 * 1024) this.send(link, { type: 'node-profile', record });
  }
  private profileSourceCurrent(from: Link, value: NodeProfileBody): boolean {
    if (this.links.get(from.peerId) !== from) return false;
    if (from.peerId === value.peerId) return from.remote?.epoch === value.epoch;
    const advertisement = this.records.get(from.peerId);
    return advertisement?.epoch === from.remote?.epoch &&
      advertisement?.neighbors.some(peer => peer.peerId === value.peerId && peer.peerEpoch === value.epoch) === true;
  }
  private adoptNodeProfile(input: unknown, from: Link): void {
    const config = this.config!;
    const p = meshObject(input, ['networkId', 'peerId', 'publicKey', 'epoch', 'revision', 'profile', 'signature']);
    const body: NodeProfileBody = { networkId: meshString(p.networkId), peerId: meshString(p.peerId), publicKey: meshString(p.publicKey),
      epoch: meshInteger(p.epoch), revision: meshInteger(p.revision), profile: parseRelayMeshNodeProfile(p.profile) };
    if (body.networkId !== config.networkId || body.peerId === config.identity.peerId || !this.profileSourceCurrent(from, body)) return;
    const prior = this.nodeProfiles.get(body.peerId);
    if (prior && this.profileSourceCurrent(prior.from, prior.value) && (prior.from.peerId === body.peerId && from.peerId !== body.peerId ||
      prior.value.epoch > body.epoch || prior.value.epoch === body.epoch && prior.value.revision >= body.revision)) return;
    if (relayMeshPeerId(body.publicKey) !== body.peerId || !verifyMesh(this.signedInGroup(body), p.signature, body.publicKey)) return;
    const value = { ...body, signature: meshString(p.signature) };
    this.nodeProfiles.set(body.peerId, { from, value });
    if (from.peerId === body.peerId) {
      for (const link of this.links.values()) if (link !== from) this.sendNodeProfile(link, value);
    }
  }
  private publishedNodes(): RelayMeshPublishedNode[] {
    const own = this.ownNodeProfile;
    const nodes = own && (own.profile.displayName || own.profile.location) ? [{ ...own.profile, peerId: own.peerId, viaPeerId: own.peerId }] : [];
    for (const [peerId, { from, value }] of this.nodeProfiles) {
      if (!this.profileSourceCurrent(from, value)) { this.nodeProfiles.delete(peerId); continue; }
      if (value.profile.displayName || value.profile.location) nodes.push({ ...value.profile, peerId, viaPeerId: from.peerId });
    }
    return nodes.sort((a, b) => a.peerId.localeCompare(b.peerId));
  }
  private adoptRecord(value: unknown, sender: Link): void {
    const config = this.config!, record = parseRelayMeshRecord(value), pin = this.memberPins.get(record.originPeerId);
    if (record.networkId !== config.networkId)
      throw failure();
    // Peers can retain a wider configured membership. Their forwarded records do
    // not grant local membership, and a local revocation must not close that peer.
    if (!pin)
      return;
    if (!verifyMesh(this.signedInGroup(rawRecord(record)), record.signature, pin) ||
      record.originPeerId === sender.peerId && record.epoch !== sender.remote!.epoch ||
      record.neighbors.some(n => n.peerId === record.originPeerId))
      throw failure();
    if (record.originPeerId === config.identity.peerId)
      return;
    const prior = this.records.get(record.originPeerId);
    if (prior && (record.epoch < prior.epoch || record.epoch === prior.epoch && record.revision <= prior.revision))
      return;
    this.records.set(record.originPeerId, record);
    this.routeCache = undefined;
    for (const [id, profile] of this.nodeProfiles) if (profile.from === sender && !this.profileSourceCurrent(sender, profile.value)) this.nodeProfiles.delete(id);
    for (const link of this.links.values())
      if (link !== sender)
        this.send(link, { type: 'record', record });
  }
  private edge(from: string, to: string): number | null {
    const a = this.records.get(from), b = this.records.get(to), ab = a?.neighbors.find(n => n.peerId === to), ba = b?.neighbors.find(n => n.peerId === from);
    if (!a || !b || !ab || !ba || ab.connectionId !== ba.connectionId || ab.peerEpoch !== b.epoch || ba.peerEpoch !== a.epoch)
      return null;
    if (from === this.config?.identity.peerId && this.links.get(to)?.connectionId !== ab.connectionId)
      return null;
    return Math.max(ab.rttMs, ba.rttMs);
  }
  private routeIndex() {
    if (this.routeCache) return this.routeCache;
    const byServer = new Map<string, RelayMeshRoute | null>(), exact = new Map<string, RelayMeshRoute>();
    const config = this.config;
    if (!config) return { exact, byServer };
    const self = config.identity.peerId, distances = new Map<string, {
      path: string[];
      rttMs: number;
    }>([[self, { path: [self], rttMs: 0 }]]);
    const compare = (a: {
      path: string[];
      rttMs: number;
    }, b: {
      path: string[];
      rttMs: number;
    }) => a.path.length - b.path.length || Math.floor(a.rttMs / 20) - Math.floor(b.rttMs / 20) || a.path.join('/').localeCompare(b.path.join('/'));
    // Hops are the primary metric. Finish the entire previous level before
    // selecting a path within the next distance bucket.
    let frontier = new Set([self]);
    while (frontier.size) {
      const nextLevel = new Set<string>();
      for (const from of frontier) {
        const previous = distances.get(from)!;
        for (const { peerId: to } of this.records.get(from)?.neighbors ?? []) {
          if (!this.memberPins.has(to)) continue;
          const prior = distances.get(to);
          if (prior && prior.path.length <= previous.path.length) continue;
          const metric = this.edge(from, to);
          if (metric === null) continue;
          const next = { path: [...previous.path, to], rttMs: previous.rttMs + metric };
          if (!prior || compare(next, prior) < 0) distances.set(to, next);
          nextLevel.add(to);
        }
      }
      frontier = nextLevel;
    }
    const selected = exact;
    for (const [originPeerId, record] of this.records) {
      const path = distances.get(originPeerId);
      if (!path)
        continue;
      for (const publisher of record.publishers) {
        const candidate: RelayMeshRoute = { serverId: publisher.serverId, originPeerId, publisherGeneration: publisher.generation, path: path.path, hops: path.path.length - 1, rttMs: path.rttMs, advertisedIngress: record.advertisedIngress, ...(publisher.endpoint ? { endpoint: publisher.endpoint } : {}) };
        selected.set(this.publisherKey(publisher.serverId, originPeerId), candidate);
      }
    }
    for (const [id, route] of selected) {
      const old = this.chosen.get(id);
      if (old && old.originPeerId === route.originPeerId && old.publisherGeneration === route.publisherGeneration && old.path.length === route.path.length) {
        let metric = 0, valid = true;
        for (let i = 1; i < old.path.length; i++) {
          const rtt = this.edge(old.path[i - 1]!, old.path[i]!);
          if (rtt === null) {
            valid = false;
            break;
          }
          metric += rtt;
        }
        if (valid && Math.floor(metric / 20) === Math.floor(route.rttMs / 20))
          selected.set(id, { ...route, path: old.path, rttMs: metric });
      }
    }
    this.chosen.clear();
    for (const [id, route] of selected) {
      this.chosen.set(id, route);
      const prior = byServer.get(route.serverId);
      if (config.membership && byServer.has(route.serverId)) byServer.set(route.serverId, null);
      else if (!prior || compare(route, prior) < 0) byServer.set(route.serverId, route);
    }
    return this.routeCache = { exact, byServer };
  }
  private publisherKey(serverId: string, originPeerId: string): string { return originPeerId + ':' + serverId; }
  routes(): RelayMeshRoute[] {
    const routes = this.routeIndex();
    const published = this.config?.membership ? [...routes.exact.values()] : [...routes.byServer.values()].filter(route => route !== null);
    return published.sort((a, b) => a.serverId.localeCompare(b.serverId) || a.originPeerId.localeCompare(b.originPeerId));
  }
  isLocalOrigin(origin: string): boolean { return this.config?.identity.peerId === origin; }
  resolvePublisher(serverId: string, originPeerId?: string): RelayMeshRoute | null {
    const index = this.routeIndex();
    return structuredClone((originPeerId ? index.exact.get(this.publisherKey(serverId, originPeerId)) : index.byServer.get(serverId)) ?? null);
  }
  private parseOpen(value: unknown, link: Link): Open {
    const p = meshObject(value, ['circuitId', 'route', 'edges', 'index', 'signature']), r = meshObject(p.route, ['serverId', 'originPeerId', 'publisherGeneration', 'path', 'hops', 'rttMs', 'advertisedIngress', 'endpoint']);
    const path = meshList(r.path).map(meshString), index = meshInteger(p.index), config = this.config!;
    if (path.length > config.members.length || new Set(path).size !== path.length || path[index] !== config.identity.peerId || path[index - 1] !== link.peerId ||
      path.some(id => !this.memberPins.has(id)) || path.at(-1) !== r.originPeerId || r.hops !== path.length - 1 || this.circuits.has(meshString(p.circuitId)))
      throw failure();
    const edges = meshList(p.edges).map(value => {
      const edge = meshObject(value, ['connectionId', 'sourceEpoch', 'targetEpoch']);
      return { connectionId: meshString(edge.connectionId), sourceEpoch: meshInteger(edge.sourceEpoch), targetEpoch: meshInteger(edge.targetEpoch) };
    });
    if (edges.length !== path.length - 1 || edges[index - 1]!.connectionId !== link.connectionId || edges[index - 1]!.sourceEpoch !== link.remote!.epoch || edges[index - 1]!.targetEpoch !== config.identity.epoch)
      throw failure();
    for (let i = index; i < path.length - 1; i++) {
      const from = this.records.get(path[i]!), to = this.records.get(path[i + 1]!), edge = from?.neighbors.find(n => n.peerId === path[i + 1]);
      if (this.edge(path[i]!, path[i + 1]!) === null || edge?.connectionId !== edges[i]!.connectionId || from?.epoch !== edges[i]!.sourceEpoch || to?.epoch !== edges[i]!.targetEpoch)
        throw failure();
    }
    const serverId = meshString(r.serverId), publisherGeneration = meshString(r.publisherGeneration), route = parseRelayMeshRoute(p.route);
    const origin = this.memberPins.get(path[0]!);
    if (!origin || !verifyMesh(this.signedInGroup({ purpose: 'agentmux-relay-mesh-circuit/1', networkId: config.networkId, circuitId: p.circuitId, route, edges }), p.signature, origin))
      throw failure();
    if (index === path.length - 1 && !this.ports.publishers().some(p => p.serverId === serverId && p.generation === publisherGeneration))
      throw failure();
    return { circuitId: meshString(p.circuitId), index, route, edges, signature: meshString(p.signature) };
  }
  private reserve(link: Link, requestId: string, accept: (ws: WebSocket) => void, fail: (error: Error) => void, signal: AbortSignal): string {
    if ([...this.reservations.values()].filter(r => r.link === link).length >= 128)
      throw failure();
    if (signal.aborted) throw failure();
    const cleanup = () => { clearTimeout(timer); this.reservations.delete(token); signal.removeEventListener('abort', abort); };
    const abort = () => { cleanup(); fail(failure()); };
    const token = nonce(), timer = setTimeout(abort, 10000).unref();
    this.reservations.set(token, { link, requestId, token, timer,
      accept: ws => { cleanup(); if (signal.aborted) ws.terminate(); else accept(ws); },
      fail: error => { cleanup(); fail(error); },
    });
    signal.addEventListener('abort', abort, { once: true });
    return token;
  }
  private dialData(link: Link, token: string, signal: AbortSignal, current: () => void): Promise<WebSocket> {
    return new Promise((resolve, reject) => {
      if (!link.endpoint || signal.aborted) {
        reject(failure());
        return;
      }
      try { current(); } catch (error) { reject(error); return; }
      const ws = new WebSocket(endpointUrl(link.endpoint, '/mesh/data'), { headers: { authorization: 'Bearer ' + token, 'x-agentmux-mesh-peer': this.config!.identity.peerId }, maxPayload: SERVER_SOCKET_MAX_PAYLOAD, handshakeTimeout: 5000, perMessageDeflate: false });
      this.ownDataSocket(ws, link.peerId);
      const dial = { socket: ws, current };
      this.dataDials.add(dial);
      const abort = () => { ws.terminate(); reject(failure()); };
      signal.addEventListener('abort', abort, { once: true });
      ws.once('open', () => { ws.pause(); try { signal.throwIfAborted(); current(); this.dataDials.delete(dial); resolve(ws); } catch (error) { ws.terminate(); reject(error); } });
      ws.on('error', reject);
      ws.once('close', () => { this.dataDials.delete(dial); signal.removeEventListener('abort', abort); reject(failure()); });
    });
  }
  private async segment(open: Open, signal: AbortSignal): Promise<WebSocket> {
    this.assertOpenCurrent(open);
    const next = open.route.path[open.index + 1], link = next ? this.links.get(next) : undefined;
    if (!link?.active || signal.aborted)
      throw failure();
    const requestId = nonce(), wire = { ...open, index: open.index + 1 };
    if (link.endpoint) {
      const token = await new Promise<string>((resolve, reject) => {
        if ([...this.pending.values()].filter(p => p.link === link).length >= 128) {
          reject(failure());
          return;
        }
        const cleanup = () => { clearTimeout(timer); this.pending.delete(requestId); signal.removeEventListener('abort', abort); };
        const abort = () => { cleanup(); reject(failure()); };
        const timer = setTimeout(abort, 10000).unref();
        this.pending.set(requestId, { link, timer, resolve: token => { cleanup(); resolve(token); }, reject: error => { cleanup(); reject(error); } });
        signal.addEventListener('abort', abort, { once: true });
        this.send(link, { type: 'open', requestId, open: wire });
      });
      signal.throwIfAborted();
      return await this.dialData(link, token, signal, () => this.assertOpenCurrent(open));
    }
    return await new Promise<WebSocket>((resolve, reject) => {
      const token = this.reserve(link, requestId, ws => { try { this.assertOpenCurrent(open); resolve(ws); } catch (error) { ws.terminate(); reject(error); } }, reject, signal);
      this.send(link, { type: 'open', requestId, open: wire, token });
    });
  }
  private track(open: Open, ws: WebSocket): void {
    if (this.circuits.has(open.circuitId) || ws.readyState !== WebSocket.OPEN) throw failure();
    const adjacent = open.route.path.filter((_id, i) => Math.abs(i - open.index) === 1);
    const self = this.config!.identity.peerId;
    if (adjacent.some(id => [...this.circuits.values()].filter(c => {
      const index = c.path.indexOf(self); return c.path[index - 1] === id || c.path[index + 1] === id;
    }).length >= 128)) {
      ws.terminate();
      throw failure();
    }
    const edges = this.config?.membership ? open.edges.map(({ connectionId }, index) => {
      const source = open.route.path[index]!, target = open.route.path[index + 1]!;
      const forward = this.records.get(source)?.neighbors.find(neighbor => neighbor.peerId === target && neighbor.connectionId === connectionId);
      const reverse = this.records.get(target)?.neighbors.find(neighbor => neighbor.peerId === source && neighbor.connectionId === connectionId);
      const transport = forward?.transport;
      return { connectionId, ...(transport && transport.carrier === reverse?.transport?.carrier &&
        transport.dialerPeerId === reverse.transport.dialerPeerId && [source, target].includes(transport.dialerPeerId) ? { transport } : {}) };
    }) : undefined;
    this.circuits.set(open.circuitId, { circuitId: open.circuitId, serverId: open.route.serverId, path: open.route.path,
      ...(edges ? { edges } : {}), socket: ws });
    ws.once('close', () => { if (this.circuits.get(open.circuitId)?.socket === ws)
      this.circuits.delete(open.circuitId); });
  }
  private acceptCircuit(lease: Opening, ws: WebSocket): void {
    try {
      lease.current();
      const open = lease.open;
      this.track(open, ws);
      lease.finish();
      if (open.index === open.route.path.length - 1)
        this.ports.acceptClient(open.route.serverId, ws);
      else
        this.ports.bridge(ws, signal => this.segment(open, signal));
      ws.resume();
    }
    catch {
      lease.cancel();
      ws.terminate();
    }
  }
  async openClient(serverId: string, signal: AbortSignal, originPeerId?: string): Promise<WebSocket> {
    const route = this.resolvePublisher(serverId, originPeerId);
    if (!this.currentDirectory() || !route || route.hops < 1)
      throw failure();
    const edges = route.path.slice(1).map((toId, index) => {
      const from = this.records.get(route.path[index]!)!, to = this.records.get(toId)!, edge = from.neighbors.find(n => n.peerId === toId)!;
      return { connectionId: edge.connectionId, sourceEpoch: from.epoch, targetEpoch: to.epoch };
    });
    const circuitId = nonce(), open = { circuitId, route, edges, index: 0, signature: signMesh(this.signedInGroup({ purpose: 'agentmux-relay-mesh-circuit/1', networkId: this.config!.networkId, circuitId, route, edges }), this.config!.identity) };
    const lease = this.claim(open);
    try {
      const ws = await this.segment(open, AbortSignal.any([signal, lease.controller.signal]));
      try { signal.throwIfAborted(); lease.current(); this.track(open, ws); lease.finish(); return ws; }
      catch (error) { ws.terminate(); throw error; }
    } catch (error) { lease.cancel(); throw error; }
  }
  private upgrade = (request: IncomingMessage, socket: import('node:stream').Duplex, head: Buffer) => {
    let path: URL;
    try { path = new URL(request.url ?? '/', 'http://localhost'); }
    catch {
      if (!socket.destroyed && !socket.writableEnded) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    if (path.pathname !== '/mesh' && path.pathname !== '/mesh/data' && path.pathname !== MESH_ADMISSION_PATH)
      return;
    const deny = () => socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    const config = this.config, peerId = request.headers['x-agentmux-mesh-peer'];
    if (path.pathname === MESH_ADMISSION_PATH) {
      const destination = !this.stopped && !path.search && config?.membership?.acceptMembers ? this.ports.admission?.() : undefined;
      if (destination) this.admission.upgrade(request, socket, head, destination);
      else deny();
      return;
    }
    if (!config || this.stopped || typeof peerId !== 'string' || path.search || !this.permitsNeighbor(peerId) || !this.currentDirectory()) {
      deny();
      return;
    }
    if (path.pathname === '/mesh') {
      if ([...this.candidates].filter(l => l.peerId === peerId).length >= 4) {
        deny();
        return;
      }
      this.controls.handleUpgrade(request, socket, head, ws => {
        const link = this.makeLink(ws, peerId, undefined, Boolean((request.socket as import('node:tls').TLSSocket).encrypted));
        if (request.headers[directoryHeader] === '1') link.directory = true;
        if (config.membership && request.headers[deviceAccessHeader] === '1') link.deviceAccess = true;
        this.begin(link);
      });
    }
    else {
      const authorization = request.headers.authorization, token = authorization?.startsWith('Bearer ') ? authorization.slice(7) : '', r = this.reservations.get(token);
      if (!r || r.link.peerId !== peerId || this.links.get(peerId) !== r.link || !r.link.active) {
        deny();
        return;
      }
      this.reservations.delete(token);
      clearTimeout(r.timer);
      this.data.handleUpgrade(request, socket, head, ws => { this.ownDataSocket(ws, peerId); ws.pause(); r.accept(ws); });
    }
  };
  private ownDataSocket(socket: WebSocket, peerId: string): void {
    this.dataSockets.set(socket, peerId);
    socket.on('error', () => socket.terminate());
    socket.once('close', () => this.dataSockets.delete(socket));
  }
  attach(server: Server) { if (this.stopped || this.attachments.has(server))
    throw new Error('Mesh listener already attached.'); this.attachments.add(server); server.on('upgrade', this.upgrade); return { detach: () => { this.attachments.delete(server); server.removeListener('upgrade', this.upgrade); } }; }
  inspect(options?: { deviceAccess?: true }): RelayMeshObservation {
    const c = this.config;
    const publishedNodes = c ? this.publishedNodes() : [];
    const routes = this.routes();
    const deviceAccessCandidates = options?.deviceAccess ? this.deviceAccessCandidates(routes) : undefined;
    return structuredClone({ protocol: 1, state: c ? 'active' : 'disabled', networkId: c?.networkId ?? null, identity: c ? { peerId: c.identity.peerId, publicKey: c.identity.publicKey, epoch: c.identity.epoch } : null,
      peers: [...new Set([...(c?.peers.map(peer => peer.peerId) ?? []), ...this.links.keys()])].map(peerId => {
        const link = this.links.get(peerId);
        return { peerId, state: link ? 'connected' : this.retries.has(peerId) ? 'disconnected' : 'connecting',
          connectionId: link?.connectionId ?? null, rttMs: link?.rttMs ?? null };
      }),
      records: [...this.records.values()], routes, circuits: [...this.circuits.values()].map(({ socket: _socket, ...publicCircuit }) => publicCircuit),
      ...(deviceAccessCandidates?.length ? { deviceAccessCandidates } : {}),
      ...(c?.membership ? { membership: { revision: c.membership.directory.revision, validUntil: c.membership.directory.validUntil,
        members: c.members.map(member => member.peerId) } } : {}),
      ...(publishedNodes.length ? { publishedNodes } : {}) }) as RelayMeshObservation;
  }
  async stop(): Promise<void> {
    if (this.stopped)
      return;
    this.stopped = true;
    const sockets = new Set([...this.candidates].map(link => link.ws).concat([...this.dataSockets.keys()]));
    const closed = [...sockets].map(socket => socket.readyState === WebSocket.CLOSED ? Promise.resolve() : new Promise<void>(resolve => socket.once('close', () => resolve())));
    for (const lease of this.openings.values()) lease.cancel();
    for (const dial of this.dataDials) dial.socket.terminate();
    for (const socket of sockets) socket.terminate();
    for (const server of this.attachments)
      server.removeListener('upgrade', this.upgrade);
    this.attachments.clear();
    for (const timer of this.retries.values())
      clearTimeout(timer);
    this.retries.clear();
    for (const l of this.candidates)
      l.ws.terminate();
    for (const c of this.circuits.values())
      c.socket.terminate();
    for (const r of this.reservations.values()) {
      clearTimeout(r.timer);
      r.fail(failure());
    }
    this.reservations.clear();
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(failure());
    }
    this.pending.clear();
    for (const server of [this.controls, this.data])
      for (const ws of server.clients)
        ws.terminate();
    await Promise.all([this.controls, this.data].map(s => new Promise<void>(resolve => s.close(() => resolve()))));
    await Promise.all(closed);
    await this.admission.stop();
    await this.directoryAdoption;
    this.deviceAccess.clear();
    this.config = undefined; this.links.clear(); this.candidates.clear(); this.records.clear(); this.circuits.clear(); this.openings.clear(); this.dataDials.clear(); this.dataSockets.clear(); this.chosen.clear();
  }
}

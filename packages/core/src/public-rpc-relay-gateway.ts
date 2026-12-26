import { randomBytes } from 'node:crypto'
import { startAgentMuxRpcRelayPublisher } from './rpc-relay-publisher.js'
import { exportPublicKey } from '@agentmux/relay/e2ee'
import type { AgentMuxControlServer } from './public-rpc-server.js'
import { readFile } from 'node:fs/promises'
import { createServer, type RequestListener, type Server } from 'node:http'
import { createServer as createHttpsServer } from 'node:https'
import { isAbsolute } from 'node:path'
import type { Socket } from 'node:net'
import { createRelayGateway, parseRelayGatewayConfiguration, parseRelayMeshConfiguration, type RelayMeshDirectory, type RelayMeshIdentity, type MeshAdmissionDestination, hashPublisherToken, requestMeshAdmission } from '@agentmux/relay/gateway'
import { AgentMuxError } from './errors.js'
import { connectionOfferUrl, parseConnectionOffer } from '@agentmux/relay/offer'
import { isDeepStrictEqual } from 'node:util'
import { acquireMeshPeerOwner, type MeshPeerLease } from './mesh-peer-owner.js'
import { assertOriginalMeshJoinInput, MeshGroupStore, type MeshGroupAuthority } from './mesh-group-store.js'
import { isMeshGroupMethod, type MeshGroupInspection, type MeshGroupMethod, type MeshGroupParams, type MeshGroupResults } from './mesh-group-rpc.js'
import { GatewayMobileSite } from './gateway-mobile.js'
import { MeshNetworkState } from './mesh-network-state.js'
import type { MeshNetworkIdentity } from './mesh-network-identity.js'
import { parseMeshNetworkResult, type MeshDeviceApproval, type MeshNetworkConfiguration, type MeshNetworkInspection, type MeshNetworkMethod, type MeshNetworkParams, type MeshNetworkPort, type MeshNetworkResults, type MeshOwner, type MeshApplyObservation, type MeshEndpointObservation, type MeshNetworkSummary, defaultMeshNetworkConfiguration } from './mesh-network.js'
import { explainMeshApplyIssue, explainMeshDialFailure, unobservedMeshDial } from './mesh-connection-guidance.js'
import type { NodePublishingPort } from './node-publishing.js'
import type {
  AgentMuxMeshEndpointSource, AgentMuxRelayGatewayConfiguration, AgentMuxRelayGatewayObservation,
  AgentMuxRelayGatewaySource, AgentMuxRelayInspection,
} from './public-rpc-relay-contract.js'

export type * from './public-rpc-relay-contract.js'

function record(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key)))
    throw new AgentMuxError('Relay gateway data is malformed.', 'CONTROL_PROTOCOL_ERROR')
  return value as Record<string, unknown>
}
const text = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && !/[\0\r\n]/u.test(value)

export function parseAgentMuxRelayInspection(value: unknown): AgentMuxRelayInspection {
  const p = record(value, ['gateway']), gateway = record(p.gateway, ['state', 'listener', 'issue'])
  if (typeof gateway.state !== 'string' || !['disabled', 'starting', 'listening', 'unavailable'].includes(gateway.state)) throw new AgentMuxError('Relay gateway state is malformed.', 'CONTROL_PROTOCOL_ERROR')
  if ((gateway.state === 'listening') !== (gateway.listener !== undefined) || (gateway.state === 'unavailable') !== (gateway.issue !== undefined))
    throw new AgentMuxError('Relay gateway observation has inconsistent state.', 'CONTROL_PROTOCOL_ERROR')
  if (gateway.listener !== undefined) {
    const listener = record(gateway.listener, ['host', 'port', 'tls'])
    if (!text(listener.host) || !Number.isInteger(listener.port) || Number(listener.port) < 1 || Number(listener.port) > 65535 || typeof listener.tls !== 'boolean')
      throw new AgentMuxError('Relay gateway listener is malformed.', 'CONTROL_PROTOCOL_ERROR')
  }
  if (gateway.issue !== undefined) {
    const issue = record(gateway.issue, ['code', 'message'])
    if (!text(issue.code) || !text(issue.message)) throw new AgentMuxError('Relay gateway issue is malformed.', 'CONTROL_PROTOCOL_ERROR')
  }
  return structuredClone(value) as AgentMuxRelayInspection
}

function configuration(value: unknown): AgentMuxRelayGatewayConfiguration {
  const p = record(value, ['publishers', 'listen'])
  const checked = parseRelayGatewayConfiguration({ port: 0, publishers: p.publishers })
  if (p.listen === undefined) return { publishers: checked.publishers }
  const listen = record(p.listen, ['host', 'port', 'tls'])
  if (!text(listen.host) || !Number.isInteger(listen.port) || Number(listen.port) < 0 || Number(listen.port) > 65535)
    throw new Error('Relay gateway binding is invalid.')
  let tls: { key: string; cert: string } | undefined
  if (listen.tls !== undefined) {
    const source = record(listen.tls, ['key', 'cert'])
    if (typeof source.key !== 'string' || !source.key || typeof source.cert !== 'string' || !source.cert) throw new Error('Relay gateway TLS configuration is invalid.')
    tls = { key: source.key, cert: source.cert }
  }
  return { publishers: checked.publishers, listen: { host: listen.host, port: Number(listen.port), ...(tls ? { tls } : {}) } }
}

export type MeshGatewayState = { directory: string; owner: MeshOwner; write?: typeof import('./durable-write.js').durableWriteFile }
export type MeshGatewayEndpoint = { source: AgentMuxMeshEndpointSource; server: Pick<AgentMuxControlServer, 'openAuthenticatedFrames'> }
export type MeshGatewayProfile = NonNullable<NodePublishingPort['meshProfile']>

/** One Mesh domain and its gateway, publishers, admission and listener lifetime. */
export class CoreRelayGateway implements MeshNetworkPort {
  private state: AgentMuxRelayGatewayObservation
  private startup: Promise<void> | undefined
  private readonly shutdown = new AbortController()
  private runtime: ReturnType<typeof createRelayGateway> | undefined
  private attachment: { detach(): void } | undefined
  private activeListener: { server: Server; tls: boolean; binding: unknown; owned: boolean } | undefined
  private mobileSite: GatewayMobileSite | undefined
  private readonly listeners = new Map<Server, Set<Socket>>()
  private releaseObservation: (() => void) | undefined
  private shared: { server: Server; tls: boolean } | undefined
  private readonly settings: MeshNetworkState | undefined
  private applyState: MeshApplyObservation = { state: 'disabled' }
  private sourceKind: MeshNetworkInspection['source'] = 'none'
  private desiredRevision: string | null = null
  private desiredConfiguration: MeshNetworkConfiguration | undefined
  private retainedGroupDomain: string | undefined
  private settingsConfirmed = false
  private activeRevision: string | null = null
  private activeConfiguration: MeshNetworkConfiguration | undefined
  private peerOwner: Awaited<ReturnType<typeof acquireMeshPeerOwner>> | undefined
  private publication: MeshPeerLease | undefined
  private activeIdentity: RelayMeshIdentity | undefined
  private joinFlight: { input: MeshGroupParams['mesh.group.join']; promise: Promise<import('./mesh-group-rpc.js').MeshGroupJoinResult> } | undefined
  private joinTimer: NodeJS.Timeout | undefined
  private readonly groups: MeshGroupStore | undefined
  private endpointObservation: MeshEndpointObservation
  private endpointOpening: ReturnType<AgentMuxMeshEndpointSource> | undefined
  private endpointValue: Awaited<ReturnType<AgentMuxMeshEndpointSource>> | undefined
  private endpointPublisher: ReturnType<typeof startAgentMuxRpcRelayPublisher> | undefined
  private endpointListener: Awaited<ReturnType<CoreRelayGateway['listener']>> | undefined
  private endpointAttachment: { detach(): void } | undefined
  private readonly endpointToken = randomBytes(32).toString('base64url')
  private allowedDeviceKeys = new Set<string>()
  private readonly endpointReaders = new Set<{ publicKey: string; controller: AbortController }>()
  private application: Promise<void> = Promise.resolve()
  constructor(private readonly source: AgentMuxRelayGatewaySource | undefined, private readonly meshState?: MeshGatewayState & { domain?: string; identity?: MeshNetworkIdentity; prepare?: () => Promise<void> }, private readonly localEndpoint?: MeshGatewayEndpoint, private readonly nodeProfile?: MeshGatewayProfile, private readonly nativeAccessKey?: () => Promise<string | null>) {
    this.state = { state: source === undefined ? 'disabled' : 'starting' }
    this.endpointObservation = { state: localEndpoint ? 'unavailable' : 'not-provided', ...(localEndpoint ? { issue: { code: 'MESH_ENDPOINT_DISABLED', message: 'Enable this original Host endpoint through explicit Mesh settings and allowed device keys.' } } : {}) }
    if (meshState) this.groups = new MeshGroupStore(meshState.directory, meshState.owner.runtimeId)
    if (meshState) this.settings = new MeshNetworkState({ ...meshState, signal: this.shutdown.signal, validate: async config => {
      if (config.role !== 'disabled') {
        await this.settings!.identity.initializeIdentity()
        const identity = this.settings!.identity.publicIdentity()!
        const group = this.groupAuthority(config)
        const members = group ? this.groups!.readDirectory(group).members : config.members
        if (!members.some(member => member.peerId === identity.peerId && member.publicKey === identity.publicKey) || config.peers.some(peer => peer.peerId === identity.peerId)) throw new AgentMuxError('This Mesh configuration must pin its original local network identity.', 'MESH_IDENTITY_MISMATCH')
        if (group && config.role === 'gateway' && identity.publicKey !== group.authorityPublicKey && !config.group?.issuer)
          throw new AgentMuxError('An approved group gateway needs the original management ingress.', 'MESH_GROUP_ISSUER_UNAVAILABLE')
        if (this.activeConfiguration?.role !== 'disabled' && this.activeConfiguration &&
            (this.activeConfiguration.networkId !== config.networkId || this.activeConfiguration.group?.authorityPublicKey !== config.group?.authorityPublicKey)) throw new AgentMuxError('A live network identity cannot change its network domain. Its current paths and Core remain available.', 'MESH_DOMAIN_MISMATCH')
      }
    }, claimPeer: () => this.settings!.identity.acquirePublication(meshState.owner.runtimeId),
    validateDeviceApproval: (approval, saved, proposed) => this.validateDeviceApproval(approval, saved, proposed),
    adopt: state => this.adopt(state) })
  }
  localPeer(): { networkId: string; peerId: string } | undefined {
    return this.activeConfiguration && this.activeIdentity && { networkId: this.activeConfiguration.networkId, peerId: this.activeIdentity.peerId }
  }
  ready(): Promise<void> { return this.startup ?? Promise.resolve() }

  configuredDomain(): string | undefined { return this.meshState?.domain ?? this.desiredConfiguration?.networkId ?? this.retainedGroupDomain }

  pendingDomain(): string | undefined { return this.groups?.localJoin()?.input.configuration.networkId }

  settingsReadable(): boolean { return this.settingsConfirmed }

  originalUnconfirmedDomain(): string | undefined {
    const join = this.groups?.localJoin()
    if (join?.outcome === 'pending') return join.input.configuration.networkId
    if (!this.desiredConfiguration && this.retainedGroupDomain) return this.retainedGroupDomain
    return this.applyState.issue?.code === 'MESH_SAVE_UNCONFIRMED' ? this.desiredConfiguration?.networkId : undefined
  }

  hasDomainEvidence(): boolean {
    if (this.desiredConfiguration || this.retainedGroupDomain || !this.settingsConfirmed) return true
    try { return Boolean(this.groups?.localJoin()) }
    catch { return true }
  }

  summary(): MeshNetworkSummary | undefined {
    const saved = this.desiredConfiguration
    const join = !saved || saved.role === 'disabled' ? this.groups?.localJoin() : undefined
    if (!saved && !join && !this.retainedGroupDomain && this.applyState.state !== 'unavailable') return undefined
    const domain = this.meshState?.domain ?? join?.input.configuration.networkId ?? saved?.networkId ?? this.retainedGroupDomain
    if (domain === undefined) return
    return { domain, role: saved?.role ?? 'disabled', mode: join || saved?.group || this.retainedGroupDomain ? 'signed' : 'manual', apply: structuredClone(this.applyState) }
  }

  inspect(): AgentMuxRelayInspection { return { gateway: structuredClone(this.state) } }
  start(shared?: { server: Server; tls: boolean }): void {
    if (this.startup || this.shutdown.signal.aborted) return
    this.shared = shared
    this.startup = (async () => {
      if (this.source !== undefined) try { await this.openStatic() } catch {
        if (!this.shutdown.signal.aborted) this.unavailable('RELAY_GATEWAY_UNAVAILABLE', 'Relay gateway configuration or listener is unavailable. The original Unix Core and Sessions remain available.')
      }
      if (!this.settings || this.shutdown.signal.aborted) return
      try { await this.settings.identity.initializeIdentity() } catch {
        if (!this.shutdown.signal.aborted) this.applyState = { state: 'unavailable', issue: { code: 'MESH_IDENTITY_UNCONFIRMED', message: 'The original Mesh identity is unavailable. Preserve its file; original Core capabilities remain available.' } }
      }
      if (this.shutdown.signal.aborted) return
      try {
        const desired = await this.settings.desired()
        if (this.shutdown.signal.aborted) return
        this.settingsConfirmed = true
        if (desired) {
          this.desiredRevision = desired.revision
          this.desiredConfiguration = desired.configuration
          if (desired.confirmed) this.adopt(desired)
          else this.applyState = { state: 'unavailable', issue: { code: 'MESH_SAVE_UNCONFIRMED', message: 'The original Mesh save is unconfirmed. Inspect that original operation; no network setting was replayed.' } }
        } else {
          this.retainedGroupDomain = this.groups?.recordedDirectoryDomain()
          if (this.retainedGroupDomain)
            this.applyState = { state: 'unavailable', issue: { code: 'MESH_GROUP_CONFIGURATION_UNCONFIRMED', message: 'The retained directory has no confirmed local settings. Read the original group operation.' } }
        }
        this.scheduleGroupJoin()
      } catch {
        this.settingsConfirmed = false
        if (!this.shutdown.signal.aborted) this.applyState = { state: 'unavailable', issue: { code: 'MESH_SETTINGS_UNAVAILABLE', message: 'The original Mesh settings are unreadable. Preserve their file; other Core capabilities remain available.' } }
      }
    })()
    void this.startup.catch(() => {})
  }
  private unavailable(code: string, message: string): void { this.state = { state: 'unavailable', issue: { code, message } } }
  private async listener(binding: { host: string; port: number; tls?: { key: string; cert: string } } | undefined, sameBinding: unknown) {
    if (this.activeListener && isDeepStrictEqual(this.activeListener.binding, sameBinding)) return this.activeListener
    if (!binding) {
      if (!this.shared?.server.listening) throw new Error('No explicitly configured HTTP listener can be borrowed.')
      return { ...this.shared, binding: sameBinding, owned: false }
    }
    this.shutdown.signal.throwIfAborted()
    const receive: RequestListener = (request, response) => {
      const site = this.mobileSite
      if (!site || this.activeListener?.server !== server) {
        response.writeHead(404, { 'Cache-Control': 'no-store' }); response.end(); return
      }
      void site.serve(request, response).catch(() => response.destroy())
    }
    const server = binding.tls ? createHttpsServer(binding.tls, receive) : createServer(receive), sockets = new Set<Socket>()
    this.listeners.set(server, sockets)
    server.on('connection', socket => { sockets.add(socket); socket.once('close', () => sockets.delete(socket)) })
    try {
      await new Promise<void>((resolve, reject) => {
        const finish = (error?: Error) => { server.off('error', failed); this.shutdown.signal.removeEventListener('abort', aborted); error ? reject(error) : resolve() }
        const failed = (error: Error) => finish(error)
        const aborted = () => { server.close(() => {}); finish(new Error('Gateway startup stopped.')) }
        server.once('error', failed); this.shutdown.signal.addEventListener('abort', aborted, { once: true })
        server.listen(binding.port, binding.host, () => this.shutdown.signal.aborted ? aborted() : finish())
      })
      this.shutdown.signal.throwIfAborted()
      return { server, tls: binding.tls !== undefined, binding: sameBinding, owned: true }
    } catch (error) { for (const socket of sockets) socket.destroy(); server.close(() => {}); this.listeners.delete(server); throw error }
  }
  private installListener(next: { server: Server; tls: boolean; binding: unknown; owned: boolean } | undefined) {
    if (this.activeListener?.server === next?.server) { if (!next) this.state = { state: 'disabled' }; return }
    const previous = this.activeListener
    this.releaseObservation?.(); this.releaseObservation = undefined
    this.attachment?.detach(); this.attachment = undefined
    this.activeListener = next
    this.mobileSite = undefined
    if (next) {
      this.attachment = this.runtime!.attach(next.server, { owned: next.owned })
      const unavailable = () => { if (!this.shutdown.signal.aborted && this.activeListener === next) this.unavailable('RELAY_GATEWAY_LISTENER_UNAVAILABLE', 'The original network listener is unavailable. Other Core services and Sessions are retained.') }
      next.server.on('close', unavailable); next.server.on('error', unavailable)
      this.releaseObservation = () => { next.server.off('close', unavailable); next.server.off('error', unavailable) }
      const address = next.server.address()
      if (!address || typeof address === 'string' || !next.server.listening) throw new Error('Original listener is not confirmed.')
      this.state = { state: 'listening', listener: { host: address.address, port: address.port, tls: next.tls } }
    } else this.state = { state: 'disabled' }
    // Retired acceptance stops immediately; already accepted healthy sockets keep their runtime owner.
    if (previous?.owned) previous.server.close(() => { this.listeners.delete(previous.server) })
  }
  private async openStatic(): Promise<void> {
    let source: unknown = this.source
    if (source && typeof source === 'object' && 'configurationPath' in source) {
      const p = record(source, ['configurationPath'])
      if (!text(p.configurationPath) || !isAbsolute(p.configurationPath)) throw new Error('Gateway configuration requires its exact absolute path.')
      source = JSON.parse(await readFile(p.configurationPath, { encoding: 'utf8', signal: this.shutdown.signal }))
    }
    const config = configuration(source)
    const next = await this.listener(config.listen, config.listen ?? 'borrowed')
    if (this.shutdown.signal.aborted || this.desiredRevision !== null) { if (next.owned) next.server.close(() => {}); return }
    this.runtime = createRelayGateway({ publishers: config.publishers }, this.nodeProfile, this.groupPorts)
    this.installListener(next); this.sourceKind = 'static'
  }
  private adopt(state: { revision: string; configuration: MeshNetworkConfiguration }) {
    if (this.shutdown.signal.aborted || this.activeRevision === state.revision) return
    this.desiredRevision = state.revision
    this.desiredConfiguration = state.configuration
    this.retainedGroupDomain = undefined
    this.applyState = { state: 'starting' }
    this.application = this.application.then(async () => {
      await this.startup
      if (this.shutdown.signal.aborted || this.activeRevision === state.revision) return
      try { await this.apply(state) }
      catch (error) {
        // Retain the previously active runtime on optional apply failure.
        const issue = error instanceof AgentMuxError && (error.code?.startsWith('MESH_PEER_OWNER_') || error.code === 'MESH_GROUP_ISSUER_MISMATCH') ? { code: error.code, message: error.message } :
          { code: 'MESH_APPLY_UNAVAILABLE', message: 'The saved Mesh revision could not be applied. The prior active listener, network paths and Core remain available; inspect the original settings.' }
        if (!this.shutdown.signal.aborted) this.applyState = { state: 'unavailable', issue }
      }
    })
    void this.application.catch(() => {})
  }
  private async endpoint(): Promise<Awaited<ReturnType<AgentMuxMeshEndpointSource>> | undefined> {
    if (!this.localEndpoint) return undefined
    if (this.endpointValue) return this.endpointValue
    this.endpointObservation = { state: 'starting' }
    this.endpointOpening ??= Promise.resolve().then(() => this.localEndpoint!.source(this.shutdown.signal)).catch(error => { this.endpointOpening = undefined; throw error })
    const original = this.endpointOpening
    const value = await new Promise<Awaited<ReturnType<AgentMuxMeshEndpointSource>>>((resolve, reject) => {
      const aborted = () => reject(this.shutdown.signal.reason)
      this.shutdown.signal.addEventListener('abort', aborted, { once: true })
      original.then(resolve, reject).finally(() => this.shutdown.signal.removeEventListener('abort', aborted))
      if (this.shutdown.signal.aborted) aborted()
    }).catch(error => { if (!this.shutdown.signal.aborted) this.endpointObservation = { state: 'unavailable', issue: { code: 'MESH_ENDPOINT_UNAVAILABLE', message: 'This original Host endpoint identity is unavailable. Preserve its files and inspect the original owner.' } }; throw error })
    this.shutdown.signal.throwIfAborted()
    this.endpointValue = value
    return value
  }
  private async publishEndpoint(value: Awaited<ReturnType<AgentMuxMeshEndpointSource>>, listener: Awaited<ReturnType<CoreRelayGateway['listener']>>) {
    const address = listener.server.address()
    if (!address || typeof address === 'string') throw new Error('Original private endpoint listener unavailable')
    const relay = { endpoint: `127.0.0.1:${address.port}`, useTls: false }
    const offer = parseConnectionOffer({ v: 2, serverId: value.serverId, daemonPublicKeyB64: exportPublicKey(value.keyPair.publicKey), relay })
    const domain = this.activeConfiguration!.networkId
    this.endpointPublisher = startAgentMuxRpcRelayPublisher({ meshDomain: domain, server: this.localEndpoint!.server, serverId: value.serverId, keyPair: value.keyPair, relay, publisherToken: this.endpointToken,
      onState: state => {
        if (this.shutdown.signal.aborted) return
        this.endpointObservation = state === 'connected' ? { state: 'available', offer } : { state: state === 'starting' ? 'starting' : 'unavailable', ...(state === 'disconnected' ? { issue: { code: 'MESH_ENDPOINT_DISCONNECTED', message: 'This original Host endpoint publisher is disconnected; Sessions remain retained.' } } : {}) }
        this.runtime?.refreshDeviceAccessIdentity()
      },
      authorize: async (publicKey, metadata) => {
        if (!this.allowedDeviceKeys.has(publicKey)) throw new AgentMuxError('This device key is not admitted by this original Host Mesh endpoint.', 'CONTROL_PERMISSION_DENIED')
        const authorization = await value.authorize(publicKey, metadata)
        if (this.shutdown.signal.aborted || !this.allowedDeviceKeys.has(publicKey) || authorization.principal.kind !== 'device') { await authorization.dispose?.(); throw new AgentMuxError('This original Mesh device pin was revoked.', 'CONTROL_PERMISSION_DENIED') }
        const reader = { publicKey, controller: new AbortController() }; this.endpointReaders.add(reader)
        return { principal: authorization.principal, signal: AbortSignal.any([this.shutdown.signal, reader.controller.signal, ...(authorization.signal ? [authorization.signal] : [])]),
          assertCurrent: async () => { if (!this.allowedDeviceKeys.has(publicKey)) throw new AgentMuxError('The original endpoint device pin was revoked.', 'CONTROL_PERMISSION_DENIED'); await authorization.assertCurrent?.() },
          dispose: async () => { this.endpointReaders.delete(reader); await authorization.dispose?.() } }
      } })
  }
  private async apply(state: { revision: string; configuration: MeshNetworkConfiguration }) {
    const config = state.configuration
    const group = this.groupAuthority(config)
    let lease: typeof this.peerOwner
    const publication = config.role !== 'disabled' && !this.publication
      ? await this.settings!.identity.acquirePublication(this.meshState!.owner.runtimeId) : undefined
    try {
      const local = this.settings!.identity.publicIdentity()
      if (group && local && !this.peerOwner) lease = await acquireMeshPeerOwner(group.networkId, group.authorityPublicKey, local.peerId,
        local.publicKey === group.authorityPublicKey ? this.meshState!.owner.runtimeId : undefined, false)
      this.shutdown.signal.throwIfAborted()
      const identity = config.role === 'disabled' ? undefined : await this.settings!.identity.reserveEpoch()
      this.shutdown.signal.throwIfAborted()
      // Network forwarding never waits for the optional original RPC identity.
      const endpoint = config.role !== 'disabled' ? this.endpointValue : undefined
      const publishers = [...config.publishers]
      if (endpoint && publishers.some(p => p.serverId === endpoint.serverId)) throw new AgentMuxError('Public gateway admission cannot replace the original local endpoint publisher.', 'MESH_ENDPOINT_COLLISION')
      if (endpoint) publishers.push({ serverId: endpoint.serverId, tokenHash: hashPublisherToken(this.endpointToken) })
      let binding: Parameters<CoreRelayGateway['listener']>[0]
      if (config.listen) {
        let tls: { key: string; cert: string } | undefined
        if (config.listen.tls) {
          const [key, cert] = await Promise.all([readFile(config.listen.tls.keyPath, { encoding: 'utf8', signal: this.shutdown.signal }), readFile(config.listen.tls.certPath, { encoding: 'utf8', signal: this.shutdown.signal })]); tls = { key, cert }
        }
        binding = { host: config.listen.host, port: config.listen.port, ...(tls ? { tls } : {}) }
      }
      const next = config.role === 'gateway' ? await this.listener(binding, config.listen ?? 'borrowed') : undefined
      try {
        this.shutdown.signal.throwIfAborted()
        const membership = group ? { authorityPublicKey: group.authorityPublicKey,
          directory: this.groups!.readDirectory(group), acceptMembers: config.role === 'gateway' } : undefined
        const mesh = identity && parseRelayMeshConfiguration({ networkId: config.networkId, identity, members: config.members, peers: config.peers,
          advertisedIngress: config.advertisedIngress, ...(membership ? { membership } : {}) })
        if (this.runtime) await this.runtime.configure({ publishers, ...(mesh ? { mesh } : {}) })
        else this.runtime = createRelayGateway({ publishers, ...(mesh ? { mesh } : {}) }, this.nodeProfile, this.groupPorts)
        this.shutdown.signal.throwIfAborted()
        this.installListener(next)
        this.allowedDeviceKeys = new Set(config.endpointAccess.allowedClientKeys)
        for (const reader of this.endpointReaders) if (!this.allowedDeviceKeys.has(reader.publicKey)) reader.controller.abort()
        if (config.role === 'disabled' && this.endpointPublisher) { await this.endpointPublisher.stop(); this.endpointPublisher = undefined }
        if (config.role === 'disabled' && this.localEndpoint) this.endpointObservation = { state: 'unavailable', issue: { code: 'MESH_ENDPOINT_DISABLED', message: 'This original Core Mesh endpoint is disabled; Sessions remain retained.' } }
        this.shutdown.signal.throwIfAborted()
        this.activeIdentity = identity
        if (lease) this.peerOwner = lease
        if (publication) this.publication = publication
        if (!identity && this.publication) { await this.publication.close(); this.publication = undefined }
        if (!group && this.peerOwner) { await this.peerOwner.close(); this.peerOwner = undefined }
        this.activeRevision = state.revision; this.activeConfiguration = structuredClone(config); this.sourceKind = 'managed'
        if (next?.owned && this.meshState && this.mobileSite?.domain !== config.networkId)
          this.mobileSite = new GatewayMobileSite(this.meshState.directory, this.meshState.owner.runtimeId, config.networkId)
        this.applyState = { state: config.role === 'disabled' ? 'disabled' : 'active' }
        if (config.role !== 'disabled') this.refreshNodeProfile()
        if (config.role !== 'disabled' && this.localEndpoint) this.scheduleEndpoint(state.revision)
      } catch (error) { if (next?.owned && next.server !== this.activeListener?.server) { next.server.close(() => {}); this.listeners.delete(next.server) }; throw error }
    } finally {
      if (publication && publication !== this.publication) await publication.close()
      if (lease && lease !== this.peerOwner) await lease.close()
    }
  }
  private scheduleEndpoint(revision: string): void {
    void this.endpoint().then(value => {
      if (!value || this.shutdown.signal.aborted) return
      this.application = this.application.then(async () => {
        if (this.shutdown.signal.aborted || this.activeRevision !== revision || this.desiredRevision !== revision) return
        if (this.endpointPublisher) return
        const config = this.activeConfiguration!
        if (config.role === 'disabled') return
        if (config.publishers.some(p => p.serverId === value.serverId)) throw new AgentMuxError('Public gateway admission cannot replace the original local endpoint publisher.', 'MESH_ENDPOINT_COLLISION')
        const publishers = [...config.publishers, { serverId: value.serverId, tokenHash: hashPublisherToken(this.endpointToken) }]
        this.runtime!.configurePublishers(publishers)
        this.endpointListener ??= await this.listener({ host: '127.0.0.1', port: 0 }, 'private-original-endpoint')
        this.shutdown.signal.throwIfAborted()
        this.endpointAttachment ??= this.runtime!.attach(this.endpointListener.server, { owned: this.endpointListener.owned })
        await this.publishEndpoint(value, this.endpointListener)
      }).catch(() => {
        if (!this.shutdown.signal.aborted && this.activeRevision === revision) this.endpointObservation = { state: 'unavailable', issue: { code: 'MESH_ENDPOINT_UNAVAILABLE', message: 'The optional original RPC endpoint is unavailable. Original network forwarding, Unix Core and Sessions remain available.' } }
      })
    }).catch(() => {})
  }
  refreshNodeProfile(): void {
    this.runtime?.refreshNodeProfile()
    this.refreshDeviceAccessIdentity()
  }
  refreshDeviceAccessIdentity(): void {
    this.runtime?.refreshDeviceAccessIdentity()
  }

  private inspection(peerId?: string, domain = this.activeConfiguration?.networkId, deviceAccess?: true): MeshNetworkInspection {
    if (!this.meshState) throw new AgentMuxError('This original Core has no durable Mesh settings owner.', 'MESH_OWNER_UNAVAILABLE')
    const network = this.runtime?.inspectMesh(deviceAccess ? { deviceAccess } : undefined) ?? null
    const members = this.runtime?.groupDirectory()?.members ?? this.activeConfiguration?.members ?? []
    const configuredOrigins = this.activeConfiguration?.role === 'disabled' ? 0 : members.length
    const pins = new Set(members.map(member => member.peerId))
    const observedOrigins = network?.records.filter(record => pins.has(record.originPeerId)).length ?? 0
    let peerDial: MeshNetworkInspection['peerDial']
    if (peerId) {
      const lastFailure = this.runtime?.inspectMeshDialFailure(peerId) ?? null
      const connected = network?.peers.some(peer => peer.peerId === peerId && peer.state === 'connected')
      const guidance = this.applyState.issue ? explainMeshApplyIssue(this.applyState.issue)
        : connected ? null : lastFailure ? explainMeshDialFailure(lastFailure) : unobservedMeshDial
      peerDial = { peerId, lastFailure, guidance }
    }
    return { owner: this.meshState.owner, ...this.domainScope(domain), identity: this.settings?.identity.publicIdentity() ?? null, desiredRevision: this.desiredRevision, activeRevision: this.activeRevision, source: this.sourceKind, apply: structuredClone(this.applyState), gateway: structuredClone(this.state), network, endpoint: structuredClone(this.endpointObservation), observedAt: Date.now(), coverage: { configuredOrigins, observedOrigins, complete: configuredOrigins === observedOrigins }, ...(peerDial ? { peerDial } : {}) }
  }
  private domainScope(domain = this.meshState?.domain): { domain?: string } { return domain === undefined ? {} : { domain } }

  private groupAuthority(config?: MeshNetworkConfiguration): MeshGroupAuthority | undefined {
    return config?.group && config.role !== 'disabled' ?
      { networkId: config.networkId, authorityPublicKey: config.group.authorityPublicKey } : undefined
  }

  private validateDeviceApproval(approval: MeshDeviceApproval, saved: MeshNetworkConfiguration, proposed: MeshNetworkConfiguration): void {
    const group = this.groupAuthority(saved)
    const candidate = group?.authorityPublicKey === approval.authorityPublicKey &&
      this.activeConfiguration?.networkId === saved.networkId && this.runtime?.inspectMesh({ deviceAccess: true }).deviceAccessCandidates?.find(candidate =>
        candidate.networkId === saved.networkId && candidate.authorityPublicKey === approval.authorityPublicKey &&
        candidate.peerId === approval.peerId && candidate.runtimeId === approval.runtimeId && candidate.epoch === approval.epoch &&
        candidate.revision === approval.revision && candidate.keyFingerprint === approval.keyFingerprint)
    if (!candidate) throw new AgentMuxError('The selected Mesh device or access key changed. Read its current identity before approving it.', 'MESH_DEVICE_ACCESS_CANDIDATE_CHANGED')
    const allowedClientKeys = [...new Set([...saved.endpointAccess.allowedClientKeys, candidate.clientPublicKey])]
    if (!isDeepStrictEqual(proposed, { ...saved, endpointAccess: { allowedClientKeys } }))
      throw new AgentMuxError('Device approval adds only the selected key to this Mesh domain. Your other edits remain available.', 'MESH_DEVICE_ACCESS_PIN_MISMATCH')
  }

  private readonly groupPorts = {
    adoptDirectory: async (directory: RelayMeshDirectory) => {
      this.shutdown.signal.throwIfAborted()
      const group = this.groupAuthority(this.activeConfiguration)
      if (!group) throw new AgentMuxError('The original group is unavailable.', 'MESH_GROUP_UNAVAILABLE')
      this.groups!.adopt(group, directory)
      this.scheduleGroupJoin(directory.validUntil)
    },
    admission: () => this.admission(),
    publisherEndpoint: (serverId: string) => this.endpointValue?.serverId === serverId && this.meshState ?
      { runtimeId: this.meshState.owner.runtimeId, daemonPublicKeyB64: exportPublicKey(this.endpointValue.keyPair.publicKey) } : undefined,
    deviceAccessIdentity: async () => {
      if (!this.meshState || !this.groupAuthority(this.activeConfiguration) || this.endpointObservation.state !== 'available') return null
      const endpoint = this.endpointObservation, runtimeId = this.meshState.owner.runtimeId
      const [clientPublicKey, node] = await Promise.all([
        this.nativeAccessKey?.(),
        this.nodeProfile?.({ nameOnly: true }).catch(() => null)
      ])
      if (!clientPublicKey || this.endpointObservation !== endpoint) return null
      return { runtimeId, displayName: node?.runtimeId === runtimeId ? node.displayName : '', clientPublicKey }
    },
  }

  private admission(): MeshAdmissionDestination | undefined {
    const config = this.activeConfiguration, authority = this.activeIdentity, group = this.groupAuthority(config)
    if (!authority || !group || config?.role !== 'gateway' || this.shutdown.signal.aborted) return undefined
    const origin = { ...group, identity: authority,
      current: () => !this.shutdown.signal.aborted && this.activeConfiguration === config && this.activeIdentity === authority }
    if (authority.publicKey !== group.authorityPublicKey)
      return config.group!.issuer && { ...origin, issuer: config.group!.issuer }
    return { ...origin, receive: request => {
      this.shutdown.signal.throwIfAborted()
      if (!origin.current())
        throw new AgentMuxError('The original management Core changed its active settings.', 'MESH_GROUP_UNAVAILABLE')
      return this.groups!.receive(group, authority, request)
    } }
  }

  private groupInspection(config: MeshNetworkConfiguration, directory?: RelayMeshDirectory): MeshGroupInspection {
    const group = this.groupAuthority(config), identity = this.settings!.identity.publicIdentity()
    const issuer = identity?.publicKey === group?.authorityPublicKey
    const original = this.groups!.localJoin()
    return { owner: this.meshState!.owner, ...this.domainScope(group?.networkId ?? original?.input.configuration.networkId ?? this.configuredDomain()), identity, group: group ?
      { authorityPublicKey: group.authorityPublicKey, directory: directory ?? this.groups!.readDirectory(group),
        issuer, pending: issuer ? this.groups!.applicants('pending') : [], approved: issuer ? this.groups!.applicants('approved') : [] } : null,
      ...(original ? { localJoin: { operationId: original.input.operationId, networkId: original.input.configuration.networkId,
        status: original.outcome } } : {}) }
  }

  private joinGroup(
    args: MeshGroupParams['mesh.group.join'], group: MeshGroupAuthority, identity: RelayMeshIdentity,
    saved: MeshNetworkResults['settings.mesh.inspect'], existing: MeshGroupAuthority | undefined, current: () => Promise<void>,
  ) {
    const flight = this.joinFlight
    if (flight) {
      assertOriginalMeshJoinInput(flight.input, args)
      return flight.promise
    }
    const promise: Promise<import('./mesh-group-rpc.js').MeshGroupJoinResult> = (async () => {
        const previous = this.groups!.originalJoin(args)
        const latestIsAdmission = saved.operation?.operationId === args.operationId
        const admission = existing && previous ? latestIsAdmission ? saved.operation :
          (await this.settings!.inspect(args.operationId, current, true)).operation : null
        const adopted = admission?.status === 'confirmed' || latestIsAdmission && admission?.status === 'unknown'
        if (!adopted && saved.revision !== args.expectedRevision && !latestIsAdmission)
          throw new AgentMuxError('Mesh settings changed. Inspect the original settings revision or operation before continuing.', 'MESH_REVISION_CHANGED')
        if (!previous) {
          await this.meshState?.prepare?.()
          await current()
          this.groups!.rememberJoin(args, 'pending')
        }
        const receipt = await requestMeshAdmission(args.invitation.entry, group.networkId, args.operationId,
          group.authorityPublicKey, args.invitation.entryPeerId, identity, this.shutdown.signal).catch(() => {
          throw new AgentMuxError('The management Core has not confirmed this original admission. Preserve the operation ID and check from a reachable entry.', 'MESH_GROUP_ADMISSION_UNCONFIRMED')
        })
        const response = { owner: this.meshState!.owner, domain: group.networkId, receipt }
        if (!receipt.directory || receipt.directory.validUntil <= Date.now()) {
          await current()
          this.shutdown.signal.throwIfAborted()
          this.groups!.rememberJoin(args, receipt.state)
          return { ...response, configuration: 'unchanged' }
        }
        if (!receipt.directory.members.some(member => member.peerId === args.invitation.entryPeerId))
          throw new AgentMuxError('The invited entry is absent from the current confirmed group.', 'MESH_GROUP_ENTRY_UNCONFIRMED')
        await current()
        this.shutdown.signal.throwIfAborted()
        this.groups!.adopt(group, receipt.directory)
        if (adopted) {
          if (this.activeConfiguration?.group && this.runtime?.groupValidUntil()) this.runtime.updateGroupDirectory(receipt.directory)
          const configuration = admission?.status === 'confirmed' ? admission.status :
            (await this.settings!.inspect(args.operationId, current)).operation!.status
          this.groups!.rememberJoin(args, configuration === 'confirmed' ? 'approved' : 'pending')
          return { ...response, configuration }
        }
        const issuer = args.configuration.role === 'gateway' ? args.invitation.issuer : undefined
        const result = await this.settings!.configure({ expectedRevision: args.expectedRevision, operationId: args.operationId,
          configuration: { ...args.configuration, group: { authorityPublicKey: group.authorityPublicKey, ...(issuer ? { issuer } : {}) },
            peers: [{ peerId: args.invitation.entryPeerId, endpoints: [args.invitation.entry] }] } }, current)
        this.groups!.rememberJoin(args, result.diskDurability === 'confirmed' ? 'approved' : 'pending')
        return { ...response, configuration: result.diskDurability }
    })()
    this.joinFlight = { input: args, promise }
    const finish = () => {
      this.joinFlight = undefined
      this.scheduleGroupJoin()
    }
    void promise.then(finish, finish)
    return promise
  }

  private scheduleGroupJoin(validUntil?: number): void {
    clearTimeout(this.joinTimer)
    if (this.shutdown.signal.aborted || this.joinFlight) return
    try {
      const original = this.groups?.localJoin()
      if (!original || original.outcome === 'revoked') return
      const expires = validUntil ?? this.runtime?.groupValidUntil()
      const duration = original.outcome === 'pending' || expires === undefined ? 5000 :
        Math.max(5000, Math.min(expires - Date.now(), 2_147_483_647))
      this.joinTimer = setTimeout(() => {
        const deadline = this.runtime?.groupValidUntil()
        if (original.outcome === 'approved' && deadline && deadline > Date.now()) {
          this.scheduleGroupJoin(deadline)
          return
        }
        const current = async () => { this.shutdown.signal.throwIfAborted() }
        void this.callGroup('mesh.group.join', original.input, current).catch(() => this.scheduleGroupJoin())
      }, duration).unref()
    } catch { /* The owning public group read reports unavailable storage; healthy Core remains available. */ }
  }

  private async callGroup(method: MeshGroupMethod, input: MeshGroupParams[MeshGroupMethod],
    current: () => Promise<void>): Promise<MeshGroupResults[MeshGroupMethod]> {
    this.shutdown.signal.throwIfAborted()
    if (method === 'mesh.group.link') {
      const target = input as MeshGroupParams['mesh.group.link']
      const route = this.runtime?.resolvePublisher(target.serverId, target.peerId), group = this.groupAuthority(this.activeConfiguration)
      const endpoint = this.endpointObservation
      const ingress = endpoint.state === 'available' ? endpoint.offer.relay : undefined
      const identity = this.settings!.identity.publicIdentity()
      if (group?.networkId !== target.networkId || !route || route.endpoint?.runtimeId !== target.runtimeId ||
          route.endpoint?.daemonPublicKeyB64 !== target.daemonPublicKeyB64 || !ingress || !identity || !this.activeRevision ||
          (this.runtime?.groupValidUntil() ?? 0) <= Date.now())
        throw new AgentMuxError('The original signed group endpoint has no confirmed local path or its identity changed.', 'MESH_LINK_UNAVAILABLE')
      const offer = parseConnectionOffer({ v: 2, relay: ingress, serverId: route.serverId,
        originPeerId: route.originPeerId, daemonPublicKeyB64: route.endpoint.daemonPublicKeyB64 })
      const url = connectionOfferUrl(`${ingress.useTls ? 'https' : 'http'}://${ingress.endpoint}/`, offer)
      return { offer, url, observation: { owner: this.meshState!.owner, domain: group.networkId, identity, activeRevision: this.activeRevision,
        observedAt: Date.now(), route, ingress } }
    }
    const saved = await this.settings!.inspect(undefined, current, true)
    if (method === 'mesh.group.inspect') return this.groupInspection(saved.configuration)
    const publication = await this.settings!.identity.acquirePublication(this.meshState!.owner.runtimeId)
    try { return await this.mutateGroup(method, input, current, saved) }
    finally { await publication.close() }
  }

  private async mutateGroup(method: MeshGroupMethod, input: MeshGroupParams[MeshGroupMethod], current: () => Promise<void>,
    saved: MeshNetworkResults['settings.mesh.inspect']): Promise<MeshGroupResults[MeshGroupMethod]> {
    this.shutdown.signal.throwIfAborted()
    const identity = await this.settings!.identity.reserveEpoch()
    await current()
    this.shutdown.signal.throwIfAborted()

    if (method === 'mesh.group.create' || method === 'mesh.group.join') {
      const args = input as MeshGroupParams['mesh.group.create'] | MeshGroupParams['mesh.group.join']
      const existing = this.groupAuthority(saved.configuration)
      const group = { networkId: args.configuration.networkId,
        authorityPublicKey: 'invitation' in args ? args.invitation.authorityPublicKey : identity.publicKey }
      if (saved.configuration.role !== 'disabled' && (!existing || !isDeepStrictEqual(group, existing)))
        throw new AgentMuxError('The current original network is already configured. Group conversion requires its own approval.', 'MESH_GROUP_MISMATCH')
      if ('invitation' in args) return this.joinGroup(args, group, identity, saved, existing, current)
      if (saved.revision !== args.expectedRevision && saved.operation?.operationId !== args.operationId)
        throw new AgentMuxError('Mesh settings changed. Inspect the original settings revision or operation before continuing.', 'MESH_REVISION_CHANGED')

      if (args.validUntil <= Date.now())
        throw new AgentMuxError('The original signed directory validity must extend into the future.', 'MESH_GROUP_VALIDITY_CHANGED')
      const candidate = existing ? undefined : await acquireMeshPeerOwner(group.networkId, group.authorityPublicKey, identity.peerId, this.meshState!.owner.runtimeId)
      try {
        await this.meshState?.prepare?.()
        await current()
        this.shutdown.signal.throwIfAborted()
        const directory = existing ? this.groups!.readDirectory(group) : this.groups!.create(group, identity, args.validUntil)
        this.retainedGroupDomain = directory.networkId
        if (candidate) this.peerOwner = candidate
        const result = await this.settings!.configure({ expectedRevision: args.expectedRevision, operationId: args.operationId,
          configuration: { ...args.configuration, group: { authorityPublicKey: identity.publicKey } } }, current)
        if (result.diskDurability !== 'confirmed')
          throw new AgentMuxError('The original group setting is unconfirmed. Inspect its original Mesh operation.', 'MESH_GROUP_CONFIGURATION_UNCONFIRMED')
        return this.groupInspection(result.settings.configuration, directory)
      } catch (error) {
        if (candidate) { if (this.peerOwner === candidate) this.peerOwner = undefined; await candidate.close() }
        throw error
      }
    }

    const group = this.groupAuthority(saved.configuration)
    if (!group || group.authorityPublicKey !== identity.publicKey || !this.peerOwner ||
        !isDeepStrictEqual(this.groupAuthority(this.activeConfiguration), group))
      throw new AgentMuxError('Only the active original management Core can change the group directory.', 'MESH_GROUP_ISSUER_REQUIRED')
    let directory: RelayMeshDirectory
    if (method === 'mesh.group.renew') {
      const { validUntil } = input as MeshGroupParams['mesh.group.renew']
      if (validUntil <= Date.now())
        throw new AgentMuxError('The original signed directory validity must extend into the future.', 'MESH_GROUP_VALIDITY_CHANGED')
      directory = this.groups!.renew(group, identity, validUntil)
    } else {
      const { operationId, peerId } = input as MeshGroupParams['mesh.group.approve']
      directory = this.groups!.decide(group, identity, operationId, peerId, method === 'mesh.group.approve' ? 'approved' : 'revoked')
    }
    if (this.activeConfiguration?.group && this.runtime?.groupValidUntil()) this.runtime.updateGroupDirectory(directory)
    return this.groupInspection(saved.configuration, directory)
  }

  async call<M extends MeshNetworkMethod>(method: M, input: MeshNetworkParams[M], current: () => Promise<void> = async () => {}): Promise<MeshNetworkResults[M]> {
    if (!this.settings) throw new AgentMuxError('This original Core has no durable Mesh settings owner.', 'MESH_OWNER_UNAVAILABLE')
    await current()
    if (method === 'mesh.networks') {
      const summary = this.summary()
      return { owner: this.meshState!.owner, networks: summary ? [summary] : [] } as MeshNetworkResults[M]
    }
    let result: unknown
    if (isMeshGroupMethod(method)) result = await this.callGroup(method, input as MeshGroupParams[typeof method], current)
    else if (method === 'settings.mesh.inspect') {
      const { domain, operationId, observationOnly } = input as MeshNetworkParams['settings.mesh.inspect']
      const settings = await this.settings.inspect(operationId, current, observationOnly)
      this.settingsConfirmed = true
      if (settings.operation !== null && this.desiredConfiguration === undefined && settings.configuration.networkId === settings.domain)
        this.desiredConfiguration = settings.configuration
      result = domain !== undefined && settings.configuration.networkId !== domain &&
        (this.pendingDomain() === domain || this.retainedGroupDomain === domain) && settings.configuration.role === 'disabled'
        ? { ...settings, domain, configuration: defaultMeshNetworkConfiguration(domain), operation: null }
        : settings
    } else if (method === 'settings.mesh.configure') {
      const configuration = input as MeshNetworkParams['settings.mesh.configure']
      // Complete initial identity provisioning before the first settings file can name it.
      // A damaged existing identity still permits an explicit disabled configuration.
      if (!configuration.deviceApproval) await this.settings.identity.initializeIdentity().catch(() => {})
      result = await this.settings.configure(configuration, current)
      const saved = (result as MeshNetworkResults['settings.mesh.configure']).settings
      if (saved.operation?.status === 'unknown') { this.desiredRevision = saved.revision; this.desiredConfiguration = saved.configuration; this.applyState = { state: 'unavailable', issue: { code: 'MESH_SAVE_UNCONFIRMED', message: 'The original Mesh save has an unknown disk acknowledgement. Inspect its operation; no new network configuration was applied.' } } }
    } else if (method === 'mesh.inspect') {
      const { peerId, domain, deviceAccess } = input as MeshNetworkParams['mesh.inspect']
      result = this.inspection(peerId, domain, deviceAccess)
    }
    else {
      const { offer: original, ingress: requested } = input as MeshNetworkParams['mesh.link']
      const route = this.runtime?.resolvePublisher(original.serverId, original.originPeerId)
      const advertised = this.activeConfiguration?.advertisedIngress
      const ingress = requested ? advertised?.find(item => item.endpoint === requested.endpoint && item.useTls === requested.useTls) : advertised?.[0]
      const identity = this.settings.identity.publicIdentity()
      if (this.shutdown.signal.aborted || !route || !ingress || !identity || !this.activeRevision || this.state.state !== 'listening') throw new AgentMuxError('This original publisher has no confirmed Mesh path and explicitly advertised local ingress. Keep the original offer; other paths and Sessions remain available.', 'MESH_LINK_UNAVAILABLE')
      const offer = parseConnectionOffer({ ...original, relay: ingress }), url = connectionOfferUrl(`${ingress.useTls ? 'https' : 'http'}://${ingress.endpoint}/`, offer)
      result = { offer, url, observation: { owner: this.meshState!.owner, ...this.domainScope(this.activeConfiguration?.networkId), identity, activeRevision: this.activeRevision, observedAt: Date.now(), route, ingress } }
    }
    if (method !== 'settings.mesh.configure') await current()
    return parseMeshNetworkResult(method, result, input)
  }
  async stop(): Promise<void> {
    this.shutdown.abort()
    clearTimeout(this.joinTimer)
    this.releaseObservation?.(); this.releaseObservation = undefined
    this.attachment?.detach(); this.attachment = undefined
    for (const reader of this.endpointReaders) reader.controller.abort()
    this.endpointReaders.clear(); this.allowedDeviceKeys.clear()
    await this.endpointPublisher?.stop(); this.endpointPublisher = undefined
    this.endpointAttachment?.detach(); this.endpointAttachment = undefined
    const runtime = this.runtime; this.runtime = undefined
    await runtime?.stop()
    await this.peerOwner?.close(); this.peerOwner = undefined
    await this.publication?.close(); this.publication = undefined
    await this.joinFlight?.promise.catch(() => {})
    await this.settings?.drainMutations()
    this.groups?.close()
    for (const [server, sockets] of this.listeners) { for (const socket of sockets) socket.destroy(); server.close(() => {}) }
    this.listeners.clear(); this.activeListener = undefined; this.mobileSite = undefined
    if (this.source !== undefined || this.activeRevision !== null) this.unavailable('RELAY_GATEWAY_STOPPED', 'The original network gateway stopped. Other Core services and Sessions are retained.')
    if (this.localEndpoint) this.endpointObservation = { state: 'unavailable', issue: { code: 'MESH_ENDPOINT_STOPPED', message: 'This original Host Mesh endpoint stopped; original Sessions remain retained.' } }
    if (this.meshState) this.applyState = { state: 'unavailable', issue: { code: 'MESH_STOPPED', message: 'This original Mesh network stopped; original Core objects are retained.' } }
  }
}

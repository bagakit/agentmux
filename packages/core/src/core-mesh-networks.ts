import { createHash } from 'node:crypto'
import { mkdir, open, readFile, readdir } from 'node:fs/promises'
import { unwatchFile, watchFile } from 'node:fs'
import { exportPublicKey } from '@agentmux/relay/e2ee'
import { join } from 'node:path'
import { durableWriteFile } from './durable-write.js'
import { AgentMuxError } from './errors.js'
import { MeshNetworkIdentity } from './mesh-network-identity.js'
import { meshConfigurationNotApplied, parseMeshNetworkResult, type MeshNetworkMethod, type MeshNetworkParams,
  type MeshNetworkPort, type MeshNetworkResults, type MeshNetworkSummary, type MeshSelected } from './mesh-network.js'
import { CoreRelayGateway, type AgentMuxRelayGatewaySource, type MeshGatewayEndpoint, type MeshGatewayProfile, type MeshGatewayState } from './public-rpc-relay-gateway.js'
import { rpcRecord, rpcString } from './rpc-data.js'
import { loadNativeRelayClientKeyPair, nativeRelayClientKeyPairPath } from './rpc-relay-keypair.js'

const schema = 'agentmux.mesh-domain.v1'
const markerName = 'domain.json'
const storageName = (domain: string) => createHash('sha256').update(domain).digest('hex')
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT'
const empty = async (directory: string) => await readdir(directory).catch(error => { if (missing(error)) return []; throw error })

/** Composes isolated domain gateways around one original Core identity and endpoint source. */
export class CoreMeshNetworks implements MeshNetworkPort {
  private readonly shutdown = new AbortController()
  private activate!: () => void
  private readonly activation = new Promise<void>(resolve => { this.activate = resolve })
  private readonly original: CoreRelayGateway
  private readonly identity?: MeshNetworkIdentity
  private readonly endpoint?: MeshGatewayEndpoint
  private readonly domains = new Map<string, CoreRelayGateway>()
  private readonly recordReads = new Map<string, Promise<CoreRelayGateway | undefined>>()
  private readonly claims = new Map<string, { gateway: CoreRelayGateway; count: number }>()
  private readonly unresolved = new Set<string>()
  private readonly registrations = new Set<Promise<void>>()
  private scanning = false
  private releaseNativeAccessObservation: (() => void) | undefined

  constructor(source: AgentMuxRelayGatewaySource | undefined, private readonly state?: MeshGatewayState,
    endpoint?: MeshGatewayEndpoint, private readonly nodeProfile?: MeshGatewayProfile) {
    if (state) this.identity = new MeshNetworkIdentity({ ...state, signal: this.shutdown.signal })
    if (endpoint) {
      let shared: ReturnType<MeshGatewayEndpoint['source']> | undefined
      this.endpoint = { server: endpoint.server, source: () => shared ??= endpoint.source(this.shutdown.signal).catch(error => { shared = undefined; throw error }) }
    }
    this.original = new CoreRelayGateway(source, state && { ...state, identity: this.identity! }, this.endpoint, this.nodeProfile, this.nativeAccessKey)
  }

  start(shared?: Parameters<CoreRelayGateway['start']>[0]): void {
    this.original.start(shared)
    this.activate()
    if (this.state) void this.scan()
  }

  originalReady() { return this.original.ready() }
  inspect() { return this.original.inspect() }

  localPeer(domain?: string) {
    if (domain === undefined) return this.original.localPeer()
    const original = this.original.localPeer()
    return original?.networkId === domain ? original : this.domains.get(domain)?.localPeer()
  }

  refreshNodeProfile(): void {
    this.original.refreshNodeProfile()
    for (const gateway of this.domains.values()) gateway.refreshNodeProfile()
  }

  private readonly nativeAccessKey = async (): Promise<string | null> => {
    const signal = this.shutdown.signal
    if (signal.aborted) return null
    if (!this.releaseNativeAccessObservation) {
      const file = nativeRelayClientKeyPairPath()
      const refresh = () => {
        this.original.refreshDeviceAccessIdentity()
        for (const gateway of this.domains.values()) gateway.refreshDeviceAccessIdentity()
      }
      // Only the original key is watched. A file created or atomically replaced
      // by another local client is observed even if it was absent initially.
      watchFile(file, { persistent: false }, refresh)
      this.releaseNativeAccessObservation = () => unwatchFile(file, refresh)
    }
    const keyPair = await loadNativeRelayClientKeyPair({ createIfMissing: false, signal }).catch(() => null)
    return keyPair && exportPublicKey(keyPair.publicKey)
  }

  private get directory() { return join(this.state!.directory, 'mesh-domains') }

  private create(domain: string, recovery = false): CoreRelayGateway {
    const directory = join(this.directory, storageName(domain))
    let registration: Promise<void> | undefined
    const prepare = () => registration ??= this.register(domain, directory).catch(error => { registration = undefined; throw error })
    return new CoreRelayGateway(undefined, { ...this.state!, directory, domain, identity: this.identity!, ...(recovery ? {} : { prepare }) },
      this.endpoint, this.nodeProfile, this.nativeAccessKey)
  }

  private async readRecord(directory: string, name: string): Promise<string | undefined> {
    const bytes = await readFile(join(directory, markerName), { encoding: 'utf8', signal: this.shutdown.signal })
      .catch(async error => {
        if (missing(error) && !(await empty(directory)).length) return undefined
        throw error
      })
    if (bytes === undefined) return
    const record = rpcRecord(JSON.parse(bytes), ['schema', 'runtimeId', 'domain'])
    const domain = rpcString(record.domain, 'Original Mesh domain')
    if (record.schema !== schema || record.runtimeId !== this.state!.owner.runtimeId || storageName(domain) !== name)
      throw new AgentMuxError('The saved Mesh domain has a different owner.', 'MESH_DOMAIN_MISMATCH')
    return domain
  }

  private loadRecord(name: string): Promise<CoreRelayGateway | undefined> {
    const existing = this.recordReads.get(name)
    if (existing) return existing
    const work = this.readRecord(join(this.directory, name), name).then(async domain => {
      this.shutdown.signal.throwIfAborted()
      this.unresolved.delete(name)
      if (domain === undefined) return
      const active = this.domains.get(domain)
      if (active) return active
      const gateway = this.create(domain, true)
      this.domains.set(domain, gateway)
      gateway.start()
      await gateway.ready()
      return gateway
    }).catch(error => { this.unresolved.add(name); throw error }).finally(() => this.recordReads.delete(name))
    this.recordReads.set(name, work)
    return work
  }

  private async scan(): Promise<void> {
    this.scanning = true
    try {
      const entries = await readdir(this.directory, { withFileTypes: true }).catch(error => { if (missing(error)) return []; throw error })
      this.shutdown.signal.throwIfAborted()
      for (const entry of entries) if (entry.isDirectory() && /^[0-9a-f]{64}$/u.test(entry.name))
        void this.loadRecord(entry.name).catch(() => {})
    } catch { this.unresolved.add('directory') }
    finally { this.scanning = false }
  }

  private register(domain: string, directory: string): Promise<void> {
    const name = storageName(domain), signal = this.shutdown.signal
    const work = (async () => {
      await this.identity!.initializeIdentity()
      signal.throwIfAborted()
      try {
        await mkdir(directory, { recursive: true, mode: 0o700 })
        await (this.state!.write ?? durableWriteFile)(join(directory, markerName), JSON.stringify({ schema, runtimeId: this.state!.owner.runtimeId, domain }) + '\n',
          { requireDirectorySync: true, signal })
        for (const parent of [this.directory, this.state!.directory]) {
          const handle = await open(parent, 'r')
          try { await handle.sync() } finally { await handle.close() }
        }
        this.unresolved.delete(name)
      } catch (error) { this.unresolved.add(name); throw error }
    })()
    this.registrations.add(work)
    void work.then(() => this.registrations.delete(work), () => this.registrations.delete(work))
    return work
  }

  private list(): MeshNetworkResults['mesh.networks'] {
    const issues: NonNullable<MeshNetworkResults['mesh.networks']['issues']> = []
    if (this.unresolved.size) issues.push({ code: 'MESH_DOMAIN_UNCONFIRMED', message: 'One or more original Mesh domain records are unavailable. Other networks remain usable.' })
    if (this.scanning || this.recordReads.size) issues.push({ code: 'MESH_DOMAIN_DISCOVERY_PENDING', message: 'Some saved Mesh domains are still being read.' })
    if (!this.original.settingsReadable()) issues.push({ code: 'MESH_SETTINGS_UNAVAILABLE', message: 'The original Mesh settings could not be confirmed. Known independent networks remain usable.' })
    const summary = (gateway: CoreRelayGateway) => {
      try { return gateway.summary() }
      catch { issues.push({ code: 'MESH_SETTINGS_UNAVAILABLE', message: 'An original Mesh domain’s settings could not be confirmed.' }); return undefined }
    }
    const original = summary(this.original)
    const networks: MeshNetworkSummary[] = original ? [original] : []
    for (const [domain, gateway] of this.domains) {
      if (domain === original?.domain) continue
      const value = summary(gateway)
      if (value) networks.push(value)
    }
    return { owner: this.state!.owner, ...(original ? { originalDomain: original.domain } : {}), networks, ...(issues.length ? { issues } : {}) }
  }

  private async select(domain: string, adding: boolean): Promise<CoreRelayGateway> {
    if (this.original.configuredDomain() === domain) return this.original
    const named = this.domains.get(domain) ?? await this.loadRecord(storageName(domain))
    if (named) {
      await named.ready()
      if (named.hasDomainEvidence()) return named
    }
    await this.original.ready()
    if (this.original.configuredDomain() === domain || this.original.pendingDomain() === domain) return this.original
    if (!this.original.settingsReadable()) throw new AgentMuxError('The original Mesh settings must be confirmed before assigning a new domain. Known independent networks remain usable.', 'MESH_SETTINGS_UNAVAILABLE')
    if (named) return named
    if (!adding) return this.create(domain)
    const concurrent = this.domains.get(domain)
    if (concurrent) return concurrent
    const owner = this.create(domain)
    this.domains.set(domain, owner)
    owner.start()
    return owner
  }

  private async releaseUnused(domain: string, gateway: CoreRelayGateway): Promise<void> {
    if (this.domains.get(domain) !== gateway || this.claims.get(domain)?.gateway === gateway ||
        gateway.hasDomainEvidence() || this.unresolved.has(storageName(domain))) return
    this.domains.delete(domain)
    await gateway.stop().catch(() => {})
  }

  private async claim(domain: string, gateway: CoreRelayGateway): Promise<() => Promise<void>> {
    if (gateway === this.original) {
      let named: CoreRelayGateway | undefined
      if (this.original.configuredDomain() !== domain && this.original.pendingDomain() !== domain) {
        named = this.domains.get(domain) ?? await this.loadRecord(storageName(domain))
        if (named) await named.ready()
      }
      // The selected directory read can finish after an independent admission writes
      // its original pending receipt. Check ownership and take the claim together.
      if (!this.original.settingsReadable()) throw new AgentMuxError('The saved original Mesh settings could not be confirmed.', 'MESH_SETTINGS_UNAVAILABLE')
      const unconfirmed = this.original.originalUnconfirmedDomain()
      if (unconfirmed !== undefined && unconfirmed !== domain)
        throw new AgentMuxError('The original Mesh operation still needs confirmation. Select a distinct domain to join alongside it.', 'MESH_DOMAIN_MISMATCH')
      if ((this.domains.get(domain) ?? named)?.hasDomainEvidence())
        throw new AgentMuxError('This domain already has an independent settings owner. Select it explicitly.', 'MESH_DOMAIN_MISMATCH')
    } else if (!gateway.hasDomainEvidence()) {
      if (!this.original.settingsReadable()) throw new AgentMuxError('The original Mesh settings must be confirmed before assigning a new domain.', 'MESH_SETTINGS_UNAVAILABLE')
      if (this.original.configuredDomain() === domain || this.original.pendingDomain() === domain)
        throw new AgentMuxError('This domain already belongs to the original Mesh settings. Read that domain again.', 'MESH_DOMAIN_MISMATCH')
    }
    const pending = this.claims.get(domain)
    if (pending && pending.gateway !== gateway) throw new AgentMuxError('The selected Mesh domain already has a settings operation in progress.', 'MESH_DOMAIN_MISMATCH')
    if (gateway === this.original && [...this.claims].some(([selected, claim]) => claim.gateway === gateway && selected !== domain))
      throw new AgentMuxError('The original Mesh settings already have an operation for a different domain.', 'MESH_DOMAIN_MISMATCH')
    const claim = pending ?? { gateway, count: 0 }
    claim.count++
    this.claims.set(domain, claim)
    return async () => {
      if (--claim.count !== 0) return
      this.claims.delete(domain)
      await this.releaseUnused(domain, gateway)
    }
  }

  async call<M extends MeshNetworkMethod>(method: M, input: MeshNetworkParams[M], current: () => Promise<void> = async () => {}): Promise<MeshNetworkResults[M]> {
    let gateway: CoreRelayGateway | undefined
    let release: (() => Promise<void>) | undefined
    try {
      await current()
      await this.activation
      this.shutdown.signal.throwIfAborted()
      if (!this.state) throw new AgentMuxError('This original Core has no durable Mesh settings owner.', 'MESH_OWNER_UNAVAILABLE')
      if (method === 'mesh.networks') {
        await this.original.ready()
        await current()
        return parseMeshNetworkResult(method, this.list(), input)
      }
      const { domain } = input as MeshSelected
      const adding = method === 'settings.mesh.configure' && !('deviceApproval' in input && input.deviceApproval) ||
        method === 'mesh.group.create' || method === 'mesh.group.join'
      gateway = domain === undefined ? this.original : await this.select(domain, adding)
      await gateway.ready()
      if (adding && 'configuration' in input) release = await this.claim(input.configuration.networkId, gateway)
    } catch (error) {
      if (gateway && 'configuration' in input) await this.releaseUnused(input.configuration.networkId, gateway)
      if (method === 'settings.mesh.configure') throw meshConfigurationNotApplied(error)
      throw error
    }
    try { return await gateway!.call(method, input, current) }
    finally { await release?.() }
  }

  async stop(): Promise<void> {
    this.shutdown.abort()
    this.releaseNativeAccessObservation?.()
    this.activate()
    await Promise.all([this.original.stop(), ...[...this.domains.values()].map(gateway => gateway.stop())])
    await Promise.allSettled([...this.registrations, this.identity?.drainMutations()])
    this.domains.clear()
  }
}

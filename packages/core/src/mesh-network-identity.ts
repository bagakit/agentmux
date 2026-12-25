import { mkdir, readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { createRelayMeshIdentity, parseRelayMeshConfiguration } from '@agentmux/relay/gateway'
import type { RelayMeshIdentity } from '@agentmux/relay'
import { durableWriteFile } from './durable-write.js'
import { AgentMuxError } from './errors.js'
import { mintObjectId } from './object-id.js'
import { rpcRecord, rpcString } from './rpc-data.js'
import { inspectMeshPeerBinding, MeshPeerOwner } from './mesh-peer-owner.js'
import { readProtectedIdentityFile } from './immutable-identity-file.js'
import type { MeshPublicIdentity } from './mesh-network.js'

const failure = (message: string, code: string): never => { throw new AgentMuxError(message, code) }

const peerFields = ['schema', 'peerId', 'publicKey', 'secretKey', 'epoch', 'reservationId']
function publicAnchor(bytes: string) {
  const value = rpcRecord(JSON.parse(bytes), ['schema', 'peerId', 'publicKey'])
  if (value.schema !== 'agentmux.mesh-identity.v1') throw new Error('Wrong original Mesh identity anchor')
  return { peerId: rpcString(value.peerId, 'Original Mesh peer'), publicKey: rpcString(value.publicKey, 'Original Mesh public key') }
}

function checkedPeer(stored: Record<string, unknown>, anchor?: ReturnType<typeof publicAnchor>) {
  if (stored.schema !== 'agentmux.mesh-peer.v1' || !Number.isSafeInteger(stored.epoch) || Number(stored.epoch) < 0 || stored.reservationId !== null && typeof stored.reservationId !== 'string') failure('The original Mesh identity is unconfirmed. Preserve its original bytes.', 'MESH_IDENTITY_UNCONFIRMED')
  const { identity } = parseRelayMeshConfiguration({ networkId: 'identity-validation', identity: { peerId: stored.peerId, publicKey: stored.publicKey, secretKey: stored.secretKey, epoch: Math.max(1, Number(stored.epoch)) }, members: [{ peerId: stored.peerId, publicKey: stored.publicKey }], peers: [] })
  if (anchor && (anchor.peerId !== identity.peerId || anchor.publicKey !== identity.publicKey)) failure('The private Mesh key differs from its retained original public identity.', 'MESH_IDENTITY_UNCONFIRMED')
  return { ...identity, epoch: Number(stored.epoch) }
}

/** Read-only offline observation. Never provisions a key, anchor, owner or epoch. */
export async function inspectMeshPeerIdentity(directory: string, signal?: AbortSignal) {
  signal?.throwIfAborted()
  let identity: RelayMeshIdentity
  try {
    const [peer, anchor] = await Promise.all(['mesh-network-peer.json', 'mesh-network-identity.json']
      .map(name => readProtectedIdentityFile(join(directory, name), 16_384)))
    if (peer === null && anchor === null) return null
    if (!peer || !anchor) throw new Error('Incomplete Mesh identity')
    identity = checkedPeer(rpcRecord(JSON.parse(peer), peerFields), publicAnchor(anchor))
  } catch { return failure('The original Mesh peer and public anchor could not be verified.', 'MESH_IDENTITY_UNCONFIRMED') }
  signal?.throwIfAborted()
  return { peerId: identity.peerId, publicKey: identity.publicKey, boundRuntimeId: await inspectMeshPeerBinding(identity.peerId) }
}

/** One network key and one epoch reservation shared by the original Core's Mesh domains. */
export class MeshNetworkIdentity {
  private readonly publication = new MeshPeerOwner()
  private readonly identityFile: string
  private readonly identityAnchor: string
  private key: RelayMeshIdentity | undefined
  private identityLoad: Promise<void> | undefined
  private epochReservation: Promise<RelayMeshIdentity> | undefined
  private originalIdentity: Pick<RelayMeshIdentity, 'peerId' | 'publicKey'> | undefined
  private identityAttempted = false
  private readonly mutations = new Set<Promise<void>>()
  private epochIntent: { next: RelayMeshIdentity; reservationId: string } | undefined

  constructor(private readonly options: { directory: string; owner?: { runtimeId: string }; signal?: AbortSignal; write?: typeof durableWriteFile }) {
    this.identityFile = join(options.directory, 'mesh-network-peer.json')
    this.identityAnchor = join(options.directory, 'mesh-network-identity.json')
  }

  publicIdentity(): MeshPublicIdentity | null { return this.key ? { peerId: this.key.peerId, publicKey: this.key.publicKey, epoch: this.key.epoch } : null }

  async acquirePublication(runtimeId: string) {
    await this.initializeIdentity()
    this.options.signal?.throwIfAborted()
    return this.publication.acquire(this.key!.peerId, runtimeId)
  }

  /** All domains use the original shared key directory, including on restart. */
  async confirmsBinding(peerId: string, runtimeId: string): Promise<boolean> {
    const peer = await inspectMeshPeerIdentity(this.options.directory, this.options.signal)
    return peer !== null && peer.peerId === peerId && peer.boundRuntimeId === runtimeId &&
      (!this.key || this.key.peerId === peerId)
  }

  private write(path: string, value: unknown): Promise<void> {
    this.options.signal?.throwIfAborted()
    const work = (this.options.write ?? durableWriteFile)(path, JSON.stringify(value) + '\n', { requireDirectorySync: true, ...(this.options.signal ? { signal: this.options.signal } : {}) })
    this.mutations.add(work)
    void work.then(() => this.mutations.delete(work), () => this.mutations.delete(work))
    return work
  }

  async drainMutations(): Promise<void> { await Promise.allSettled([...this.mutations]) }

  /** Called by Core startup, never by passive mesh.inspect. Corrupt original keys are retained. */
  initializeIdentity(): Promise<void> { return this.identityLoad ??= (async () => {
    await mkdir(this.options.directory, { recursive: true, mode: 0o700 })
    this.options.signal?.throwIfAborted()
    let stored: Record<string, unknown>
    const createIfMissing = !this.identityAttempted; this.identityAttempted = true
    let anchor: { peerId: string; publicKey: string } | undefined
    try {
      anchor = publicAnchor(await readFile(this.identityAnchor, 'utf8'))
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') failure('The original Mesh public identity record is unavailable. Preserve its original files.', 'MESH_IDENTITY_UNCONFIRMED') }
    try { stored = rpcRecord(JSON.parse(await readFile(this.identityFile, { encoding: 'utf8', ...(this.options.signal ? { signal: this.options.signal } : {}) })), peerFields) }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || !createIfMissing || anchor) failure('The original Mesh identity is unreadable. Preserve its key file; other Core services remain available.', 'MESH_IDENTITY_UNCONFIRMED')
      const previous = await readFile(join(this.options.directory, 'mesh-network.json')).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error })
      const operations = await readdir(join(this.options.directory, 'mesh-network-operations')).catch(error => { if (error.code === 'ENOENT') return []; throw error })
      const domains = await readdir(join(this.options.directory, 'mesh-domains')).catch(error => { if (error.code === 'ENOENT') return []; throw error })
      if (previous || operations.length || domains.length) failure('The original configured Mesh key is missing. Preserve its settings and operations; no replacement identity was created.', 'MESH_IDENTITY_UNCONFIRMED')
      this.options.signal?.throwIfAborted()
      this.identityAttempted = true
      stored = { schema: 'agentmux.mesh-peer.v1', ...createRelayMeshIdentity(), epoch: 0, reservationId: null }
      this.originalIdentity = { peerId: stored.peerId as string, publicKey: stored.publicKey as string }
      // The minting Runtime alone can attest a new key before its first publication.
      if (this.options.owner) {
        const lease = await this.publication.acquire(this.originalIdentity.peerId, this.options.owner.runtimeId)
        try { await lease.bind() } finally { await lease.close() }
      }
      await this.write(this.identityFile, stored)
    }
    const key = checkedPeer(stored, anchor)
    if (this.originalIdentity && (this.originalIdentity.peerId !== key.peerId || this.originalIdentity.publicKey !== key.publicKey)) failure('The original Mesh identity changed. Preserve its original key.', 'MESH_IDENTITY_UNCONFIRMED')
    if (!anchor) await this.write(this.identityAnchor, { schema: 'agentmux.mesh-identity.v1', peerId: key.peerId, publicKey: key.publicKey })
    this.identityAttempted = true; this.originalIdentity = { peerId: key.peerId, publicKey: key.publicKey }
    this.key = key
  })().catch(() => { this.identityLoad = undefined; return failure('The original Mesh key or durability is unconfirmed. Preserve its file and inspect storage; Unix Core and Sessions remain available.', 'MESH_IDENTITY_UNCONFIRMED') }) }
  /** One immutable reservation per owner lifetime. Explicit adoption may reconfirm
   * its same bytes after an unknown ACK; it never allocates a replacement epoch. */
  reserveEpoch(): Promise<RelayMeshIdentity> { return this.epochReservation ??= (async () => {
    await this.initializeIdentity()
    this.epochIntent ??= { next: { ...this.key!, epoch: this.key!.epoch + 1 }, reservationId: mintObjectId() }
    const { next, reservationId } = this.epochIntent
    if (!Number.isSafeInteger(next.epoch)) failure('The original Mesh epoch cannot be reserved.', 'MESH_EPOCH_UNCONFIRMED')
    try {
      const disk = rpcRecord(JSON.parse(await readFile(this.identityFile, 'utf8')), ['schema', 'peerId', 'publicKey', 'secretKey', 'epoch', 'reservationId'])
      if (disk.schema !== 'agentmux.mesh-peer.v1' || disk.peerId !== next.peerId || disk.publicKey !== next.publicKey || disk.secretKey !== next.secretKey ||
          disk.epoch !== this.key!.epoch && !(disk.epoch === next.epoch && disk.reservationId === reservationId)) failure('The original Mesh epoch source changed. Preserve its file before recovery.', 'MESH_EPOCH_UNCONFIRMED')
      await this.write(this.identityFile, { schema: 'agentmux.mesh-peer.v1', ...next, reservationId })
    }
    catch { this.epochReservation = undefined; return failure('The original Mesh boot epoch has an unknown disk acknowledgement. It was not published; preserve the key and reservation.', 'MESH_EPOCH_UNCONFIRMED') }
    this.key = next
    return structuredClone(next)
  })().catch(error => { this.epochReservation = undefined; throw error }) }
}

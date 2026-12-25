import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, type FileHandle } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { AgentMuxError } from './errors.js'

const native = createRequire(import.meta.url)('fs-native-extensions') as { tryLock(fd: number): boolean }
const unavailable = () => new AgentMuxError('The local Mesh ownership record is unconfirmed. Preserve the original identities.', 'MESH_PEER_OWNER_UNAVAILABLE')
const mismatch = () => new AgentMuxError('This Mesh peer belongs to another original Runtime. Use that Runtime to publish the peer.', 'MESH_PEER_OWNER_MISMATCH')

async function openOwnerFile(scope: string[], inspect: boolean): Promise<FileHandle> {
  const { uid, homedir } = userInfo()
  const folder = join(homedir, '.agentmux', 'mesh-peer-owners')
  if (!inspect) await mkdir(folder, { recursive: true, mode: 0o700 })
  const info = await lstat(folder)
  if (!info.isDirectory() || info.uid !== uid || (info.mode & 0o077) !== 0) throw unavailable()
  const key = createHash('sha256').update(JSON.stringify(scope)).digest('hex')
  // Keep this inode in place between launches so all profiles compete on the same OS lock.
  const handle = await open(join(folder, key), (inspect ? constants.O_RDONLY : constants.O_CREAT | constants.O_RDWR) |
    constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600)
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.uid !== uid || (stat.mode & 0o077) !== 0) throw unavailable()
    if (!inspect && !native.tryLock(handle.fd))
      throw new AgentMuxError('Another original Core on this machine holds this Mesh peer. Existing Sessions and the current owner remain available.', 'MESH_PEER_OWNER_BUSY')
    return handle
  } catch (error) { await handle.close(); throw error }
}

async function leaseFile(scope: string[]) {
  try { return await openOwnerFile(scope, false) }
  catch (error) { throw error instanceof AgentMuxError ? error : unavailable() }
}

async function original(handle: FileHandle): Promise<string | null> {
  const size = (await handle.stat()).size
  if (!size) return null
  if (size > 1025) throw unavailable()
  const bytes = Buffer.alloc(size)
  const { bytesRead } = await handle.read(bytes, 0, size, 0)
  const runtimeId = bytes.toString('utf8').slice(0, -1)
  if (bytesRead !== size || !runtimeId || runtimeId.trim() !== runtimeId || /[\u0000-\u001f\u007f]/u.test(runtimeId) ||
      !bytes.equals(Buffer.from(runtimeId + '\n'))) throw unavailable()
  return runtimeId
}

async function bind(handle: FileHandle, runtimeId: string, issuer = false, establish = true) {
  const prior = await original(handle)
  if (prior === runtimeId) return
  if (prior !== null) throw issuer
    ? new AgentMuxError('This Mesh signing identity belongs to another original Runtime. Restore that Runtime to regain its signing history.', 'MESH_GROUP_ISSUER_MISMATCH')
    : mismatch()
  if (!establish) return
  const anchor = Buffer.from(runtimeId + '\n')
  const { bytesWritten } = await handle.write(anchor, 0, anchor.length, 0)
  if (bytesWritten !== anchor.length) throw unavailable()
  await handle.sync()
  const parent = await open(join(userInfo().homedir, '.agentmux', 'mesh-peer-owners'), constants.O_RDONLY | constants.O_NOFOLLOW)
  try { await parent.sync() } finally { await parent.close() }
}

/** Keep the signed group's existing lease and issuer witness readable across upgrades. */
export async function acquireMeshPeerOwner(networkId: string, authorityPublicKey: string, peerId: string, issuerRuntimeId?: string, establish = true) {
  const handle = await leaseFile([networkId, authorityPublicKey, peerId])
  try {
    if (issuerRuntimeId) await bind(handle, issuerRuntimeId, true, establish)
    return handle
  } catch (error) { await handle.close(); throw error }
}

export async function inspectMeshPeerBinding(peerId: string): Promise<string | null> {
  try {
    const handle = await openOwnerFile([peerId], true)
    try { return await original(handle) } finally { await handle.close() }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw unavailable()
  }
}

export type MeshPeerLease = { readonly peerId: string; bind(): Promise<void>; close(): Promise<void> }

/** One runtime identity can publish through several independent gateways. Old
 * unbound peers take only a live lease until an explicit configuration save. */
export class MeshPeerOwner {
  private held: { handle: FileHandle; peerId: string; runtimeId: string; users: number } | undefined
  private tail = Promise.resolve()
  private serialize<T>(action: () => Promise<T>): Promise<T> {
    const work = this.tail.then(action)
    this.tail = work.then(() => {}, () => {})
    return work
  }
  acquire(peerId: string, runtimeId: string): Promise<MeshPeerLease> {
    return this.serialize(async () => {
      if (!this.held) {
        const handle = await leaseFile([peerId])
        try {
          const prior = await original(handle)
          if (prior !== null && prior !== runtimeId) throw mismatch()
          this.held = { handle, peerId, runtimeId, users: 0 }
        } catch (error) { await handle.close(); throw error }
      }
      const held = this.held
      if (held.peerId !== peerId || held.runtimeId !== runtimeId) throw mismatch()
      held.users++
      let closed = false
      return {
        peerId,
        bind: () => this.serialize(async () => {
          if (closed) throw unavailable()
          await bind(held.handle, runtimeId)
        }),
        close: () => this.serialize(async () => {
          if (closed) return
          closed = true
          if (--held.users === 0) { this.held = undefined; await held.handle.close() }
        }),
      }
    })
  }
}

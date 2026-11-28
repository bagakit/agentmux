import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { AgentMuxError } from './errors.js'

const native = createRequire(import.meta.url)('fs-native-extensions') as { tryLock(fd: number): boolean }

export async function acquireMeshPeerOwner(networkId: string, authorityPublicKey: string, peerId: string, issuerRuntimeId?: string) {
  const { uid, homedir } = userInfo()
  const folder = join(homedir, '.agentmux', 'mesh-peer-owners')
  await mkdir(folder, { recursive: true, mode: 0o700 })
  const info = await lstat(folder)
  if (!info.isDirectory() || info.uid !== uid || (info.mode & 0o077) !== 0)
    throw new AgentMuxError('The local Mesh ownership directory is unconfirmed.', 'MESH_PEER_OWNER_UNAVAILABLE')
  const key = createHash('sha256').update(JSON.stringify([networkId, authorityPublicKey, peerId])).digest('hex')
  // Keep this inode in place between launches so all profiles compete on the same OS lock.
  const handle = await open(join(folder, key), constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600)
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.uid !== uid || (stat.mode & 0o077) !== 0)
      throw new AgentMuxError('The local Mesh ownership lease is unconfirmed.', 'MESH_PEER_OWNER_UNAVAILABLE')
    if (!native.tryLock(handle.fd))
      throw new AgentMuxError('Another original Core on this machine holds this Mesh peer. Existing Sessions and the current owner remain available.', 'MESH_PEER_OWNER_BUSY')
    if (issuerRuntimeId) {
      const wrongIssuer = () => new AgentMuxError('This Mesh signing identity belongs to another original Runtime. Restore that Runtime to regain its signing history.', 'MESH_GROUP_ISSUER_MISMATCH')
      const anchor = Buffer.from(issuerRuntimeId + '\n')
      const size = (await handle.stat()).size
      if (size === 0) {
        const { bytesWritten } = await handle.write(anchor, 0, anchor.length, 0)
        if (bytesWritten !== anchor.length) throw wrongIssuer()
        await handle.sync()
        const parent = await open(folder, constants.O_RDONLY | constants.O_NOFOLLOW)
        try { await parent.sync() } finally { await parent.close() }
      } else {
        if (size !== anchor.length) throw wrongIssuer()
        const original = Buffer.alloc(size)
        const { bytesRead } = await handle.read(original, 0, size, 0)
        if (bytesRead !== size || !original.equals(anchor)) throw wrongIssuer()
      }
    }
    return handle
  } catch (error) { await handle.close(); throw error }
}

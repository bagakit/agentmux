import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentMuxError } from '../../../packages/core/src/errors.js'
import { connectAgentMuxRpc } from '../../../packages/core/src/public-rpc-client.js'
import { fileUploadRevision } from '../../../packages/core/src/public-rpc-files.js'
import { AgentMuxControlServer } from '../../../packages/core/src/public-rpc-server.js'
import type { AgentMuxRpcCorePort } from '../../../packages/core/src/public-rpc-service.js'
import { rpcOwnerFixture } from '../../../packages/core/test/helpers/public-rpc-owner.js'
import { FileUploadOwner } from '../src/file-upload-owner.js'

const originalId = 'same-session-on-both-hosts'
const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+i8egAAAAASUVORK5CYII=', 'base64')
const upload = {
  hostId: 'local', agentSessionId: originalId, expectedRun: { runId: 'run-' + originalId },
  operationId: 'original-paste', name: 'image', mimeType: 'image/png', byteLength: bytes.length,
  revision: fileUploadRevision(bytes), dataBase64: bytes.toString('base64')
}
const close: Array<() => void | Promise<void>> = []
afterEach(async () => {
  try { for (const release of close.splice(0).reverse()) await release() }
  finally { vi.restoreAllMocks(); vi.unstubAllEnvs() }
})

async function host() {
  const local = await rpcOwnerFixture([originalId]), remote = await rpcOwnerFixture([originalId])
  close.push(local.close, remote.close)
  const bind = async (server: AgentMuxControlServer) => {
    await server.start()
    close.push(() => server.stop())
    const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
    close.push(() => rpc.dispose())
    return rpc
  }
  const fileOwner = (root: string) => new FileUploadOwner(join(root, 'uploads'))
  const localFiles = fileOwner(local.root), remoteFiles = fileOwner(remote.root)
  const localWrite = vi.spyOn(localFiles, 'upload'), remoteWrite = vi.spyOn(remoteFiles, 'upload')
  const remoteRpc = await bind(new AgentMuxControlServer({
    coreClients: () => [{ hostId: 'local', client: remote.client }], fileUploads: remoteFiles
  }, join(remote.root, 'upload.sock')))
  const localRead = vi.spyOn(local.client, 'readAgentSession')
  const remotePoint = vi.fn(remote.client.readAgentSession.bind(remote.client))
  const forward: NonNullable<AgentMuxRpcCorePort['forwardRpc']> = (method, params) => remoteRpc.call(method, params)
  const forwardRpc = vi.fn(forward)
  const routes = [{ hostId: 'local', client: local.client },
    { hostId: 'remote', client: { readAgentSession: remotePoint, forwardRpc } as AgentMuxRpcCorePort }]
  const coreClients = vi.fn((hostId?: string) => routes.filter(route => hostId === undefined || hostId === route.hostId))
  const server = new AgentMuxControlServer({ coreClients, fileUploads: localFiles }, join(local.root, 'upload.sock'))
  const rpc = await bind(server)
  return { rpc, server, localRead, remotePoint, forwardRpc, coreClients, localWrite, remoteWrite, local }
}

it('routes one image to the explicitly named original owner even when another Host has the same Session ID', async () => {
  const f = await host()
  const local = await f.rpc.call('file.upload', upload)
  const { dataBase64: _bytes, ...identity } = upload
  expect(local).toMatchObject({ ...identity, status: 'uploaded' })
  expect(local.status === 'uploaded' && await readFile(local.path)).toEqual(bytes)
  expect(f.coreClients).toHaveBeenCalledExactlyOnceWith('local')
  expect(f.localRead).toHaveBeenCalledExactlyOnceWith(originalId)
  expect(f.remotePoint).not.toHaveBeenCalled()
  expect(f.localWrite).toHaveBeenCalledTimes(1)
  expect(f.remoteWrite).not.toHaveBeenCalled()

  f.coreClients.mockClear()
  f.localRead.mockClear()
  const remote = await f.rpc.call('file.upload', { ...upload, hostId: 'remote' })
  expect(remote).toMatchObject({ ...identity, hostId: 'remote', status: 'uploaded' })
  expect(remote.status === 'uploaded' && await readFile(remote.path)).toEqual(bytes)
  expect(f.coreClients).toHaveBeenCalledExactlyOnceWith('remote')
  expect(f.localRead).not.toHaveBeenCalled()
  expect(f.remotePoint).toHaveBeenCalledExactlyOnceWith(originalId)
  expect(f.forwardRpc).toHaveBeenCalledExactlyOnceWith('file.upload', upload)
  expect(f.localWrite).toHaveBeenCalledTimes(1)
  expect(f.remoteWrite).toHaveBeenCalledTimes(1)

  expect(await f.rpc.call('file.upload.inspect', { ...identity, hostId: 'remote' })).toEqual(remote)
  expect(f.remotePoint).toHaveBeenCalledTimes(1)
  expect(f.remoteWrite).toHaveBeenCalledTimes(1)
})

it('keeps exact target errors and rejects a device revoked during the original Session lookup', async () => {
  const f = await host()
  await expect(f.rpc.call('file.upload', { ...upload, expectedRun: { runId: 'previous-run' } })).rejects
    .toMatchObject({ code: 'FILE_UPLOAD_TARGET_MISMATCH' })
  await expect(f.rpc.call('file.upload', { ...upload, agentSessionId: 'same-session-on-both' })).rejects
    .toMatchObject({ code: 'UNKNOWN_AGENT_SESSION' })
  f.localRead.mockRejectedValueOnce(new Error('Original Session store unavailable'))
  await expect(f.rpc.call('file.upload', upload)).rejects.toMatchObject({ code: 'AGENT_SESSION_STORE_READ_UNCONFIRMED' })
  let revoked = false
  const readOriginal = f.local.client.readAgentSession.bind(f.local.client)
  f.localRead.mockImplementationOnce(async id => { revoked = true; return await readOriginal(id) })
  const send = vi.fn()
  const reader = f.server.openAuthenticatedFrames({
    authorization: { principal: { kind: 'device', id: 'original-device' }, assertCurrent() {
      if (revoked) throw new AgentMuxError('This device was withdrawn', 'CONTROL_PERMISSION_DENIED')
    } }, send, close: vi.fn()
  })
  close.push(() => reader.dispose())
  await reader.receive({ jsonrpc: '2.0', id: 'withdrawing-upload', method: 'file.upload', params: upload })
  expect(revoked).toBe(true)
  expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    error: expect.objectContaining({ data: expect.objectContaining({ code: 'CONTROL_PERMISSION_DENIED' }) })
  }))
  expect(f.localWrite).not.toHaveBeenCalled()
  expect(f.remotePoint).not.toHaveBeenCalled()
  expect(f.remoteWrite).not.toHaveBeenCalled()
})

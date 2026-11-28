import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, it } from 'vitest'
import { AgentMuxControlServer, connectAgentMuxRpc } from '@agentmux/core'
import { FileReadOwner } from '../src/file-read-owner.js'
import { OrdinaryWorkspaceFiles } from '../src/ordinary-files.js'

it('file.read keeps the original file when its worker cannot start and reads it after repair', async () => {
  const root = await mkdtemp(join(tmpdir(), 'amx-io-'))
  const helperPath = join(root, 'worker')
  const workspace = { id: 'original', hostId: 'local', path: root }
  const zone = { zoneId: 'original-zone', workspaceId: workspace.id, hostId: workspace.hostId, directoryPath: root, kind: 'directory' as const, branch: null }
  const files = new FileReadOwner({
    files: new OrdinaryWorkspaceFiles({ helperPath }),
    workspace: id => id === workspace.id ? workspace : undefined,
    catalog: async () => ({ zones: [zone], spaces: [], bindings: [], locations: [], tabs: [], regions: [] })
  })
  const server = new AgentMuxControlServer({ socketPath: join(root, 'rpc.sock'), coreClients: () => [], files })
  const cleanup: Array<() => unknown> = [() => rm(root, { recursive: true, force: true })]
  try {
    const target = { zoneId: zone.zoneId, path: 'hello.txt', expectedResource: { hostId: workspace.hostId, workspaceId: workspace.id, workspacePath: root } }
    const reads = [target, { ...target, maxBytes: 1024 }]
    await writeFile(join(root, target.path), 'Original file\n')
    await server.start()
    cleanup.push(() => server.stop())
    const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
    cleanup.push(() => rpc.dispose())
    for (const request of reads) {
      expect(await rpc.call('file.read', request)).toMatchObject({
        resource: { ...target.expectedResource, zoneId: zone.zoneId, path: target.path },
        result: { status: 'error', code: 'WORKSPACE_FILE_WORKER_UNAVAILABLE' }
      })
    }
    expect(await readFile(join(root, target.path), 'utf8')).toBe('Original file\n')
    await symlink(process.env.AGENTMUX_WORKSPACE_MOVE_HELPER ?? resolve('apps/host/resources/bin/agentmux-workspace-move'), helperPath)
    for (const request of reads) {
      expect((await rpc.call('file.read', request)).result).toMatchObject({ status: 'read', document: { content: 'Original file\n' } })
      expect((await rpc.call('file.read', { ...request, path: 'absent.txt' })).result).toEqual({ status: 'deleted' })
    }
  } finally {
    for (const close of cleanup.reverse()) await close()
  }
})

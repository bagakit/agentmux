// @vitest-environment happy-dom
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentMuxControlServer } from '../../../packages/core/src/public-rpc-server'
import { connectAgentMuxRpc } from '../../../packages/core/src/public-rpc-client'
import { FileReadOwner } from '../../host/src/file-read-owner'
import { remoteWorkspaceFiles } from './helpers/remote-workspace-file-fixture'
import { WorkspaceFiles } from '../src/main/workspace-files'
import { createWorkspaceFileOperations } from '../src/main/workspace-file-operations'
import { runProcess } from '../../../packages/core/src/process-runner'
import { prepareSourceCoreCli } from './helpers/source-core-cli.mjs'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })
const revision = (bytes: Uint8Array) => 'sha256:' + createHash('sha256').update(bytes).digest('hex')
async function fixture() {
  const fixture = await remoteWorkspaceFiles()
  cleanups.push(fixture.cleanup)
  return fixture
}

it('classifies original SSH bytes before decoding through the legacy and capped file owners', async () => {
  const { workspace, files, transport } = await fixture()
  const maxFileBytes = 4 * 1024 * 1024
  const samples = {
    'memo é.txt': Buffer.from('original 中文\nvalid replacement: \uFFFD\n'),
    'empty.txt': Buffer.alloc(0),
    'report.txt': Buffer.from('Neighbor'),
    ' report.txt': Buffer.from('Leading space'),
    'report.txt ': Buffer.from('Trailing space'),
    'report.txt\r': Buffer.from('Trailing carriage return'),
    'report.txt\n': Buffer.from('Trailing newline'),
    'nul.unknown': Buffer.from([0x66, 0, 0xef, 0xbf, 0xbd, 0x0a]),
    'invalid.unknown': Buffer.from([0x66, 0xff, 0xc0, 0xaf, 0x0a]),
    'at-limit.txt': Buffer.alloc(maxFileBytes, 0x61),
    'over-limit.txt': Buffer.alloc(maxFileBytes + 1, 0x61)
  }
  for (const [path, bytes] of Object.entries(samples)) await writeFile(join(workspace.path, path), bytes)
  await mkdir(join(workspace.path, 'directory'))
  for (const budget of [undefined, { maxFileBytes }]) {
    for (const [path, bytes] of Object.entries(samples)) {
      const result = await files.read(workspace, path, budget)
      if (path === 'over-limit.txt') {
        expect(result).toMatchObject({ status: 'error', code: 'WORKSPACE_FILE_BYTE_LIMIT' })
      } else if (path.endsWith('.unknown')) {
        expect(result).toStrictEqual({ status: 'binary', path, revision: revision(bytes), byteLength: bytes.byteLength })
      } else {
        expect(result).toStrictEqual({ status: 'read', document: { path, content: bytes.toString('utf8'), revision: revision(bytes) } })
      }
      expect((await readFile(join(workspace.path, path))).equals(bytes)).toBe(true)
    }
    await expect(files.read(workspace, 'directory', budget)).resolves.toEqual({ status: 'directory' })
  }
  const readOptions = transport.mock.calls.filter(([, args]) => /agentmux-(?:bounded-)?read/u.test(args.at(-1)!))
  expect(readOptions).toHaveLength((Object.keys(samples).length + 1) * 2)
  expect(readOptions.every(([, , options]) => options?.captureStdoutBytes && options.maxOutputBytes === maxFileBytes + 1)).toBe(true)
}, 15_000)

it('keeps the legacy Explorer link authority, the capped root boundary and unknown read separate', async () => {
  const { workspace, host, files } = await fixture()
  const outside = await mkdtemp(join(tmpdir(), 'amx-ssh-read-other-'))
  cleanups.push(() => rm(outside, { recursive: true, force: true }))
  const path = 'original link.txt'
  await writeFile(join(outside, 'original.txt'), 'Original linked text')
  await symlink(join(outside, 'original.txt'), join(workspace.path, path))
  await expect(files.read(workspace, path)).resolves.toMatchObject({ status: 'read', document: { path, content: 'Original linked text' } })
  await expect(files.read(workspace, path, { maxFileBytes: 32 })).resolves.toMatchObject({ status: 'error' })
  await expect(files.read(workspace, '../original.txt')).resolves.toMatchObject({ status: 'error' })
  await expect(files.readPreview(workspace, path)).resolves.toMatchObject({ status: 'unavailable', code: 'REMOTE_WORKSPACE_PREVIEW_UNAVAILABLE' })

  const original = host.run.bind(host)
  const missingRawReceipt = vi.spyOn(host, 'run').mockImplementation(async (...args) => {
    const result = await original(...args)
    if (args[0] !== 'sh') return result
    const { stdoutBytes: _unavailable, ...textOnly } = result
    return textOnly
  })
  await expect(files.read(workspace, path)).resolves.toMatchObject({ status: 'error', code: 'REMOTE_WORKSPACE_FILE_BYTES_UNCONFIRMED' })
  expect(missingRawReceipt).toHaveBeenCalledWith('sh', expect.any(Array), expect.objectContaining({ captureStdoutBytes: true }))
})

it('does not report deletion when the local SSH executable cannot start', async () => {
  const { workspace, files, host } = await fixture()
  const path = 'original.txt'
  await writeFile(join(workspace.path, path), 'original text')
  vi.spyOn(host, 'run').mockImplementation(() => runProcess(join(workspace.path, 'ssh-executable-missing'), []))
  for (const budget of [undefined, { maxFileBytes: 64 }]) {
    await expect(files.read(workspace, path, budget)).resolves.toMatchObject({ status: 'error', code: 'ENOENT' })
  }
  expect(await readFile(join(workspace.path, path), 'utf8')).toBe('original text')
})

it('rejects a completed read from a route replaced during its original SSH command', async () => {
  const first = await fixture(), second = await fixture()
  let execution = first.host
  const files = new WorkspaceFiles(() => execution)
  cleanups.push(() => files.dispose())
  const path = 'original.txt'
  await writeFile(join(first.workspace.path, path), 'first route text')
  const firstRun = first.host.run.bind(first.host)
  vi.spyOn(first.host, 'run').mockImplementation(async (...args) => {
    const receipt = await firstRun(...args)
    if (args[1].includes('agentmux-read')) execution = second.host
    return receipt
  })
  await expect(files.read(first.workspace, path)).resolves.toMatchObject({ status: 'error', code: 'WORKSPACE_FILE_HOST_CHANGED' })
  expect(second.transport).not.toHaveBeenCalled()
})

it('rejects an original SSH write at the Desktop IPC owner after the same Workspace ID is rebound to a local folder', async () => {
  const f = await fixture()
  const original = { id: f.workspace.hostId, kind: 'ssh' as const, label: 'Original', hostname: 'original' }
  const alternate = { id: 'local' as const, kind: 'local' as const, label: 'Local' }
  const target = { host: original, workspacePath: f.workspace.path }
  const destination = { ...f.workspace, hostId: alternate.id }
  const read = vi.fn(f.files.read.bind(f.files))
  const write = vi.fn(f.files.write.bind(f.files))
  const admitted = vi.fn(() => f.host)
  const operations = createWorkspaceFileOperations({
    workspace: () => destination, host: () => alternate, executionHost: admitted, read, write
  })
  const input = { path: 'same.txt', content: 'original draft', expectedRevision: 'original revision' }
  await expect(operations.read(destination.id, input.path, target)).resolves.toMatchObject({ status: 'error', code: 'WORKSPACE_FILE_HOST_CHANGED' })
  await expect(operations.write(destination.id, input, target)).resolves.toMatchObject({ status: 'error', code: 'WORKSPACE_FILE_HOST_CHANGED' })
  expect(admitted).not.toHaveBeenCalled()
  expect(read).not.toHaveBeenCalled()
  expect(write).not.toHaveBeenCalled()
})

it('returns the same exact remote File read, revision and limits through public RPC and the compiled CLI', async () => {
  const { workspace, files } = await fixture()
  const zone = { zoneId: 'private-zone', kind: 'temporary' as const, workspaceId: workspace.id, hostId: workspace.hostId, directoryPath: workspace.path }
  const expectedResource = { hostId: workspace.hostId, workspaceId: workspace.id, workspacePath: workspace.path }
  const owner = new FileReadOwner({ catalog: async () => ({ zones: [zone], bindings: [] } as never), workspace: id => id === workspace.id ? workspace : undefined, files })
  const server = new AgentMuxControlServer({ socketPath: join(workspace.path, 'read.sock'), files: owner, coreClients: () => [] })
  await server.start()
  cleanups.push(() => server.stop())
  const client = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
  cleanups.push(() => client.dispose())
  const cli = await prepareSourceCoreCli()
  cleanups.push(cli.cleanup)
  const exec = promisify(execFile)
  const prefix = ['--endpoint', 'unix:' + server.path, 'file', 'read', '--zone', zone.zoneId, '--host', workspace.hostId,
    '--workspace', workspace.id, '--workspace-path', workspace.path]
  const write = vi.spyOn(files, 'write')
  const samples = [
    ['text.txt', Buffer.from('Original \uFFFD 中文')],
    [' report.txt', Buffer.from('Leading space')],
    ['report.txt', Buffer.from('Neighbor')],
    ['report.txt ', Buffer.from('Trailing space')],
    ['report.txt\r', Buffer.from('Trailing carriage return')],
    ['report.txt\n', Buffer.from('Trailing newline')],
    ['bytes.unknown', Buffer.from([0x66, 0, 0xff])]
  ] as const
  for (const [path, bytes] of samples) {
    await writeFile(join(workspace.path, path), bytes)
    const query = { zoneId: zone.zoneId, path, expectedResource }
    const actual = await client.call('file.read', query)
    expect(actual.resource).toMatchObject({ ...expectedResource, path, zoneId: zone.zoneId })
    expect(actual.result).toEqual(path !== 'bytes.unknown'
      ? { status: 'read', document: { path, content: bytes.toString('utf8'), revision: revision(bytes) } }
      : { status: 'binary', path, revision: revision(bytes), byteLength: bytes.byteLength })
    const env = { ...process.env, AGENTMUX_RPC_ENDPOINT: undefined, AGENTMUX_AGENT_SESSION_ID: undefined, AGENTMUX_AGENT_CAPABILITY: undefined, AGENTMUX_ENV: undefined }
    const output = await exec(process.execPath, [cli.cliPath, ...prefix, '--path', path], { env, timeout: 10000 })
    expect(JSON.parse(output.stdout).result).toEqual(actual)
    const limited = await client.call('file.read', { ...query, maxBytes: bytes.byteLength - 1 })
    expect(limited.result).toMatchObject({ status: 'error', code: 'WORKSPACE_FILE_BYTE_LIMIT' })
    const limitedCli = await exec(process.execPath, [cli.cliPath, ...prefix, '--path', path, '--max-bytes', String(bytes.byteLength - 1)], { env, timeout: 10000 })
      .catch((error: { stdout: string }) => error)
    expect(JSON.parse(limitedCli.stdout).result).toEqual(limited)
    expect((await readFile(join(workspace.path, path))).equals(bytes)).toBe(true)
  }
  await expect(client.call('file.read', { zoneId: zone.zoneId, path: 'text.txt', expectedResource: { ...expectedResource, hostId: 'other' } }))
    .rejects.toMatchObject({ code: 'FILE_RESOURCE_MISMATCH' })
  expect(write).not.toHaveBeenCalled()
}, 30_000)

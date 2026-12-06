import { expect, it, onTestFinished } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentMuxSpatialStateStore } from '../src/spatial-state.js'
import { AgentMuxControlServer } from '../src/public-rpc-server.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { parseRpcNativeResult } from '../src/rpc-native-codec.js'
import { homeZoneId } from '../src/space-identity.js'
import { mintObjectId } from '../src/object-id.js'
import { objectCliEnvironment, runCompiledObjectCli } from './helpers/object-cli-rpc.js'

it('reads both Project origins from the same revision through RPC and the compiled CLI', async () => {
  const root = await mkdtemp(join(tmpdir(), 'projects-'))
  const store = new AgentMuxSpatialStateStore(join(root, 'spatial.json'))
  const server = new AgentMuxControlServer({ socketPath: join(root, 'control.sock'), coreClients: () => [], spatialState: store })
  await server.start()
  onTestFinished(async () => { await server.stop(); await rm(root, { recursive: true, force: true }) })
  const client = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
  onTestFinished(() => client.dispose())
  await expect(client.call('project.ls', {})).resolves.toEqual({ revision: null, projects: [], topics: [] })
  const hostId = 'local', workspaceId = 'original', directoryPath = join(root, 'research')
  const topicId = mintObjectId(), spaceId = mintObjectId(), zoneId = homeZoneId(spaceId)
  const project = { spaceId: 'notes', name: 'Notes', hostId, directoryPath: join(root, 'notes') }
  const folder = { spaceId: 'repo', name: 'Code', hostId, directoryPath }
  const first = await store.commit({ expectedRevision: 0, graph: {
    spaces: [{ ...project, kind: 'container', projectId: null }, { ...folder, kind: 'folder', projectId: folder.spaceId },
      { spaceId, hostId, name: 'Original', kind: 'topic', projectId: null, topicId, directoryPath }],
    zones: [{ zoneId, workspaceId, hostId, directoryPath, kind: 'home', branch: null },
      { zoneId: 'repo-zone', workspaceId, hostId, directoryPath, kind: 'directory', branch: null }],
    bindings: [{ spaceId, zoneId }, { spaceId: project.spaceId, zoneId }, { spaceId: folder.spaceId, zoneId },
      { spaceId: folder.spaceId, zoneId: 'repo-zone' }],
    tabs: [], regions: [], layouts: {}, tabLayouts: {}, resources: {
      'space:notes': { ...project, title: project.name, kind: 'topic-category', categoryId: 'library' },
      ['zone:' + zoneId]: { workspaceId, spaceId, topicId, contentKind: 'topic' }
    }
  } })
  const directory = await client.call('space.project-topic.create', {
    spaceId: folder.spaceId, sourceZoneId: 'repo-zone', expectedRevision: first.revision, topicId: mintObjectId(), title: 'Index'
  })
  const before = await store.read()
  const result = await client.call('project.ls', {})
  expect(result.revision).toBe(directory.revision)
  expect(result.projects.map(value => value.spaceId).sort()).toEqual(['notes', 'repo'])
  expect(result.topics).toHaveLength(2)
  expect(result.topics).toContainEqual(expect.objectContaining({ zoneId, topicId, source: 'managed', ownerSpaceId: 'notes', title: null }))
  expect(result.topics).toContainEqual(expect.objectContaining({ zoneId: directory.zoneId, source: 'directory', ownerSpaceId: 'repo', title: 'Index' }))
  for (const change of [{ ownerSpaceId: 'repo' }, { hostId: 'another' }, { source: 'directory' }, { spaceIds: ['notes'] }]) {
    const malformed = { ...result, topics: result.topics.map(t => t.zoneId === zoneId ? { ...t, ...change } : t) }
    expect(() => parseRpcNativeResult('project.ls', malformed, {})).toThrow()
  }
  const command = await runCompiledObjectCli(['project', 'ls', '--space', 'notes'], objectCliEnvironment(root))
  expect(command.code, command.stderr).toBe(0)
  expect(JSON.parse(command.stdout).result).toEqual({ revision: result.revision,
    projects: result.projects.filter(p => p.spaceId === 'notes'), topics: result.topics.filter(t => t.zoneId === zoneId) })
  await expect(client.call('project.ls', { spaceId: 'absent' })).resolves.toEqual({ revision: result.revision, projects: [], topics: [] })
  expect(await store.read()).toEqual(before)
})

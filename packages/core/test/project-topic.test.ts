import { afterEach, expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentMuxSpatialStateStore } from '../dist/spatial-state.js'
import { AgentMuxControlServer } from '../dist/public-rpc-server.js'
import { connectAgentMuxRpc } from '../dist/public-rpc-client.js'
import { createWorkspaceLayout } from '../src/spatial-layout.js'
import { mintObjectId } from '../src/object-id.js'
import { objectCliEnvironment, runCompiledObjectCli } from './helpers/object-cli-rpc.js'
import { fixturePath } from './helpers/fixture-values.js'

const cleanup: Array<() => Promise<void>> = []
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close() })

it.each(['directory','worktree'] as const)('creates independent project Topics on the original %s through CLI and RPC', async kind => {
  const root = await mkdtemp(join(tmpdir(), 'amx-project-topic-'))
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  const store = new AgentMuxSpatialStateStore(join(root, 'spatial.json'))
  const spaceId = 'project', sourceZoneId = 'directory', workspaceId = 'registered', hostId = 'local'
  const source = { zoneId: sourceZoneId, workspaceId, hostId, kind, directoryPath: fixturePath('project/repo'), branch: kind === 'worktree' ? 'feature' : null }
  const first = await store.commit({ expectedRevision: 0, graph: {
    spaces: [{ spaceId, kind: 'folder', name: 'Index', hostId, directoryPath: source.directoryPath, projectId: spaceId }],
    zones: [source], bindings: [{ spaceId, zoneId: sourceZoneId }],
    tabs: [{ tabId: 'tab', zoneId: sourceZoneId, workspaceId, name: null, regionIds: ['surface'] }],
    regions: [{ regionId: 'surface', tabId: 'tab', kind: 'agent', agentSessionId: 'original', runId: 'run', execution: { hostId, cwd: fixturePath('other') } }],
    layouts: { [workspaceId]: createWorkspaceLayout('group', ['tab']) },
    tabLayouts: { tab: { root: { type: 'leaf', regionId: 'surface' }, activeRegionId: 'surface' } }, resources: { original: { draft: 'retain' } }
  } })
  const server = new AgentMuxControlServer({ socketPath: join(root, 'control.sock'), coreClients: () => [], spatialState: store })
  await server.start(); cleanup.push(() => server.stop())
  const client = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
  cleanup.push(() => client.dispose())
  const title = 'Search', topicId = mintObjectId()
  const run = await runCompiledObjectCli(['space', 'project-topic', 'create', '--space', spaceId, '--from-zone', sourceZoneId, '--topic', topicId, '--title', title, '--revision', String(first.revision)], objectCliEnvironment(root))
  expect(run.code, run.stderr).toBe(0)
  const saved = JSON.parse(run.stdout).result
  expect(saved).toMatchObject({ topicId, title, spaceId, sourceZoneId, revision: first.revision + 1, diskDurability: 'confirmed' })
  const input = { spaceId, sourceZoneId, topicId: mintObjectId(), title, expectedRevision: saved.revision }
  const other = await client.call('space.project-topic.create', input)
  expect(other.zoneId).not.toBe(saved.zoneId)
  const scoped = await client.call('space.inspect', { target: { spaceId, zoneId: other.zoneId } })
  expect(scoped.catalog.zones).toEqual([{ ...source, zoneId: other.zoneId, projectTopic: { topicId: input.topicId, title } }])
  expect(scoped.catalog.tabs).toEqual([])
  const directory = await client.call('space.ls', { target: { spaceId }, directory: true })
  expect(directory.catalog.zones.map(zone => zone.projectTopic?.topicId)).toEqual([undefined, topicId, input.topicId])
  const before = await store.read()
  expect(before!.graph).toMatchObject({ layouts: first.graph.layouts, tabs: first.graph.tabs, regions: first.graph.regions, resources: first.graph.resources })
  await expect(client.call('space.project-topic.create', input)).rejects.toMatchObject({ code: 'SPATIAL_STATE_CONFLICT' })
  await expect(client.call('space.project-topic.create', { ...input, expectedRevision: other.revision })).rejects.toMatchObject({ code: 'SPACE_TARGET_CHANGED' })
  await expect(client.call('space.project-topic.create', { ...input, expectedRevision: other.revision, spaceId: 'elsewhere' })).rejects.toMatchObject({ code: 'SPACE_RESOURCE_UNKNOWN' })
  const inconsistent = structuredClone(before!.graph)
  inconsistent.zones[0]!.projectTopic = { topicId, title }
  await expect(client.call('space.commit', { expectedRevision: other.revision, graph: inconsistent })).rejects.toMatchObject({ code: 'SPATIAL_STATE_INVALID' })
  expect(await store.read()).toEqual(before)
})

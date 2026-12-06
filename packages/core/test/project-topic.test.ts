import { afterEach, expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentMuxSpatialStateStore } from '../src/spatial-state.js'
import { AgentMuxControlServer } from '../src/public-rpc-server.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { projectLinksResourceKey } from '../src/public-rpc-project-links.js'
import { projectTopicZoneId } from '../src/project-topic.js'
import { createWorkspaceLayout } from '../src/spatial-layout.js'
import { mintObjectId } from '../src/object-id.js'
import { ObjectCliProbe, objectCliEnvironment, runCompiledObjectCli } from './helpers/object-cli-rpc.js'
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

it('keeps project Topic identity, files and workfaces across lifecycle mutations', async () => {
  const root = await mkdtemp(join(tmpdir(), 'amx-project-topic-lifecycle-'))
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  const store = new AgentMuxSpatialStateStore(join(root, 'spatial.json'))
  const sourceSpaceId = mintObjectId(), targetSpaceId = mintObjectId(), sourceZoneId = mintObjectId()
  const workspaceId = mintObjectId(), tabId = mintObjectId(), regionId = mintObjectId()
  const hostId = 'local', sourcePath = fixturePath('project/repo')
  const first = await store.commit({ expectedRevision: 0, graph: {
    spaces: [
      { spaceId: sourceSpaceId, kind: 'folder', name: 'Source', hostId, directoryPath: sourcePath, projectId: sourceSpaceId },
      { spaceId: targetSpaceId, kind: 'folder', name: 'Target', hostId, directoryPath: fixturePath('project/target'), projectId: targetSpaceId }
    ],
    zones: [{ zoneId: sourceZoneId, workspaceId, hostId, kind: 'directory', directoryPath: sourcePath, branch: null }],
    bindings: [{ spaceId: sourceSpaceId, zoneId: sourceZoneId }],
    tabs: [{ tabId, zoneId: sourceZoneId, workspaceId, name: null, regionIds: [regionId] }],
    regions: [{ regionId, tabId, kind: 'agent', agentSessionId: mintObjectId(), runId: mintObjectId(), execution: { hostId, cwd: sourcePath } }],
    layouts: { [workspaceId]: createWorkspaceLayout(mintObjectId(), [tabId]) },
    tabLayouts: { [tabId]: { root: { type: 'leaf', regionId }, activeRegionId: regionId } },
    resources: { ['zone:' + sourceZoneId]: { spaceId: sourceSpaceId, workspaceId, directoryPath: sourcePath, draft: 'keep' } }
  } })
  const server = new AgentMuxControlServer({ socketPath: join(root, 'control.sock'), coreClients: () => [], spatialState: store })
  await server.start(); cleanup.push(() => server.stop())
  const client = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
  cleanup.push(() => client.dispose())
  const topicId = mintObjectId()
  const cliMutation = async (args: string[]) => {
    const run = await runCompiledObjectCli(['--endpoint', `unix:${server.path}`, ...args], objectCliEnvironment(root))
    expect(run.code, run.stderr).toBe(0)
    return JSON.parse(run.stdout).result as { revision: number; [key: string]: unknown }
  }
  const created = await client.call('space.project-topic.create', {
    spaceId: sourceSpaceId, sourceZoneId, topicId, title: 'Ranking', expectedRevision: first.revision
  })
  const links = { spaceId: sourceSpaceId, topicZoneId: created.zoneId, revision: 7, links: [] }
  const linksSaved = await store.commitOwnedResource({
    key: projectLinksResourceKey(created.zoneId),
    expectedRevision: created.revision,
    value: links
  })
  const renamed = await cliMutation(['space', 'project-topic', 'rename', '--space', sourceSpaceId, '--topic', topicId,
    '--title', 'Ranking renamed', '--revision', String(linksSaved.state.revision)])
  expect(renamed).toMatchObject({ topicId, zoneId: created.zoneId, title: 'Ranking renamed', state: 'active', spaceId: sourceSpaceId })
  const archived = await cliMutation(['space', 'project-topic', 'archive', '--space', sourceSpaceId, '--topic', topicId,
    '--archived', 'true', '--confirm', 'archive', '--revision', String(renamed.revision)])
  expect(archived.state).toBe('archived')
  const repeated = await client.call('space.project-topic.archive', {
    spaceId: sourceSpaceId, topicId, archived: true, confirmation: 'archive', expectedRevision: archived.revision
  })
  expect(repeated).toEqual({ ...archived, revision: archived.revision + 1 })
  const restored = await cliMutation(['space', 'project-topic', 'archive', '--space', sourceSpaceId, '--topic', topicId,
    '--archived', 'false', '--confirm', 'archive', '--revision', String(repeated.revision)])
  expect(restored.state).toBe('active')
  const transferred = await cliMutation(['space', 'project-topic', 'transfer', '--space', sourceSpaceId, '--topic', topicId,
    '--target-space', targetSpaceId, '--confirm', 'transfer', '--revision', String(restored.revision)])
  expect(transferred).toMatchObject({ topicId, zoneId: created.zoneId, spaceId: targetSpaceId, previousSpaceId: sourceSpaceId })
  const afterTransfer = (await store.read())!
  expect(afterTransfer.graph.bindings).toContainEqual({ spaceId: targetSpaceId, zoneId: created.zoneId })
  expect(afterTransfer.graph.bindings).not.toContainEqual({ spaceId: sourceSpaceId, zoneId: created.zoneId })
  expect(afterTransfer.graph.tabs).toEqual(first.graph.tabs)
  expect(afterTransfer.graph.regions).toEqual(first.graph.regions)
  expect(afterTransfer.graph.resources['zone:' + created.zoneId]).toMatchObject({ spaceId: targetSpaceId, workspaceId, directoryPath: sourcePath })
  expect(afterTransfer.graph.resources[projectLinksResourceKey(created.zoneId)]).toEqual(links)
  const deleted = await cliMutation(['space', 'project-topic', 'delete', '--space', targetSpaceId, '--topic', topicId,
    '--confirm', 'delete', '--revision', String(transferred.revision)])
  expect(deleted).toMatchObject({ topicId, zoneId: created.zoneId, state: 'deleted', spaceId: targetSpaceId })
  const afterDelete = (await store.read())!
  expect(afterDelete.graph.zones.find(zone => zone.zoneId === created.zoneId)?.projectTopic).toBeUndefined()
  expect(afterDelete.graph.tabs).toEqual(first.graph.tabs)
  expect(afterDelete.graph.regions).toEqual(first.graph.regions)
  expect(afterDelete.graph.resources['zone:' + created.zoneId]).toMatchObject({ spaceId: targetSpaceId, workspaceId, directoryPath: sourcePath })
  await expect(client.call('space.project-topic.rename', {
    spaceId: targetSpaceId, topicId, title: 'stale', expectedRevision: transferred.revision
  })).rejects.toMatchObject({ code: 'SPATIAL_STATE_CONFLICT' })
})

it('binds public lifecycle receipts to the requested Topic, owners, operation and commit', async () => {
  const topicId = mintObjectId(), spaceId = mintObjectId(), targetSpaceId = mintObjectId()
  const input = { topicId, spaceId, expectedRevision: 7 }
  const receipt = { topicId, spaceId, zoneId: projectTopicZoneId(topicId), title: 'Ranking', state: 'archived',
    revision: input.expectedRevision + 1, diskDurability: 'confirmed' }
  let reply: Record<string, unknown> = receipt
  const probe = new ObjectCliProbe(() => reply)
  await probe.start()
  cleanup.push(() => probe.stop())
  const client = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: probe.socketPath } })
  cleanup.push(() => client.dispose())
  const invalid = { code: 'CONTROL_PROTOCOL_ERROR' }
  const rename = () => client.call('space.project-topic.rename', { ...input, title: receipt.title })
  await expect(rename()).resolves.toEqual(receipt)
  for (const change of [{ zoneId: projectTopicZoneId(mintObjectId()) }, { title: 'Another' }, { state: 'deleted' },
    { previousSpaceId: spaceId }, { spaceId: targetSpaceId }, { revision: input.expectedRevision }, { revision: receipt.revision + 1 }]) {
    reply = { ...receipt, ...change }
    await expect(rename(), JSON.stringify(change)).rejects.toMatchObject(invalid)
  }
  for (const archived of [true, false]) {
    const archive = () => client.call('space.project-topic.archive', { ...input, archived, confirmation: 'archive' })
    reply = { ...receipt, state: archived ? 'active' : 'archived' }
    await expect(archive()).rejects.toMatchObject(invalid)
    reply = { ...receipt, state: 'deleted' }
    await expect(archive()).rejects.toMatchObject(invalid)
  }
  reply = receipt
  await expect(client.call('space.project-topic.delete', { ...input, confirmation: 'delete' })).rejects.toMatchObject(invalid)
  const transfer = () => client.call('space.project-topic.transfer', { ...input, targetSpaceId, confirmation: 'transfer' })
  const moved = { ...receipt, spaceId: targetSpaceId, previousSpaceId: spaceId }
  reply = moved
  await expect(transfer()).resolves.toEqual(moved)
  for (const change of [{ previousSpaceId: undefined }, { previousSpaceId: targetSpaceId }, { spaceId }, { state: 'deleted' }]) {
    reply = { ...moved, ...change }
    await expect(transfer(), JSON.stringify(change)).rejects.toMatchObject(invalid)
  }
  reply = { ...moved, previousSpaceId: targetSpaceId }
  const cli = await probe.run(['space', 'project-topic', 'transfer', '--space', spaceId, '--topic', topicId,
    '--target-space', targetSpaceId, '--confirm', 'transfer', '--revision', String(input.expectedRevision)])
  expect(cli.code).not.toBe(0)
  expect(JSON.parse(cli.stderr)).toMatchObject({ ok: false, error: invalid })
})

it('rejects transfer to another Host without changing the graph or revision', async () => {
  const root = await mkdtemp(join(tmpdir(), 'amx-project-topic-cross-host-'))
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  const store = new AgentMuxSpatialStateStore(join(root, 'spatial.json'))
  const sourceSpaceId = mintObjectId(), targetSpaceId = mintObjectId(), sourceZoneId = mintObjectId()
  const workspaceId = mintObjectId(), hostId = 'local', targetHostId = 'remote'
  const sourcePath = fixturePath('project/cross-host-source')
  const first = await store.commit({ expectedRevision: 0, graph: {
    spaces: [
      { spaceId: sourceSpaceId, kind: 'folder', name: 'Source', hostId, directoryPath: sourcePath, projectId: sourceSpaceId },
      { spaceId: targetSpaceId, kind: 'folder', name: 'Remote target', hostId: targetHostId, directoryPath: fixturePath('project/cross-host-target'), projectId: targetSpaceId }
    ],
    zones: [{ zoneId: sourceZoneId, workspaceId, hostId, kind: 'directory', directoryPath: sourcePath, branch: null }],
    bindings: [{ spaceId: sourceSpaceId, zoneId: sourceZoneId }],
    tabs: [], regions: [], layouts: {}, tabLayouts: {}, resources: {}
  } })
  const server = new AgentMuxControlServer({ socketPath: join(root, 'control.sock'), coreClients: () => [], spatialState: store })
  await server.start(); cleanup.push(() => server.stop())
  const client = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
  cleanup.push(() => client.dispose())
  const topicId = mintObjectId()
  const created = await client.call('space.project-topic.create', {
    spaceId: sourceSpaceId, sourceZoneId, topicId, title: 'Cross Host', expectedRevision: first.revision
  })
  const before = await store.read()
  await expect(client.call('space.project-topic.transfer', {
    spaceId: sourceSpaceId, topicId, targetSpaceId, confirmation: 'transfer', expectedRevision: created.revision
  })).rejects.toMatchObject({ code: 'PROJECT_TOPIC_TARGET_CHANGED' })
  expect(await store.read()).toEqual(before)
  expect((await store.read())?.revision).toBe(created.revision)
})

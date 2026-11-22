import { mkdir, mkdtemp, realpath, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { AgentMuxControlServer, AgentMuxSpatialStateStore, connectAgentMuxRpc } from '@agentmux/core'
import { objectCliEnvironment, runCompiledObjectCli } from '../../../packages/core/test/helpers/object-cli-rpc'
import { ScratchTopics } from '../src/mote-resources'
import { MOTE_SOUL_PATH, SCRATCH_WORKSPACE_ID } from '../src/mote-topic-model'
import { OrdinaryWorkspaceFiles } from '../src/ordinary-files'
import { TopicKnowledgeOwner } from '../src/topic-knowledge'
import { TopicSpatialOwner } from '../src/topic-spatial-owner'

it.each(['current', 'legacy'] as const)('retains a %s Mote and its archive state in exact and full public directories when its SOUL is missing', async storage => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'amx-motes-')))
  const workspace = { id: SCRATCH_WORKSPACE_ID, hostId: 'local', path: join(root, 'scratch') }
  const state = new AgentMuxSpatialStateStore(join(root, 'spatial.json'))
  const scratch = new ScratchTopics(), owner = new TopicKnowledgeOwner(scratch, new OrdinaryWorkspaceFiles(), () => workspace)
  const spatial = new TopicSpatialOwner({ state, workspace: () => workspace, topics: () => owner.listTopicSnapshots(),
    categories: () => owner.listCategories(), ensureDefaultCategory: () => owner.ensureDefaultCategoryContent() })
  owner.setSpatialPort(spatial)
  const server = new AgentMuxControlServer({ socketPath: join(root, 'rpc.sock'), topics: owner, spatialState: state, coreClients: () => [] })
  let client: Awaited<ReturnType<typeof connectAgentMuxRpc>> | undefined
  try {
    await mkdir(workspace.path)
    await server.start()
    client = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
    const topicId = 'view:original', ordinary = 'view:ordinary'
    const { topic: original } = await client.call('topic.create', { topicId, title: 'Research' })
    const { topic: neighbor } = await client.call('topic.create', { topicId: ordinary, title: 'Research' })
    if (storage === 'current') {
      const { promotion } = await client.call('topic.promote.apply', { topicId, operationId: 'AbCdEfGh1234' })
      expect(promotion, JSON.stringify(promotion)).toMatchObject({ state: 'complete', topic: { topicId } })
    } else {
      // Older Motes retained their full-name directory at the original Topic location.
      const snapshot = await scratch.ensureMote(workspace, topicId)
      const position = await spatial.promoteTopic(snapshot, { zoneId: original.zoneId, contentIdentity: original.contentIdentity! })
      expect(position.moteSpaceId).toBe(original.contentIdentity)
    }
    const { topic: mote } = await client.call('topic.inspect', { topicId })
    const folder = mote!.directoryPath, soul = join(folder, MOTE_SOUL_PATH)
    await rename(soul, soul + '.retained')
    const graphRead = vi.spyOn(state, 'read'), read = vi.spyOn(scratch, 'read'), list = vi.spyOn(scratch, 'list')
    const cli = await runCompiledObjectCli(['topic', 'ls', '--motes', 'all', '--topic', topicId],
      objectCliEnvironment(root, { AGENTMUX_RPC_ENDPOINT: 'unix:' + server.path }))
    expect(cli.code, cli.stderr || cli.stdout).toBe(0)
    const exact = JSON.parse(cli.stdout).result
    expect(exact.topics).toEqual([expect.objectContaining({ topicId, contentKind: 'mote', archiveState: 'active', zoneId: original.zoneId })])
    expect(exact.unavailable).toEqual([expect.objectContaining({ source: topicId, message: expect.stringContaining(MOTE_SOUL_PATH) })])
    expect(read.mock.calls.map(([, id]) => id)).toEqual([topicId])
    expect(list).not.toHaveBeenCalled()
    graphRead.mockClear()
    expect(await client.call('topic.ls', { motes: 'all' })).toEqual(exact)
    expect(graphRead).toHaveBeenCalledTimes(1)
    expect(await client.call('topic.ls', { motes: 'new-targets' })).toEqual(exact)
    expect((await client.call('topic.inspect', { topicId: ordinary })).topic?.contentKind).toBe('topic')

    await rename(soul + '.retained', soul)
    await scratch.setMoteArchived(workspace, topicId, true, original.contentIdentity!, 'unwritten')
    await rename(soul, soul + '.retained')
    for (const scope of [{}, { topicId }]) {
      expect((await client.call('topic.ls', { ...scope, motes: 'all' })).topics).toEqual([expect.objectContaining({ topicId, archiveState: 'archived' })])
      expect((await client.call('topic.ls', { ...scope, motes: 'new-targets' })).topics).toEqual([])
    }
    await rename(soul + '.retained', soul)
    expect((await client.call('topic.ls', { motes: 'all' })).unavailable).toEqual([])

    // An unreadable personality in a different object belongs to that object's coverage only.
    await mkdir(join(neighbor.directoryPath, MOTE_SOUL_PATH))
    const partial = await client.call('topic.ls', { motes: 'all' })
    expect(partial.topics.map(value => value.topicId)).toEqual([topicId])
    expect(partial.unavailable).toEqual([expect.objectContaining({ source: ordinary, message: expect.stringContaining(MOTE_SOUL_PATH) })])
    expect((await client.call('topic.ls', { motes: 'all', topicId })).unavailable).toEqual([])
  } finally {
    vi.restoreAllMocks()
    await client?.dispose()
    await server.stop()
    await rm(root, { recursive: true, force: true })
  }
}, 30_000)

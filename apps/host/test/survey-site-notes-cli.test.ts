import { mkdir, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { AgentMuxControlServer, AgentMuxSpatialStateStore, connectAgentMuxRpc } from '@agentmux/core'
import { INBOX_CATEGORY_ID } from '@agentmux/core/spatial-graph'
import { mintObjectId } from '@agentmux/core/object-id'
import { objectCliEnvironment, runCompiledObjectCli } from '../../../packages/core/test/helpers/object-cli-rpc.js'
import { rpcOwnerFixture } from '../../../packages/core/test/helpers/public-rpc-owner.js'
import { ScratchTopics } from '../src/mote-resources.js'
import { SCRATCH_WORKSPACE_ID } from '../src/mote-topic-model.js'
import { OrdinaryWorkspaceFiles } from '../src/ordinary-files.js'
import { TopicKnowledgeOwner } from '../src/topic-knowledge.js'
import { TopicSpatialOwner } from '../src/topic-spatial-owner.js'

const key = 'browser.surveySiteNotes'
const hostname = 'docs.example.test'
const custom = '6u9wznB3GqsH'

// Real managed caller, CLI process, Unix service, Topic files and spatial owner.
// Only the scalar preference and Runtime byte I/O are controlled by this fixture.
it('keeps managed site notes on the chosen ordinary Topic, exact hostname and observed revision', async () => {
  const f = await rpcOwnerFixture()
  const workspace = { id: SCRATCH_WORKSPACE_ID, hostId: 'local', path: join(await realpath(f.root), 'scratch') }
  const state = new AgentMuxSpatialStateStore(join(f.root, 'spatial.json'))
  const owner = new TopicKnowledgeOwner(new ScratchTopics(), new OrdinaryWorkspaceFiles(), () => workspace)
  owner.setSpatialPort(new TopicSpatialOwner({ state, workspace: () => workspace, topics: () => owner.listTopicSnapshots(),
    categories: () => owner.listCategories(), ensureDefaultCategory: () => owner.ensureDefaultCategoryContent() }))
  const calls = vi.spyOn(owner, 'call')
  let preference = 'off'
  const setting = () => ({ key, kind: 'string' as const, value: preference, default: 'off' })
  const server = new AgentMuxControlServer({ socketPath: join(f.root, 'notes.sock'), coreClients: f.coreClients, spatialState: state, topics: owner,
    execute: async request => {
      if (request.operation === 'settings.get' && request.target === key) return { operation: request.operation, entries: [setting()], partial: true }
      if (request.operation !== 'settings.set' || request.key !== key) throw new Error('Unexpected settings operation')
      preference = request.value
      return { operation: request.operation, entry: setting() }
    } })
  const endpoint = { transport: 'unix' as const, path: server.path }
  const env = objectCliEnvironment(f.root, { AGENTMUX_RPC_ENDPOINT: 'unix:' + endpoint.path,
    AGENTMUX_AGENT_SESSION_ID: f.credentials.agentSessionId, AGENTMUX_AGENT_CAPABILITY: f.credentials.capability })
  const read = (host = hostname) => runCompiledObjectCli(['knowledge', 'site', 'read', '--hostname', host], env)
  const write = (target: unknown, content: string) => runCompiledObjectCli(['knowledge', 'site', 'write', '--input', '-'], env, JSON.stringify({ target, content }))
  const success = async (reply: ReturnType<typeof read>, status: string) => {
    const result = await reply
    expect(result.code, result.stderr).toBe(0)
    const body = JSON.parse(result.stdout)
    expect(body).toMatchObject({ ok: true, result: { status } })
    return body.result
  }
  const fails = async (reply: ReturnType<typeof read>, code: string) => {
    const result = await reply
    expect(result.code, result.stdout).toBe(1)
    expect(JSON.parse(result.stderr)).toMatchObject({ ok: false, error: { code } })
  }
  let user: Awaited<ReturnType<typeof connectAgentMuxRpc>> | undefined
  try {
    await mkdir(workspace.path)
    await server.start()
    user = await connectAgentMuxRpc({ endpoint })
    const choose = async (value: string) => {
      const saved = await user!.call('settings.set', { key, value })
      expect(saved.entry.value).toBe(value)
    }
    const original = await state.read()
    await success(read(), 'disabled')
    expect(calls).not.toHaveBeenCalled()
    await fails(runCompiledObjectCli(['settings', 'set', key, 'personal'], env), 'CONTROL_PERMISSION_DENIED')
    expect((await user.call('settings.inspect', { target: key })).entries).toEqual([{ ...setting(), value: 'off' }])
    await choose(custom)
    await fails(read(), 'TOPIC_NOT_FOUND')
    await fails(write({ hostname, topicId: custom, expectedRevision: null, expectedResource: null }, 'Do not create a custom Topic.'), 'TOPIC_NOT_FOUND')
    expect((await user.call('topic.inspect', { topicId: custom })).topic).toBeNull()
    await choose('personal')
    const empty = await success(read(), 'missing')
    expect(empty).toMatchObject({ entry: null, target: { hostname, expectedResource: null, expectedRevision: null } })
    expect(calls.mock.calls.some(([method]) => method === 'topic.create')).toBe(false)
    expect(await state.read()).toEqual(original)
    expect((await user.call('topic.category.ls', {})).categories).toEqual([])
    const first = await success(write(empty.target, 'Select the guide first.'), 'saved')
    const { topicId, entryId } = first.entry
    expect(first.entry).toMatchObject({ content: 'Select the guide first.', scope: hostname, topicId: empty.target.topicId })
    const created = (await user.call('topic.inspect', { topicId })).topic!
    const { projects } = await user.call('project.ls', {})
    expect(projects).toMatchObject([{ name: 'Inbox', categoryId: INBOX_CATEGORY_ID, ownedTopicZoneIds: [created.zoneId] }])
    expect(created).toMatchObject({ contentKind: 'topic', title: 'Survey', ownerSpaceId: projects[0]!.spaceId })
    expect(first.target).toEqual({ hostname, topicId, expectedRevision: first.entry.revision,
      expectedResource: { hostId: workspace.hostId, workspaceId: workspace.id, workspacePath: workspace.path,
        zoneId: created.zoneId, zonePath: created.directoryPath } })
    const found = await success(read(), 'found')
    expect(found.entry).toEqual(first.entry)
    const same = await success(write(found.target, found.entry.content), 'unchanged')
    expect(same.entry).toEqual(first.entry)
    expect(calls.mock.calls.filter(([method]) => method === 'topic.knowledge.write')).toHaveLength(1)
    const revised = await success(write(found.target, 'Select the guide, then check the version.'), 'saved')
    expect(revised.entry).toMatchObject({ topicId, entryId, scope: hostname, content: 'Select the guide, then check the version.' })
    expect(revised.entry.revision).not.toBe(first.entry.revision)
    await fails(write(found.target, 'Old draft'), 'TOPIC_CONTENT_CONFLICT')
    const sibling = await success(read('help.example.test'), 'missing')
    expect(sibling.entry).toBeNull()
    const other = await success(write(sibling.target, 'Open the help index.'), 'saved')
    expect(other.entry).toMatchObject({ topicId, scope: 'help.example.test' })
    expect(other.entry.entryId).not.toBe(entryId)
    expect((await success(read(), 'found')).entry).toEqual(revised.entry)
    expect(calls.mock.calls.filter(([method]) => method === 'topic.create')).toHaveLength(1)

    await choose('off')
    await fails(write(revised.target, 'Disabled draft'), 'TOPIC_SCOPE_UNCONFIRMED')
    expect((await user.call('project.ls', {})).projects).toEqual(projects)
    const { category } = await user.call('topic.category.create', { categoryId: mintObjectId(), title: 'Inbox' })
    const otherTopic = await user.call('topic.create', { topicId: custom, title: created.title, categoryId: category.categoryId })
    await choose(custom)
    await fails(write(revised.target, 'Wrong Topic'), 'TOPIC_SCOPE_UNCONFIRMED')
    expect((await user.call('topic.knowledge.read', { topicId, entryId })).entry).toEqual(revised.entry)
    const blank = await success(read(), 'missing')
    expect(blank.target.topicId).toBe(custom)
    const selected = await success(write(blank.target, 'Check the version shown in the guide.'), 'saved')
    expect(selected.entry.topicId).toBe(custom)
    expect((await user.call('project.ls', {})).projects).toEqual(expect.arrayContaining([
      projects[0], expect.objectContaining({ spaceId: category.spaceId, name: 'Inbox', ownedTopicZoneIds: [otherTopic.topic.zoneId] })
    ]))
    await fails(runCompiledObjectCli(['settings', 'set', key, 'personal'], env), 'CONTROL_PERMISSION_DENIED')
    expect(preference).toBe(custom)
    const { promotion } = await user.call('topic.promote.apply', { topicId: custom, operationId: 'AbCdEfGh1234' })
    expect(promotion.state).toBe('complete')
    await fails(write(selected.target, 'Moved into a Mote'), 'TOPIC_KNOWLEDGE_RESOURCE_UNCONFIRMED')
    expect((await user.call('topic.knowledge.read', { topicId: custom, entryId: selected.entry.entryId })).entry).toEqual(selected.entry)
  } finally {
    await user?.dispose()
    await server.stop()
    await f.close()
  }
}, 60_000)

import { fixturePath as _hygiene_fixturePath } from "../scripts/lib/fixture-values.mjs"
import { mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentMuxControlServer, connectAgentMuxRpc, startHeadlessAgentMux, type ExecutionHost, type TopicKnowledgeWrite } from '@agentmux/core'
import { AgentMuxSpatialStateStore, spatialCatalog } from '@agentmux/core/spatial-state'
import { ScratchTopics } from '../src/main/scratch-topics'
import { WorkspaceFiles } from '../src/main/workspace-files'
import { TopicKnowledgeOwner } from '@agentmux/host/topic-knowledge'
import { TopicSpatialOwner } from '@agentmux/host/topic-spatial-owner'
import { FileReadOwner } from '@agentmux/host/file-read-owner'
import { MOTE_SOUL_PATH, SCRATCH_WORKSPACE_ID, scratchTopicDirectoryName, scratchTopicPhysicalPath } from '@agentmux/host/mote-model'
import { topicContentSpaceId, topicContentZoneId } from '@agentmux/host/topic-categories'
import type { WorkspaceRecord } from '../src/shared/contracts'
import { objectCliEnvironment, runCompiledObjectCli } from '../../../packages/core/test/helpers/object-cli-rpc'
import { AgentMuxControlServer as SourceControlServer } from '../../../packages/core/src/public-rpc-server'
import { rpcOwnerFixture } from '../../../packages/core/test/helpers/public-rpc-owner'
import { startAgentMuxHost } from '../../host/src/host'
const { build } = await import(createRequire(fileURLToPath(new URL('../../../packages/core/package.json', import.meta.url))).resolve('esbuild'))
const PrivateControlServer: typeof SourceControlServer = process.env.AGENTMUX_TEST_TOPIC_FORWARD_ENTRY
  ? (await import(/* @vite-ignore */ pathToFileURL(process.env.AGENTMUX_TEST_TOPIC_FORWARD_ENTRY).href)).AgentMuxControlServer : SourceControlServer
vi.mock('@agentmux/core', async importOriginal => ({ ...await importOriginal<typeof import('@agentmux/core')>(), startHeadlessAgentMux: vi.fn() }))

vi.mock('electron', () => ({ nativeImage: { createFromBuffer: () => { throw new Error('This content test does not decode avatars.') } } }))
const roots: string[] = [], servers: AgentMuxControlServer[] = []
afterEach(async () => {
  for (const server of servers.splice(0)) await server.stop()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})
const ENTRY = '11111111-1111-4111-8111-111111111111'
const SECOND = '22222222-2222-4222-8222-222222222222'
const BAD = '33333333-3333-4333-8333-333333333333'
const LINK = '44444444-4444-4444-8444-444444444444'
async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'amx-knowledge-'))); roots.push(root)
  const path = join(root, 'scratch'); await mkdir(path)
  const workspace: WorkspaceRecord = { id: SCRATCH_WORKSPACE_ID, name: 'Topics', hostId: 'local', path, kind: 'folder' }
  const scratch = new ScratchTopics(), files = new WorkspaceFiles(() => ({ kind: 'local' } as ExecutionHost))
  const state = new AgentMuxSpatialStateStore(join(root, 'spatial.json'))
  const owner = new TopicKnowledgeOwner(scratch, files, () => workspace)
  owner.setSpatialPort(new TopicSpatialOwner({ state, workspace: () => workspace, topics: () => owner.listTopicSnapshots(),
    categories: () => owner.listCategories(), ensureDefaultCategory: () => owner.ensureDefaultCategoryContent() }))
  const publicFiles = new FileReadOwner({ files, workspace: id => id === workspace.id ? workspace : undefined,
    topicForDirectory: (w, directory) => scratch.readForDirectory(w, directory),
    catalog: async () => { const current = await state.read(); return current ? spatialCatalog(current.graph) : null } })
  owner.setFileReadPort(publicFiles)
  const { topic } = await owner.call('topic.create', { topicId: 'view:knowledge', title: '招聘讨论' })
  const authored: TopicKnowledgeWrite = { topicId: topic.topicId, entryId: ENTRY, title: '结构化面试', content: '有来源的建议：采用结构化问题。',
    form: 'derived', certainty: 'proposal', scope: '工程岗位；原讨论涉及两轮面试。',
    sources: [{ kind: 'topic', topicId: topic.topicId, chatId: 'original-chat', threadId: 'original-thread' },
      { kind: 'file', hostId: 'local', path: _hygiene_fixturePath("project/interview.md"), projectId: 'original-project', revision: 'sha256:' + 'a'.repeat(64) },
      { kind: 'note', noteId: 'original-note', blockId: 'source-block' }, { kind: 'survey', zoneId: 'original-survey', tabId: 'survey-chat', regionId: 'survey-thread' },
      { kind: 'space', zoneId: 'original-project-zone', tabId: 'project-chat', regionId: 'project-thread' },
      { kind: 'url', url: 'https://example.org/research' }], expectedRevision: null }
  return { root, workspace, scratch, files, publicFiles, state, owner, topic, authored }
}

describe('Knowledge entries retain exact source identity through original file CAS', () => {
  it('roundtrips one durable JSON with scope, certainty and references without copying source trees or changing Topic content', async () => {
    const f = await fixture(), directory = join(f.topic.directoryPath, 'knowledge')
    const original = await readFile(join(f.topic.directoryPath, 'topic.md'), 'utf8')
    const saved = await f.owner.call('topic.knowledge.write', f.authored)
    expect(saved.diskDurability).toBe('confirmed')
    const { expectedRevision, ...authored } = f.authored
    expect(saved.entry).toMatchObject(authored)
    expect(saved.entry.sources).toEqual(f.authored.sources)
    expect(saved.entry.updatedAt).toBeGreaterThan(0)
    expect(saved.entry.revision).toMatch(/^sha256:[a-f0-9]{64}$/u)
    const stored = JSON.parse(await readFile(join(directory, ENTRY + '.json'), 'utf8'))
    expect(stored).toEqual({ ...authored, updatedAt: saved.entry.updatedAt })
    expect(stored).not.toHaveProperty('revision')
    expect(stored).not.toHaveProperty('expectedRevision')
    const restarted = new TopicKnowledgeOwner(new ScratchTopics(), new WorkspaceFiles(() => ({ kind: 'local' } as ExecutionHost)), () => f.workspace)
    restarted.setSpatialPort(new TopicSpatialOwner({ state: new AgentMuxSpatialStateStore(f.state.path), workspace: () => f.workspace,
      topics: () => restarted.listTopicSnapshots(), categories: () => restarted.listCategories(), ensureDefaultCategory: () => restarted.ensureDefaultCategoryContent() }))
    expect(await restarted.call('topic.knowledge.read', { topicId: f.topic.topicId, entryId: ENTRY })).toEqual({ entry: saved.entry })
    expect((await f.owner.call('topic.knowledge.search', { query: '原讨论' })).entries).toEqual([saved.entry])
    expect((await f.owner.call('topic.knowledge.search', { query: 'source-block' })).entries).toEqual([saved.entry])
    expect(await readFile(join(f.topic.directoryPath, 'topic.md'), 'utf8')).toBe(original)
    expect(await f.owner.call('topic.knowledge.read', { topicId: f.topic.topicId, entryId: SECOND })).toEqual({ entry: null })
  })
  it('refuses stale and duplicate saves, including a save made through the existing generic GUI file owner', async () => {
    const f = await fixture()
    const first = await f.owner.call('topic.knowledge.write', f.authored)
    const revised = await f.owner.call('topic.knowledge.write', { ...f.authored, content: '审阅后明确采用结构化面试。', certainty: 'decision', expectedRevision: first.entry.revision })
    await expect(f.owner.call('topic.knowledge.write', { ...f.authored, content: 'stale overwrite', expectedRevision: first.entry.revision })).rejects.toMatchObject({ code: 'TOPIC_CONTENT_CONFLICT' })
    await expect(f.owner.call('topic.knowledge.write', { ...f.authored, content: 'duplicate create' })).rejects.toMatchObject({ code: 'TOPIC_CONTENT_CONFLICT' })
    expect((await f.owner.call('topic.knowledge.read', { topicId: f.topic.topicId, entryId: ENTRY })).entry).toEqual(revised.entry)
    const filePath = scratchTopicDirectoryName(f.topic.topicId) + '/knowledge/' + ENTRY + '.json'
    const raw = JSON.parse(await readFile(join(f.topic.directoryPath, 'knowledge', ENTRY + '.json'), 'utf8'))
    const genericSave = await f.files.write(f.workspace, { path: filePath, content: JSON.stringify({ ...raw, content: 'Original file editor save.' }) + '\n', expectedRevision: revised.entry.revision })
    expect(genericSave.status).toBe('written')
    await expect(f.owner.call('topic.knowledge.write', { ...f.authored, expectedRevision: revised.entry.revision })).rejects.toMatchObject({ code: 'TOPIC_CONTENT_CONFLICT' })
    expect((await f.owner.call('topic.knowledge.read', { topicId: f.topic.topicId, entryId: ENTRY })).entry?.content).toBe('Original file editor save.')
  })
  it('keeps healthy entries beside damaged bytes or outside links and reports requested result limits', async () => {
    const f = await fixture(), directory = join(f.topic.directoryPath, 'knowledge')
    const first = await f.owner.call('topic.knowledge.write', f.authored)
    const second = await f.owner.call('topic.knowledge.write', { ...f.authored, entryId: SECOND, title: '第二条' })
    await writeFile(join(directory, BAD + '.json'), '{broken')
    const outside = join(f.root, 'outside.json'); await writeFile(outside, 'Outside private content')
    await symlink(outside, join(directory, LINK + '.json'))
    const discovered = await f.owner.call('topic.knowledge.ls', { topicId: f.topic.topicId })
    expect(discovered.entries.slice(0, 2)).toEqual([first.entry, second.entry])
    expect(discovered.entries.slice(2)).toEqual([
      expect.objectContaining({ topicId: f.topic.topicId, entryId: BAD, readError: expect.any(String) }),
      expect.objectContaining({ topicId: f.topic.topicId, entryId: LINK, readError: expect.any(String) })
    ])
    expect(discovered.unavailable.map(item => item.source)).toEqual([BAD, LINK])
    expect(await readFile(outside, 'utf8')).toBe('Outside private content')
    const limited = await f.owner.call('topic.knowledge.ls', { topicId: f.topic.topicId, limit: 1 })
    expect(limited.entries).toEqual([first.entry])
    expect(limited.unavailable).toContainEqual(expect.objectContaining({ code: 'TOPIC_KNOWLEDGE_PARTIAL', source: f.topic.topicId }))
    await writeFile(join(directory, BAD + '.json'), JSON.stringify({ ...first.entry, entryId: SECOND }))
    await expect(f.owner.call('topic.knowledge.read', { topicId: f.topic.topicId, entryId: BAD })).rejects.toMatchObject({ code: 'TOPIC_KNOWLEDGE_IDENTITY_CONFLICT' })
  })
  it('rejects unregistered Mote targets for knowledge operations and never discovers their private entries', async () => {
    const f = await fixture()
    const mote = await f.scratch.ensureMote(f.workspace, 'view:private-mote')
    const directory = join(scratchTopicPhysicalPath(f.workspace, mote), 'knowledge'); await mkdir(directory)
    const saved = await f.owner.call('topic.knowledge.write', f.authored)
    const { revision: _revision, ...stored } = saved.entry
    const bytes = JSON.stringify({ ...stored, topicId: mote.id }) + '\n'
    await writeFile(join(directory, ENTRY + '.json'), bytes)
    expect((await f.owner.call('topic.knowledge.search', { query: '结构化' })).entries).toEqual([saved.entry])
    await Promise.all([
      f.owner.call('topic.knowledge.ls', { topicId: mote.id }),
      f.owner.call('topic.knowledge.search', { topicId: mote.id, query: '结构化' }),
      f.owner.call('topic.knowledge.read', { topicId: mote.id, entryId: ENTRY }),
      f.owner.call('topic.knowledge.write', { ...f.authored, topicId: mote.id })
    ].map(operation => expect(operation).rejects.toMatchObject({ code: 'TOPIC_IDENTITY_UNCONFIRMED' })))
    expect(await readFile(join(directory, ENTRY + '.json'), 'utf8')).toBe(bytes)
    const legacyHome = join(f.workspace.path, scratchTopicDirectoryName(mote.id))
    await rename(scratchTopicPhysicalPath(f.workspace, mote), legacyHome)
    await rm(join(legacyHome, MOTE_SOUL_PATH))
    await symlink(join(f.root, 'missing-soul'), join(legacyHome, MOTE_SOUL_PATH))
    const unknown = await f.owner.call('topic.knowledge.search', { query: '结构化' })
    expect(unknown.entries).toEqual([saved.entry])
    expect(unknown.unavailable).toEqual([expect.objectContaining({ code: 'TOPIC_IDENTITY_UNCONFIRMED', source: mote.id })])
    await expect(f.owner.call('topic.knowledge.search', { topicId: mote.id, query: '结构化' })).rejects.toMatchObject({ code: 'TOPIC_SCOPE_UNCONFIRMED' })
    expect(await readFile(join(legacyHome, 'knowledge', ENTRY + '.json'), 'utf8')).toBe(bytes)
  })
  it('writes, reads, searches and revises through the actual compiled CLI and refuses stale RPC writes', async () => {
    const f = await fixture(), socketPath = join(f.root, 'rpc.sock')
    const server = new AgentMuxControlServer({ socketPath, spatialState: f.state, coreClients: () => [], topics: f.owner })
    servers.push(server); await server.start()
    const client = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: socketPath } })
    const env = objectCliEnvironment(f.root, { AGENTMUX_RPC_ENDPOINT: 'unix:' + socketPath })
    try {
      const created = await runCompiledObjectCli(['topic', 'knowledge', 'write', '--input', '-'], env, JSON.stringify(f.authored))
      expect(created.code, created.stderr).toBe(0)
      const first = JSON.parse(created.stdout).result.entry
      expect(first.sources).toEqual(f.authored.sources)
      const read = await runCompiledObjectCli(['topic', 'knowledge', 'read', '--topic', f.topic.topicId, '--entry', ENTRY], env)
      expect(read.code, read.stderr).toBe(0)
      expect(JSON.parse(read.stdout)).toMatchObject({ operation: 'topic.knowledge.read', result: { entry: first } })
      const searched = await runCompiledObjectCli(['topic', 'knowledge', 'search', '--query', 'source-block', '--topic', f.topic.topicId], env)
      expect(searched.code, searched.stderr).toBe(0)
      expect(JSON.parse(searched.stdout).result.entries).toEqual([first])
      const revisedInput = { ...f.authored, content: '实际 CLI 确认的决策。', certainty: 'decision', expectedRevision: first.revision }
      const inputFile = join(f.root, 'revision.json'); await writeFile(inputFile, JSON.stringify(revisedInput))
      const revised = await runCompiledObjectCli(['topic', 'knowledge', 'write', '--input', inputFile], env)
      expect(revised.code, revised.stderr).toBe(0)
      const entry = JSON.parse(revised.stdout).result.entry
      const stale = await runCompiledObjectCli(['topic', 'knowledge', 'write', '--input', '-'], env, JSON.stringify({ ...revisedInput, content: 'stale CLI data' }))
      expect(stale.code).toBe(1)
      expect(JSON.parse(stale.stderr)).toMatchObject({ error: { code: 'TOPIC_CONTENT_CONFLICT' } })
      const listed = await runCompiledObjectCli(['topic', 'knowledge', 'ls', '--topic', f.topic.topicId], env)
      expect(listed.code, listed.stderr).toBe(0)
      expect(JSON.parse(listed.stdout).result.entries).toEqual([entry])
      expect(await client.call('topic.knowledge.read', { topicId: f.topic.topicId, entryId: ENTRY })).toEqual({ entry })
    } finally { await client.dispose() }
  })
  it('retains original Core Mote identity with missing SOUL through the real knowledge owner, RPC and compiled CLI', async () => {
    const f = await fixture(), mote = await f.scratch.ensureMote(f.workspace, 'view:retained-mote')
    const directory = scratchTopicPhysicalPath(f.workspace, mote), spaceId = topicContentSpaceId(f.workspace, mote), zoneId = topicContentZoneId(f.workspace, mote)
    const current = (await f.state.read())!, graph = structuredClone(current.graph)
    graph.spaces.push({ spaceId, kind: 'mote', name: 'Retained Mote', hostId: 'local', directoryPath: directory, projectId: null, topicId: mote.id })
    graph.zones.push({ zoneId, workspaceId: f.workspace.id, kind: 'home', hostId: 'local', directoryPath: directory, branch: null })
    graph.bindings.push({ spaceId, zoneId })
    graph.resources['zone:' + zoneId] = { spaceId, workspaceId: f.workspace.id, topicId: mote.id, contentKind: 'mote' }
    graph.tabs.push({ tabId: 'retained-mote-chat', zoneId, workspaceId: f.workspace.id, name: 'Original chat', regionIds: ['retained-mote-thread'] })
    graph.regions.push({ regionId: 'retained-mote-thread', tabId: 'retained-mote-chat', kind: 'agent', agentSessionId: 'healthy-session', runId: 'healthy-run', execution: { hostId: 'local', cwd: directory } })
    graph.resources['tab:retained-mote-chat'] = { draft: 'Unsent original draft', pin: true }
    await f.state.commit({ expectedRevision: current.revision, graph })
    const privateDirectory = join(directory, 'knowledge')
    const { entry: privateEntry } = await f.owner.call('topic.knowledge.write', { ...f.authored, topicId: mote.id, content: 'Private retained Mote source-block' })
    const privateBytes = await readFile(join(privateDirectory, ENTRY + '.json'), 'utf8')
    const originalTopic = await readFile(join(directory, 'topic.md'), 'utf8')
    await rm(join(directory, MOTE_SOUL_PATH))
    const snapshot = await f.scratch.read(f.workspace, mote.id)
    expect(snapshot).toMatchObject({ id: mote.id, physicalDirectoryPath: directory })
    expect(snapshot!.soul).toBeUndefined()
    // The file-only observation loses the personality. Core still owns the exact Mote.
    expect(snapshot).toMatchObject({ kind: 'topic', moteArchive: { state: 'active' } })
    expect(await f.owner.readDirectoryTopic(f.workspace, mote.id)).toMatchObject({
      kind: 'mote', moteArchive: { state: 'active' }, motePersonalityIssue: expect.stringContaining(MOTE_SOUL_PATH)
    })
    expect(snapshot!.readError).toBeUndefined()
    const saved = await f.owner.call('topic.knowledge.write', f.authored), originalState = await f.state.read()
    const socketPath = join(f.root, 'rpc.sock'), server = new AgentMuxControlServer({ socketPath, spatialState: f.state, coreClients: () => [], topics: f.owner })
    servers.push(server); await server.start()
    const client = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: socketPath } })
    const env = objectCliEnvironment(f.root, { AGENTMUX_RPC_ENDPOINT: 'unix:' + socketPath })
    try {
      const exact = { topicId: mote.id }
      const moteIdentity = { ...exact, zoneId, contentKind: 'mote', contentIdentity: spaceId }
      expect(await client.call('topic.inspect', exact)).toMatchObject({ topic: moteIdentity })
      expect(await client.call('topic.ls', { ...exact, motes: 'all' })).toMatchObject({
        topics: [{ ...moteIdentity, archiveState: 'active' }],
        unavailable: [{ source: mote.id, message: expect.stringContaining(MOTE_SOUL_PATH) }]
      })
      await expect(client.call('topic.move', { ...exact, targetSpaceId: f.topic.categorySpaceIds[0]!, expectedRevision: originalState!.revision }))
        .rejects.toMatchObject({ code: 'TOPIC_TARGET_IS_MOTE' })
      expect(await client.call('topic.knowledge.read', { ...exact, entryId: ENTRY })).toEqual({ entry: privateEntry })
      await expect(client.call('topic.knowledge.write', { ...f.authored, ...exact })).rejects.toMatchObject({ code: 'TOPIC_CONTENT_CONFLICT' })
      expect((await client.call('topic.knowledge.ls', exact)).entries).toEqual([privateEntry])
      expect((await client.call('topic.knowledge.search', { ...exact, query: 'source-block' })).entries).toEqual([privateEntry])
      const cliResults = []
      for (const args of [
        ['topic', 'knowledge', 'read', '--topic', mote.id, '--entry', ENTRY],
        ['topic', 'knowledge', 'write', '--input', '-'],
        ['topic', 'knowledge', 'ls', '--topic', mote.id],
        ['topic', 'knowledge', 'search', '--topic', mote.id, '--query', 'source-block']
      ]) {
        const result = await runCompiledObjectCli(args, env, JSON.stringify({ ...f.authored, topicId: mote.id }))
        if (args[2] === 'write') {
          expect(result.code).toBe(1)
          expect(JSON.parse(result.stderr)).toMatchObject({ error: { code: 'TOPIC_CONTENT_CONFLICT' } })
        } else {
          expect(result.code, result.stderr).toBe(0)
          const payload = JSON.parse(result.stdout).result
          if (args[2] === 'read') expect(payload.entry).toEqual(privateEntry)
          else expect(payload.entries).toEqual([privateEntry])
        }
        cliResults.push({ args, ...result })
      }
      expect(cliResults).toHaveLength(4)
      const read = await runCompiledObjectCli(['topic', 'knowledge', 'read', '--topic', f.topic.topicId, '--entry', ENTRY], env)
      expect(read.code, read.stderr).toBe(0)
      expect(JSON.parse(read.stdout).result.entry).toEqual(saved.entry)
      const global = await client.call('topic.knowledge.search', { query: 'source-block', includeEntryResources: true })
      expect(global.entries).toEqual([saved.entry])
      expect(global.entryResources?.map(item => item.topicId)).toEqual([f.topic.topicId])
      expect(global.documents).toEqual([])
      expect(global.unavailable).toEqual([])
      const globalCli = await runCompiledObjectCli(['topic', 'knowledge', 'search', '--query', 'source-block'], env)
      expect(globalCli.code, globalCli.stderr).toBe(0)
      expect(JSON.parse(globalCli.stdout)).toMatchObject({ ok: true, operation: 'topic.knowledge.search', result: {
        entries: global.entries, documents: global.documents, unavailable: global.unavailable,
        observation: { record: { query: 'source-block', topicId: null, outcome: 'complete', counters: { entryMatches: 1 } } }
      } })
      expect(await f.state.read()).toEqual(originalState)
      expect(await readFile(join(privateDirectory, ENTRY + '.json'), 'utf8')).toBe(privateBytes)
      expect(await readFile(join(directory, 'topic.md'), 'utf8')).toBe(originalTopic)
      // The durable fixture retains Run/workface facts; no actual Native Run is started or qualified here.
      expect((await f.state.read())!.graph.regions.find(region => region.regionId === 'retained-mote-thread')).toEqual(graph.regions.at(-1))
      if (process.env.AGENTMUX_TEST_TOPIC_KIND_CLI_RECEIPT) await writeFile(process.env.AGENTMUX_TEST_TOPIC_KIND_CLI_RECEIPT,
        JSON.stringify({ exactMote: cliResults, ordinaryRead: read, globalSearch: globalCli, privateBytesPreserved: true, graphPreserved: true }) + '\n')
    } finally { await client.dispose() }
  }, 25_000)
  it('does not guess ordinary kind from readable metadata when the original Core kind is unconfirmed', async () => {
    const f = await fixture(), saved = await f.owner.call('topic.knowledge.write', f.authored)
    const neighbor = await f.owner.call('topic.create', { topicId: 'view:confirmed-neighbor', title: 'Still usable' })
    const healthy = await f.owner.call('topic.knowledge.write', { ...f.authored, topicId: neighbor.topic.topicId })
    const current = (await f.state.read())!, graph = structuredClone(current.graph)
    delete graph.resources['zone:' + f.topic.zoneId]
    await f.state.commit({ expectedRevision: current.revision, graph })
    const originalState = await f.state.read(), originalBytes = await readFile(join(f.topic.directoryPath, 'knowledge', ENTRY + '.json'), 'utf8')
    await Promise.all([
      f.owner.call('topic.knowledge.read', { topicId: f.topic.topicId, entryId: ENTRY }),
      f.owner.call('topic.knowledge.write', { ...f.authored, expectedRevision: saved.entry.revision }),
      f.owner.call('topic.knowledge.ls', { topicId: f.topic.topicId }),
      f.owner.call('topic.knowledge.search', { topicId: f.topic.topicId, query: 'source-block' })
    ].map(operation => expect(operation).rejects.toMatchObject({ code: 'TOPIC_IDENTITY_UNCONFIRMED' })))
    const global = await f.owner.call('topic.knowledge.search', { query: 'source-block' })
    expect(global.entries).toEqual([healthy.entry])
    expect(global.unavailable).toContainEqual(expect.objectContaining({ code: 'TOPIC_IDENTITY_UNCONFIRMED', source: f.topic.topicId }))
    expect(await f.owner.call('topic.knowledge.read', { topicId: neighbor.topic.topicId, entryId: ENTRY })).toEqual({ entry: healthy.entry })
    expect((await f.owner.call('topic.inspect', { topicId: f.topic.topicId })).topic?.topicId).toBe(f.topic.topicId)
    expect(await f.state.read()).toEqual(originalState)
    expect(await readFile(join(f.topic.directoryPath, 'knowledge', ENTRY + '.json'), 'utf8')).toBe(originalBytes)
  })
})


it('the default shipping CLI reaches the original Topic file owner through the production Host forward port', async () => {
  const f = await fixture(), authority = await rpcOwnerFixture(['topic-original-source'])
  const calls: Array<{ method: string; params: unknown; caller: unknown }> = []
  const desktop = new PrivateControlServer({ socketPath: join(f.root, 'desktop.sock'), coreClients: authority.coreClients,
    spatialState: f.state, topics: { async call(method, params, context) {
      calls.push({ method, params: structuredClone(params), caller: structuredClone(context?.caller) })
      return await f.owner.call(method, params)
    } } })
  let host: Awaited<ReturnType<typeof startAgentMuxHost>> | undefined
  const original = authority.client.agentSession('topic-original-source')
  const authorize = vi.spyOn(authority.client, 'authorizeRetainedAgentCaller')
  try {
    await desktop.start()
    // Exercise the production Host's exact forwarding closure. Only its already-borrowed
    // Runtime facade is injected: no actual Headless Runtime, Agent process or Native Run starts.
    vi.mocked(startHeadlessAgentMux).mockImplementationOnce(async options => {
      const server = new PrivateControlServer({ ...options?.service, socketPath: join(f.root, 'control.sock'), coreClients: authority.coreClients })
      await server.start()
      return { server, client: authority.client, hosted: null, socketPath: server.path, ownerIdentity: () => { throw new Error('No Runtime identity is claimed.') },
        stop: async () => await server.stop() } as unknown as Awaited<ReturnType<typeof startHeadlessAgentMux>>
    })
    host = await startAgentMuxHost({ store: {} as never, socketPath: join(f.root, 'control.sock'), desktopSocketPath: desktop.path })
    const cli = join(f.root, 'default-cli.mjs')
    await symlink(fileURLToPath(new URL('../../../packages/core/node_modules', import.meta.url)), join(f.root, 'node_modules'), 'dir')
    const compiled = await build({ entryPoints: [fileURLToPath(new URL('../../../packages/core/src/agentmux.ts', import.meta.url))], outfile: cli,
      bundle: true, platform: 'node', format: 'esm', packages: 'external', metafile: true, logLevel: 'silent' })
    expect(Object.keys(compiled.metafile!.inputs).some(path => path.endsWith('/src/public-rpc-topics.ts'))).toBe(true)
    const env = objectCliEnvironment(f.root, { AGENTMUX_AGENT_SESSION_ID: authority.credentials.agentSessionId, AGENTMUX_AGENT_CAPABILITY: authority.credentials.capability })
    expect(env.AGENTMUX_RPC_ENDPOINT).toBeUndefined()
    async function run(args: string[], input = '', overrides: NodeJS.ProcessEnv = {}) {
      return await new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
        const child = spawn(process.execPath, [cli, ...args], { env: { ...env, ...overrides }, stdio: ['pipe', 'pipe', 'pipe'] })
        let stdout = '', stderr = ''
        const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('Private two-hop Topic CLI exceeded its deadline.')) }, 10_000)
        child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8'); child.stdout.on('data', text => { stdout += text }); child.stderr.on('data', text => { stderr += text })
        child.once('error', error => { clearTimeout(timer); reject(error) }); child.once('close', code => { clearTimeout(timer); resolve({ code, stdout, stderr }) }); child.stdin.end(input)
      })
    }
    const beforePreview = await f.state.read()
    const preview = await run(['topic', 'migrate', 'preview'])
    expect(preview.code, preview.stderr).toBe(0)
    expect(JSON.parse(preview.stdout).result).toMatchObject({ required: false, category: { title: 'Inbox' }, spatialRevision: beforePreview!.revision })
    expect(await f.state.read()).toEqual(beforePreview)
    const saved = await run(['topic', 'knowledge', 'write', '--input', '-'], JSON.stringify(f.authored))
    expect(saved.code, saved.stderr).toBe(0)
    const entry = JSON.parse(saved.stdout).result.entry
    expect(entry.sources).toEqual(f.authored.sources)
    const read = await run(['topic', 'knowledge', 'read', '--topic', f.topic.topicId, '--entry', ENTRY])
    expect(read.code, read.stderr).toBe(0)
    expect(JSON.parse(read.stdout).result.entry).toEqual(entry)
    const edited = { ...f.authored, content: 'Exact default Host CAS revision.', expectedRevision: entry.revision }
    const revised = await run(['topic', 'knowledge', 'write', '--input', '-'], JSON.stringify(edited))
    expect(revised.code, revised.stderr).toBe(0)
    const current = JSON.parse(revised.stdout).result.entry
    const stale = await run(['topic', 'knowledge', 'write', '--input', '-'], JSON.stringify({ ...edited, content: 'Do not replace original.' }))
    expect(stale.code).toBe(1); expect(JSON.parse(stale.stderr).error.code).toBe('TOPIC_CONTENT_CONFLICT')
    const originalFile = JSON.parse(await readFile(join(f.topic.directoryPath, 'knowledge', ENTRY + '.json'), 'utf8'))
    expect(originalFile.content).toBe(edited.content)
    expect((await f.owner.call('topic.knowledge.read', { topicId: f.topic.topicId, entryId: ENTRY })).entry).toEqual(current)
    expect(calls.map(call => call.method)).toEqual(['topic.migrate.preview', 'topic.knowledge.write', 'topic.knowledge.read', 'topic.knowledge.write', 'topic.knowledge.write'])
    expect(calls.map(call => call.caller)).toEqual(calls.map(() => authority.credentials))
    expect(calls[1]?.params).toEqual(f.authored)
    expect(authorize).toHaveBeenCalledTimes(10)
    const denied = await run(['topic', 'migrate', 'preview'], '', { AGENTMUX_AGENT_CAPABILITY: 'invalid-capability' })
    expect(denied.code).toBe(1); expect(JSON.parse(denied.stderr).error.code).toBe('AGENT_CAPABILITY_INVALID')
    expect(calls).toHaveLength(5)
    expect(authority.client.agentSession('topic-original-source')).toEqual(original)
    expect(authority.inner.kernel.stop).not.toHaveBeenCalled()
  } finally { await host?.dispose(); await desktop.stop(); authorize.mockRestore(); await authority.close() }
}, 25_000)

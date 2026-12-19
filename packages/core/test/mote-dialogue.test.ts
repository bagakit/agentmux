import { execFile, spawn } from 'node:child_process'
import { DurableAgentMuxMessageQueue } from '../src/agent-global-message-queue.js'
import { createHash } from 'node:crypto'
import { promisify } from 'node:util'
import { afterEach, expect, it, vi } from 'vitest'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fixtureEpoch } from './helpers/fixture-values.js'
import { AgentMuxControlServer } from '../src/public-rpc-server.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { MoteDialogueStore } from '../src/mote/dialogue-store.js'
import { createHostMoteMainReader, createHostMoteDialogue } from '../../../apps/host/src/mote-dialogue.js'
import { createHostContent } from '../../../apps/host/src/content-owner.js'
import { HostMoteQuickPreferences } from '../../../apps/host/src/mote-quick-preferences.js'
import { spatialCatalog } from '../src/spatial-state.js'
import { MOTE_INPUT_GUIDANCE } from '../src/mote/input-source.js'
import { focusReadCommand, focusTaskHandoffNote } from '../src/focus-task-guidance.js'
import { guideSharedFocusTaskHandoff } from '../src/generated/agentmux-guides.js'
import { guideText } from '../src/guide-text.js'
import { agentPromptSubmissionOutcome, moteThreadLaunchReceipt, parseMoteDialogueResult } from '../src/mote/dialogue.js'
import type { AgentPromptSubmissionRecord } from '../src/types.js'
import { createAgentInputContextCaptureRecord, type AgentInputContextCaptureReader, type AgentInputContextCaptureRecord } from '../src/agent-input-context-capture.js'
import { createMoteInputFixture, moteInputTestSource } from './helpers/mote-input-owner.js'
import { runSourceObjectCli } from './helpers/source-object-cli.js'
import { objectCliEnvironment } from './helpers/object-cli-rpc.js'
import { AgentMuxError } from '../src/errors.js'
import { composeAgentResumePrompt, composeOutboundMessage } from '../src/agent-outbound-message.js'
import { parseAgentMuxMessagePrefix } from '../src/agent-message-render.js'
import { defineRun } from '@ctxmux/sdk'
import { serializeMoteQuickMode } from '../../../apps/host/src/mote-model.js'
import { createMoteWorkThreadFixture, openMoteWorkThread } from './helpers/mote-work-thread.js'
import { agentMuxModuleSkill, agentMuxPlaybook } from '../src/agentmux-cli-module-skills.js'
import { agentMuxCommandHelp } from '../src/agentmux-cli-help.js'
import { MOTE_COORDINATION_ROLE } from '../../../apps/host/src/mote-topic-model.js'
import { createTakeoverOwnerFixture } from './helpers/takeover-owner.js'
import { ScratchTopics } from '../../../apps/host/src/mote-resources.js'
import { topicContentSpaceId } from '../../../apps/host/src/topic-categories.js'
import { homeZoneId } from '../../../apps/host/src/mote-model.js'
import type { MoteHandsonCreate } from '../src/mote/dialogue.js'

const closes: Array<() => Promise<unknown>> = []
afterEach(async () => { for (const close of closes.splice(0).reverse()) await close(); vi.restoreAllMocks(); vi.unstubAllEnvs() })

async function handsonFixture(useDefaultGroup = false) {
  let store!: MoteDialogueStore
  const cleanup: Array<() => unknown | Promise<unknown>> = []
  closes.push(async () => { for (const close of cleanup.reverse()) await close() })
  const f = await createTakeoverOwnerFixture(cleanup, { motePorts({ root, client, spatial, configurationPath }) {
    const files = createHostContent({ configurationPath, spatial }).files!
    const main = createHostMoteMainReader({ configurationPath, spatial, files })
    store = new MoteDialogueStore(join(root, 'handson-dialogue.sqlite'))
    return { moteDialogue: createHostMoteDialogue({ main, spatial, store, clientForHost: () => client }) }
  } })
  const scratch = { id: '__scratch__', hostId: 'local', name: 'Motes', path: join(f.root, 'scratch'), kind: 'folder' as const }
  await mkdir(scratch.path)
  const topic = await new ScratchTopics().ensureMote(scratch, 'launcher:handson-mote')
  const spaceId = topicContentSpaceId(scratch, topic), zoneId = homeZoneId(spaceId)
  const state = (await f.spatial.read())!, graph = state.graph
  graph.spaces.push({ spaceId, kind: 'mote', name: 'Design Mote', topicId: topic.id, directoryPath: topic.physicalDirectoryPath!, projectId: null, hostId: scratch.hostId })
  graph.zones.push({ zoneId, workspaceId: scratch.id, directoryPath: topic.physicalDirectoryPath!, kind: 'home', hostId: scratch.hostId, branch: null })
  graph.bindings.push({ zoneId, spaceId })
  graph.resources['zone:' + zoneId] = { spaceId, workspaceId: scratch.id, topicId: topic.id, contentKind: 'mote' }
  if (!useDefaultGroup) graph.layouts['project-b'] = { root: { type: 'leaf', groupId: 'project-b-group' }, activeGroupId: 'project-b-group',
    groups: [{ id: 'project-b-group', activeTabId: null, tabOrder: [], recentTabIds: [] }] }
  await f.spatial.commit({ expectedRevision: state.revision, graph })
  await writeFile(f.configurationPath, JSON.stringify({ workspaces: [{ id: 'project-a', hostId: 'local', path: f.source.workspacePath },
    { id: 'project-b', hostId: 'local', path: f.directory }, scratch], promotion: { enabled: false } }))
  const input: MoteHandsonCreate = { kind: 'create', target: { spaceId, zoneId,
    expectedResource: { hostId: scratch.hostId, workspaceId: scratch.id, workspacePath: scratch.path } }, operationId: 'original-handson',
  title: 'Verify the project plan', prompt: 'Review the exact project plan and report the findings.', executorId: 'codex',
  project: { spaceId: f.b.spaceId, zoneId: f.b.zoneId, displayWorkspaceId: 'project-b', groupId: useDefaultGroup ? null : 'project-b-group' } }
  return { ...f, store, input }
}

it('Handson opens one original project Session through public Core, lists it from CLI and returns the same Mote backlink', async () => {
  const f = await handsonFixture()
  const declined = await f.rpc.call('space.mote.dialogue.handson.open', { ...f.input, operationId: 'rejected-before-restart',
    project: { ...f.input.project, groupId: 'unavailable-group' } })
  expect(declined.state).toBe('rejected')
  const created = await f.rpc.call('space.mote.dialogue.handson.open', f.input)
  expect(created.state, JSON.stringify(created)).toBe('ready')
  expect(created.agent?.agentSessionId).toBeTruthy()
  expect(await f.client.readAgentSession(created.agent!.agentSessionId)).toMatchObject({ workspacePath: f.directory })
  const graph = (await f.spatial.read())!.graph
  expect(graph.regions.find(region => region.regionId === created.address?.regionId)).toMatchObject({ agentSessionId: created.agent!.agentSessionId,
    execution: { cwd: f.directory } })
  expect(graph.tabs.find(tab => tab.tabId === created.address?.tabId)?.zoneId).toBe(f.b.zoneId)
  expect(await f.rpc.call('space.mote.dialogue.handson.origins', { agent: created.agent! })).toEqual({ threads: [created], next: null })
  expect(await f.rpc.call('space.mote.dialogue.handson.origins', { agent: { ...created.agent!, agentSessionId: 'another-original' } })).toEqual({ threads: [], next: null })
  const cli = await runSourceObjectCli(['--endpoint', 'unix:' + f.endpointPath, 'space', 'mote', 'dialogue', 'handson', 'list', '--input', '-'],
    objectCliEnvironment(f.root), JSON.stringify({ target: f.input.target, operationId: f.input.operationId }))
  expect(cli.code, cli.stdout + cli.stderr).toBe(0)
  expect(JSON.parse(cli.stdout).result).toEqual({ threads: [created], next: null })
  expect(await f.rpc.call('space.mote.dialogue.handson.open', f.input)).toEqual(created)
  expect(f.started).toHaveLength(1)
  expect(await f.client.readAgentSession(f.source.agentSessionId)).toEqual(f.source)
  const loader = new URL('./fixtures/a2a-resumed-inbox/source-loader.mjs', import.meta.url).href
  const registration = `import {register} from 'node:module'; register(${JSON.stringify(loader)});`
  const from = (relative: string) => JSON.stringify(new URL(relative, import.meta.url).href)
  const inspect = `import {AgentMuxControlServer} from ${from('../src/public-rpc-server.ts')};
    import {connectAgentMuxRpc} from ${from('../src/public-rpc-client.ts')};
    import {AgentMuxSpatialStateStore} from ${from('../src/spatial-state.ts')};
    import {MoteDialogueStore} from ${from('../src/mote/dialogue-store.ts')};
    import {createHostMoteMainReader, createHostMoteDialogue} from ${from('../../../apps/host/src/mote-dialogue.ts')};
    import {createHostContent} from ${from('../../../apps/host/src/content-owner.ts')};
    const [socketPath, spatialPath, configurationPath, journal, agent, rejectedRequest] = process.argv.slice(1);
    const spatial = new AgentMuxSpatialStateStore(spatialPath);
    const files = createHostContent({configurationPath, spatial}).files;
    const main = createHostMoteMainReader({configurationPath, spatial, files});
    const moteDialogue = createHostMoteDialogue({main, spatial, store: new MoteDialogueStore(journal),
      clientForHost() { throw new Error('Reading retained references must not start or require a Provider'); }});
    const server = new AgentMuxControlServer({socketPath, spatialState: spatial, coreClients: () => [], moteDialogue});
    await server.start();
    const rpc = await connectAgentMuxRpc({endpoint: {transport: 'unix', path: server.path}});
    try {
      const origin = await rpc.call('space.mote.dialogue.handson.origins', {agent: JSON.parse(agent)});
      const declined = await rpc.call('space.mote.dialogue.handson.open', JSON.parse(rejectedRequest));
      const {catalog} = await rpc.call('space.ls', {target: {}});
      console.log(JSON.stringify({pid: process.pid, origin, declined, regions: catalog.regions}));
    } finally { await rpc.dispose(); await server.stop(); }`
  const read = await promisify(execFile)(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(registration),
    '--input-type=module', '--eval', inspect, join(f.root, 'recovery.sock'), f.spatial.path, f.configurationPath,
    f.store.path, JSON.stringify(created.agent), JSON.stringify({ kind: 'continue', target: f.input.target, operationId: declined.operationId })],
  { env: objectCliEnvironment(f.root), timeout: 20_000 })
  const result = JSON.parse(read.stdout)
  expect(result.pid).not.toBe(process.pid)
  expect(result.origin).toEqual({ threads: [created], next: null })
  expect(result.declined).toEqual(declined)
  expect(result.regions.find((region: { regionId: string }) => region.regionId === created.address?.regionId)).toMatchObject({
    tabId: created.address?.tabId, agentSessionId: created.agent!.agentSessionId,
    runId: graph.regions.find(region => region.regionId === created.address?.regionId)?.runId })
})

it('Handson can start through the actual CLI in an original project without a previously opened Group', async () => {
  const f = await handsonFixture(true)
  const cli = await runSourceObjectCli(['--endpoint', 'unix:' + f.endpointPath, 'space', 'mote', 'dialogue', 'handson', 'open', '--input', '-'],
    objectCliEnvironment(f.root), JSON.stringify(f.input))
  expect(cli.code, cli.stdout + cli.stderr).toBe(0)
  const created = JSON.parse(cli.stdout).result
  expect(created).toMatchObject({ state: 'ready', project: f.input.project,
    address: { displayWorkspaceId: 'project-b', groupId: expect.any(String) } })
  expect((await f.spatial.read())!.graph.layouts['project-b']?.groups[0]?.id).toBe(created.address.groupId)
  expect(await f.rpc.call('space.mote.dialogue.handson.open', f.input)).toEqual(created)
  expect(f.started).toHaveLength(1)
})

it('Handson rejects a rebound Display Group or foreign Host and recovers the same project Agent after a lost Thread receipt', async () => {
  const f = await handsonFixture()
  await expect(f.rpc.call('space.mote.dialogue.handson.open', f.input, { credentials: f.credentials }))
    .rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  const rebound = { ...f.input, operationId: 'rebound-display-group', project: { ...f.input.project, displayWorkspaceId: 'project-a', groupId: 'original-group' } }
  const declined = await f.rpc.call('space.mote.dialogue.handson.open', rebound)
  expect(declined).toMatchObject({ state: 'rejected', agent: null, address: null, operationId: rebound.operationId })
  const cli = await runSourceObjectCli(['--endpoint', 'unix:' + f.endpointPath, 'space', 'mote', 'dialogue', 'handson', 'list', '--input', '-'],
    objectCliEnvironment(f.root), JSON.stringify({ target: f.input.target, operationId: rebound.operationId }))
  expect(cli.code, cli.stdout + cli.stderr).toBe(0)
  expect(JSON.parse(cli.stdout).result).toEqual({ threads: [declined], next: null })
  const spatial = (await f.spatial.read())!
  const foreign = structuredClone(spatial.graph)
  foreign.zones.find(zone => zone.zoneId === f.b.zoneId)!.hostId = 'other-project-host'
  await f.spatial.commit({ expectedRevision: spatial.revision, graph: foreign })
  const foreignInput = { ...f.input, operationId: 'foreign-project' }
  const foreignDeclined = await f.rpc.call('space.mote.dialogue.handson.open', foreignInput)
  expect(foreignDeclined).toMatchObject({ state: 'rejected', agent: null, address: null })
  expect((await f.rpc.call('space.mote.dialogue.handson.list', { target: f.input.target })).threads).toEqual([])
  await f.spatial.commit({ expectedRevision: (await f.spatial.read())!.revision, graph: spatial.graph })
  expect(await f.rpc.call('space.mote.dialogue.handson.open', foreignInput)).toEqual(foreignDeclined)
  expect(await f.rpc.call('space.mote.dialogue.handson.open', { kind: 'continue', target: f.input.target, operationId: foreignInput.operationId })).toEqual(foreignDeclined)
  expect(f.started).toHaveLength(0)
  vi.spyOn(f.store, 'observeHandson').mockRejectedValueOnce(new Error('The Thread owner lost its original write receipt.'))
  await expect(f.rpc.call('space.mote.dialogue.handson.open', f.input)).rejects.toThrow('original write receipt')
  expect(f.started).toHaveLength(1)
  expect((await f.rpc.call('space.mote.dialogue.handson.list', { target: f.input.target })).threads).toMatchObject([{ state: 'pending', agent: null }])
  const bytes = await readFile(f.store.path)
  const observed = await f.rpc.call('space.mote.dialogue.handson.list', { target: f.input.target, operationId: f.input.operationId })
  expect(observed.threads[0]).toMatchObject({ state: 'link-pending', agent: { hostId: 'local', agentSessionId: expect.any(String) } })
  expect(await readFile(f.store.path)).toEqual(bytes)
  await expect(f.rpc.call('space.mote.dialogue.handson.open', { ...f.input, prompt: 'A different task' })).rejects.toMatchObject({ code: 'MOTE_DIALOGUE_OPERATION_CONFLICT' })
  const original = await f.rpc.call('space.mote.dialogue.handson.open', { kind: 'continue', target: f.input.target, operationId: f.input.operationId })
  expect(original.state, JSON.stringify(original)).toBe('ready')
  expect(original.agent).toEqual(observed.threads[0]?.agent)
  await expect(f.rpc.call('space.mote.dialogue.handson.origins', { agent: original.agent! }, { credentials: f.credentials }))
    .rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  expect((await f.rpc.call('space.mote.dialogue.handson.list', { target: f.input.target })).threads).toEqual([original])
  expect(f.started).toHaveLength(1)
  expect((await f.rpc.call('space.mote.dialogue.read', { target: f.input.target })).main.current).toBeNull()
})
async function fixture(captures?: AgentInputContextCaptureReader) {
  const f = await createMoteInputFixture(); closes.push(f.close)
  return await fixtureFrom(f, captures)
}
async function fixtureFrom(f: Awaited<ReturnType<typeof createMoteInputFixture>>, captures?: AgentInputContextCaptureReader) {
  const target = { spaceId: moteInputTestSource.spaceId, zoneId: moteInputTestSource.zoneId,
    expectedResource: { hostId: 'local', workspaceId: '__scratch__', workspacePath: join(f.root, 'scratch') } }
  const content = createHostContent({ configurationPath: join(f.root, 'configuration.json'), spatial: f.spatial })
  const main = createHostMoteMainReader({ configurationPath: join(f.root, 'configuration.json'), spatial: f.spatial, files: content.files! })
  const store = new MoteDialogueStore(join(f.root, 'dialogue.sqlite'))
  const dialogue = createHostMoteDialogue({ main, spatial: f.spatial, store, clientForHost: hostId => {
    if (hostId !== 'local') throw Error('No original remote Host in this fixture'); return f.client
  } })
  const quick = new HostMoteQuickPreferences({ main, files: content.files!, recordMainSource: dialogue.recordMainSource,
    catalog: async () => spatialCatalog((await f.spatial.read())!.graph), executors: async () => [] })
  const server = new AgentMuxControlServer({ socketPath: join(f.root, 'dialogue.sock'), spatialState: f.spatial, coreClients: f.coreClients, moteDialogue: dialogue, moteQuickPreferences: quick,
    ...(captures ? {inputContextCaptures:captures} : {}) })
  await server.start(); closes.push(() => server.stop())
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } }); closes.push(() => rpc.dispose())
  const cli = async (args: string[], input?: unknown, sessionId = 'primary') => {
    const r = await runSourceObjectCli(['--endpoint', 'unix://' + server.path, ...args], objectCliEnvironment(f.root,
      { AGENTMUX_AGENT_SESSION_ID: sessionId, AGENTMUX_AGENT_CAPABILITY: f.capability }), input === undefined ? '' : JSON.stringify(input), 30_000,
      new URL('./fixtures/a2a-resumed-inbox/source-loader.mjs', import.meta.url))
    expect(r.code, r.stdout + r.stderr).toBe(0); return JSON.parse(r.stdout).result
  }
  return { ...f, target, main, store, dialogue, quick, rpc, cli }
}

async function switchMain(f: Awaited<ReturnType<typeof fixture>>, sessionId: string, operationId: string) {
  const saved=await f.rpc.call('space.mote.preferences.read',{kind:'quick',target:f.target})
  if(saved.kind!=='quick'||!saved.defaults||!saved.source?.resource||saved.source.result.status!=='read')throw Error('Nonempty original File baseline')
  const reference=saved.choices.conversations.find(choice=>choice.reference.sessionId===sessionId)!.reference
  const {hostId:_host,sessionId:_id,...location}=reference
  const result=await f.rpc.call('space.mote.preferences.save',{kind:'quick',target:f.target,operationId,
    baseline:{resource:saved.source.resource,document:saved.source.result.document,defaults:saved.defaults},
    values:{...saved.defaults,conversation:reference},destination:{kind:'occurrence',...location}})
  expect(result.status,result.message??'').toBe('saved')
  return result
}

it('public agent.open first task joins its original qualified Dispatch to Mote without rewriting or replaying input', async () => {
  const f = await createMoteWorkThreadFixture(); closes.push(f.close)
  const work = await openMoteWorkThread(f)
  expect(work.source?.envelope.recipientRunId).toBeNull()
  expect(work.source?.promptCondition?.expectedRun).toEqual(work.opened.agent.createdRun)
  expect(work.source?.envelope.body).toBe('Research the original scoped outcome')
  expect(f.launches[0].args.join('\n')).toContain('proactively reuse a suitable member')
  expect(work.linked.links).toHaveLength(1)
  expect(work.page.links).toEqual(work.linked.links)
  expect(work.page.links[0]).toMatchObject({ kind: 'work', main: { hostId: 'local', agentSessionId: 'primary' },
    origin: { messageId: work.messageId, threadId: work.observation.dispatch.threadId, recipientSessionId: work.opened.agent.agentSessionId } })
  expect(work.observation.source.envelope).toEqual(work.source!.envelope)
  expect(work.observation.source.promptCondition).toEqual(work.source!.promptCondition)
  expect(work.observation.dispatch).toMatchObject({ ownerAgentSessionId: 'primary', workerAgentSessionId: work.opened.agent.agentSessionId })
  expect(work.observation.dispatch.events).toMatchObject([{ kind: 'worker_done', replyMessageId: 'first-work-result' }])
  expect(work.observation.replies[0]?.envelope.body).toBe('Original scoped research result')
  const launchCount = f.launches.length, writes = f.writes.length
  expect(await f.rpc.call('space.mote.dialogue.link', work.linkInput)).toEqual(work.linked)
  expect(await f.client.readMessage({ messageId: work.messageId })).toEqual(work.source)
  expect(f.launches).toHaveLength(launchCount); expect(launchCount).toBe(1)
  expect(f.writes).toHaveLength(writes); expect(f.inner.kernel.stop).not.toHaveBeenCalled()
}, 45_000)

it('work links require an open Dispatch owned by this Main; rejected associations preserve existing input', async () => {
  const f = await fixture(), main = await f.main.readCurrentMoteMain(f.target)
  const input = (messageId: string) => ({ target: f.target, operationId: 'link-' + messageId,
    expectedRoleRevision: main.roleRevision!, source: { kind: 'work' as const, messageHostId: 'local', messageId } })
  await f.cli(['agent', 'send', '--to-session', 'member', '--text', 'Original unopened work', '--operation-id', 'unopened-op',
    '--message-id', 'unopened-work', '--thread', 'unopened-thread', '--execution', 'immediate', '--expect-run', 'run-member'])
  await expect(f.rpc.call('space.mote.dialogue.link', input('unopened-work'))).rejects.toMatchObject({ code: 'DISPATCH_NOT_FOUND' })
  await f.cli(['agent', 'send', '--to-session', 'primary', '--text', 'Member-owned work', '--operation-id', 'member-owned-op',
    '--message-id', 'member-owned-work', '--thread', 'member-owned-thread', '--execution', 'immediate', '--expect-run', 'run-primary'], undefined, 'member')
  await f.cli(['message', 'dispatch', 'open', '--source-message', 'member-owned-work'], undefined, 'member')
  await expect(f.rpc.call('space.mote.dialogue.link', input('member-owned-work'))).rejects.toMatchObject({ code: 'MOTE_DIALOGUE_SOURCE_UNCONFIRMED' })
  expect((await f.rpc.call('space.mote.dialogue.read', { target: f.target, kind: 'work' })).links).toEqual([])
  expect(await f.client.readMessage({ messageId: 'unopened-work' })).not.toBeNull()
  expect(f.inner.kernel.stop).not.toHaveBeenCalled()
})

it('actual rendered Mote module and delivered startup/input guidance teach an optional original assignment-to-thread route', () => {
  const guide = agentMuxModuleSkill('mote')!
  expect(guide).toContain('Main stays available for short questions and delegates authorized independent work')
  expect(guide).toContain('amux mote playbook team')
  const team = agentMuxPlaybook('actions/mote-team').document
  expect(team).toContain('message dispatch open --source-message MESSAGE_ID')
  expect(team).toContain('agent.initialMessageId')
  expect(team).toContain('space mote dialogue link --input -')
  expect(guide).toContain('Native subagents stay in the parent Session')
  expect(agentMuxCommandHelp('space.mote.dialogue.link')).toContain('requires its original open Dispatch')
  expect(MOTE_COORDINATION_ROLE).toContain('proactively reuse a suitable member')
  expect(MOTE_INPUT_GUIDANCE).toContain('Answer the original request')
  expect(MOTE_INPUT_GUIDANCE).toContain('When you are the confirmed Main')
})

it('actual CLI main dispatch links the exact original work thread and reads without reexecuting input', async () => {
  const f = await fixture(), read = await f.rpc.call('space.mote.dialogue.read', { target: f.target })
  expect(read.main.identity).toEqual({ hostId: 'local', moteId: 'AbCdEfGh1234' })
  expect(read.main.current?.sessionId).toBe('primary'); expect(read.links).toEqual([])
  expect(read.coverage).toBe('linked-sources-only')
  await expect(stat(f.store.path)).rejects.toMatchObject({ code: 'ENOENT' })
  await f.cli(['agent','send','--to-session','member','--text','Original scoped work','--operation-id','dispatch-op',
    '--message-id','original-work','--thread','original-thread','--execution','immediate','--expect-run','run-member'])
  await f.cli(['message','dispatch','open','--source-message','original-work'])
  const count = f.writes.length
  const linked = await f.cli(['space','mote','dialogue','link','--input','-'], { target: f.target, operationId: 'link-original',
    expectedRoleRevision: read.main.roleRevision, source: { kind: 'work', messageHostId: 'local', messageId: 'original-work' } })
  expect(linked.links).toHaveLength(1)
  expect(linked.links[0]).toMatchObject({ kind: 'work', identity: read.main.identity, main: { hostId: 'local', agentSessionId: 'primary' },
    origin: { hostId: 'local', messageId: 'original-work', threadId: 'original-thread', senderSessionId: 'primary', recipientSessionId: 'member' } })
  const page = await f.cli(['space','mote','dialogue','read','--input','-'], { target: f.target, kind: 'work', eventId: linked.links[0].eventId })
  expect(page.links).toEqual(linked.links)
  const original = await f.client.readMessage({ messageId: page.links[0].origin.messageId })
  expect(original?.envelope.body).toBe('Original scoped work')
  expect((await f.client.readDispatch({ sourceMessageId: 'original-work' }))?.dispatch.threadId).toBe('original-thread')
  expect(f.writes).toHaveLength(count); expect(f.inner.kernel.stop).not.toHaveBeenCalled()
}, 45_000)

it('actual original Files CAS preserves A and B main sources, while interval edits retain the role generation', async () => {
  const f = await fixture(), before = await f.rpc.call('space.mote.dialogue.read', { target: f.target })
  const saved = await f.rpc.call('space.mote.preferences.read', { kind: 'quick', target: f.target })
  expect(saved.kind).toBe('quick')
  if (saved.kind !== 'quick' || !saved.defaults || !saved.source?.resource || saved.source.result.status !== 'read') throw Error('Nonempty original MOTE baseline required')
  const next = { hostId: 'local', sessionId: 'member', displayWorkspaceId: '__scratch__', groupId: 'group', tabId: 'tab-member', regionId: 'region-member' }
  const changed = await f.rpc.call('space.mote.preferences.save', { kind: 'quick', target: f.target, operationId: 'switch-original',
    baseline: { resource: saved.source.resource, document: saved.source.result.document, defaults: saved.defaults },
    values: { ...saved.defaults, conversation: next }, destination: { kind: 'occurrence', displayWorkspaceId: next.displayWorkspaceId, groupId: next.groupId, tabId: next.tabId, regionId: next.regionId } })
  expect(changed.status, changed.message ?? '').toBe('saved')
  const page = await f.rpc.call('space.mote.dialogue.read', { target: f.target, kind: 'main' })
  expect(page.main.current).toEqual(next); expect(page.main.roleRevision).not.toBe(before.main.roleRevision)
  expect(page.links.map(link => link.kind === 'main' ? link.reference.sessionId : '')).toEqual(['member','primary'])
  expect(page.links.every(link => link.kind === 'main' && link.range === 'whole-session')).toBe(true)
  await expect(f.main.assertCurrent(before.main)).rejects.toMatchObject({ code: 'MOTE_MAIN_CHANGED' })
  const baseline = await f.quick.read({ kind:'quick', target: f.target })
  if (!baseline.source?.resource || baseline.source.result.status !== 'read' || !baseline.defaults) throw Error('Original baseline')
  const interval = await f.quick.save({ kind:'quick', target:f.target, operationId:'interval-only', baseline:{resource:baseline.source.resource,document:baseline.source.result.document,defaults:baseline.defaults},
    values:{...baseline.defaults,presence:{enabled:true,intervalMs:3_600_000}}, destination:{kind:'occurrence',displayWorkspaceId:next.displayWorkspaceId,groupId:next.groupId,tabId:next.tabId,regionId:next.regionId} })
  expect(interval.status).toBe('saved'); await expect(f.main.assertCurrent(page.main)).resolves.toBeUndefined()
  expect((await f.rpc.call('space.mote.dialogue.read',{target:f.target,kind:'main'})).links).toEqual(page.links)
  expect(f.writes).toEqual([]); expect(f.inner.kernel.stop).not.toHaveBeenCalled()
})

it('same original association operation remains readable after current role changes and refuses a conflicting source', async () => {
  const f=await fixture(), snapshot=await f.main.readCurrentMoteMain(f.target)
  const input={target:f.target,operationId:'original-link',expectedRoleRevision:snapshot.roleRevision!,source:{kind:'main' as const}}
  const linked=await f.rpc.call('space.mote.dialogue.link',input)
  await switchMain(f,'member','change-after-original-link')
  const bytes=await readFile(f.store.path)
  await expect(f.rpc.call('space.mote.dialogue.link',{...input,expectedRoleRevision:'forged-later'})).rejects.toMatchObject({code:'MOTE_DIALOGUE_OPERATION_CONFLICT'})
  expect(await f.rpc.call('space.mote.dialogue.link',input)).toEqual(linked)
  expect(await readFile(f.store.path)).toEqual(bytes)
  expect((await f.rpc.call('space.mote.dialogue.read',{target:f.target,operationId:'original-link'})).links).toEqual(linked.links)
  expect(f.writes).toEqual([])
})

it('bounded original-source pages freeze their journal boundary and reject another Mote or journal cursor', async () => {
  const f=await fixture(), snapshot=await f.main.readCurrentMoteMain(f.target)
  for(let i=0;i<4;i++)await f.rpc.call('space.mote.dialogue.link',{target:f.target,operationId:'page-'+i,expectedRoleRevision:snapshot.roleRevision!,source:{kind:'main'}})
  const page=await f.rpc.call('space.mote.dialogue.read',{target:f.target,kind:'main',limit:2})
  expect(page.links).toHaveLength(2);expect(page.next).not.toBeNull()
  await f.rpc.call('space.mote.dialogue.link',{target:f.target,operationId:'later-page',expectedRoleRevision:snapshot.roleRevision!,source:{kind:'main'}})
  const older=await f.rpc.call('space.mote.dialogue.read',{target:f.target,kind:'main',limit:2,cursor:page.next!})
  expect(older.links.map(link=>link.sequence)).toEqual([2,1]);expect(older.throughSequence).toBe(page.throughSequence)
  await expect(f.rpc.call('space.mote.dialogue.read',{target:f.target,kind:'main',cursor:{...page.next!,identity:{hostId:'foreign',moteId:snapshot.identity!.moteId}}})).rejects.toMatchObject({code:'MOTE_DIALOGUE_SOURCE_CHANGED'})
  await expect(f.rpc.call('space.mote.dialogue.read',{target:f.target,kind:'main',cursor:{...page.next!,incarnation:'other-journal'}})).rejects.toMatchObject({code:'MOTE_DIALOGUE_SOURCE_CHANGED'})
  await expect(f.rpc.call('space.mote.dialogue.read',{target:f.target,kind:'work',cursor:page.next!})).rejects.toMatchObject({code:'MOTE_DIALOGUE_SOURCE_CHANGED'})
  expect(f.writes).toEqual([])
})

it('wrong role, Host and missing original message refuse only the association and preserve healthy input', async () => {
  const f=await fixture(), snapshot=await f.main.readCurrentMoteMain(f.target)
  await expect(f.rpc.call('space.mote.dialogue.link',{target:f.target,operationId:'wrong-role',expectedRoleRevision:'different-generation',source:{kind:'main'}})).rejects.toMatchObject({code:'MOTE_MAIN_CHANGED'})
  await expect(f.rpc.call('space.mote.dialogue.link',{target:f.target,operationId:'wrong-host',expectedRoleRevision:snapshot.roleRevision!,source:{kind:'work',messageHostId:'foreign-host',messageId:'same-id'}})).rejects.toMatchObject({code:'MOTE_DIALOGUE_SOURCE_UNCONFIRMED'})
  await expect(f.rpc.call('space.mote.dialogue.link',{target:f.target,operationId:'no-message',expectedRoleRevision:snapshot.roleRevision!,source:{kind:'work',messageHostId:'local',messageId:'missing-original'}})).rejects.toMatchObject({code:'DISPATCH_NOT_FOUND'})
  expect((await f.rpc.call('space.mote.dialogue.read',{target:f.target})).links).toEqual([])
  const input=await f.submit('healthy-after-bad-association')
  expect(input.moteObservationId).toBe(f.observation('healthy-after-bad-association'))
  expect(f.inner.kernel.stop).not.toHaveBeenCalled()
})

it('a real main-role CAS preserves an older input and its original confirmed or unavailable observation', async () => {
  const f=await fixture();f.loseNotice()
  await f.submit('unknown-before-switch'); f.idle(); await f.settle()
  await vi.waitFor(async()=>expect((await f.read('unknown-before-switch')).inspection?.observation.sourceStatus).not.toBe('pending'),{timeout:15_000})
  const captured=(await f.read('unknown-before-switch')).inspection!
  if(captured.observation.sourceStatus==='confirmed') {
    await vi.waitFor(async()=>expect((await f.read('unknown-before-switch')).inspection?.notices.input?.state).toBe('unconfirmed'),{timeout:15_000})
    expect(captured.observation.binding?.primary.agentSessionId).toBe('primary')
  } else {
    expect(captured.observation.sourceStatus).toBe('unavailable');expect(captured.observation.binding).toBeNull();expect(captured.observation.issue).toBeTruthy()
  }
  const original=(await f.read('unknown-before-switch')).inspection!,count=f.writes.length
  expect(original.observation.input).toBe('admitted')
  await switchMain(f,'member','switch-with-unknown')
  await f.settle()
  const current=(await f.read('unknown-before-switch')).inspection!
  expect(current.observation.binding).toEqual(original.observation.binding)
  expect(current.notices.input).toEqual(original.notices.input)
  expect(f.writes).toHaveLength(count)
  expect((await f.rpc.call('space.mote.dialogue.read',{target:f.target})).main.current?.sessionId).toBe('member')
  expect(f.inner.kernel.stop).not.toHaveBeenCalled()
})

it('the original indexed source journal survives two different reader processes without copying conversation bodies', async () => {
  const f=await fixture(), snapshot=await f.main.readCurrentMoteMain(f.target)
  const linked=await f.rpc.call('space.mote.dialogue.link',{target:f.target,operationId:'persistent-source',expectedRoleRevision:snapshot.roleRevision!,source:{kind:'main'}})
  expect(linked.links.length).toBeGreaterThan(0)
  const loader=new URL('./fixtures/a2a-resumed-inbox/source-loader.mjs',import.meta.url).href
  const entry=new URL('../src/mote/dialogue-store.ts',import.meta.url).href
  const registration=`import {register} from 'node:module';register(${JSON.stringify(loader)});`
  const script=`import {MoteDialogueStore} from ${JSON.stringify(entry)};const [path,identity,query]=process.argv.slice(1);console.log(JSON.stringify({pid:process.pid,page:await new MoteDialogueStore(path).read(JSON.parse(identity),JSON.parse(query))}));`
  const pids:number[]=[]
  const originalBytes=await readFile(f.store.path)
  for(let i=0;i<2;i++){
    const result=await new Promise<{pid:number;page:{links:unknown[]}}>((resolve,reject)=>{
      const child=spawn(process.execPath,['--import','data:text/javascript,'+encodeURIComponent(registration),'--input-type=module','--eval',script,
        f.store.path,JSON.stringify(snapshot.identity),JSON.stringify({target:f.target})],{env:objectCliEnvironment(f.root),stdio:['ignore','pipe','pipe']})
      let stdout='',stderr='';child.stdout.on('data',value=>stdout+=value);child.stderr.on('data',value=>stderr+=value)
      child.once('error',reject);child.once('close',code=>{if(code!==0)return reject(Error(stderr));try{resolve(JSON.parse(stdout))}catch(error){reject(error)}})
    })
    expect(result.pid).not.toBe(process.pid);pids.push(result.pid);expect(result.page.links).toEqual(linked.links)
  }
  expect(new Set(pids).size).toBe(2);expect(await readFile(f.store.path)).toEqual(originalBytes)
  expect(f.writes).toEqual([]);expect(f.inner.kernel.stop).not.toHaveBeenCalled()
})

it('a source journal observation failure keeps the exact current main and healthy original input available', async () => {
  const f=await fixture(), snapshot=await f.main.readCurrentMoteMain(f.target)
  await f.rpc.call('space.mote.dialogue.link',{target:f.target,operationId:'source-before-fault',expectedRoleRevision:snapshot.roleRevision!,source:{kind:'main'}})
  const {DatabaseSync}=await import('node:sqlite'),db=new DatabaseSync(f.store.path)
  db.prepare('UPDATE links SET json=?').run('{original damaged source bytes');db.close()
  const page=await f.rpc.call('space.mote.dialogue.read',{target:f.target})
  expect(page.sourceStatus).toBe('unconfirmed');expect(page.sourceIssue).toBeTruthy()
  expect(page.main.current).toEqual(snapshot.current);expect(page.main.status).toBe('ready')
  expect((await f.submit('healthy-with-source-gap')).moteObservationId).toBe(f.observation('healthy-with-source-gap'))
  expect(f.inner.kernel.stop).not.toHaveBeenCalled()
})

function mainPrompt(roleRevision: string, target: Awaited<ReturnType<typeof fixture>>['target'], operationId: string) {
  return {target,expectedRoleRevision:roleRevision,input:{agentSessionId:'primary',operationId,prompt:'Original main input '+operationId,
    expectedRun:{runId:'run-primary'},admissionIntent:{kind:'native-conversation' as const,source:{providerId:'codex',nativeSessionId:'primary-native'}},execution:'immediate' as const}}
}

const focusTask = {
  scope: { kind: 'project' as const, projectSpaceId: 'original-focus-project', hostId: 'local' },
  selection: { kind: 'members' as const, references: [{ hostId: 'local', contextId: 'original-focus-member' }] }
}
const legacyFocusNote = 'Archived Mote collaboration guidance from the original input.' + '\n\n' + guideText(guideSharedFocusTaskHandoff) +
  '\n\nExact Focus reads (1 batch; read every batch and its remaining pages):\n' + focusReadCommand(focusTask)

it('keeps combined Focus and Browser declarations apart from a protocol example in the user body', async () => {
  const f = await fixture()
  f.idle()
  const provider = f.client.providers.get('codex')
  f.client.providers.replace({ ...provider, catalog: { ...provider.catalog, capabilities: {
    ...provider.catalog.capabilities, promptExecution: { immediate: 'terminal-submit' }
  } }, planPromptInput: prompt => ({ kind: 'single-phase', data: prompt + '\r' }) })
  const actual = browserContext()
  const example = composeOutboundMessage({ inputContext: { ...actual, page: { url: 'https://example.org/' } } })
  const prompt = example + '\n\n  Keep this original example.\r\n'
  const target = { agentSessionId: 'primary', expectedRun: { runId: 'run-primary' }, afterSubmissionId: null,
    operationId: 'combined-focus-browser', execution: 'immediate' as const, sourceChannel: 'cli' as const }
  const input = { ...target, focusTask, inputContext: actual, prompt }
  const first = await f.rpc.call('agent.input.submit', input)
  const delivered = first.record?.admission?.intent
  expect(delivered?.message).toMatchObject({ userContent: prompt, focusTask, inputContext: actual, inputContextSource: 'caller-declared' })
  const parsed = parseAgentMuxMessagePrefix(delivered!.prompt)
  expect(parsed?.body).toBe('\n\n' + prompt)
  expect(parsed?.declaredContexts?.at(-1)).toMatchObject({ inputContext: actual })
  expect(parsed?.declaredContexts?.at(-1)?.raw).toContain(focusTaskHandoffNote(focusTask))
  expect(f.run(target.expectedRun.runId).acceptedInputBytes).toBeGreaterThan(0)
  const originalInputBytes = f.run(target.expectedRun.runId).acceptedInputBytes
  const retry = await f.rpc.call('agent.input.submit', {
    ...input, preparationRetry: { inputByte: 0, nativeSourceId: 'native-primary-native' }
  })
  expect(retry.record).toEqual(first.record)
  expect(f.run(target.expectedRun.runId).acceptedInputBytes).toBe(originalInputBytes)
})

it.each([
  { outcome: 'terminal-confirmed', source: 'historical' },
  { outcome: 'not-applied', source: 'historical' },
  { outcome: 'terminal-confirmed', source: 'typed' },
  { outcome: 'not-applied', source: 'typed' }
] as const)('explicit Focus preparation retry preserves the original $outcome receipt with $source source', async ({ outcome, source }) => {
  const f = await fixture()
  f.idle()
  const provider = f.client.providers.get('codex')
  f.client.providers.replace({ ...provider, catalog: { ...provider.catalog, capabilities: {
    ...provider.catalog.capabilities, promptExecution: { immediate: 'terminal-submit' }
  } }, planPromptInput: prompt => ({ kind: 'single-phase', data: prompt + '\r' }) })
  const target = { agentSessionId: 'primary', expectedRun: { runId: 'run-primary' }, afterSubmissionId: null,
    operationId: 'original-focus-preparation', prompt: 'Original Focus question', execution: 'immediate' as const, sourceChannel: 'cli' as const }
  const key = { kind: 'prompt' as const, agentSessionId: target.agentSessionId, expectedRun: target.expectedRun, submissionId: target.operationId }
  if (outcome === 'not-applied') {
    const write = vi.mocked(f.inner.kernel.input as () => Promise<unknown>)
    write.mockRejectedValueOnce(new AgentMuxError('Original bytes were refused.', 'CTXMUX_input_cursor_mismatch',
      'not_applied', { disposition: 'not_applied', confirmedInputBytes: 0 }))
  }
  const priorNote = source === 'typed' ? focusTaskHandoffNote(focusTask).replace('所选 Focus 成员', '原 Focus 成员') : legacyFocusNote
  const sending = f.client.submitAgentPrompt({ ...target, authorHuman: true, agentMuxNote: priorNote },
    source === 'typed' ? { focusTask } : undefined)
  if (outcome === 'not-applied') await expect(sending).rejects.toBeTruthy()
  else await sending
  const original = await f.client.inspectAgentPromptSubmission(key)
  expect(agentPromptSubmissionOutcome(original)).toBe(outcome)
  expect(original?.admission?.intent?.message).toMatchObject({
    userContent: target.prompt, systemContext: priorNote, authorHuman: true,
    ...(source === 'typed' ? { focusTask } : {})
  })
  const request = { ...target, moteGuidance: true as const, focusTask,
    preparationRetry: { inputByte: 0, nativeSourceId: 'native-primary-native' } }
  const acceptedBytes = f.run(target.expectedRun.runId).acceptedInputBytes
  if (outcome === 'not-applied') {
    await expect(f.rpc.call('agent.input.submit', request)).rejects.toMatchObject({ code: 'AGENT_PROMPT_INPUT_NOT_APPLIED' })
  } else {
    expect((await f.rpc.call('agent.input.submit', request)).record).toEqual(original)
  }
  await expect(f.rpc.call('agent.input.submit', { ...request,
    focusTask: { ...focusTask, selection: { kind: 'all' } }
  })).rejects.toMatchObject({ code: 'AGENT_PROMPT_OPERATION_CONFLICT' })
  expect(f.run(target.expectedRun.runId).acceptedInputBytes).toBe(acceptedBytes)
  expect(await f.client.inspectAgentPromptSubmission(key)).toEqual(original)
})

it('logical main input rejects a stale first send after a completed role switch and retains ordinary member input', async()=>{
  const f=await fixture(),main=await f.main.readCurrentMoteMain(f.target),request=mainPrompt(main.roleRevision!,f.target,'stale-main-draft')
  await switchMain(f,'member','switch-before-first-main-input')
  await expect(f.rpc.call('space.mote.dialogue.input.submit',request)).rejects.toMatchObject({code:'MOTE_MAIN_CHANGED'})
  expect(await f.rpc.call('space.mote.dialogue.input.inspect',{target:f.target,operationId:request.input.operationId})).toEqual({route:null,record:null,input:null})
  await switchMain(f,'primary','return-to-primary-with-new-role-generation')
  await expect(f.rpc.call('space.mote.dialogue.input.submit',request)).rejects.toMatchObject({code:'MOTE_MAIN_CHANGED'})
  expect(f.writes).toEqual([])
  expect((await f.submit('ordinary-member-after-main-switch')).moteObservationId).toBe(f.observation('ordinary-member-after-main-switch'))
  await vi.waitFor(() => expect(f.writes.some(row=>row.key?.agentSessionId==='member')).toBe(true))
  expect(f.inner.kernel.stop).not.toHaveBeenCalled()
})

it('logical main input freezes an unknown original through actual CLI intake, role switch and another journal reader process',async()=>{
  const f=await fixture(),main=await f.main.readCurrentMoteMain(f.target),request=mainPrompt(main.roleRevision!,f.target,'unknown-main-original')
  f.loseNotice()
  const originalSubmit=vi.spyOn(f.client,'submitAgentPrompt')
  const cli=await runSourceObjectCli(['--endpoint','unix://'+join(f.root,'dialogue.sock'),'space','mote','dialogue','input','submit','--input','-'],objectCliEnvironment(f.root),JSON.stringify(request),30_000,new URL('./fixtures/a2a-resumed-inbox/source-loader.mjs',import.meta.url))
  expect(cli.code,cli.stdout+cli.stderr).toBe(0)
  const accepted=JSON.parse(cli.stdout).result as import('../src/mote/dialogue.js').MoteDialogueInputInspection
  expect(accepted.route?.key.submissionId).toBe(request.input.operationId)
  // The CLI can return the queued receipt before the original native attempt loses its acknowledgement.
  expect(['waiting', 'unknown']).toContain(accepted.input?.status)
  await vi.waitFor(async()=>{const claim=(await f.rpc.call('space.mote.dialogue.input.inspect',{target:f.target,operationId:request.input.operationId})).record?.admission;expect(claim?.transport==='native'?claim.native.outcome:null).toBe('unknown')},{timeout:15_000})
  const original=await f.rpc.call('space.mote.dialogue.input.inspect',{target:f.target,operationId:request.input.operationId})
  expect(original.route).toMatchObject({identity:main.identity,roleRevision:main.roleRevision,reference:main.current,key:{kind:'prompt',agentSessionId:'primary',expectedRun:{runId:'run-primary'},submissionId:request.input.operationId}})
  expect(original.input?.status).toBe('unknown');expect(original.record?.admission).toBeTruthy()
  const producer=original.record?.admission?.intent?.message
  expect(producer?.userContent).toBe(request.input.prompt)
  expect(producer?.systemContext).toBe(MOTE_INPUT_GUIDANCE)
  expect(producer?.systemContext).toContain('For prior decisions or corrections, check the current original in scope.')
  expect(producer?.authorHuman).toBe(true)
  expect(producer?.inputContext).toBeUndefined()
  expect(f.writes).toHaveLength(1)
  const count=f.writes.length
  await switchMain(f,'member','switch-after-unknown-main-intake')
  expect(await f.rpc.call('space.mote.dialogue.input.inspect',{target:f.target,operationId:request.input.operationId})).toEqual(original)
  expect(await f.rpc.call('space.mote.dialogue.input.submit',request)).toEqual(original)
  await expect(f.rpc.call('space.mote.dialogue.input.submit',{...request,input:{...request.input,prompt:'Retargeted body'}})).rejects.toMatchObject({code:'AGENT_PROMPT_OPERATION_CONFLICT'})
  const loader=new URL('./fixtures/a2a-resumed-inbox/source-loader.mjs',import.meta.url).href,entry=new URL('../src/agent-global-message-queue.ts',import.meta.url).href
  const registration=`import {register} from 'node:module';register(${JSON.stringify(loader)});`
  const script=`import {DurableAgentMuxMessageQueue} from ${JSON.stringify(entry)};const [path,identity,operationId]=process.argv.slice(1);console.log(JSON.stringify({pid:process.pid,route:await new DurableAgentMuxMessageQueue(path).readMoteMainInputRoute(JSON.parse(identity),operationId)}));`
  const read=await new Promise<{pid:number;route:unknown}>((resolve,reject)=>{const child=spawn(process.execPath,['--import','data:text/javascript,'+encodeURIComponent(registration),'--input-type=module','--eval',script,f.client.agentMessageQueuePath(),JSON.stringify(main.identity),request.input.operationId],{env:objectCliEnvironment(f.root),stdio:['ignore','pipe','pipe']});let stdout='',stderr='';child.stdout.on('data',v=>stdout+=v);child.stderr.on('data',v=>stderr+=v);child.once('error',reject);child.once('close',code=>{if(code!==0)return reject(Error(stderr));try{resolve(JSON.parse(stdout))}catch(error){reject(error)}})})
  expect(read.pid).not.toBe(process.pid);expect(read.route).toEqual(original.route)
  expect(originalSubmit).toHaveBeenCalledTimes(1)
  expect(f.writes).toHaveLength(count);expect(f.inner.kernel.stop).not.toHaveBeenCalled()
})

it('logical main input rejects wire authorship and managed prompt impersonation while original agent.send stays available',async()=>{
  const f=await fixture(),main=await f.main.readCurrentMoteMain(f.target),request=mainPrompt(main.roleRevision!,f.target,'actor-conflict')
  await expect(f.rpc.call('space.mote.dialogue.input.submit',{...request,input:{...request.input,authorHuman:true}} as never)).rejects.toBeTruthy()
  const managed=await connectAgentMuxRpc({endpoint:{transport:'unix',path:join(f.root,'dialogue.sock')},credentials:{agentSessionId:'primary',capability:f.capability}})
  closes.push(()=>managed.dispose())
  await expect(managed.call('space.mote.dialogue.input.submit',request)).rejects.toMatchObject({code:'MANAGED_AGENT_PROMPT_FORBIDDEN'})
  await expect(managed.call('agent.input.submit',{...request.input,moteGuidance:true})).rejects.toMatchObject({code:'MANAGED_AGENT_PROMPT_FORBIDDEN'})
  expect(f.writes).toEqual([])
  await f.cli(['agent','send','--to-session','member','--text','Still authorized original Agent message','--operation-id','allowed-agent-message','--message-id','allowed-original-message','--execution','immediate','--expect-run','run-member'])
  const allowed=await f.client.readMessage({messageId:'allowed-original-message'})
  expect(allowed?.envelope).toMatchObject({senderSessionId:'primary',recipientSessionId:'member',operationId:'allowed-agent-message'})
  expect(f.inner.kernel.stop).not.toHaveBeenCalled()
})


it('logical main input preserves a legacy unknown producer without adding guidance or another native submission',async()=>{
  const f=await fixture(),main=await f.main.readCurrentMoteMain(f.target),request=mainPrompt(main.roleRevision!,f.target,'legacy-unknown-main')
  f.loseNotice()
  await f.rpc.call('agent.input.submit',request.input)
  await vi.waitFor(async()=>{const original=await f.client.inspectAgentPromptSubmission({kind:'prompt',agentSessionId:'primary',expectedRun:{runId:'run-primary'},submissionId:request.input.operationId});expect(original?.admission?.transport==='native'?original.admission.native.outcome:null).toBe('unknown')},{timeout:15_000})
  const previous=await f.client.inspectAgentInput({key:{kind:'prompt',agentSessionId:'primary',expectedRun:{runId:'run-primary'},submissionId:request.input.operationId}}),count=f.writes.length
  expect(previous?.status).toBe('unknown');expect(previous?.admission?.admission?.intent?.message.systemContext).toBeUndefined()
  await expect(f.rpc.call('space.mote.dialogue.input.submit',request)).rejects.toMatchObject({code:'MOTE_MAIN_INPUT_PREEXISTING'})
  expect(await f.rpc.call('space.mote.dialogue.input.inspect',{target:f.target,operationId:request.input.operationId})).toEqual({route:null,record:null,input:null})
  expect(await f.client.inspectAgentInput({key:previous!.key})).toEqual(previous)
  expect(f.writes).toHaveLength(count);expect(f.inner.kernel.stop).not.toHaveBeenCalled()
})

it('a frozen main route with no original receipt remains unconfirmed and never resubmits through another request',async()=>{
  const f=await fixture(),main=await f.main.readCurrentMoteMain(f.target),request=mainPrompt(main.roleRevision!,f.target,'route-without-input-receipt')
  const original=vi.spyOn(f.client,'submitAgentPrompt').mockRejectedValueOnce(new Error('Original input owner reply unavailable'))
  await expect(f.rpc.call('space.mote.dialogue.input.submit',request)).rejects.toBeTruthy()
  const inspection=await f.rpc.call('space.mote.dialogue.input.inspect',{target:f.target,operationId:request.input.operationId})
  expect(inspection.route?.key.submissionId).toBe(request.input.operationId);expect(inspection.record).toBeNull();expect(inspection.input).toBeNull()
  await switchMain(f,'member','switch-with-frozen-empty-route')
  expect(await f.rpc.call('space.mote.dialogue.input.submit',request)).toEqual(inspection)
  expect(original).toHaveBeenCalledTimes(1);expect(f.writes).toEqual([]);expect(f.inner.kernel.stop).not.toHaveBeenCalled()
})

const browserContext = () => ({kind:'browser' as const,version:1 as const,capturedAt:fixtureEpoch(2),
  browser:{hostId:'local',browserId:'original-browser',navigationId:'original-navigation'},page:{url:'https://original.invalid/page',title:'Original captured page'},
  activity:{operationId:'original-browser-operation',stepSequence:2,phase:'running' as const,observedAt:fixtureEpoch(2) - 1_000}})

it('logical main input preserves the original proof-bound Browser packet through the actual execution owner and a role change',async()=>{
  const captures=new Map<string,AgentInputContextCaptureRecord>(),read=vi.fn(async(reference:{hostId:string;operationId:string})=>({reference,record:captures.get(reference.operationId)??null,diskDurability:'confirmed' as const}))
  const f=await fixture({read}),main=await f.main.readCurrentMoteMain(f.target),base=mainPrompt(main.roleRevision!,f.target,'original-captured-main')
  const capturedContext={reference:{hostId:'local',operationId:base.input.operationId},agentMuxNote:'Original frozen platform note'}
  captures.set(base.input.operationId,createAgentInputContextCaptureRecord({reference:capturedContext.reference,
    binding:{executionHostId:'local',agentSessionId:base.input.agentSessionId,originRun:base.input.expectedRun},prompt:base.input.prompt,
    agentMuxNote:capturedContext.agentMuxNote,inputContext:browserContext()}))
  const request={...base,input:{...base.input,capturedContext}}
  const accepted=await f.rpc.call('space.mote.dialogue.input.submit',request)
  expect(accepted.input).not.toBeNull()
  await vi.waitFor(async()=>expect((await f.rpc.call('space.mote.dialogue.input.inspect',{target:f.target,operationId:base.input.operationId})).record?.admission?.intent?.message.inputContext).toEqual(browserContext()),{timeout:15_000})
  const captured=await f.rpc.call('space.mote.dialogue.input.inspect',{target:f.target,operationId:base.input.operationId})
  expect(captured.record?.admission?.intent?.message.systemContext).toBe(capturedContext.agentMuxNote)
  expect(captured.record?.admission?.intent?.message.userContent).toBe(base.input.prompt)
  const transport=mainPrompt(main.roleRevision!,f.target,'original-generic-captured-input')
  const packet={reference:{hostId:'local',operationId:transport.input.operationId},agentMuxNote:'Original transport capture note'}
  captures.set(transport.input.operationId,createAgentInputContextCaptureRecord({reference:packet.reference,
    binding:{executionHostId:'local',agentSessionId:transport.input.agentSessionId,originRun:transport.input.expectedRun},prompt:transport.input.prompt,
    agentMuxNote:packet.agentMuxNote,inputContext:browserContext()}))
  const forwardedInput={...transport.input,capturedContext:packet,sourceChannel:'message-tool' as const}
  const forwarded=await f.rpc.call('agent.input.submit',forwardedInput)
  expect(forwarded.input).not.toBeNull()
  await vi.waitFor(async()=>expect((await f.client.inspectAgentPromptSubmission(forwarded.key))?.admission?.intent?.message).toMatchObject({
    userContent:transport.input.prompt,systemContext:packet.agentMuxNote,inputContext:browserContext(),inputContextSource:'host-capture',sourceChannel:'message-tool'}),{timeout:15_000})
  const nativeOperations = () => f.writes.map(write => write.key?.submissionId)
  const originalOperations = [base.input.operationId, forwarded.key.submissionId]
  await vi.waitFor(() => expect(nativeOperations()).toEqual(originalOperations))
  const repeated=await f.rpc.call('agent.input.submit',forwardedInput)
  expect(repeated.record?.admission?.intent?.message).toMatchObject({userContent:transport.input.prompt,systemContext:packet.agentMuxNote,inputContext:browserContext(),inputContextSource:'host-capture'})
  expect(nativeOperations()).toEqual(originalOperations)
  const original=await f.rpc.call('space.mote.dialogue.input.inspect',{target:f.target,operationId:base.input.operationId})
  const submit = vi.spyOn(f.client, 'submitAgentPrompt')
  const reads=read.mock.calls.length
  await switchMain(f,'member','switch-after-captured-main')
  expect(await f.rpc.call('space.mote.dialogue.input.submit',request)).toEqual(original)
  expect(read).toHaveBeenCalledTimes(reads)
  expect(submit).not.toHaveBeenCalled()
  expect(nativeOperations()).toEqual(originalOperations)
  expect(f.inner.kernel.stop).not.toHaveBeenCalled()
})

it('a replaced Browser note or unavailable capture rejects only that exact packet before any main route or native submission',async()=>{
  const captures=new Map<string,AgentInputContextCaptureRecord>(),read=vi.fn(async(reference:{hostId:string;operationId:string})=>({reference,record:captures.get(reference.operationId)??null,diskDurability:'confirmed' as const}))
  const f=await fixture({read}),main=await f.main.readCurrentMoteMain(f.target),base=mainPrompt(main.roleRevision!,f.target,'conflicting-captured-main')
  const reference={hostId:'local',operationId:base.input.operationId}
  captures.set(base.input.operationId,createAgentInputContextCaptureRecord({reference,binding:{executionHostId:'local',agentSessionId:base.input.agentSessionId,originRun:base.input.expectedRun},
    prompt:base.input.prompt,agentMuxNote:'Original note',inputContext:browserContext()}))
  await expect(f.rpc.call('space.mote.dialogue.input.submit',{...base,input:{...base.input,capturedContext:{reference,agentMuxNote:'Replaced note'}}})).rejects.toMatchObject({code:'AGENT_INPUT_CONTEXT_CAPTURE_CONFLICT'})
  await expect(f.rpc.call('space.mote.dialogue.input.submit',{...base,input:{...base.input,capturedContext:{agentMuxNote:'No original reference'}}} as never)).rejects.toBeTruthy()
  await expect(f.rpc.call('space.mote.dialogue.input.submit',{...base,input:{...base.input,agentMuxNote:'Standalone note'}} as never)).rejects.toBeTruthy()
  captures.clear()
  await expect(f.rpc.call('space.mote.dialogue.input.submit',{...base,input:{...base.input,capturedContext:{reference,agentMuxNote:'Original note'}}})).rejects.toMatchObject({code:'AGENT_INPUT_CONTEXT_CAPTURE_UNCONFIRMED'})
  expect(await f.rpc.call('space.mote.dialogue.input.inspect',{target:f.target,operationId:base.input.operationId})).toEqual({route:null,record:null,input:null})
  expect(f.writes).toEqual([])
  expect((await f.submit('healthy-after-capture-fault')).moteObservationId).toBe(f.observation('healthy-after-capture-fault'))
  expect(f.inner.kernel.stop).not.toHaveBeenCalled()
})

function endedMainRuntime(f: Awaited<ReturnType<typeof fixture>>, options: {prepare?: () => Promise<void>;lostStart?:boolean;state?:'interrupted'|'exited'} = {}) {
  const core=f.client as any,provider=f.client.providers.get('codex'),started:Array<{program:string;args:string[];operationKey:string}>=[]
  const recovered={runId:'recovered-original-main'},current=()=>({...f.run(recovered.runId),program:started[0]?.program??provider.executable,
    args:started[0]?.args??[],lifecycleOperationId:started[0]?.operationKey??null})
  const initialStatus=core.kernel.status
  core.kernel.launchIdentity=({program,args}:{program:string;args:readonly string[]})=>({program,argsDigest:createHash('sha256').update(JSON.stringify(args)).digest('base64url')})
  core.kernel.prepareStart=({program,args,cwd,env}:any)=>defineRun(program,{args,cwd,env,initialSize:{cols:80,rows:24}})
  core.kernel.creationRuntimeIdentity=()=>({runtimeId:'original-main-fixture-runtime',instanceId:'original-main-fixture',protocolVersion:18,buildIdentity:'fixture'})
  core.kernel.status=vi.fn(async(id:string)=>id==='run-primary'?{...f.run(id),state:{type:options.state??'exited',code:0,signal:null}}:id===recovered.runId?current():await initialStatus(id))
  core.kernel.list=vi.fn(async()=>started.length?[current()]:[])
  core.kernel.inspectCreation=vi.fn(async(operationKey:string)=>started[0]?.operationKey===operationKey?current():null)
  core.kernel.start=vi.fn(async(spec:any)=>{started.push(spec);if(options.lostStart)throw new AgentMuxError('Original Start ACK unavailable','CTXMUX_START_UNKNOWN',undefined,{disposition:'unknown',confirmedInputBytes:null});return current()})
  core.kernel.startPrepared=vi.fn(async(request:any,operationKey:string)=>await core.kernel.start({...request,operationKey}))
  core.kernel.inspectPreparedStart=vi.fn(async(request:any,operationKey:string,_run:unknown,expected:any)=>{
    const spec=started.find(row=>row.operationKey===operationKey)
    if(!spec)return null
    const{operationKey:_operationKey,...original}=spec
    expect(expected.runtimeId).toBe(core.kernel.creationRuntimeIdentity().runtimeId);expect(request).toEqual(original)
    return current()
  })
  f.client.providers.replace({...provider,prepareManagedLaunch:async(plan:any)=>{await options.prepare?.();return{plan}}})
  core.ensureTerminalHandshakeOrDegrade=async(session:any)=>session
  core.hookServer.isRunning=()=>true
  core.hookServer.createBinding=(_agent:string,_provider:string,bindingId:string)=>({bindingId,endpoint:{url:'http://127.0.0.1:0',token:'token'.padEnd(43,'T')},bindRun:async()=>{},close:async()=>{}})
  vi.spyOn(core.screenEvidence,'wait').mockResolvedValue(1)
  return{core,started,recovered,provider}
}

const recoveryThread = { operationId: 'main-question-recovery', prompt: 'Continue exactly once' }

async function confirmResumedMain(sample: Pick<Awaited<ReturnType<typeof createMoteInputFixture>>, 'store'>, runtime: ReturnType<typeof endedMainRuntime>) {
  const kernel = runtime.core.kernel
  const status = kernel.status.bind(kernel)
  kernel.status = vi.fn(async (id: string) => {
    const run = await status(id)
    return id === runtime.recovered.runId ? { ...run, pid: 1234 } : run
  })
  const session = (await sample.store.readMetadata('primary'))!
  expect(session.run).toEqual(runtime.recovered)
  await sample.store.compareAndSwapMetadata(session, { ...session,
    nativeBinding: { source: 'native-hook', run: session.run, observedAt: session.updatedAt } })
}

it('binds the first Thread to a coherent live status when manual resume wins before route claim', async () => {
  const sample = await fixture(), runtime = endedMainRuntime(sample)
  const originalStatus = sample.client.statusAgent.bind(sample.client)
  const manual = { agentSessionId: 'primary', expectedRun: { runId: 'run-primary' }, trigger: 'manual' as const, operationId: 'manual-early' }
  vi.spyOn(sample.client, 'statusAgent').mockImplementationOnce(async sessionId => {
    expect((await sample.client.ensureAgentContinuity(manual)).kind).toBe('resumed')
    await confirmResumedMain({ store: runtime.core.store }, runtime)
    return originalStatus(sessionId)
  })
  const result = await sample.rpc.call('space.mote.dialogue.input.submit', { target: sample.target, thread: recoveryThread })
  expect(result.route?.key.expectedRun).toEqual(runtime.recovered)
  expect(result.route?.recoveryOperationId).toBeUndefined()
  expect(result.input?.key).toEqual(result.route!.key)
  await vi.waitFor(() => expect(sample.writes.map(write => write.key)).toEqual([result.route!.key]), { timeout: 5000 })
  expect(runtime.started).toHaveLength(1)
})

it.each(['current', 'stale-read', 'before-admission', 'before-reservation', 'after-observation'] as const)('first delivers the original Thread question when manual resume wins at %s', async scenario => {
  const sample = await fixture()
  const runtime = endedMainRuntime(sample)
  const { core, started, recovered } = runtime
  const original = await core.store.readMetadata('primary')
  const ensure = sample.client.ensureAgentContinuity.bind(sample.client)
  const manual = { agentSessionId: 'primary', expectedRun: original.run, trigger: 'manual' as const, operationId: 'manual-main-recovery' }
  const request = { target: sample.target, thread: recoveryThread }
  const inspect = { target: sample.target, operationId: recoveryThread.operationId, thread: true as const }
  vi.spyOn(sample.client, 'ensureAgentContinuity').mockImplementationOnce(async (input, context) => {
    if (scenario === 'before-reservation') {
      const { AgentSessionRecoveryService } = await import('../src/agent-session-recovery/service.js')
      const independent = new AgentSessionRecoveryService(core.recovery.ports)
      closes.push(() => independent.dispose())
      const reserve = core.registry.reserveExisting.bind(core.registry)
      vi.spyOn(core.registry, 'reserveExisting').mockImplementationOnce(async (...args) => {
        expect((await core.store.readMetadata('primary')).continuity).toMatchObject({
          operationId: input.operationId, kind: 'pending', reason: 'input-before-start' })
        expect((await independent.ensureAgentContinuity(manual)).kind).toBe('resumed')
        return reserve(...args)
      })
      return ensure(input, context)
    }
    if (scenario === 'after-observation') {
      core.kernel.status.mockRejectedValueOnce(new AgentMuxError('Original status unavailable', 'CONTROL_UNAVAILABLE'))
      const pending = await ensure({ ...input, policy: { recheckMaxAttempts: 0 } }, context)
      expect(pending).toMatchObject({ kind: 'pending', reason: 'runtime-unverified' })
      expect((await ensure(manual)).kind).toBe('resumed')
      return ensure(input, context)
    }
    const prior = await core.store.readMetadataForContinuity('primary', input.operationId)
    expect((await ensure(manual)).kind).toBe('resumed')
    if (scenario !== 'current') vi.spyOn(core.store, 'readMetadataForContinuity').mockResolvedValueOnce(prior)
    if (scenario === 'before-admission') vi.spyOn(core.registry, 'refresh').mockResolvedValueOnce(original)
    return ensure(input, context)
  })
  const result = await sample.rpc.call('space.mote.dialogue.input.submit', request)
  expect(result.recovery).toMatchObject({ kind: 'conflict', reason: 'session-run-changed', launchInput: { state: 'not-applied' } })
  expect(result.route?.key).toEqual({ kind: 'prompt', agentSessionId: 'primary', expectedRun: original.run, submissionId: recoveryThread.operationId })
  expect(result.input?.key).toEqual(result.route!.key)
  expect(result.input?.persistence).toBe('confirmed')
  const current = await sample.client.readAgentSession('primary')
  expect(current?.run).toEqual(recovered)
  expect(current?.continuity?.operationId).toBe(manual.operationId)
  expect(sample.writes).toHaveLength(0)
  await confirmResumedMain({ store: core.store }, runtime)
  await sample.rpc.call('agent.input.rejoin', { ref: result.input!.ref, scope: 'wake-only' })
  await Promise.all([sample.rpc.call('space.mote.dialogue.input.submit', request), sample.rpc.call('space.mote.dialogue.input.inspect', inspect)])
  await vi.waitFor(async () => {
    const final = await sample.rpc.call('space.mote.dialogue.input.inspect', inspect)
    expect(final.input?.status).toBe('admitted')
    expect(final.record?.run).toEqual(recovered)
    expect(final.record?.admission?.intent?.message?.userContent).toBe(recoveryThread.prompt)
  }, { timeout: 5000 })
  expect(started).toHaveLength(1)
  expect(sample.writes.map(write => write.key)).toEqual([{ ...result.route!.key, expectedRun: recovered }])
  expect(core.kernel.stop).not.toHaveBeenCalled()
})
async function legacyThread(f: Awaited<ReturnType<typeof fixture>>, foreign = false) {
  const main = await f.main.readCurrentMoteMain(f.target)
  const { operationId, prompt } = recoveryThread
  const digest = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex')
  const identity = main.identity!
  const current = main.current!
  const route = { identity, operationId, roleRevision: main.roleRevision!, reference: current, runtimeId: null,
    key: { kind: 'prompt' as const, agentSessionId: current.sessionId, expectedRun: { runId: 'run-primary' }, submissionId: operationId },
    recoveryOperationId: 'mote-thread-resume:' + digest([identity.hostId, identity.moteId, foreign ? 'other' : operationId]),
    intentDigest: digest(['main-thread-query', operationId, prompt, null, null]), admittedAt: Date.now() }
  await new DurableAgentMuxMessageQueue(f.client.agentMessageQueuePath()).claimMoteMainInputRoute(route)
  return route
}

it.each(['interrupted', 'exited'] as const)('Thread recovery carries a new prompt through the original %s Run once', async state => {
  const f = await fixture(), runtime = endedMainRuntime(f, { state })
  const request = { target: f.target, thread: recoveryThread }
  const accepted = await f.rpc.call('space.mote.dialogue.input.submit', request)
  expect(accepted.recovery).toMatchObject({ kind: 'resumed', agentSessionId: 'primary', newRun: runtime.recovered })
  expect(accepted.input).toBeNull()
  expect(accepted.record?.launch?.input.prompt).toBe(recoveryThread.prompt)
  expect(moteThreadLaunchReceipt(accepted, recoveryThread.operationId, recoveryThread.prompt)?.state).toBe('launch-carried')
  expect(moteThreadLaunchReceipt(accepted, recoveryThread.operationId, 'different')).toBeUndefined()
  expect(moteThreadLaunchReceipt({ ...accepted, record: null }, recoveryThread.operationId, recoveryThread.prompt)).toBeUndefined()
  expect(agentPromptSubmissionOutcome(accepted.record)).toBe('launch-carried')
  expect(await f.rpc.call('space.mote.dialogue.input.submit', request)).toEqual(accepted)
  expect(runtime.started).toHaveLength(1)
  expect(f.writes).toEqual([])
})

it('Thread recovery validates caller IDs before claim and keeps malformed requests out of the journal', async () => {
  const f = await fixture(), main = await f.main.readCurrentMoteMain(f.target), runtime = endedMainRuntime(f)
  const original = mainPrompt(main.roleRevision!, f.target, 'exact-held')
  const invalid = { ...original, input: { ...original.input, admissionIntent: { kind: 'manual-actor' as const } },
    recovery: { operationId: 'not:valid' } }
  await expect(f.rpc.call('space.mote.dialogue.input.submit', invalid)).rejects.toMatchObject({ code: 'INVALID_SESSION_ID' })
  await expect(f.rpc.call('space.mote.dialogue.input.submit', { target: f.target, thread: { ...recoveryThread, operationId: 'bad:query' } }))
    .rejects.toMatchObject({ code: 'INVALID_SESSION_ID' })
  for (const operationId of ['exact-held', 'bad:query']) {
    expect(await f.rpc.call('space.mote.dialogue.input.inspect', { target: f.target, operationId })).toEqual({ route: null, input: null, record: null })
  }
  expect(runtime.started).toHaveLength(0)
})

it('Thread recovery retries an exact old rejected operation via the human CLI, only once', async () => {
  const f = await fixture(), runtime = endedMainRuntime(f)
  const route = await legacyThread(f)
  const original = { target: f.target, thread: recoveryThread }, retry = { ...original, retryRecovery: true as const }
  const inspect = { target: f.target, operationId: route.operationId, thread: true as const }
  const cli = async (action: string, input?: unknown) => runSourceObjectCli(['--endpoint', 'unix://' + join(f.root, 'dialogue.sock'),
    'space', 'mote', 'dialogue', 'input', action, ...(input ? ['--input', '-'] : ['--help'])],
    objectCliEnvironment(f.root, {}), input ? JSON.stringify(input) : '', 30_000, new URL('./fixtures/a2a-resumed-inbox/source-loader.mjs', import.meta.url))
  expect((await cli('submit')).stdout).toContain('retryRecovery')
  expect(JSON.parse((await cli('inspect', inspect)).stdout).result).toMatchObject({ retryRecovery: true, record: null, input: null })
  await f.rpc.call('space.mote.dialogue.input.submit', original)
  await expect(f.rpc.call('space.mote.dialogue.input.submit', { ...retry, thread: { ...retry.thread, prompt: 'changed' } }))
    .rejects.toMatchObject({ code: 'AGENT_PROMPT_OPERATION_CONFLICT' })
  await expect(f.rpc.call('space.mote.dialogue.input.submit', { ...retry, thread: { ...retry.thread, operationId: 'new-id' } })).rejects.toBeTruthy()
  expect(runtime.started).toHaveLength(0)
  const response = await cli('submit', retry)
  expect(response.code, response.stdout + response.stderr).toBe(0)
  const accepted = JSON.parse(response.stdout).result
  expect(accepted.route.key).toEqual(route.key)
  expect(accepted.recovery).toMatchObject({ operationId: accepted.route.recoveryOperationId, kind: 'resumed', newRun: runtime.recovered })
  expect(accepted.record.launch.input).toMatchObject({ prompt: recoveryThread.prompt, submissionId: route.operationId })
  expect(accepted.retryRecovery).toBeUndefined()
  expect(await f.rpc.call('space.mote.dialogue.input.inspect', inspect)).toEqual(accepted)
  expect(await f.rpc.call('space.mote.dialogue.input.submit', retry)).toEqual(accepted)
  expect(runtime.started).toHaveLength(1)
  expect(f.writes).toEqual([])
})

it.each(['changed-role','wrong-id','unknown-start'] as const)('Thread recovery protects %s on explicit retry', async fault => {
  const f = await fixture(), runtime = endedMainRuntime(f, { lostStart: fault === 'unknown-start' })
  const request = { target: f.target, thread: recoveryThread }
  if (fault === 'unknown-start') {
    const result = await f.rpc.call('space.mote.dialogue.input.submit', request)
    expect(result.recovery?.launchInput?.state).toBe('unknown')
  } else {
    await legacyThread(f, fault === 'wrong-id')
    if (fault === 'changed-role') await switchMain(f, 'member', 'changed-before-retry')
  }
  const old = await f.rpc.call('space.mote.dialogue.input.inspect', {target: f.target, operationId: recoveryThread.operationId, thread: true})
  expect(old.retryRecovery).toBeUndefined()
  const retry = f.rpc.call('space.mote.dialogue.input.submit', { ...request, retryRecovery: true })
  if (fault === 'changed-role') await expect(retry).rejects.toMatchObject({code:'MOTE_MAIN_CHANGED'})
  else await expect(retry).resolves.toMatchObject({route:{key:old.route!.key}})
  expect(runtime.started).toHaveLength(fault === 'unknown-start' ? 1 : 0)
  expect(f.writes).toEqual([])
})

it('a captured main recovery serializes an attempted role switch and keeps the original native launch carrier and packet',async()=>{
  const captures=new Map<string,AgentInputContextCaptureRecord>(),f=await fixture({read:async(reference)=>({reference,record:captures.get(reference.operationId)??null,diskDurability:'confirmed'})})
  const main=await f.main.readCurrentMoteMain(f.target),base=mainPrompt(main.roleRevision!,f.target,'captured-ended-original-main')
  const capturedContext={reference:{hostId:'local',operationId:base.input.operationId},agentMuxNote:'Original ended Browser packet note'}
  captures.set(base.input.operationId,createAgentInputContextCaptureRecord({reference:capturedContext.reference,binding:{executionHostId:'local',agentSessionId:base.input.agentSessionId,originRun:base.input.expectedRun},
    prompt:base.input.prompt,agentMuxNote:capturedContext.agentMuxNote,inputContext:browserContext()}))
  let release!:()=>void,preparing!:()=>void
  const startedPrepare=new Promise<void>(resolve=>{preparing=resolve}),hold=new Promise<void>(resolve=>{release=resolve})
  const runtime=endedMainRuntime(f,{prepare:async()=>{preparing();await hold}}),ensure=vi.spyOn(f.client,'ensureAgentContinuity')
  const request={...base,input:{...base.input,admissionIntent:{kind:'manual-actor' as const},capturedContext,sourceChannel:'message-tool' as const},recovery:{operationId:'original-main-input-recovery'}}
  const sending=f.rpc.call('space.mote.dialogue.input.submit',request)
  await startedPrepare
  const save=vi.spyOn(f.quick,'save')
  let switched=false
  const changing=switchMain(f,'member','role-switch-after-recovery-admission').then(result=>{switched=true;return result})
  try {
    // Both operations use the original role owner. A fixture must not hold recovery
    // until after the role save that is correctly serialized behind that recovery.
    await vi.waitFor(()=>expect(save).toHaveBeenCalledOnce())
    expect(switched).toBe(false)
    expect((await f.main.readCurrentMoteMain(f.target)).current).toEqual(main.current)
  } finally { release() }
  const accepted=await sending
  await changing
  expect(accepted.route).toMatchObject({reference:main.current,key:{expectedRun:base.input.expectedRun},recoveryOperationId:request.recovery.operationId})
  expect(accepted.recovery?.kind,JSON.stringify({reason:accepted.recovery?.reason,error:accepted.recovery?.error,errorCode:accepted.recovery?.errorCode})).toBe('resumed')
  expect(accepted.recovery).toMatchObject({agentSessionId:'primary',previousRun:base.input.expectedRun,newRun:runtime.recovered})
  expect(accepted.input).toBeNull()
  expect(agentPromptSubmissionOutcome(accepted.record)).toBe('launch-carried')
  expect(accepted.record?.launch).toMatchObject({state:'launch-carried',delivery:'launch',key:{agentSessionId:'primary',expectedRun:runtime.recovered,submissionId:base.input.operationId},
    input:{prompt:base.input.prompt,agentMuxNote:capturedContext.agentMuxNote,inputContextCapture:capturedContext.reference,sourceChannel:'message-tool'},
    message:{userContent:base.input.prompt,sourceChannel:'message-tool',systemContext:composeAgentResumePrompt(base.input.prompt,capturedContext.agentMuxNote,browserContext()).systemContext,inputContext:browserContext(),inputContextSource:'host-capture',
      inputContextCaptureProof:{binding:{originRun:base.input.expectedRun}}},receipt:{kind:'runtime-launch',run:runtime.recovered}})
  const args=runtime.provider.buildResumeLaunch({workspacePath:f.root,nativeHandle:{kind:'provider',providerId:'codex',sessionId:'primary-native'},args:[],env:{},
    prompt:composeAgentResumePrompt(base.input.prompt,capturedContext.agentMuxNote,browserContext()).text}).args
  expect(runtime.started[0]?.args).toEqual(args)
  expect(await f.rpc.call('space.mote.dialogue.input.inspect',{target:f.target,operationId:base.input.operationId})).toEqual(accepted)
  expect(await f.rpc.call('space.mote.dialogue.input.submit',request)).toEqual(accepted)
  expect(ensure).toHaveBeenCalledTimes(1);expect(runtime.started).toHaveLength(1);expect(f.writes).toEqual([]);expect(f.inner.kernel.stop).not.toHaveBeenCalled()
})

it('explicit Focus recovery reconciles the original launch after the note format changes', async () => {
  const f = await fixture(), main = await f.main.readCurrentMoteMain(f.target)
  const runtime = endedMainRuntime(f, { lostStart: true })
  const { input, ...route } = mainPrompt(main.roleRevision!, f.target, 'original-focus-launch')
  const request = { ...route, input: { ...input, focusTask, admissionIntent: { kind: 'manual-actor' as const } },
    recovery: { operationId: 'original-focus-recovery' } }
  const ensure = f.client.ensureAgentContinuity.bind(f.client)
  vi.spyOn(f.client, 'ensureAgentContinuity').mockImplementationOnce((original, context) =>
    ensure({ ...original, policy: { recheckMaxAttempts: 0 }, input: { ...original.input!, agentMuxNote: legacyFocusNote } }, context))
  const unknown = await f.rpc.call('space.mote.dialogue.input.submit', request)
  expect(unknown.recovery?.launchInput).toMatchObject({ state: 'unknown', input: { agentMuxNote: legacyFocusNote } })
  expect(await f.rpc.call('space.mote.dialogue.input.submit', request)).toEqual(unknown)
  const reconcile = { ...request, recovery: { ...request.recovery, reconcile: true as const } }
  await expect(f.rpc.call('space.mote.dialogue.input.submit', { ...reconcile, input: {
    ...reconcile.input, focusTask: { ...focusTask, selection: { kind: 'all' } }
  } })).rejects.toMatchObject({ code: 'AGENT_PROMPT_OPERATION_CONFLICT' })
  const result = await f.rpc.call('space.mote.dialogue.input.submit', reconcile)
  expect(result.route).toEqual(unknown.route)
  expect(result.recovery).toMatchObject({ kind: 'resumed', newRun: runtime.recovered })
  expect(result.record?.launch).toMatchObject({
    state: 'launch-carried', key: { submissionId: input.operationId },
    message: { userContent: input.prompt, systemContext: unknown.recovery?.launchInput?.message.systemContext },
    input: { agentMuxNote: legacyFocusNote }
  })
  expect(runtime.core.kernel.inspectPreparedStart).toHaveBeenCalledOnce()
  expect(runtime.started).toHaveLength(1)
  expect(f.writes).toEqual([])
})

it('a stale captured recovery and an unknown original Start never become a later main input or another launch',async()=>{
  const f=await fixture(),main=await f.main.readCurrentMoteMain(f.target),runtime=endedMainRuntime(f,{lostStart:true}),ensure=vi.spyOn(f.client,'ensureAgentContinuity')
  const stale={...mainPrompt(main.roleRevision!,f.target,'stale-ended-main'),recovery:{operationId:'stale-main-recovery'}}
  const directed={...stale,input:{...stale.input,admissionIntent:{kind:'native-conversation' as const,source:{providerId:'codex',nativeSessionId:'foreign-native-target'}}}}
  for(const admissionIntent of [directed.input.admissionIntent,{...directed.input.admissionIntent,expectedTurnId:'foreign-turn'},{kind:'session-conversation' as const}])
    await expect(f.rpc.call('space.mote.dialogue.input.submit',{...directed,input:{...directed.input,admissionIntent}})).rejects.toMatchObject({code:'MOTE_MAIN_RECOVERY_INTENT_MISMATCH'})
  const{admissionIntent:_nativeTarget,...conditioned}=directed.input
  await expect(f.rpc.call('space.mote.dialogue.input.submit',{...directed,input:{...conditioned,afterSubmissionId:'original-condition'}})).rejects.toMatchObject({code:'MOTE_MAIN_RECOVERY_INTENT_MISMATCH'})
  expect(await f.rpc.call('space.mote.dialogue.input.inspect',{target:f.target,operationId:directed.input.operationId})).toEqual({route:null,record:null,input:null})
  const manualStale={...stale,input:{...stale.input,admissionIntent:{kind:'manual-actor' as const}}}
  await switchMain(f,'member','switch-before-recovery-admission')
  await expect(f.rpc.call('space.mote.dialogue.input.submit',manualStale)).rejects.toMatchObject({code:'MOTE_MAIN_CHANGED'})
  expect(ensure).not.toHaveBeenCalled();expect(runtime.started).toEqual([])
  await switchMain(f,'primary','return-before-new-recovery')
  const current=await f.main.readCurrentMoteMain(f.target),originalPrompt=mainPrompt(current.roleRevision!,f.target,'unknown-main-start')
  const request={...originalPrompt,input:{...originalPrompt.input,admissionIntent:{kind:'manual-actor' as const}},recovery:{operationId:'unknown-original-main-recovery'}}
  const original=await f.rpc.call('space.mote.dialogue.input.submit',request)
  expect(original.recovery?.launchInput?.state).toBe('unknown');expect(original.record).toBeNull();expect(original.input).toBeNull()
  await switchMain(f,'member','switch-after-unknown-main-start')
  // Supervision can confirm the already-started Run while the role is changing.
  for (const observed of [await f.rpc.call('space.mote.dialogue.input.submit', request),
    await f.rpc.call('space.mote.dialogue.input.inspect', { target: f.target, operationId: request.input.operationId })]) {
    expect(observed.route).toEqual(original.route)
    expect(observed.input).toBeNull()
    expect(observed.recovery).toMatchObject({ operationId: request.recovery.operationId, agentSessionId: 'primary',
      launchInput: { lifecycleOperationId: original.recovery!.launchInput!.lifecycleOperationId,
        digest: original.recovery!.launchInput!.digest, input: original.recovery!.launchInput!.input } })
    if (observed.recovery?.kind === 'resumed') {
      expect(observed.record?.launch).toMatchObject({ state: 'launch-carried', key: {
        agentSessionId: 'primary', expectedRun: runtime.recovered, submissionId: request.input.operationId } })
    } else {
      expect(observed.recovery?.kind).toBe('pending')
      expect(observed.record).toBeNull()
    }
  }
  expect(ensure).toHaveBeenCalledTimes(1);expect(runtime.started).toHaveLength(1);expect(f.writes).toEqual([]);expect(f.inner.kernel.stop).not.toHaveBeenCalled()
  const reconciled=await f.rpc.call('space.mote.dialogue.input.submit',{...request,recovery:{...request.recovery,reconcile:true}})
  expect(reconciled.route).toEqual(original.route)
  expect(reconciled.recovery).toMatchObject({kind:'resumed',operationId:request.recovery.operationId,newRun:runtime.recovered})
  expect(reconciled.record?.launch).toMatchObject({state:'launch-carried',key:{agentSessionId:'primary',expectedRun:runtime.recovered,submissionId:request.input.operationId}})
  expect(ensure).toHaveBeenCalledTimes(2);expect(runtime.core.kernel.inspectPreparedStart).toHaveBeenCalled();expect(runtime.started).toHaveLength(1);expect(f.writes).toEqual([])
})

it('logical main exact-condition input returns its original record without fabricating a controlled waiting receipt',async()=>{
  const f=await fixture(),main=await f.main.readCurrentMoteMain(f.target)
  f.idle()
  const input={agentSessionId:'primary',operationId:'original-exact-main',prompt:'Original conditional main input',expectedRun:{runId:'run-primary'},afterSubmissionId:null,
    execution:'default' as const,sourceChannel:'message-tool' as const}
  const result=await f.rpc.call('space.mote.dialogue.input.submit',{target:f.target,expectedRoleRevision:main.roleRevision!,input})
  expect(result.input).toBeNull();expect(agentPromptSubmissionOutcome(result.record)).toBe('terminal-confirmed')
  expect(result.record?.admission?.intent).toMatchObject({message:{userContent:input.prompt,sourceChannel:input.sourceChannel},execution:'default'})
  const write=(f.client as any).kernel.input,writes=write.mock.calls.length
  expect(writes).toBeGreaterThan(0)
  expect(await f.rpc.call('space.mote.dialogue.input.submit',{target:f.target,expectedRoleRevision:main.roleRevision!,input})).toEqual(result)
  expect(write).toHaveBeenCalledTimes(writes)
  await f.submit('original-native-record')
  const native = await vi.waitFor(async () => {
    const record = await f.client.inspectAgentPromptSubmission(f.key('original-native-record'))
    expect(agentPromptSubmissionOutcome(record)).toBe('admitted')
    return record
  }, { timeout: 15_000 })
  const unknown=structuredClone(native!),notApplied=structuredClone(native!)
  if(unknown.admission?.transport!=='native'||notApplied.admission?.transport!=='native')throw Error('Actual native admission fixture did not execute')
  unknown.admission.acknowledged=false;unknown.admission.native.outcome='unknown'
  notApplied.admission.acknowledged=false;notApplied.admission.notApplied=true;notApplied.admission.native.outcome='not-applied'
  expect(agentPromptSubmissionOutcome(unknown)).toBe('unknown');expect(agentPromptSubmissionOutcome(notApplied)).toBe('not-applied')
  expect(await f.rpc.call('space.mote.dialogue.input.inspect',{target:f.target,operationId:input.operationId})).toEqual(result)
  expect(f.writes).toHaveLength(1);expect(f.inner.kernel.stop).not.toHaveBeenCalled()
})

it('the shared original-record outcome requires the complete terminal input and keeps payload-only or malformed phases unknown',()=>{
  const run={runId:'original-pty-run'},plan={kind:'render-then-submit' as const,payload:'original',renderedText:'original',submit:'\r'}
  const record:AgentPromptSubmissionRecord={agentSessionId:'original-pty-session',run,
    admission:{submissionId:'original-operation',operationId:'original-payload',startByte:10,endByte:19,acknowledged:true,
      intent:{run,ownerInstanceId:'original-owner',prompt:'original',plan}},
    terminalPromptSubmission:{run,submissionId:'original-operation',promptDigest:'original-digest',outputCursorBytes:0,
      payload:{operationId:'original-payload',inputByteRange:{startByte:10,endByte:18},acknowledged:true},
      submit:{operationId:'original-submit',inputByteRange:{startByte:18,endByte:19},acknowledged:false}}}
  expect(agentPromptSubmissionOutcome(record)).toBe('unknown')
  record.terminalPromptSubmission!.submit.acknowledged=true
  expect(agentPromptSubmissionOutcome(record)).toBe('terminal-confirmed')
  const wrong=structuredClone(record);wrong.terminalPromptSubmission!.payload.inputByteRange.endByte=17
  expect(agentPromptSubmissionOutcome(wrong)).toBe('unknown')
  const refused=structuredClone(record);refused.admission!.acknowledged=false;refused.admission!.notApplied=true
  refused.terminalPromptSubmission!.payload.acknowledged=false;refused.terminalPromptSubmission!.submit.acknowledged=false
  expect(agentPromptSubmissionOutcome(refused)).toBe('not-applied')
  expect(agentPromptSubmissionOutcome(null)).toBe('unknown')
})

function mainEntry(main: import('../src/mote/dialogue.js').MoteMainSnapshot, operationId: string) {
  if (!main.current || !main.roleRevision) throw Error('Expected nonempty original main role')
  return { target:main.target, expectedRoleRevision:main.roleRevision, reference:main.current, expectedRun:{runId:'run-primary'}, operationId }
}

it('explicit main entry restores the exact original Session once without input and retains its full admission after a role switch',async()=>{
  const f=await fixture(),main=await f.main.readCurrentMoteMain(f.target),request=mainEntry(main,'entry-original'),runtime=endedMainRuntime(f)
  const ensure=vi.spyOn(f.client,'ensureAgentContinuity')
  expect(await f.rpc.call('space.mote.dialogue.recovery.inspect',request)).toEqual({operation:null})
  const accepted=await f.rpc.call('space.mote.dialogue.recovery.ensure',request)
  expect(accepted.operation,JSON.stringify(accepted)).toMatchObject({kind:'resumed',operationId:request.operationId,agentSessionId:'primary',previousRun:request.expectedRun,newRun:runtime.recovered,
    moteMainEntry:{target:request.target,expectedRoleRevision:request.expectedRoleRevision,reference:request.reference}})
  expect(accepted.operation?.launchInput).toBeUndefined();expect(accepted.operation?.messageInput).toBeUndefined()
  expect(ensure).toHaveBeenCalledTimes(1);expect(runtime.started).toHaveLength(1);expect(f.writes).toEqual([])
  await switchMain(f,'member','switch-after-entry')
  expect(await f.rpc.call('space.mote.dialogue.recovery.inspect',request)).toEqual(accepted)
  expect(await f.rpc.call('space.mote.dialogue.recovery.ensure',request)).toEqual(accepted)
  expect(runtime.started).toHaveLength(1);expect(f.inner.kernel.stop).not.toHaveBeenCalled()
  const retained=await f.client.readAgentSession('primary')
  expect(retained?.continuityOperations?.[request.operationId]?.moteMainEntry).toEqual(accepted.operation?.moteMainEntry)
})

it('explicit main entry rejects stale full references and role generations before any original Start',async()=>{
  const f=await fixture(),main=await f.main.readCurrentMoteMain(f.target),request=mainEntry(main,'entry-stale'),runtime=endedMainRuntime(f)
  for(const stale of [{...request,expectedRoleRevision:'stale-role'},{...request,reference:{...request.reference,regionId:'another-region'}}])
    await expect(f.rpc.call('space.mote.dialogue.recovery.ensure',stale)).rejects.toMatchObject({code:'MOTE_MAIN_CHANGED'})
  await switchMain(f,'member','switch-before-entry')
  await expect(f.rpc.call('space.mote.dialogue.recovery.ensure',request)).rejects.toMatchObject({code:'MOTE_MAIN_CHANGED'})
  expect(runtime.started).toEqual([]);expect(f.writes).toEqual([]);expect(f.inner.kernel.stop).not.toHaveBeenCalled()
})

it('explicit main entry retains an unknown original Start for inspect and never starts again on another entry',async()=>{
  const f=await fixture(),main=await f.main.readCurrentMoteMain(f.target),request=mainEntry(main,'entry-unknown'),runtime=endedMainRuntime(f,{lostStart:true})
  const ensure=vi.spyOn(f.client,'ensureAgentContinuity'),first=await f.rpc.call('space.mote.dialogue.recovery.ensure',request)
  expect(first.operation).toMatchObject({operationId:request.operationId,reason:'operation-unconfirmed'})
  expect(await f.rpc.call('space.mote.dialogue.recovery.inspect',request)).toEqual(first)
  expect(await f.rpc.call('space.mote.dialogue.recovery.inspect',{...request,operationId:'new-explicit-entry'})).toEqual(first)
  expect(await f.rpc.call('space.mote.dialogue.recovery.inspect',{...request,operationId:'new-role-entry',expectedRoleRevision:'later-role-generation'})).toEqual(first)
  expect(await f.rpc.call('space.mote.dialogue.recovery.ensure',request)).toEqual(first)
  expect(await f.rpc.call('space.mote.dialogue.recovery.ensure',{...request,operationId:'another-entry'})).toEqual(first)
  expect(ensure).toHaveBeenCalledTimes(1);expect(runtime.started).toHaveLength(1);expect(f.writes).toEqual([])
})

it('explicit main entry rejects another Mote or full reference without exposing its unresolved original operation',async()=>{
  const f=await fixture(),main=await f.main.readCurrentMoteMain(f.target),request=mainEntry(main,'entry-other-mote'),runtime=endedMainRuntime(f,{lostStart:true})
  const first=await f.rpc.call('space.mote.dialogue.recovery.ensure',request),ensure=vi.spyOn(f.client,'ensureAgentContinuity')
  for(const foreign of [{...request,target:{...request.target,zoneId:'another-mote'}},{...request,reference:{...request.reference,regionId:'another-region'}}]){
    const query={...foreign,operationId:'new-foreign-entry'}
    for(const method of ['space.mote.dialogue.recovery.inspect','space.mote.dialogue.recovery.ensure'] as const)
      await expect(f.rpc.call(method,query)).rejects.toMatchObject({code:'AGENT_CONTINUITY_OPERATION_CONFLICT'})
    const operation={...first.operation!,moteMainEntry:{target:foreign.target,reference:foreign.reference,expectedRoleRevision:foreign.expectedRoleRevision}}
    expect(()=>parseMoteDialogueResult('space.mote.dialogue.recovery.inspect',{operation},{...request,operationId:'new-codec-entry'})).toThrow(expect.objectContaining({code:'CONTROL_PROTOCOL_ERROR'}))
  }
  expect(()=>parseMoteDialogueResult('space.mote.dialogue.recovery.inspect',{operation:{...first.operation!,moteMainEntry:undefined}},{...request,operationId:'new-codec-entry'})).toThrow(expect.objectContaining({code:'CONTROL_PROTOCOL_ERROR'}))
  expect(await f.rpc.call('space.mote.dialogue.recovery.inspect',request)).toEqual(first)
  expect(ensure).not.toHaveBeenCalled();expect(runtime.started).toHaveLength(1);expect(f.writes).toEqual([]);expect(f.inner.kernel.stop).not.toHaveBeenCalled()
})

it('explicit main entry preserves an unresolved non-Mote producer without starting or adopting it',async()=>{
  const f=await fixture(),main=await f.main.readCurrentMoteMain(f.target),request=mainEntry(main,'entry-after-native-producer'),runtime=endedMainRuntime(f,{lostStart:true})
  const original=await f.client.ensureAgentContinuity({agentSessionId:'primary',expectedRun:request.expectedRun,operationId:'original-native-recovery',trigger:'manual',policy:{continuationEnabled:false,reminderMode:'off',retryMaxAttempts:0,recheckMaxAttempts:0}})
  expect(original.continuity).toMatchObject({reason:'operation-unconfirmed',operationId:'original-native-recovery'})
  const ensure=vi.spyOn(f.client,'ensureAgentContinuity')
  for(const method of ['space.mote.dialogue.recovery.inspect','space.mote.dialogue.recovery.ensure'] as const)
    await expect(f.rpc.call(method,request)).rejects.toMatchObject({code:'AGENT_CONTINUITY_OPERATION_CONFLICT'})
  expect((await f.client.readAgentSession('primary'))?.continuity).toEqual(original.continuity)
  expect(ensure).not.toHaveBeenCalled();expect(runtime.started).toHaveLength(1);expect(f.writes).toEqual([]);expect(f.inner.kernel.stop).not.toHaveBeenCalled()
})

// A Main whose first Run exited with no input and no native identity (created without a first
// prompt) has nothing Core can resume. Entry must return that fact under its own operation, never an
// empty result that reads as "not yet read", and it starts nothing.
it('explicit main entry records an exited Main with no native conversation as unavailable, without a Start',async()=>{
  const f=await createMoteInputFixture(); closes.push(f.close)
  const old=(await f.store.readMetadata('primary'))!
  const { nativeHandle: _native, ...withoutNative } = old
  await f.store.compareAndSwapMetadata(old,{...withoutNative,creation:{createOperationId:'create-primary',initialPrompt:'not-requested',createdRun:{...old.run}}})
  await f.inner.registry.load('local')
  const g=await fixtureFrom(f),main=await g.main.readCurrentMoteMain(g.target),request=mainEntry(main,'entry-no-native'),runtime=endedMainRuntime(g)
  // Host maintenance already failed on this same fact, so its reading is unconfirmed, as on a real Host.
  const read=g.quick.read.bind(g.quick)
  vi.spyOn(g.quick,'read').mockImplementation(async input=>({...await read(input),maintenance:{status:'unconfirmed',schedule:null,
    issue:'Original maintenance recovery is unavailable; inspect mote-maintain-original.'}}))
  const accepted=await g.rpc.call('space.mote.dialogue.recovery.ensure',request)
  expect(accepted.operation,JSON.stringify(accepted)).toMatchObject({kind:'unavailable',reason:'native-conversation-absent',operationId:request.operationId,
    moteMainEntry:{target:request.target,expectedRoleRevision:request.expectedRoleRevision,reference:request.reference}})
  expect(await g.rpc.call('space.mote.dialogue.recovery.inspect',request)).toEqual(accepted)
  expect(runtime.started).toEqual([]);expect(g.writes).toEqual([])
})

// An unconfirmed maintenance reading still names its last schedule. An explicit pause there is the
// person's own decision and fences the open; only the observation gap stops counting as a refusal.
it.each(['input-unconfirmed', 'persistence-unconfirmed'] as const)('explicit main entry recovers without input during a %s heartbeat pause', async reason => {
  const f = await fixture(), main = await f.main.readCurrentMoteMain(f.target), runtime = endedMainRuntime(f)
  const request = mainEntry(main, 'entry-with-heartbeat-fault'), read = f.quick.read.bind(f.quick)
  const schedule = { loopId: 'original-maintenance', status: 'paused', pause: { reason } } as const
  vi.spyOn(f.quick, 'read').mockImplementation(async input => ({ ...await read(input), maintenance: { status: 'paused', schedule: schedule as never, issue: null } }))
  const result = await f.rpc.call('space.mote.dialogue.recovery.ensure', request)
  expect(result.operation).toMatchObject({ kind: 'resumed', agentSessionId: main.current!.sessionId, previousRun: request.expectedRun, newRun: runtime.recovered })
  expect(result.operation?.launchInput).toBeUndefined()
  expect(schedule).toMatchObject({ status: 'paused', pause: { reason } })
  expect(f.writes).toEqual([])
})

it('explicit main entry keeps a paused schedule fenced while its maintenance reading is unconfirmed',async()=>{
  const f=await fixture(),main=await f.main.readCurrentMoteMain(f.target),request=mainEntry(main,'entry-paused-unconfirmed'),runtime=endedMainRuntime(f)
  const read=f.quick.read.bind(f.quick)
  vi.spyOn(f.quick,'read').mockImplementation(async input=>({...await read(input),maintenance:{status:'unconfirmed',
    schedule:{loopId:'original-maintenance',status:'paused'} as never,issue:'Observing the original main Run is unconfirmed.'}}))
  await expect(f.rpc.call('space.mote.dialogue.recovery.ensure',request)).rejects.toMatchObject({code:'MOTE_MAIN_RECOVERY_PAUSED'})
  expect(runtime.started).toEqual([]);expect(f.writes).toEqual([]);expect(f.inner.kernel.stop).not.toHaveBeenCalled()
})

it('explicit main entry keeps stopped or disabled original execution and its healthy manual capabilities',async()=>{
  const f=await fixture(),main=await f.main.readCurrentMoteMain(f.target),request=mainEntry(main,'entry-disabled'),runtime=endedMainRuntime(f)
  const read=f.quick.read.bind(f.quick)
  vi.spyOn(f.quick,'read').mockImplementation(async input=>{const original=await read(input);return {...original,defaults:{...original.defaults,presence:{enabled:false,intervalMs:1800000}}}})
  await expect(f.rpc.call('space.mote.dialogue.recovery.ensure',request)).rejects.toMatchObject({code:'MOTE_MAIN_RECOVERY_PAUSED'})
  expect((await f.rpc.call('space.mote.dialogue.read',{target:f.target})).main.current).toEqual(main.current)
  expect(runtime.started).toEqual([]);expect(f.writes).toEqual([]);expect(f.inner.kernel.stop).not.toHaveBeenCalled()
})

it('explicit main entry is discoverable through actual CLI and rejects managed-agent wake authority',async()=>{
  const f=await fixture(),main=await f.main.readCurrentMoteMain(f.target),request=mainEntry(main,'entry-cli'),runtime=endedMainRuntime(f)
  const cli=async(args:string[],env:Record<string,string>,input?:unknown)=>await runSourceObjectCli(['--endpoint','unix://'+join(f.root,'dialogue.sock'),...args],objectCliEnvironment(f.root,env),input?JSON.stringify(input):'',30000,new URL('./fixtures/a2a-resumed-inbox/source-loader.mjs',import.meta.url))
  // Original Unix human transport: no Agent capability or environment impersonation.
  const guide=await cli(['mote','playbook','main'],{})
  expect(guide.code,guide.stderr).toBe(0);expect(guide.stdout).toContain('space mote dialogue recovery ensure');expect(guide.stdout).toContain('space mote dialogue recovery inspect')
  const help=await cli(['space','mote','dialogue','recovery','ensure','--help'],{})
  expect(help.code,help.stderr).toBe(0);expect(help.stdout).toContain('expectedRoleRevision');expect(help.stdout).toContain('--input')
  const observed=await cli(['space','mote','dialogue','recovery','inspect','--input','-'],{},request)
  expect(observed.code,observed.stderr).toBe(0);expect(JSON.parse(observed.stdout).result).toEqual({operation:null})
  const denied=await cli(['space','mote','dialogue','recovery','ensure','--input','-'],{AGENTMUX_AGENT_SESSION_ID:'primary',AGENTMUX_AGENT_CAPABILITY:f.capability},request)
  expect(denied.code).not.toBe(0);expect(denied.stdout+denied.stderr).toContain('CONTROL_PERMISSION_DENIED')
  const result=await cli(['space','mote','dialogue','recovery','ensure','--input','-'],{},request)
  expect(result.code,result.stderr).toBe(0);expect(JSON.parse(result.stdout).result.operation.kind).toBe('resumed')
  expect(runtime.started).toHaveLength(1);expect(f.writes).toEqual([])
})


it('explicit main entry qualifies the resource Host and restores through the actual other Host SDK without retargeting input',async()=>{
  const f=await fixture(),before=await f.main.readCurrentMoteMain(f.target),reference={...before.current!,hostId:'execution-host'}
  await writeFile(f.motePath,serializeMoteQuickMode('',{conversation:reference}))
  const main=await f.main.readCurrentMoteMain(f.target),request=mainEntry(main,'entry-two-hosts'),runtime=endedMainRuntime(f),ensure=vi.spyOn(f.client,'ensureAgentContinuity'),hostedEnsure=vi.spyOn(f.hosted,'ensureAgentContinuity')
  const server=new AgentMuxControlServer({socketPath:join(f.root,'two-host-entry.sock'),coreClients:()=>[{hostId:'local',client:f.client},{hostId:'execution-host',client:f.hosted}],moteDialogue:f.dialogue,moteQuickPreferences:f.quick})
  await server.start();closes.push(()=>server.stop())
  const rpc=await connectAgentMuxRpc({endpoint:{transport:'unix',path:server.path}});closes.push(()=>rpc.dispose())
  expect(await rpc.call('space.mote.dialogue.recovery.inspect',request)).toEqual({operation:null})
  const result=await rpc.call('space.mote.dialogue.recovery.ensure',request)
  expect(result.operation).toMatchObject({kind:'resumed',moteMainEntry:{target:{expectedResource:{hostId:'local'}},reference:{hostId:'execution-host',sessionId:'primary'}},newRun:runtime.recovered})
  expect(ensure).toHaveBeenCalledTimes(1);expect(hostedEnsure).toHaveBeenCalledTimes(1);expect(ensure.mock.calls[0]![0]).toMatchObject({agentSessionId:'primary',moteMainEntry:{reference,target:f.target}})
  expect(runtime.started).toHaveLength(1);expect(f.writes).toEqual([])
  expect(await rpc.call('space.mote.dialogue.recovery.inspect',request)).toEqual(result)
})

async function hostedMainInputFixture() {
  const resource = await fixture()
  const execution = await createMoteInputFixture()
  closes.push(execution.close)
  const cut = await execution.store.admitRecoveryInputCut({ operationId: 'execution-restore', sourceSHA256: 'a'.repeat(64) })
  if (cut.state !== 'admitted') throw Error('Expected an isolated execution input epoch')
  await execution.inner.registry.load('local')
  const runtime = endedMainRuntime(await fixtureFrom(execution))
  const local = await resource.main.readCurrentMoteMain(resource.target)
  const reference = { ...local.current!, hostId: 'execution-host' }
  await writeFile(resource.motePath, serializeMoteQuickMode('', { conversation: reference }))
  const main = await resource.main.readCurrentMoteMain(resource.target)
  const { DeviceAuthority } = await import('../src/device-authority.js')
  const resourceDevices = await DeviceAuthority.open(join(resource.root, 'devices.json'))
  closes.push(async () => { resourceDevices.close(); await resourceDevices.flush() })
  const executionDevices = await DeviceAuthority.open(join(execution.root, 'devices.json'))
  closes.push(async () => { executionDevices.close(); await executionDevices.flush() })
  const publicKey = Buffer.alloc(32, 64).toString('base64')
  const device = await executionDevices.authorizeKey(publicKey)
  const principal = { kind: 'device' as const, id: `${executionDevices.hostId}:${device.deviceId}` }
  const sourceDevice = executionDevices.operationSource(principal)!
  const user = { kind: 'user' as const, id: `local-user:${process.getuid?.() ?? 'current'}` }
  const executionDesktop = executionDevices.operationSource(user)!
  expect(executionDesktop.hostId).not.toBe(resourceDevices.hostId)
  const assertCurrent = () => executionDevices.assertCurrentKey(device, publicKey)
  const socketPath = join(resource.root, 'main-input.sock')
  const { AgentMuxHostedRuntimeService } = await import('../src/hosted-runtime-service.js')
  const { connectHostedAgentMux } = await import('../src/hosted-client.js')
  const { hostedTestOwner } = await import('./helpers/hosted-runtime-port.js')
  const owner = { ...hostedTestOwner(execution.client), runtimeId: 'execution-runtime', ownerInstanceId: 'execution-instance' }
  const service = new AgentMuxHostedRuntimeService(execution.client, execution.store.path, () => owner)
  closes.push(() => service.dispose())
  const hostCalls = vi.spyOn(service, 'call')
  const target = new AgentMuxControlServer({
    socketPath: join(execution.root, 'execution.sock'), coreClients: execution.coreClients, hostedRuntime: () => service,
    forwardingPeer: { authoritySocketPath: socketPath,
      bindAuthority: actor => actor.kind === 'device' ? executionDevices.bindForwardedDevice(actor) : undefined },
    operationSource: context => executionDevices.operationSource(context.principal)
  })
  await target.start()
  closes.push(() => target.stop())
  const transport = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: target.path } })
  closes.push(() => transport.dispose())
  const hosted = await connectHostedAgentMux({ rpc: transport, expectedRuntimeId: owner.runtimeId, waitForReady: false,
    forwardRpc: (method, params, context = {}) => {
      if (context.principal?.kind === 'device' && !context.forwarding) throw new AgentMuxError('Missing device grant', 'CONTROL_UNAVAILABLE')
      return transport.call(method, params, {
        ...(context.runtimeFence ? { runtimeFence: context.runtimeFence } : {}),
        ...(context.signal ? { signal: context.signal } : {}),
        ...(context.principal?.kind === 'device' ? { forwarding: context.forwarding! } : {})
      })
    } })
  closes.push(() => hosted.dispose())
  const originalEnsure = execution.client.ensureAgentContinuity.bind(execution.client)
  const ensure = vi.spyOn(execution.client, 'ensureAgentContinuity')
  const localEnsure = vi.spyOn(resource.client, 'ensureAgentContinuity')
  const server = new AgentMuxControlServer({
    socketPath, spatialState: resource.spatial, moteDialogue: resource.dialogue, moteQuickPreferences: resource.quick,
    coreClients: () => [...resource.coreClients(), { hostId: reference.hostId, client: hosted }],
    operationSource: context => resourceDevices.operationSource(context.principal),
    http: { host: '127.0.0.1', port: 0, authorize(request) {
      if (request.headers.get('authorization') !== 'Bearer fixture-phone') return null
      return { principal, assertCurrent }
    } }
  })
  await server.start()
  closes.push(() => server.stop())
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
  closes.push(() => rpc.dispose())
  const phone = await connectAgentMuxRpc({ endpoint: { transport: 'http', url: `http://127.0.0.1:${server.httpAddress!.port}/`, token: 'fixture-phone' } })
  closes.push(() => phone.dispose())
  const base = mainPrompt(main.roleRevision!, resource.target, 'hosted-question')
  const input = { ...base.input, inputEpoch: cut.inputEpoch, admissionIntent: { kind: 'manual-actor' as const }, sourceChannel: 'message-tool' as const }
  const exact = { ...base, input, recovery: { operationId: 'hosted-question-recovery' } }
  const thread = { target: resource.target, thread: { operationId: input.operationId, prompt: input.prompt, sourceChannel: input.sourceChannel } }
  const inspect = { target: resource.target, operationId: input.operationId }
  return { resource, execution, runtime, local, reference, sourceDevice, executionDesktop, principal, hostCalls,
    owner, hosted, originalEnsure, ensure, localEnsure, rpc, phone, exact, thread, inspect, revoke: () => executionDevices.revoke(device.deviceId) }
}

it('Hosted Main input rejects an extra recovery context and a wire-supplied device before Start', async () => {
  const fixture = await hostedMainInputFixture()
  const { input, recovery } = fixture.exact
  const intent = { agentSessionId: input.agentSessionId, expectedRun: input.expectedRun, operationId: recovery.operationId,
    trigger: 'input' as const, inputEpoch: input.inputEpoch, input: { submissionId: input.operationId, prompt: input.prompt,
      authorHuman: true as const, sourceChannel: input.sourceChannel } }
  await expect(Reflect.apply(fixture.hosted.ensureAgentContinuity, fixture.hosted, [intent, {}]))
    .rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
  expect(fixture.ensure).not.toHaveBeenCalled()
  expect(fixture.runtime.started).toHaveLength(0)
  await expect(fixture.hosted.ensureAgentContinuity({ ...intent, input: { ...intent.input, sourceDevice: fixture.sourceDevice } }))
    .rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
  expect(fixture.ensure).not.toHaveBeenCalled()
  expect(fixture.runtime.started).toHaveLength(0)
  expect((await fixture.execution.client.readAgentSession(input.agentSessionId))?.continuityOperations?.[recovery.operationId]).toBeUndefined()
})

it('Hosted Main input refreshes a refused owner instance without replaying its forwarded recovery', async () => {
  const { hosted, owner, phone, thread, runtime, ensure, inspect } = await hostedMainInputFixture()
  const original = hosted.runtimeOwnerIdentity()!
  expect(original.ownerInstanceId).toBe(owner.ownerInstanceId)
  const claim = DurableAgentMuxMessageQueue.prototype.claimMoteMainInputRoute
  vi.spyOn(DurableAgentMuxMessageQueue.prototype, 'claimMoteMainInputRoute').mockImplementationOnce(async function (this: DurableAgentMuxMessageQueue, route) {
    const result = await claim.call(this, route)
    owner.ownerInstanceId = 'replacement-instance'
    return result
  })
  await expect(phone.call('space.mote.dialogue.input.submit', thread)).rejects.toMatchObject({ code: 'RUNTIME_OWNER_CHANGED' })
  expect(hosted.runtimeOwnerIdentity()?.availability).toBe('unverified')
  const held = await phone.call('space.mote.dialogue.input.inspect', { ...inspect, thread: true })
  expect(held).toMatchObject({ route: { runtimeId: original.runtimeId, operationId: thread.thread.operationId }, input: null, record: null })
  expect(hosted.runtimeOwnerIdentity()?.ownerInstanceId).toBe(owner.ownerInstanceId)
  expect(ensure).not.toHaveBeenCalled()
  expect(runtime.started).toHaveLength(0)
})

it.each(['exact', 'thread'] as const)('Hosted Main input recovers the %s question once on the execution Host and reads its original route after a role change', async mode => {
  const fixture = await hostedMainInputFixture()
  const { resource, execution, runtime, exact, thread, rpc, phone } = fixture
  const request = mode === 'thread' ? thread : exact
  const origin = mode === 'thread' ? phone : rpc
  const sourceDevice = mode === 'thread' ? fixture.sourceDevice : fixture.executionDesktop
  const inspect = { ...fixture.inspect, ...(mode === 'thread' ? { thread: true as const } : {}) }
  const accepted = await origin.call('space.mote.dialogue.input.submit', request)
  const { operationId, expectedRun, agentSessionId, inputEpoch, prompt, sourceChannel } = exact.input
  if (mode === 'thread') expect(fixture.hostCalls).toHaveBeenCalledWith('runtime.invoke', expect.objectContaining({
    invocation: { method: 'ensureAgentContinuity', args: [expect.objectContaining({ agentSessionId, expectedRun, inputEpoch })] }
  }), expect.objectContaining({ principal: fixture.principal, sourceDevice, assertCurrent: expect.any(Function) }))
  expect(accepted.route).toMatchObject({ operationId, reference: fixture.reference, runtimeId: fixture.owner.runtimeId, inputEpoch,
    key: { agentSessionId, expectedRun, submissionId: operationId } })
  if (mode === 'exact') expect(accepted.route!.recoveryOperationId).toBe(exact.recovery.operationId)
  expect(accepted.recovery, accepted.recovery?.error).toMatchObject({ kind: 'resumed', trigger: 'input', operationId: accepted.route!.recoveryOperationId,
    agentSessionId, previousRun: expectedRun, newRun: runtime.recovered, inputEpoch })
  const launch = moteThreadLaunchReceipt(accepted, operationId, prompt)
  expect(launch).toMatchObject({ state: 'launch-carried', inputEpoch,
    key: { agentSessionId, expectedRun: runtime.recovered, submissionId: operationId },
    input: { prompt, sourceChannel, sourceDevice, authorHuman: true }, message: { sourceDevice, sourceChannel, userContent: prompt } })
  expect(await execution.client.inspectAgentPromptSubmission(launch!.key!)).toEqual(accepted.record)
  expect(await resource.client.inspectAgentPromptSubmission(launch!.key!)).toBeNull()
  await writeFile(resource.motePath, serializeMoteQuickMode('', { conversation: fixture.local.current! }))
  expect((await resource.main.readCurrentMoteMain(resource.target)).current).toEqual(fixture.local.current)
  expect(await rpc.call('space.mote.dialogue.input.inspect', inspect)).toEqual(accepted)
  expect(await origin.call('space.mote.dialogue.input.submit', request)).toEqual(accepted)
  const replacement = vi.spyOn(fixture.hosted, 'runtimeOwnerIdentity').mockReturnValue({ ...fixture.owner, runtimeId: 'another-runtime' })
  await expect(rpc.call('space.mote.dialogue.input.inspect', inspect)).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
  replacement.mockRestore()
  expect(await rpc.call('space.mote.dialogue.input.inspect', inspect)).toEqual(accepted)
  expect(fixture.ensure).toHaveBeenCalledOnce()
  expect(fixture.localEnsure).not.toHaveBeenCalled()
  expect(runtime.started).toHaveLength(1)
  expect(execution.writes).toEqual([])
  expect(resource.writes).toEqual([])
  expect((await resource.client.readAgentSession(agentSessionId))?.run).toEqual(expectedRun)
})

it.each(['conflict', 'lost reply', 'changed epoch', 'unknown claim'] as const)('Hosted Main input keeps the original phone, epoch and key when another recovery wins on the execution Host (%s)', async scenario => {
  const fixture = await hostedMainInputFixture()
  const { resource, execution, reference, runtime, phone, rpc, thread, inspect, exact, sourceDevice, originalEnsure } = fixture
  const { agentSessionId, expectedRun, inputEpoch, operationId, prompt, sourceChannel } = exact.input
  const key = { kind: 'prompt' as const, agentSessionId, expectedRun, submissionId: operationId }
  const manual = { agentSessionId, expectedRun, trigger: 'manual' as const, operationId: 'other-hosted-resume' }
  fixture.ensure.mockImplementationOnce(async (request, context) => {
    expect((await originalEnsure(manual)).kind).toBe('resumed')
    await confirmResumedMain(execution, runtime)
    if (scenario === 'unknown claim') throw new AgentMuxError('Interrupted before input recovery admission', 'CONTROL_UNAVAILABLE')
    const result = await originalEnsure(request, context)
    if (scenario !== 'conflict') throw new AgentMuxError('Lost original recovery reply', 'CONTROL_UNAVAILABLE')
    return result
  })
  const first = phone.call('space.mote.dialogue.input.submit', thread)
  const observation = { ...inspect, thread: true as const }
  const retry = { ...thread, retryRecovery: true as const }
  if (scenario !== 'conflict') {
    await expect(first).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
    const held = await phone.call('space.mote.dialogue.input.inspect', observation)
    expect(held).toMatchObject({ route: { reference, key, inputEpoch }, input: null, record: null })
    if (scenario === 'unknown claim') {
      expect(held.recovery).toBeNull()
      expect(held.retryRecovery).toBeUndefined()
      expect((await phone.call('space.mote.dialogue.input.submit', retry)).input).toBeNull()
      expect(await execution.queue.inspectInput({ key })).toBeNull()
      expect(runtime.started).toHaveLength(1)
      expect(execution.writes).toEqual([])
      expect(execution.inner.kernel.input).not.toHaveBeenCalled()
      return
    }
    expect(held).toMatchObject({ retryRecovery: true, recovery: { kind: 'conflict', launchInput: { state: 'not-applied' } } })
    expect((await rpc.call('space.mote.dialogue.input.inspect', observation)).retryRecovery).toBeUndefined()
    expect((await rpc.call('space.mote.dialogue.input.submit', retry)).input).toBeNull()
    expect((await phone.call('space.mote.dialogue.input.submit', thread)).input).toBeNull()
    expect(await execution.queue.inspectInput({ key })).toBeNull()
    expect(execution.inner.kernel.input).not.toHaveBeenCalled()
    if (scenario === 'changed epoch') {
      const next = await execution.store.admitRecoveryInputCut({ operationId: 'later-restore', sourceSHA256: 'b'.repeat(64) })
      if (next.state !== 'admitted') throw Error('Expected another execution input epoch')
      expect(next.inputEpoch).not.toBe(inputEpoch)
      expect((await phone.call('space.mote.dialogue.input.inspect', observation)).retryRecovery).toBeUndefined()
      expect((await phone.call('space.mote.dialogue.input.submit', retry)).input).toBeNull()
      expect(await execution.queue.inspectInput({ key })).toBeNull()
      expect(runtime.started).toHaveLength(1)
      expect(execution.writes).toEqual([])
      expect(execution.inner.kernel.input).not.toHaveBeenCalled()
      return
    }
  }
  const accepted = scenario === 'conflict' ? await first : await phone.call('space.mote.dialogue.input.submit', retry)
  expect(accepted.route).toMatchObject({ reference, key, inputEpoch, runtimeId: fixture.owner.runtimeId })
  expect(accepted.recovery).toMatchObject({ kind: 'conflict', reason: 'session-run-changed', inputEpoch,
    launchInput: { state: 'not-applied', inputEpoch, input: { sourceDevice, submissionId: operationId, prompt } } })
  expect(accepted.input).toMatchObject({ key, persistence: 'confirmed' })
  expect(execution.inner.kernel.input).not.toHaveBeenCalled()
  expect(await execution.queue.inspectInput({ key })).toMatchObject({ intent: {
    key, admissionIntent: { kind: 'session-conversation', expectedRun, inputEpoch }, source: { sourceDevice, sourceChannel, prompt, authorHuman: true }
  } })
  await writeFile(resource.motePath, serializeMoteQuickMode('', { conversation: fixture.local.current! }))
  await vi.waitFor(async () => {
    const observed = await rpc.call('space.mote.dialogue.input.inspect', { ...inspect, thread: true })
    expect(observed.route).toEqual(accepted.route)
    expect(observed.input).toMatchObject({ key, status: 'admitted' })
    expect(observed.record).toMatchObject({ run: runtime.recovered, admission: { intent: { message: { sourceDevice, userContent: prompt } } } })
  }, { timeout: 5000 })
  expect((await phone.call('space.mote.dialogue.input.submit', thread)).route).toEqual(accepted.route)
  expect((await execution.client.readAgentSession(agentSessionId))?.continuity?.operationId).toBe(manual.operationId)
  expect(await resource.queue.inspectInput({ key })).toBeNull()
  expect(runtime.started).toHaveLength(1)
  expect(fixture.ensure).toHaveBeenCalledOnce()
  expect(execution.writes.map(write => write.key)).toEqual([{ ...key, expectedRun: runtime.recovered }])
  expect(execution.inner.kernel.input).not.toHaveBeenCalled()
  expect(resource.writes).toEqual([])
  expect(execution.inner.kernel.stop).not.toHaveBeenCalled()
})

it('Hosted Main input forwards a healthy Thread to the original device-authorized execution journal and reads it across a Main change', async () => {
  const { resource, execution, reference, runtime, phone, rpc, thread, inspect, exact, sourceDevice, ensure } = await hostedMainInputFixture()
  const member = { ...reference, sessionId: 'member', tabId: 'tab-member', regionId: 'region-member' }
  await writeFile(resource.motePath, serializeMoteQuickMode('', { conversation: member }))
  const key = execution.key(thread.thread.operationId)
  const saved = await phone.call('space.mote.dialogue.input.submit', thread)
  expect(saved.route).toMatchObject({ reference: member, key })
  expect(saved.input).toMatchObject({ key, persistence: 'confirmed' })
  expect(await execution.queue.inspectInput({ key })).toMatchObject({ intent: {
    admissionIntent: { kind: 'session-conversation', inputEpoch: exact.input.inputEpoch },
    source: { sourceDevice, sourceChannel: thread.thread.sourceChannel, prompt: thread.thread.prompt, authorHuman: true }
  } })
  await vi.waitFor(async () => {
    const receipt = await execution.client.inspectAgentInput({ key })
    expect(receipt, JSON.stringify(receipt?.control.waiting)).toMatchObject({ status: 'admitted' })
  }, { timeout: 5000 })
  await writeFile(resource.motePath, serializeMoteQuickMode('', { conversation: reference }))
  const observed = await rpc.call('space.mote.dialogue.input.inspect', { ...inspect, thread: true })
  expect(observed.route).toEqual(saved.route)
  expect(observed.input).toMatchObject({ key, status: 'admitted' })
  expect((await phone.call('space.mote.dialogue.input.submit', thread)).route).toEqual(saved.route)
  expect(await resource.queue.inspectInput({ key })).toBeNull()
  expect(execution.writes.map(write => write.key)).toEqual([key])
  expect(resource.writes).toEqual([])
  expect(ensure).not.toHaveBeenCalled()
  expect(runtime.started).toHaveLength(0)
})

it('Hosted Main input rejects a different target, forged device, managed Agent and revoked grant before consuming the question', async () => {
  const fixture = await hostedMainInputFixture()
  const { resource, execution, rpc, phone, exact, thread, inspect, runtime } = fixture
  const unauthorized = { credentials: resource.credentials }
  const wrongTarget = { ...thread.target, expectedResource: { ...thread.target.expectedResource, hostId: fixture.reference.hostId } }
  await expect(rpc.call('space.mote.dialogue.input.submit', { ...thread, target: wrongTarget }))
    .rejects.toMatchObject({ code: 'MOTE_MAIN_CHANGED' })
  await expect(rpc.call('space.mote.dialogue.input.submit', { ...exact,
    input: { ...exact.input, agentSessionId: 'member', expectedRun: { runId: 'run-member' } } }))
    .rejects.toMatchObject({ code: 'MOTE_MAIN_CHANGED' })
  const forged = { ...thread, thread: { ...thread.thread, sourceDevice: fixture.executionDesktop } }
  await expect(phone.call('space.mote.dialogue.input.submit', forged)).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
  await expect(rpc.call('space.mote.dialogue.input.submit', thread, unauthorized)).rejects.toMatchObject({ code: 'MANAGED_AGENT_PROMPT_FORBIDDEN' })
  await expect(rpc.call('space.mote.dialogue.input.inspect', { ...inspect, thread: true }, unauthorized))
    .rejects.toMatchObject({ code: 'MANAGED_AGENT_PROMPT_FORBIDDEN' })
  await fixture.revoke()
  await expect(phone.call('space.mote.dialogue.input.submit', exact)).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  expect(await rpc.call('space.mote.dialogue.input.inspect', { ...inspect, thread: true })).toEqual({ route: null, record: null, input: null })
  expect(fixture.ensure).not.toHaveBeenCalled()
  expect(fixture.localEnsure).not.toHaveBeenCalled()
  expect(runtime.started).toHaveLength(0)
  expect(execution.writes).toEqual([])
  expect(resource.writes).toEqual([])
})

it('Hosted Main input rechecks the device grant after the original Thread route is saved and before recovery', async () => {
  const fixture = await hostedMainInputFixture()
  const { phone, thread, rpc, inspect, runtime, execution } = fixture
  const claim = DurableAgentMuxMessageQueue.prototype.claimMoteMainInputRoute
  vi.spyOn(DurableAgentMuxMessageQueue.prototype, 'claimMoteMainInputRoute').mockImplementationOnce(async function (this: DurableAgentMuxMessageQueue, route) {
    const claimed = await claim.call(this, route)
    await fixture.revoke()
    return claimed
  })
  await expect(phone.call('space.mote.dialogue.input.submit', thread)).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  const retained = await rpc.call('space.mote.dialogue.input.inspect', { ...inspect, thread: true })
  expect(retained.route).toMatchObject({ reference: fixture.reference, operationId: inspect.operationId })
  expect(retained.input).toBeNull()
  expect(retained.record).toBeNull()
  expect(fixture.ensure).not.toHaveBeenCalled()
  expect(fixture.localEnsure).not.toHaveBeenCalled()
  expect(runtime.started).toHaveLength(0)
  expect(execution.writes).toEqual([])
})

it('Hosted Main input honors device revocation at the execution Host after preparation and before Start', async () => {
  const { execution, phone, thread, rpc, inspect, sourceDevice, runtime, revoke } = await hostedMainInputFixture()
  const prepare = execution.store.prepareResume.bind(execution.store)
  const prepared = vi.spyOn(execution.store, 'prepareResume').mockImplementationOnce(async (...args) => {
    const reservation = await prepare(...args)
    await revoke()
    return reservation
  })
  const outcome = await phone.call('space.mote.dialogue.input.submit', thread).then(value => ({ value }), error => ({ error }))
  expect(prepared).toHaveBeenCalledOnce()
  expect(runtime.started.length).toBe(0)
  if ('error' in outcome) throw outcome.error
  const held = outcome.value
  expect(held.recovery).toMatchObject({ kind: 'pending', reason: 'input-before-start', errorCode: 'CONTROL_PERMISSION_DENIED',
    launchInput: { state: 'prepared', input: { sourceDevice, submissionId: thread.thread.operationId } } })
  expect(await rpc.call('space.mote.dialogue.input.inspect', { ...inspect, thread: true })).toEqual(held)
  expect(runtime.started).toHaveLength(0)
  expect(execution.writes).toEqual([])
  expect(execution.inner.kernel.stop).not.toHaveBeenCalled()
})

it('Hosted Main input continues only a prepared post-launch question while its execution Run is live', async () => {
  const { execution, phone, thread, rpc, inspect, runtime, ensure } = await hostedMainInputFixture()
  const provider = execution.client.providers.get('codex')
  execution.client.providers.replace({ ...provider, catalog: { ...provider.catalog, promptDelivery: 'post-launch-only' } })
  const writer: { deliverPostLaunchPrompt(): Promise<boolean> } = runtime.core
  const dispatch = vi.spyOn(writer, 'deliverPostLaunchPrompt').mockResolvedValue(false)
  const held = await phone.call('space.mote.dialogue.input.submit', thread)
  expect(held.recovery).toMatchObject({ kind: 'resumed', newRun: runtime.recovered,
    launchInput: { delivery: 'post-launch', state: 'prepared', input: { submissionId: thread.thread.operationId } } })
  const first = dispatch.mock.calls.length
  expect(first).toBeGreaterThan(0)
  const observation = { ...inspect, thread: true as const }, retry = { ...thread, retryRecovery: true as const }
  expect((await rpc.call('space.mote.dialogue.input.inspect', observation)).retryRecovery).toBeUndefined()
  expect((await phone.call('space.mote.dialogue.input.inspect', observation)).retryRecovery).toBe(true)
  await phone.call('space.mote.dialogue.input.submit', thread)
  expect(dispatch).toHaveBeenCalledTimes(first)
  const resumed = await phone.call('space.mote.dialogue.input.submit', retry)
  expect(resumed.route).toEqual(held.route)
  expect(resumed.recovery?.launchInput?.key).toEqual(held.recovery!.launchInput!.key)
  expect(dispatch).toHaveBeenCalledTimes(first + 1)
  const live = await execution.client.statusAgent('primary')
  vi.spyOn(execution.client, 'statusAgent').mockResolvedValue({ ...live, run: { ...live.run, state: 'exited' } })
  expect((await phone.call('space.mote.dialogue.input.inspect', observation)).retryRecovery).toBeUndefined()
  await phone.call('space.mote.dialogue.input.submit', retry)
  expect(ensure).toHaveBeenCalledTimes(2)
  expect(dispatch).toHaveBeenCalledTimes(first + 1)
  expect(runtime.started).toHaveLength(1)
  expect(execution.writes).toEqual([])
})

it('Hosted Main input resumes the original unstarted request only after an explicit choice by its authorized device', async () => {
  const { execution, phone, thread, rpc, inspect, sourceDevice, runtime, ensure, originalEnsure } = await hostedMainInputFixture()
  const prepare = execution.store.prepareResume.bind(execution.store)
  let prepared = false
  vi.spyOn(execution.store, 'prepareResume').mockImplementationOnce(async (...args) => {
    const result = await prepare(...args)
    prepared = true
    return result
  })
  ensure.mockImplementationOnce((intent, context) => originalEnsure(intent, { ...context, assertCurrent: async () => {
    await context!.assertCurrent!()
    if (prepared) throw new AgentMuxError('Original device authority temporarily unavailable', 'CONTROL_UNAVAILABLE')
  } }))
  const held = await phone.call('space.mote.dialogue.input.submit', thread)
  expect(held.recovery).toMatchObject({ kind: 'pending', reason: 'input-before-start', errorCode: 'CONTROL_UNAVAILABLE',
    launchInput: { state: 'prepared', input: { sourceDevice, submissionId: thread.thread.operationId } } })
  const observation = { ...inspect, thread: true as const }, retry = { ...thread, retryRecovery: true as const }
  expect((await phone.call('space.mote.dialogue.input.inspect', observation)).retryRecovery).toBe(true)
  expect((await rpc.call('space.mote.dialogue.input.inspect', observation)).retryRecovery).toBeUndefined()
  expect(await rpc.call('space.mote.dialogue.input.submit', retry)).toEqual(held)
  expect(await phone.call('space.mote.dialogue.input.submit', thread)).toEqual(held)
  expect(runtime.started).toHaveLength(0)
  const accepted = await phone.call('space.mote.dialogue.input.submit', retry)
  expect(accepted.route).toEqual(held.route)
  expect(accepted.recovery?.operationId).toBe(held.recovery!.operationId)
  expect(moteThreadLaunchReceipt(accepted, thread.thread.operationId, thread.thread.prompt)?.state).toBe('launch-carried')
  expect(await phone.call('space.mote.dialogue.input.submit', retry)).toEqual(accepted)
  expect(runtime.started).toHaveLength(1)
  expect(execution.writes).toEqual([])
})

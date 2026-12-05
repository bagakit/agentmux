import { afterEach, expect, it, vi } from 'vitest'
import { spawn } from 'node:child_process'
import { join, resolve } from 'node:path'
import * as core from '@agentmux/core'
import { rpcOwnerFixture } from '../../../packages/core/test/helpers/public-rpc-owner.js'
import { objectCliEnvironment, runCompiledObjectCli } from '../../../packages/core/test/helpers/object-cli-rpc.js'
import { ContinuousProgressLoopStore } from '../src/continuous-progress-loop-store.js'
import { ContinuousProgressLoopManager } from '../src/continuous-progress-loop-manager.js'
import { createMoteInputFixture } from '../../../packages/core/test/helpers/mote-input-owner.js'
import { createHostContent } from '../src/content-owner.js'
import { createHostMoteMainReader } from '../src/mote-dialogue.js'
import { createGoalRuntime } from '../src/goal-runtime.js'
import { createMoteScheduleThreads } from '../src/mote-schedule-threads.js'
import { serializeMoteQuickMode } from '../src/mote-model.js'
import { writeFile } from 'node:fs/promises'
import { motePresenceSourceId } from '@agentmux/core/mote-preferences'
import { directoryIdentity, homeZoneId } from '../src/mote-model.js'
import { ScratchTopics } from '../src/mote-resources.js'
const closes:Array<()=>Promise<void>>=[]
afterEach(async()=>{for(const close of closes.splice(0).reverse())await close()})
it('actual schedule update CLI retains the original paused Host arrangement and exposes its exact operation receipt',async()=>{
  const f=await rpcOwnerFixture(['main'],core);closes.push(f.close)
  const manager=new ContinuousProgressLoopManager(new ContinuousProgressLoopStore(join(f.root,'loops.json')),async()=>{throw Error('No automatic input was authorized')},()=>100000,async()=>{throw Error('No due observation was requested')},{saveFutureIntent:async(loop,active)=>{await f.client.saveAgentFuturePromptIntent({agentSessionId:loop.agentSessionId,expectedRun:f.client.agentSession(loop.agentSessionId).run,intentId:loop.futureIntentId!,operationId:loop.creationOperationId!,prompt:loop.prompt,active})}})
  closes.push(()=>manager.stop())
  const server=new core.AgentMuxControlServer({socketPath:join(f.root,'schedule.sock'),schedules:manager});await server.start();closes.push(()=>server.stop())
  async function call(action:string,input:unknown){return await new Promise<any>((yes,no)=>{
    const child=spawn(process.execPath,['--experimental-transform-types','--import',resolve(import.meta.dirname,'mote-presence-node-loader.mjs'),resolve(import.meta.dirname,'../../../packages/core/src/agentmux.ts'),'--endpoint','unix:'+server.path,'schedule',action,'--data','-'],{env:objectCliEnvironment(f.root),stdio:['pipe','pipe','pipe']})
    let out='',err='';child.stdout.on('data',value=>out+=value);child.stderr.on('data',value=>err+=value);child.once('error',no);child.once('close',code=>code===0?yes(JSON.parse(out).result):no(Error(err)));child.stdin.end(JSON.stringify(input))
  })}
  const created=await call('create',{target:{hostId:'local',agentSessionId:'main',providerId:'codex',workspacePath:f.root},everyMs:60000,prompt:'Retained original private work',operationId:'cli-original-create'})
  const id=created.schedule.loopId,deadline=created.schedule.nextCheckAt
  const paused=await call('pause',{scheduleId:id,expectedRevision:created.schedule.revision,operationId:'cli-original-pause'})
  const updated=await call('update',{scheduleId:id,expectedRevision:paused.schedule.revision,operationId:'cli-original-update',scope:'future',everyMs:120000})
  expect(updated).toMatchObject({executionScope:'connected-host',diskDurability:'confirmed',schedule:{loopId:id,status:'paused',everyMs:120000,nextCheckAt:deadline}})
  expect(await call('inspect',{operationId:'cli-original-update'})).toMatchObject({schedule:{loopId:id,revision:updated.schedule.revision,lastMutation:{operationId:'cli-original-update'}}})
  expect(f.rawInput).not.toHaveBeenCalled();expect(f.inner.kernel.stop).not.toHaveBeenCalled()
})

it('reads the authenticated Session or the current Mote Calendar through the actual schedule self CLI', async () => {
  const f = await createMoteInputFixture()
  closes.push(f.close)
  const configurationPath = join(f.root, 'configuration.json')
  const content = createHostContent({ configurationPath, spatial: f.spatial })
  const role = createHostMoteMainReader({ configurationPath, spatial: f.spatial, files: content.files! })
  const runtime = createGoalRuntime({ clients: f.coreClients, checkIn: async () => ({ known: false, reason: 'No input was requested' }) })
  const manager = new ContinuousProgressLoopManager(new ContinuousProgressLoopStore(join(f.root, 'own-schedules.json')),
    async () => { throw Error('Reading must not send input') }, () => 100000, runtime.observeContinuousProgress, runtime)
  manager.setScheduleMainReader(role)
  const graph = (await f.spatial.read())!.graph
  const { spaceId, topicId, directoryPath } = graph.spaces[0]!
  const mote = { spaceId, zoneId: graph.zones[0]!.zoneId,
    expectedResource: { hostId: 'local', workspaceId: '__scratch__', workspacePath: join(f.root, 'scratch') } }
  const observe = async (target = mote) => role.roles.begin(target)(await role.readCurrentMoteMain(target))
  let readDirectories = async () => ({ moteId: topicId!, directoryPaths: [f.root] })
  manager.setMoteScheduleScope(() => readDirectories())
  manager.setMoteScheduleThreads(createMoteScheduleThreads({ path: join(f.root, 'threads.sqlite'), client: () => f.client,
    resource: async () => ({ path: directoryPath!, executors: () => [] }),
    launch: async () => { throw new Error('Reading a rule must not launch a Thread') } }))
  closes.push(() => manager.stop())
  const server = new core.AgentMuxControlServer({ socketPath: join(f.root, 'schedule-self.sock'), coreClients: f.coreClients, schedules: manager })
  await server.start()
  closes.push(() => server.stop())
  const endpoint = { transport: 'unix' as const, path: server.path }
  const person = await core.connectAgentMuxRpc({ endpoint })
  const original = await core.connectAgentMuxRpc({ endpoint, credentials: { agentSessionId: 'primary', capability: f.capability } })
  closes.push(() => { person.dispose(); original.dispose() })
  const target = (agentSessionId: string) => ({ hostId: 'local', agentSessionId, workspacePath: f.root, providerId: 'codex' })
  const create = async (id: string, next: number, owner = person, managedSource?: { sourceId: string; revision: string }) =>
    (await owner.call('schedule.create', { target: target(id), operationId: id + '-' + next, everyMs: next,
      prompt: 'Original arrangement for ' + id, ...(managedSource ? { managedSource } : {}) })).schedule
  const primary = await create('primary', 120000)
  const member = await create('member', 60000, original)
  const stranger = await create('stranger', 240000)
  const heartbeat = await create('primary', 180000, person, { sourceId: motePresenceSourceId({ hostId: 'local', moteId: topicId! }), revision: 'original-care' })
  const localWork = (await person.call('schedule.create', { mote: { target: mote }, prompt: 'Original Mote work', operationId: 'mote-rule',
    everyMs: 300000 })).schedule
  expect(member.createdByAgent).toEqual({ hostId: 'local', agentSessionId: 'primary' })
  const command = (id?: string) => runCompiledObjectCli(['--endpoint', 'unix:' + server.path, 'schedule', 'list', '--self'],
    objectCliEnvironment(f.root, id ? { AGENTMUX_AGENT_SESSION_ID: id, AGENTMUX_AGENT_CAPABILITY: f.capability } : {}))
  const own = async (id: string): Promise<core.ScheduleResultMap['schedule.list']> => {
    const result = await command(id)
    expect(result.code, result.stdout + result.stderr).toBe(0)
    return JSON.parse(result.stdout).result
  }
  const only = (result: core.ScheduleResultMap['schedule.list']) => result.schedules.map(item => item.loopId)
  const cold = await own('member')
  expect(cold.selfScope).toEqual({ target: target('member'), issue: expect.any(String) })
  expect(only(cold)).toEqual([member.loopId])
  role.roles.setTargets([{ target: mote, mapping: topicId! }])
  await observe()
  const worker = await own('member')
  expect(worker.selfScope).toEqual({ target: target('member') })
  expect(only(worker)).toEqual([member.loopId])
  const calendar = await own('primary')
  expect(calendar.selfScope).toEqual({ target: target('primary'), mote })
  expect(calendar.moteScope).toMatchObject({ status: 'confirmed' })
  expect(only(calendar)).toEqual([member.loopId, primary.loopId, heartbeat.loopId, stranger.loopId, localWork.loopId])
  const remoteCare = { ...heartbeat, hostId: 'another-execution-host' }
  const coreList = await person.call('schedule.list', { mote })
  expect(core.validateScheduleRpcResult('schedule.list', { ...coreList, schedules: [remoteCare] }, { mote }).schedules).toEqual([remoteCare])
  expect(new Set(only(calendar))).toEqual(new Set(only(await person.call('schedule.list', { mote }))))
  expect(await original.call('schedule.list', { self: true })).toEqual(calendar)
  const firstPage = await original.call('schedule.list', { self: true, limit: 1 })
  expect(only(firstPage)).toEqual([primary.loopId])
  expect(firstPage.nextCursor).toBeDefined()
  const continuation = { self: true as const, cursor: firstPage.nextCursor! }
  expect(only(await original.call('schedule.list', continuation))).toEqual(only(calendar).filter(id => id !== primary.loopId))
  const denied = await command()
  expect(denied.code).toBe(1)
  expect(JSON.parse(denied.stderr)).toMatchObject({ ok: false, operation: 'schedule.list', error: { code: 'MANAGED_AGENT_CONTEXT_REQUIRED' } })

  const roleFor = (id: string) => serializeMoteQuickMode('', { conversation: {
    hostId: 'local', sessionId: id, displayWorkspaceId: '__scratch__', groupId: 'group', tabId: 'tab-' + id, regionId: 'region-' + id
  } })
  const originalDirectories = readDirectories
  readDirectories = async () => {
    await writeFile(f.motePath, roleFor('member'))
    return originalDirectories()
  }
  const crossedHandover = await own('primary')
  expect(crossedHandover.selfScope).toEqual({ target: target('primary'), issue: expect.stringContaining('changed') })
  expect(only(crossedHandover)).toEqual([primary.loopId, heartbeat.loopId])
  readDirectories = originalDirectories
  // A retained role continues without a display occurrence.
  const current = (await f.spatial.read())!
  await f.spatial.commit({ expectedRevision: current.revision, graph: { ...current.graph, layouts: {} } })
  role.roles.invalidate(mote)
  await observe()
  const newMain = await own('member')
  expect(newMain.selfScope).toEqual({ target: target('member'), mote })
  expect(only(newMain)).toEqual(only(calendar))
  await expect(original.call('schedule.list', continuation)).rejects.toMatchObject({ code: 'SCHEDULE_LIST_SCOPE_CHANGED' })
  const oldMain = await own('primary')
  expect(oldMain.selfScope).toEqual({ target: target('primary') })
  expect(only(oldMain)).toEqual([primary.loopId, heartbeat.loopId])
  readDirectories = async () => { throw new Error('The exact directory is temporarily unavailable.') }
  const partial = await own('member')
  expect(partial).toMatchObject({ selfScope: { mote }, moteScope: { status: 'unconfirmed' } })
  expect(only(partial)).toEqual([localWork.loopId])
  const secondHome = await new ScratchTopics().ensureMote({ id: '__scratch__', hostId: 'local', name: 'Private', path: mote.expectedResource.workspacePath }, 'view:second-private-mote')
  const otherSpace = directoryIdentity('local', secondHome.identityDirectoryPath!)
  const otherZone = homeZoneId(otherSpace)
  const other = { ...mote, spaceId: otherSpace, zoneId: otherZone }
  await writeFile(join(secondHome.physicalDirectoryPath!, 'MOTE.md'), roleFor('member'))
  const roleGraph = (await f.spatial.read())!
  await f.spatial.commit({ expectedRevision: roleGraph.revision, graph: {
    ...roleGraph.graph,
    spaces: [...roleGraph.graph.spaces, { ...graph.spaces[0]!, spaceId: otherSpace, topicId: secondHome.id, directoryPath: secondHome.physicalDirectoryPath! }],
    zones: [...roleGraph.graph.zones, { ...graph.zones[0]!, zoneId: otherZone, directoryPath: secondHome.physicalDirectoryPath! }],
    bindings: [...roleGraph.graph.bindings, { spaceId: otherSpace, zoneId: otherZone }]
  } })
  role.roles.setTargets([{ target: mote, mapping: topicId! },
    { target: other, mapping: secondHome.id }])
  const originalRead = content.files!.read
  let release!: () => void
  const held = new Promise<void>(done => { release = done })
  const reads = vi.spyOn(content.files!, 'read').mockImplementation(async (...args) => {
    if (args[0].spaceId === other.spaceId) await held
    return originalRead(...args)
  })
  const observation = observe(other)
  try {
    const exact = await own('stranger')
    expect(exact.selfScope).toEqual({ target: target('stranger'), issue: expect.any(String) })
    expect(only(exact)).toEqual([stranger.loopId])
    const withGap = await own('member')
    expect(withGap.selfScope).toEqual({ target: target('member'), mote, issue: expect.any(String) })
    expect(reads.mock.calls.filter(([query]) => query.spaceId === other.spaceId)).toHaveLength(1)
    readDirectories = async () => {
      release()
      await observation
      return originalDirectories()
    }
    const duringChange = await own('member')
    expect(duringChange.selfScope).toEqual({ target: target('member'), issue: expect.stringContaining('scope changed') })
    expect(only(duringChange)).toEqual([member.loopId])
  } finally {
    release()
    await observation
    reads.mockRestore()
  }
  const ambiguous = await own('member')
  expect(ambiguous.selfScope).toEqual({ target: target('member'), issue: expect.stringContaining('multiple Motes') })
  expect(only(ambiguous)).toEqual([member.loopId])
  await writeFile(join(secondHome.physicalDirectoryPath!, 'MOTE.md'), roleFor('stranger'))
  role.roles.invalidate(other)
  await observe(other)
  await writeFile(join(directoryPath!, 'MOTE.md'), '---\nversion: invalid\n---\n')
  role.roles.invalidate(mote)
  const unknown = await own('member')
  expect(unknown.selfScope).toEqual({ target: target('member'), issue: expect.any(String) })
  expect(only(unknown)).toEqual([member.loopId])
  expect(f.rawInput).not.toHaveBeenCalled()
})

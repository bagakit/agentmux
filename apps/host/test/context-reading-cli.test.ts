import { fixtureDay } from '../../../test/fixture-values.mjs'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { createConnectionServices } from '@agentmux/connectors'
import { AgentMuxControlServer, connectAgentMuxRpc, type UserContextChannel, type UserContextParamsMap,
  type UserContextResultMap } from '@agentmux/core'
import { AgentMuxNotesStorage } from '@agentmux/core/notebook-store'
import { createMoteInputFixture } from '../../../packages/core/test/helpers/mote-input-owner.js'
import { objectCliEnvironment } from '../../../packages/core/test/helpers/object-cli-rpc.js'
import { runSourceObjectCli } from '../../../packages/core/test/helpers/source-object-cli.js'
import { createHostContent } from '../src/content-owner.js'
import { createHostContext } from '../src/context/index.js'
import { deliverContinuousProgress } from '../src/continuous-progress-delivery.js'
import { ContinuousProgressLoopManager } from '../src/continuous-progress-loop-manager.js'
import { ContinuousProgressLoopStore } from '../src/continuous-progress-loop-store.js'
import { createGoalRuntime } from '../src/goal-runtime.js'
import { createHostMoteChat } from '../src/mote-chat.js'
import { createHostMoteMainReader } from '../src/mote-dialogue.js'
import { createHostMotePresence } from '../src/mote-presence.js'

const source = { adapterId: 'example', accountId: 'person', channelId: 'design' }
const ref = { subscriptionId: 'design-review' }
const loader = new URL('../../../packages/core/test/fixtures/agent-takeover-source-loader.mjs', import.meta.url)
type ContextCliMethod = 'context.sources' | 'context.item' | 'context.history' | 'context.events' | 'context.resolve' | 'context.search' | 'context.scan' | 'context.commit-scan'

async function privateMainFixture(display?: Pick<UserContextChannel, 'messageParts' | 'structuredParts' | 'inlineReactions' | 'messagePresentation'>) {
  const owner = await createMoteInputFixture()
  onTestFinished(owner.close)
  const { root, spatial, coreClients } = owner
  const configurationPath = join(root, 'configuration.json')
  const target = { ...owner.graph.bindings[0]!, expectedResource: {
    hostId: 'local', workspaceId: '__scratch__', workspacePath: join(root, 'scratch')
  } }
  const content = createHostContent({ configurationPath, spatial,
    storage: new AgentMuxNotesStorage(join(root, 'notes-location.json'), join(root, 'notes')) })
  const files = content.files!
  const main = createHostMoteMainReader({ configurationPath, spatial, files })
  const unexpected = vi.fn((): never => { throw Error('Unexpected dispatch during context reading') })
  const connections = await createConnectionServices({ directory: join(root, 'connections'), adapters: [],
    bindings: { spatial, checkpoint: unexpected }, moteChat: createHostMoteChat({ configurationPath, spatial, runtime: unexpected }) })
  onTestFinished(() => connections.close())
  const collect = vi.fn<UserContextChannel['collect']>(async (_source, _cursor, current) => {
    await current()
    return { cursor: 'done', more: false, events: [
      { id: 'proposal', at: 1, kind: 'text', senderId: 'artist', text: '海报用蓝色底图' },
      { id: 'reply', at: 2, kind: 'text', senderId: 'editor', text: '同意', parentId: 'proposal' },
      { id: 'other', at: 3, kind: 'text', senderId: 'writer', text: '新文案' }
    ] }
  })
  const context = createHostContext({ path: join(root, 'context.sqlite'), configurationPath, main,
    agentAudience: async () => connections, channels: [{ adapterId: source.adapterId, account: async () => source.accountId,
      capabilities: display?.inlineReactions ? ['history', 'automation', 'message-reactions'] : ['history', 'automation'], collect, send: unexpected, ...display }] })
  onTestFinished(() => context.close())
  owner.idle()
  const provider = owner.client.providers.get('codex')
  owner.client.providers.replace({ ...provider, observeSessionStatus: async observer => {
    observer.onStatus({ recordId: 'prior', sequence: 1, nativeTurnId: 'prior', state: 'done',
      endReason: 'completed', nativeObservedAt: Date.now() })
    return { dispose() {} }
  } })
  await vi.waitFor(async () => expect((await owner.client.statusAgent('primary')).observation.semantic).toBe('idle'))
  let now = 1
  const runtime = createGoalRuntime({ clients: coreClients, checkIn: unexpected })
  const schedules = new ContinuousProgressLoopManager(new ContinuousProgressLoopStore(join(root, 'loops.json')),
    (...args) => deliverContinuousProgress(runtime, ...args), () => now, runtime.observeContinuousProgress, runtime)
  onTestFinished(() => schedules.stop())
  const server = new AgentMuxControlServer({ socketPath: join(root, 'reading.sock'), coreClients,
    schedules, userContext: context.owner, automationHooks: context.automationHooks })
  await server.start()
  onTestFinished(() => server.stop())
  const endpoint = { transport: 'unix' as const, path: server.path }
  const user = await connectAgentMuxRpc({ endpoint })
  onTestFinished(() => user.dispose())
  function run<Method extends ContextCliMethod>(method: Method, input: UserContextParamsMap[Method], session?: string) {
    const env = objectCliEnvironment(root, { HOME: root, TMPDIR: root, NODE_OPTIONS: '--experimental-transform-types --no-warnings',
      ...(session && { AGENTMUX_AGENT_SESSION_ID: session, AGENTMUX_AGENT_CAPABILITY: owner.capability }) })
    return runSourceObjectCli(['--endpoint', 'unix:' + server.path, ...method.split('.'), '--input', '-'],
      env, JSON.stringify(input), 30_000, loader)
  }
  async function cli<Method extends ContextCliMethod>(method: Method, input: UserContextParamsMap[Method], session?: string): Promise<UserContextResultMap[Method]> {
    const reply = await run(method, input, session)
    expect(reply.code, reply.stderr + reply.stdout).toBe(0)
    const envelope = JSON.parse(reply.stdout)
    expect(envelope).toMatchObject({ ok: true, operation: method })
    return envelope.result
  }
  const check = async (at: number) => {
    now = at
    await schedules.check(now)
  }
  return { owner, target, configurationPath, files, main, schedules, context, check, endpoint, cli, run, user, collect, unexpected }
}

async function heartbeatFixture(display?: Parameters<typeof privateMainFixture>[0]) {
  const { owner, target, configurationPath, files, main, schedules, context, check, endpoint, cli, run, user, collect, unexpected } =
    await privateMainFixture(display)
  const { spatial, coreClients } = owner
  await user.call('context.source', { source, enabled: true, retention: 'full' })
  await user.call('context.subscribe', { ...ref, target, source, userId: 'local' })
  await user.call('automation.hook', { ...ref, target, enabled: true })
  expect((await user.call('context.events', ref)).events).toEqual([])

  const presence = createHostMotePresence({ configurationPath, spatial, files, main, schedules,
    clients: coreClients, contextHeartbeat: context.heartbeat })
  onTestFinished(() => presence.dispose())
  await presence.start()
  await check(1)
  const original = presence.read(target)
  expect(original).toMatchObject({ status: 'active', schedule: { agentSessionId: 'primary' } })
  await check(original.schedule!.nextCheckAt)
  await check(original.schedule!.nextCheckAt + 1)
  const sent = schedules.inspectLoop(original.schedule!.loopId)!
  expect(sent, sent.lastDecision).toMatchObject({ lastOutcome: 'sent', lastInputRef: { inputKey: { agentSessionId: 'primary' } } })
  const { agentSessionId, submissionId } = sent.lastInputRef!.inputKey
  await vi.waitFor(async () => {
    const history = await user.call('automation.history', { target, ...ref, from: 0, to: Number.MAX_SAFE_INTEGER })
    expect(history.events).toMatchObject([{ ...ref, scheduleId: sent.loopId, submissionId, through: 3 }])
  })
  const agent = await connectAgentMuxRpc({ endpoint, credentials: { agentSessionId, capability: owner.capability } })
  onTestFinished(() => agent.dispose())

  return { cli, run, agentSessionId, user, agent, collect, unexpected }
}

it('delivers Personal timeline to the private Main and saves the report on that original scheduled input', async () => {
  const { owner, main, target, schedules, context, endpoint, user, check, unexpected, collect, cli } = await privateMainFixture()
  const moteId = owner.graph.spaces[0]!.topicId!
  main.roles.setTargets([{ target, mapping: moteId }])
  main.roles.begin(target)(await main.readCurrentMoteMain(target))
  schedules.setScheduleMainReader(main, context.qualifyMain)
  schedules.setMoteScheduleScope(async () => ({ moteId, directoryPaths: [owner.root] }))
  const connect = async (agentSessionId: string) => {
    const rpc = await connectAgentMuxRpc({ endpoint, credentials: { agentSessionId, capability: owner.capability } })
    onTestFinished(() => rpc.dispose())
    return rpc
  }
  const agent = await connect('primary')
  const member = await connect('member')
  const role = (await agent.call('schedule.list', { self: true })).selfScope!
  expect(role).toMatchObject({ target: { agentSessionId: 'primary' }, mote: target })
  expect(role.issue).toBeUndefined()
  expect((await member.call('schedule.list', { self: true })).selfScope?.mote).toBeUndefined()
  const catalog = await user.call('schedule.catalog', {})
  const entry = catalog.definitions.find(value => value.reference.scheduleId === 'personal-trajectory')!
  expect(entry).toMatchObject({ source: 'official', defaultTiming: { everyMs: 86_400_000 } })
  // The production Host normally converts direct arrangements to work Threads.
  const chooseThread = vi.fn(async () => target)
  schedules.setOriginalScheduleSpaceReader(chooseThread)
  await expect(user.call('schedule.subscribe', { operationId: 'wrong-main', definition: entry.reference,
    target: { ...role.target, agentSessionId: 'member' } })).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  await expect(user.call('schedule.subscribe', { operationId: 'wrong-thread', definition: entry.reference,
    mote: { target } })).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  const subscribing = user.call('schedule.subscribe', {
    operationId: 'timeline-direct', definition: entry.reference, target: role.target
  })
  await expect(subscribing).resolves.toMatchObject({ schedule: { agentSessionId: role.target.agentSessionId }, diskDurability: 'confirmed' })
  const { schedule } = await subscribing
  expect(chooseThread).not.toHaveBeenCalled()
  expect(schedule.threadSpace).toBeUndefined()
  expect(await agent.call('context.ls', { target })).toEqual({ subscriptions: [], next: null })
  expect(collect).not.toHaveBeenCalled()
  expect(owner.writes).toHaveLength(0)
  // A new grant can appear after subscribing. A completed Main review must
  // leave the newly visible historical records available to this work.
  await user.call('context.subscribe', { ...ref, target, source, userId: 'local' })
  await user.call('context.sync', ref)
  await agent.call('context.review', { ...ref, sequence: 3 })
  await check(schedule.nextCheckAt)
  await check(schedule.nextCheckAt + 1)
  const sent = schedules.inspectLoop(schedule.loopId)!
  expect(sent, sent.lastDecision).toMatchObject({ lastOutcome: 'sent', lastInputRef: { inputKey: { agentSessionId: 'primary' } } })
  expect(owner.writes).toHaveLength(1)
  const wire = owner.writes[0]!.wire
  expect(wire).toContain('amux schedule list --self')
  expect(wire).toContain('amux context scan --input -')
  expect(wire).toContain('amux context commit-scan --input -')
  expect(wire).toContain('amux schedule result publish')
  expect(wire).toContain('personal-trajectory')
  expect(wire).toContain('observations')
  const { inputKey } = sent.lastInputRef!
  const reference = { scheduleId: schedule.loopId, occurrenceAt: schedule.nextCheckAt,
    inputOperationId: inputKey.attemptId ?? inputKey.submissionId }
  const scan = { ...ref, stream: entry.reference.scheduleId, limit: 2 }
  await expect(member.call('context.scan', scan)).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  const page = await cli('context.scan', scan, role.target.agentSessionId)
  expect(page).toMatchObject({ subscription: { pending: false, reviewed: 3 }, progress: 0, next: 2,
    events: [{ id: 'proposal' }, { id: 'reply' }], contexts: [{ sequence: 1 }, { sequence: 2 }] })
  const last = await agent.call('context.scan', { ...scan, after: page.next! })
  expect(last).toMatchObject({ progress: 0, next: null, events: [{ id: 'other' }] })
  const report = { reference, result: { kind: 'summary' as const,
    summary: 'The designer proposed a blue background and the editor agreed. No decision is attributed to the account holder.',
    sources: [ref.subscriptionId + '/1-3'], observations: [
      { day: fixtureDay(20797), kind: 'inference' as const, text: 'The person may be reviewing the palette.', sources: [ref.subscriptionId + '/1-3'] }
    ] } }
  await expect(member.call('schedule.result.publish', report)).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  const published = await agent.call('schedule.result.publish', report)
  expect(published).toMatchObject({ diskDurability: 'confirmed', record: {
    ...report, author: { agentSessionId: 'primary' }, definition: entry.reference
  } })
  await expect(member.call('schedule.result.read', reference)).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  expect(await agent.call('schedule.result.read', reference)).toEqual({ record: published.record })
  expect(await user.call('schedule.result.read', reference)).toEqual({ record: published.record })
  const filter = { scheduleId: schedule.loopId, from: fixtureDay(20797), to: fixtureDay(20797) }
  await expect(member.call('schedule.timeline', filter)).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  await expect(agent.call('schedule.timeline', {})).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  const ledger = await user.call('schedule.timeline', {})
  expect(ledger.entries).toEqual([{ ...report.result.observations[0], reference, publishedAt: published.record.publishedAt, index: 0 }])
  expect(await agent.call('schedule.timeline', filter)).toEqual(ledger)
  const env = objectCliEnvironment(owner.root, { HOME: owner.root, TMPDIR: owner.root, NODE_OPTIONS: '--experimental-transform-types --no-warnings' })
  const result = await runSourceObjectCli(['--endpoint', 'unix:' + endpoint.path, 'schedule', 'timeline', '--data', '-'],
    env, JSON.stringify(filter), 30_000, loader)
  expect(result.code, result.stderr + result.stdout).toBe(0)
  expect(JSON.parse(result.stdout)).toMatchObject({ ok: true, operation: 'schedule.timeline', result: ledger })
  expect((await agent.call('context.scan', scan)).progress).toBe(0)
  expect(await cli('context.commit-scan', page.receipt!, role.target.agentSessionId)).toMatchObject({ through: 2 })
  expect(await agent.call('context.commit-scan', last.receipt!)).toMatchObject({ through: 3 })
  expect(await agent.call('context.scan', scan)).toMatchObject({
    progress: 3, events: [], receipt: null, subscription: { reviewed: 3 }
  })
  main.roles.setTargets([])
  await check(schedule.nextCheckAt + 86_400_000)
  expect(schedules.inspectLoop(schedule.loopId)).toMatchObject({ status: 'active',
    lastDecision: expect.stringContaining('private Main or its audience is unconfirmed') })
  expect(owner.writes).toHaveLength(1)
  await expect(agent.call('schedule.timeline', filter)).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  expect(await user.call('schedule.timeline', {})).toEqual(ledger)
  expect(collect).toHaveBeenCalledOnce()
  expect(unexpected).not.toHaveBeenCalled()
})

it('reads the delivered private Main heartbeat through the original Session CLI without reviewing the subscription', async () => {
  const { cli, run, agentSessionId, user, agent, collect, unexpected } = await heartbeatFixture()
  const request = { ...ref, after: 1, limit: 1 }
  const page = await cli('context.events', { ...request, withContext: true }, agentSessionId)
  expect(page.events).toMatchObject([{ sequence: 2, id: 'reply', text: '同意' }])
  expect(page.next).toBe(2)
  expect(page.contexts).toMatchObject([{ ...ref, sequence: 2, source, read: 'full', items: [
    { relation: 'anchor', sequence: 2, text: '同意' },
    { relation: 'parent', sequence: 1, text: '海报用蓝色底图' }
  ] }])
  const address = { subscriptionId: page.subscription.subscriptionId, sequence: page.events[0]!.sequence }
  expect(await cli('context.resolve', address, agentSessionId)).toEqual(page.contexts![0])
  const search = await cli('context.search', { sources: 'all', text: '蓝色' })
  expect(search.items).toMatchObject([{ ref: { source, sequence: 1 }, field: 'body', snippet: '海报用蓝色底图' }])
  const plain = await agent.call('context.events', request)
  expect(plain).not.toHaveProperty('contexts')
  expect(plain.events).toMatchObject([{ sequence: 2, parentId: 'proposal' }])
  expect(await cli('context.events', request)).toEqual(plain)
  const denied = await run('context.events', { ...request, withContext: true }, 'member')
  expect(denied.code).toBe(1)
  expect(denied.stdout).toBe('')
  expect(JSON.parse(denied.stderr)).toMatchObject({ ok: false, error: { code: 'CONTROL_PERMISSION_DENIED' } })
  expect(await user.call('context.events', ref)).toMatchObject({
    subscription: { reviewed: 0, pending: true }, events: [{ sequence: 1 }, { sequence: 2 }, { sequence: 3 }]
  })
  expect(collect).toHaveBeenCalledOnce()
  expect(unexpected).not.toHaveBeenCalled()
})

it('negotiates column groups on the personal CLI and keeps detailed reads flat on the same archive', async () => {
  const { cli, user, collect, unexpected } = await heartbeatFixture({
    structuredParts:true,
    messagePresentation: event => event.id === 'proposal' ? {kind:'card',headerSize:0,tone:'teal'} : undefined,
    messageParts(event, format) {
      if (event.id !== 'proposal') return
      return format === 'structured' ? [
        {kind:'columns',sizes:[1,1],weights:[2,1]},
        {kind:'text',text:'海报',style:{role:'title',level:2}},
        {kind:'text',text:'用蓝色底图',style:{role:'tag',tone:'teal'}}
      ] : [{kind:'text',text:event.text}]
    }
  })
  const page = await cli('context.sources',{source,rich:'structured',includeCapabilities:true})
  expect(page.sources[0]!.capabilities).toEqual(expect.arrayContaining(['history', 'automation']))
  expect((await cli('context.sources',{source})).sources[0]).not.toHaveProperty('capabilities')
  const rich = page.sources[0]!.canReadRichHistory!
  expect(rich).toBe('structured')
  const item = await cli('context.item',{source,sequence:1,rich})
  expect(item.event.text).toBe('海报用蓝色底图')
  expect(item.parts).toMatchObject([{kind:'columns',sizes:[1,1],weights:[2,1]},
    {style:{role:'title',level:2}}, {style:{role:'tag',tone:'teal'}}])
  const read = {source,recent:true,bodies:true,order:'sent',referencesOf:2} as const
  expect(item).not.toHaveProperty('presentation')
  const card = await cli('context.item',{source,sequence:1,rich,presentation:true})
  expect(card.presentation).toEqual({kind:'card',headerSize:0,tone:'teal'})
  const history = await cli('context.history',{...read,rich,presentation:true})
  expect(history.events.find(row => row.sequence === 1)?.presentation).toEqual(card.presentation)
  expect(history.events.find(row => row.sequence === 1)?.parts).toEqual(item.parts)
  const previous = await user.call('context.history',{...read,rich:'detailed'})
  expect(previous.events.find(row => row.sequence === 1)?.parts).toEqual([{kind:'text',text:item.event.text}])
  expect(collect).toHaveBeenCalledOnce()
  expect(unexpected).not.toHaveBeenCalled()
})

it('reads saved reactions over the local CLI without publishing them to a subscribed reader', async () => {
  const { cli, user, agent, agentSessionId, collect, unexpected } = await heartbeatFixture({ inlineReactions: true })
  const groups = [{ messageId: 'proposal', reactions: [{ key: 'wave', label: 'Wave', emoji: '👋', count: 2 }] }]
  collect.mockImplementationOnce(async (_source, _cursor, current, _signal, options) => {
    await current()
    return { cursor: 'personal', more: false, events: [
      { id: 'proposal', at: 1, kind: 'text', senderId: 'artist', text: '海报用蓝色底图' }
    ], ...(options?.reactions && { reactions: groups }) }
  })
  await user.call('context.collect', { source })
  const request = { source, recent: true, bodies: true, rich: 'structured' } as const
  const personal = await cli('context.history', { ...request, reactions: true })
  expect(personal.reactions).toEqual(groups)
  expect(await user.call('context.history', request)).not.toHaveProperty('reactions')
  await expect(agent.call('context.history', { ...request, reactions: true })).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  const shared = await cli('context.events', { ...ref, withContext: true }, agentSessionId)
  expect(shared.events.some(event => event.id === 'proposal')).toBe(true)
  expect(JSON.stringify(shared)).not.toContain('Wave')
  expect(collect).toHaveBeenCalledTimes(2)
  expect(unexpected).not.toHaveBeenCalled()
})

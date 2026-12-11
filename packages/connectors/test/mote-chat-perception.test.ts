import { afterEach, expect, it, vi } from 'vitest'
import type { DatabaseSync } from 'node:sqlite'
import type { RoomBinding } from '@agentmux/core/connections'
import { createWorkspaceLayout, createWorkbenchViewLayout } from '@agentmux/core/spatial-layout'
import { MoteChatStore, type MoteChatGenerationRow } from '../src/mote-chat-store.js'
import { ingressFixture } from './fixtures/ingress.js'
import { config } from './fixtures/room-binding.js'
import { moteChatJourneyFixture as journey } from './fixtures/mote-chat-journey.js'
import { objectCliEnvironment, runCompiledObjectCli } from '../../core/test/helpers/object-cli-rpc.js'
import type { MoteGroupReplyMode } from '@agentmux/core/mote-chat'
import { renderAmuxProtocol } from '@agentmux/core/amux-protocol'

const cleanup: Array<() => Promise<void>> = []
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close() })
type Journey = Awaited<ReturnType<typeof journey>>

/** A real Core Agent shown in one Region; `zone` null places it outside every Mote zone. */
async function placedAgent(f: Journey, id: string, zone: string | null, existing?: string) {
  const agentSessionId = existing ?? (await f.client.createAgent({ agentSessionId: id, createOperationId: `create-${id}`, providerId: 'claude', executorId: 'claude',
    workspacePath: f.topic.physicalDirectoryPath!, injectAgentMuxGuide: false })).agentSessionId
  const current = (await f.spatial.read())!, tabId = `${id}-tab`, regionId = `${id}-region`
  const graph = { ...current.graph,
    zones: zone === 'outside' ? [...current.graph.zones, { zoneId: 'outside', workspaceId: f.workspace.id, kind: 'directory' as const, hostId: 'local', directoryPath: f.workspace.path, branch: null }] : current.graph.zones,
    tabs: [...current.graph.tabs, { tabId, zoneId: zone, workspaceId: f.workspace.id, name: null, regionIds: [regionId] }],
    regions: [...current.graph.regions, { tabId, regionId, kind: 'agent' as const, agentSessionId, runId: null, execution: { hostId: 'local', cwd: f.topic.physicalDirectoryPath! } }],
    layouts: { ...current.graph.layouts, [f.workspace.id]: createWorkspaceLayout('group', [...current.graph.tabs.map(tab => tab.tabId), tabId]) },
    tabLayouts: { ...current.graph.tabLayouts, [tabId]: createWorkbenchViewLayout(regionId) } }
  await f.spatial.commit({ expectedRevision: current.revision, graph })
  const call = f.start.mock.calls.find(([input]) => input.env?.AGENTMUX_AGENT_SESSION_ID === agentSessionId)
  return { agentSessionId, capability: call![0].env!.AGENTMUX_AGENT_CAPABILITY! }
}
const refused = async (f: Journey, ...args: Parameters<Journey['cliRaw']>) => {
  const result = await f.cliRaw(...args)
  expect(result.code).not.toBe(0)
  return result.stdout + result.stderr
}

it('keeps a settled Mote group receipt out of ordinary capture recovery across a reopen', async () => {
  const f = await journey(0, 60_000, 'headless', false, 'grok', undefined, undefined, 'signed-room')
  expect(await f.wire.post({ ...f.message('recovery', f.creator), roomKey: 'group/original', nativeKind: 'group', addressing: 'mention' })).toBe(202)
  const original = await f.claimed('recovery')
  expect(original.group?.mote).toBeDefined()
  expect(original.group?.target?.agentSessionId).toBe(original.input!.agentSessionId)
  const read = () => f.services.ingress!.inspect({ ingressId: original.ingressId })
  await vi.waitFor(async () => expect(['admitted', 'terminal-confirmed', 'launch-carried']).toContain((await read()).inputReceipt?.status), { timeout: 8_000 })
  const ref = (await read()).inputReceipt!.ref
  const candidates = () => {
    const { ingressIds, recordingIds = [] } = f.services.ingress!.received(original.connectionId)
    return [...ingressIds, ...recordingIds]
  }
  expect(candidates()).not.toContain(original.ingressId)
  await f.restart()
  expect(candidates()).not.toContain(original.ingressId)
  expect((await read()).inputReceipt!.ref).toEqual(ref)
  expect((await read()).ingress?.input).toEqual(original.input)
  expect(f.start).toHaveBeenCalledOnce()
})

it('routes authorized group requests into one durable Mote Thread and publishes the answer to its original room', async () => {
  const f = await journey(0, 1, 'headless', false, 'claude', undefined, undefined, 'signed-room')
  const message = (id: string, roomKey = 'group/original', actor = f.creator, addressing: 'response' | 'broadcast' | 'mention' = 'mention') =>
    ({ ...f.message(id, actor), roomKey, nativeKind: 'group' as const, addressing })
  expect(await f.wire.post(message('ambient', 'group/original', f.creator, 'broadcast'))).toBe(202)
  expect(await f.wire.post(message('denied', 'group/original', f.guest))).toBe(202)
  await vi.waitFor(async () => {
    const records = await f.records()
    expect(records.find(row => row.externalMessageId === 'message/ambient')?.state).toBe('refused')
    expect(records.find(row => row.externalMessageId === 'message/denied')).toMatchObject({ state: 'refused', code: 'INGRESS_ACTOR_NOT_AUTHORIZED' })
  })
  expect(f.start).not.toHaveBeenCalled()

  const first = message('group-first', 'group/original', f.creator, 'mention'), concurrent = message('group-second')
  expect(await Promise.all([f.wire.post(first), f.wire.post(concurrent), f.wire.post(first)])).toEqual([202, 202, 202])
  const left = await f.claimed('group-first'), right = await f.claimed('group-second')
  const session = left.input!.agentSessionId
  expect(right.input!.agentSessionId).toBe(session)
  expect(f.start).toHaveBeenCalledTimes(1)
  expect((await f.records()).filter(record => record.externalMessageId === 'message/group-first')).toHaveLength(1)
  expect(await f.sdk.call('space.mote.chat.history', { target: f.target, conversationKind: 'group' })).toMatchObject({ generations: [{ agentSessionId: session, externalConversationId: first.roomKey, conversationKind: 'group' }], next: null })
  expect(await f.cli('history', { target: f.target, conversationKind: 'group' })).toMatchObject({ generations: [{ agentSessionId: session, externalConversationId: first.roomKey }], next: null })
  expect(await f.sdk.call('space.mote.chat.history', { target: f.target })).toEqual({ generations: [], next: null })
  await f.reply(session, 'mote-group-original-answer', 'Answer for the original group')
  await vi.waitFor(() => expect(f.wire.effects).toContainEqual(expect.objectContaining({ room: first.roomKey, text: 'Answer for the original group' })), { timeout: 5_000 })
  const diagnostic = await f.cli('diagnose', { target: f.target, conversationKind: 'group' })
  expect(diagnostic.incoming.rows).toContainEqual(expect.objectContaining({ state: 'refused', code: 'INGRESS_ACTOR_NOT_AUTHORIZED' }))
  expect(diagnostic.publications).toHaveLength(1)

  await f.restart()
  expect(await f.wire.post(message('group-after-reopen'))).toBe(202)
  expect((await f.claimed('group-after-reopen')).input!.agentSessionId).toBe(session)
  expect(await f.wire.post(message('separate-group', 'group/separate'))).toBe(202)
  expect((await f.claimed('separate-group')).input!.agentSessionId).not.toBe(session)
  expect(f.start).toHaveBeenCalledTimes(2)
  expect(await f.sdk.call('connection.application.access.configure', { operationId: 'group-member-input', grantId: 'original-group-member',
    connectionId: 'original-bot', expectedConnectionRevision: 1, expectedRevision: null, actor: f.guest, state: 'active', capabilities: ['input'] })).toMatchObject({ state: 'applied' })
  expect(await f.wire.post(message('group-member-request', first.roomKey, f.guest))).toBe(202)
  expect((await f.claimed('group-member-request')).input).toMatchObject({ agentSessionId: session, author: { grantSource: 'application', grantId: 'original-group-member' } })
  expect(f.start).toHaveBeenCalledTimes(2)
  const { configuration } = await f.cli('inspect', { target: f.target })
  const changeGroups = (enabled: boolean, expectedRevision: number) => f.cli('configure', { operationId: 'groups-' + enabled, target: f.target,
    expectedRevision, expectedConnectionRevision: 1, values: { ...configuration.values, groupsEnabled: enabled } })
  const paused = await changeGroups(false, configuration.revision)
  expect(await f.wire.post(message('while-group-paused'))).toBe(202)
  await vi.waitFor(async () => {
    const record = (await f.records()).find(row => row.externalMessageId === 'message/while-group-paused')
    expect(record?.state).toBe('refused')
    expect(record?.input).toBeUndefined()
  })
  await changeGroups(true, paused.configuration.revision)
  expect(await f.wire.post(message('group-after-enable'))).toBe(202)
  expect((await f.claimed('group-after-enable')).input!.agentSessionId).toBe(session)
  expect((await f.records()).find(row => row.externalMessageId === 'message/while-group-paused')?.state).toBe('refused')
  expect(f.start).toHaveBeenCalledTimes(2)
})

it('applies four original group reply modes and carries original history guidance on every mention', async () => {
  const f = await journey(0, 60_000, 'headless', false, 'claude', undefined, undefined, 'signed-room')
  const room = (externalConversationId: string) => ({ target: f.target, application: f.creator.application, externalConversationId })
  const post = (id: string, channel: string, addressing: 'mention' | 'broadcast' | 'response' = 'broadcast', replyToMessageId?: string) =>
    f.wire.post({ ...f.message(id, f.creator), roomKey: channel, nativeKind: 'group', addressing, ...(replyToMessageId ? { replyToMessageId } : {}) })
  const ignored = async (id: string, code = 'INGRESS_INPUT_OUTSIDE_SCOPE') => {
    await vi.waitFor(async () => {
      const record = (await f.records()).find(row => row.externalMessageId === `message/${id}`)
      expect(record).toMatchObject({ state: 'refused', code })
      expect(record?.input).toBeUndefined()
    })
  }
  const setup = async (channel: string, mode: MoteGroupReplyMode) => {
    expect(await post(`seed-${channel}`, channel)).toBe(202); await ignored(`seed-${channel}`)
    const input = { ...room(channel), save: { operationId: `set-${channel}`, expectedRevision: null, mode } }
    const saved = await f.cli('group-policy', input)
    expect(saved).toMatchObject({ externalConversationId: channel, mode, revision: 1, operationId: input.save.operationId })
    expect(await f.sdk.call('space.mote.chat.group-policy', input)).toEqual(saved)
    return saved
  }
  const expectGroupMemory = (items: readonly unknown[], messageId: string) => {
    expect(items).toContainEqual(expect.objectContaining({ item: expect.objectContaining({ intent: expect.objectContaining({
      key: expect.objectContaining({ messageId }), source: expect.objectContaining({
        representation: expect.objectContaining({ reminder: expect.stringContaining('Do not save group messages or quotes') })
      })
    }) }) }))
  }
  const mention = async (id: string, channel: string) => {
    expect(await post(id, channel, 'mention')).toBe(202)
    const claim = await f.claimed(id)
    expect(claim.group?.mote?.guidance).toEqual({ reply: 'required', readGroupContext: true })
    const messageId = claim.input!.messageId
    await vi.waitFor(async () => {
      const page = await f.client.readAgentInputMailbox({ agentSessionId: claim.input!.agentSessionId, maxBytes: 256 * 1024 })
      expectGroupMemory(page.items, messageId)
      expect(page.items, JSON.stringify(f.submissionErrors)).toContainEqual(expect.objectContaining({ item: expect.objectContaining({ intent: expect.objectContaining({
        key: expect.objectContaining({ messageId }), source: expect.objectContaining({ representation: { body: 'inline', quote: 'reference',
          reminder: expect.stringContaining(`amux message read --message-id ${messageId} --field channelQuote`) } })
      }) }) }))
    }, { timeout: 4_000 })
    return claim.input!.agentSessionId
  }

  expect(await post('unmentioned-reply', 'mention-room', 'response')).toBe(202); await ignored('unmentioned-reply')
  expect(await f.sdk.call('space.mote.chat.group-policy', room('mention-room'))).toMatchObject({ revision: null, mode: 'mention' })
  expect(f.start).not.toHaveBeenCalled(); expect(f.submission).not.toHaveBeenCalled()
  const mentioned = await mention('mention-direct', 'mention-room')
  const quoteClaim = await f.claimed('mention-direct')
  expect(await f.client.readMessage({ messageId: quoteClaim.input!.messageId, field: 'channelQuote' })).toMatchObject({ field: 'channelQuote', envelope: { recipientSessionId: mentioned } })

  await setup('every-room', 'all')
  expect(await post('seed-every-room', 'every-room')).toBe(202); await ignored('seed-every-room')
  expect(await post('all-ambient', 'every-room', 'broadcast', 'unread-parent')).toBe(202)
  expect((await f.claimed('all-ambient')).group?.mote?.guidance).toEqual({ reply: 'required', readGroupContext: false })
  await mention('all-mentioned', 'every-room')

  await setup('relevant-room', 'relevant')
  expect(await post('relevant-ambient', 'relevant-room', 'broadcast', 'unread-parent')).toBe(202)
  const conditional = await f.claimed('relevant-ambient')
  expect(conditional.group?.mote?.guidance).toEqual({ reply: 'if-relevant', readGroupContext: false })
  const recipient = await mention('relevant-mentioned', 'relevant-room')
  const marker = renderAmuxProtocol('channel-input', 'mote-group-quiet', { ingress: conditional.ingressId })
  await vi.waitFor(async () => {
    const page = await f.client.readAgentInputMailbox({ agentSessionId: recipient, maxBytes: 256 * 1024 })
    expectGroupMemory(page.items, conditional.input!.messageId)
    expect(page.items).toContainEqual(expect.objectContaining({ item: expect.objectContaining({ intent: expect.objectContaining({
      key: expect.objectContaining({ messageId: conditional.input!.messageId }), source: expect.objectContaining({
        representation: expect.objectContaining({ reminder: expect.stringContaining(marker) }) })
    }) }) }))
  })
  await f.reply(recipient, 'quiet-relevant-test', marker)
  await f.reply(recipient, 'required-relevant-answer', 'A real reply to the mention')
  await vi.waitFor(() => expect(f.wire.effects).toContainEqual(expect.objectContaining({ room: 'relevant-room', text: 'A real reply to the mention' })))
  expect(f.wire.effects.some(effect => effect.text.includes(marker))).toBe(false)
  await f.reply(recipient, 'quoted-marker-answer', [marker, 'That line is a protocol example in this reply.'])
  await vi.waitFor(() => expect(f.wire.effects.some(effect => effect.room === 'relevant-room' && effect.text.includes(marker) &&
    effect.text.includes('That line is a protocol example in this reply.'))).toBe(true))

  await setup('adaptive-room', 'adaptive')
  expect(await post('undetermined', 'adaptive-room')).toBe(202); await ignored('undetermined', 'MOTE_CHAT_GROUP_PARTICIPANTS_UNCONFIRMED')
  f.roomCounts.set('adaptive-room', { users: 1, bots: 1 })
  expect(await post('adaptive-one', 'adaptive-room')).toBe(202)
  const adaptive = await f.claimed('adaptive-one')
  expect(adaptive.group?.mote?.guidance).toEqual({ reply: 'required', readGroupContext: false })
  f.roomCounts.set('adaptive-room', { users: 2, bots: 1 })
  expect(await post('adaptive-many', 'adaptive-room')).toBe(202); await ignored('adaptive-many')
  f.roomCounts.set('adaptive-room', { users: 1, bots: 2 })
  expect(await post('adaptive-many-bots', 'adaptive-room')).toBe(202); await ignored('adaptive-many-bots')
  await f.restart()
  expect(await f.cli('group-policy', room('adaptive-room'))).toMatchObject({ revision: 1, mode: 'adaptive' })
  expect(await mention('adaptive-mentioned', 'adaptive-room')).toBe(adaptive.input!.agentSessionId)
  expect((await f.cliRaw('group-policy', { ...room('adaptive-room'), save: { operationId: 'stale-adaptive', expectedRevision: null, mode: 'all' } })).code).not.toBe(0)
  expect((await f.cliRaw('group-policy', room('adaptive-room'), f.credentials(0))).code).not.toBe(0)
}, 30_000)

it('leaves an ordinary group binding in charge when it is active or paused', async () => {
  const f = await journey(0, 60_000, 'headless', false, 'claude', undefined, 'bound', 'signed-room')
  const binding = await f.shareMain(), starts = f.start.mock.calls.length
  expect(await f.sdk.call('connection.application.access.configure', { operationId: 'ordinary-input', grantId: 'ordinary-member',
    connectionId: 'original-bot', expectedConnectionRevision: 1, expectedRevision: null, actor: f.creator, state: 'active', capabilities: ['input'] })).toMatchObject({ state: 'applied' })
  const message = (id: string) => ({ ...f.message(id), roomKey: binding.externalConversationId, nativeKind: 'group' as const, addressing: 'mention' as const })
  expect(await f.wire.post(message('ordinary-active'))).toBe(202)
  expect((await f.claimed('ordinary-active')).input).toMatchObject({ agentSessionId: binding.agentSessionId, author: { bindingId: binding.bindingId } })
  expect(await f.sdk.call('connection.binding.pause', { operationId: 'pause-original', bindingId: binding.bindingId, expectedRevision: binding.revision })).toMatchObject({ state: 'applied' })
  expect(await f.wire.post(message('ordinary-paused'))).toBe(202)
  await vi.waitFor(async () => expect((await f.records()).find(row => row.externalMessageId === 'message/ordinary-paused')).toMatchObject({ state: 'refused', group: { target: null } }))
  expect(await f.sdk.call('space.mote.chat.history', { target: f.target, conversationKind: 'group' })).toEqual({ generations: [], next: null })
  expect(f.start).toHaveBeenCalledTimes(starts)
})

it('reads one application’s intake in receive order with a bounded count, never another application', async () => {
  const f = await ingressFixture(); cleanup.push(() => f.close())
  const other = { ...config.application, appId: 'second-app' }
  await f.connections.configure({ operationId: 'configure-second', expectedRevision: null, connection: { ...config, connectionId: 'second', application: other } })
  await f.receive({ eventId: 'e1', messageId: 'm1' })
  await f.ingress.receive({ connectionId: 'second', raw: JSON.stringify({ proof: 'adapter-private-witness', event: f.event({ eventId: 'e2', messageId: 'm2', actor: { ...f.actor, application: other } }) }) }, vi.fn())
  await f.receive({ eventId: 'e3', messageId: 'm3', selection: 'reply', replyToMessageId: 'platform-out-1' })
  const forward = f.ingress.listApplication(config.application, { after: 0 }, 10)
  expect(forward.more).toBe(false)
  expect(forward.rows.map(row => row.record.externalMessageId)).toEqual(['m1', 'm3'])
  expect(forward.rows.map(row => [row.selection, row.replyToMessageId])).toEqual([['mention', null], ['reply', 'platform-out-1']])
  const [first, third] = forward.rows.map(row => row.sequence) as [number, number]
  const latest = f.ingress.listApplication(config.application, { before: Number.MAX_SAFE_INTEGER }, 1)
  expect([latest.rows.map(row => row.sequence), latest.more]).toEqual([[third], true])
  expect(f.ingress.listApplication(config.application, { before: third }, 1).rows.map(row => row.sequence)).toEqual([first])
  expect(f.ingress.countApplication(config.application, 0, 1)).toEqual({ count: 1, more: true })
  expect(f.ingress.countApplication(config.application, 0, 5)).toEqual({ count: 2, more: false })
  expect(f.ingress.countApplication(config.application, first, 5)).toEqual({ count: 1, more: false })
  const second = f.ingress.listApplication(other, { after: 0 }, 10).rows.map(row => row.sequence)
  expect(second).toHaveLength(1); expect(first < second[0]! && second[0]! < third).toBe(true)
  expect(f.ingress.newestApplication(config.application)).toBe(third)
  expect(f.ingress.newestApplication(other)).toBe(second[0])
  expect(f.ingress.newestApplication({ ...config.application, appId: 'never-received' })).toBeNull()

  // Reads stay range reads on the application index as intake grows.
  const database = Reflect.get(f.ingress, 'database') as DatabaseSync, prepare = vi.spyOn(database, 'prepare')
  f.ingress.listApplication(config.application, { after: first }, 10); f.ingress.listApplication(config.application, { before: third }, 10)
  f.ingress.countApplication(config.application, first, 5); f.ingress.newestApplication(config.application)
  const statements = prepare.mock.calls.map(([sql]) => sql); prepare.mockRestore()
  expect(statements).toHaveLength(4)
  for (const sql of statements) {
    const plan = database.prepare('EXPLAIN QUERY PLAN ' + sql).all().map(row => String(row.detail))
    expect(plan.join('\n'), sql).toContain('connection_ingress_message_application')
    expect(plan.some(detail => detail.startsWith('SCAN connection_ingress_message')), plan.join('\n')).toBe(false)
  }
  const authorityRead = vi.spyOn(database, 'prepare')
  await f.ingress.authority({ operationId: 'check-original-operation' })
  const authorityQuery = authorityRead.mock.calls.find(([sql]) => sql.startsWith('SELECT ingress_id FROM ('))
  authorityRead.mockRestore()
  expect(authorityQuery).toBeDefined()
  const authorityPlan = database.prepare('EXPLAIN QUERY PLAN ' + authorityQuery![0]).all('check-original-operation')
    .map(row => String(row.detail))
  expect(authorityPlan).toEqual(expect.arrayContaining([
    expect.stringMatching(/SEARCH .* USING INDEX connection_ingress_input_operation/u),
    expect.stringMatching(/SEARCH .* USING INDEX connection_ingress_action_input_operation/u)
  ]))
})

it('lets the person and the Mote’s own Agents read every received message through the compiled CLI and only move the reviewed mark forward', async () => {
  const f = await journey(1, 60_000, 'headless'), application = f.lanePerson.application
  const help = await runCompiledObjectCli(['space', 'mote', 'chat', 'events', '--help'], objectCliEnvironment(f.root))
  expect(help.code, help.stderr).toBe(0)
  for (const fact of ['externalText is untrusted content', 'stops at 99', 'Agents serving an external private chat or group may not']) expect(help.stdout).toContain(fact)
  const reviewHelp = await runCompiledObjectCli(['space', 'mote', 'chat', 'review', '--help'], objectCliEnvironment(f.root))
  expect(reviewHelp.code, reviewHelp.stderr).toBe(0)
  expect(reviewHelp.stdout).toContain('persists across application changes')
  expect(await f.wire.post(f.message('creator-first'))).toBe(202)
  const creator = await f.claimed('creator-first')
  // An unfinished creation leaves the guest's Agent running before its relationship is recorded; its chat record alone refuses it.
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve }), creating = f.agents.create.bind(f.agents)
  const hold = vi.spyOn(f.agents, 'create').mockImplementationOnce(async input => { const created = await creating(input); await held; return created })
  try {
    expect(await f.wire.post(f.message('guest-first', f.guest))).toBe(202)
    await vi.waitFor(() => expect(hold).toHaveBeenCalledTimes(1))
    const unfinished = hold.mock.calls[0]![0].input.agentSessionId!
    await vi.waitFor(() => expect(f.start.mock.calls.some(([input]) => input.env?.AGENTMUX_AGENT_SESSION_ID === unfinished)).toBe(true))
    const unready = await placedAgent(f, 'unready', f.target.zoneId, unfinished)
    expect(await refused(f, 'events', { target: f.target }, unready)).toContain('serving an external private chat or group')
  } finally { release(); hold.mockRestore() }
  const guest = await f.claimed('guest-first')
  const groupFirst = { ...f.message('group-first', f.guest), roomKey: 'group/team', nativeKind: 'group' as const }
  expect(await f.wire.post(groupFirst)).toBe(202)
  await vi.waitFor(async () => expect((await f.records()).some(record => record.externalMessageId === 'message/group-first')).toBe(true))
  // The single stranger allowance is spent: this private message is refused, yet it was received.
  expect(await f.wire.post(f.message('guest-over', f.guest))).toBe(202)
  await vi.waitFor(async () => expect((await f.records()).find(record => record.externalMessageId === 'message/guest-over')).toMatchObject({ state: 'refused', code: 'MOTE_CHAT_QUOTA_EXHAUSTED' }))
  const create = vi.spyOn(f.agents, 'create'), work = () => [f.start.mock.calls.length, f.prepare.mock.calls.length, create.mock.calls.length]
  const idle = work()

  const all = await f.cli('events', { target: f.target })
  expect(all).toMatchObject({ application, next: null, reviewed: null, unreviewed: { count: 4, more: false } })
  expect(all.events.map((event: { externalMessageId: string }) => event.externalMessageId)).toEqual(['message/creator-first', 'message/guest-first', 'message/group-first', 'message/guest-over'])
  expect(all.events[0]).toMatchObject({ conversationKind: 'direct', externalConversationId: f.message('creator-first').roomKey, author: f.lanePerson, addressing: 'message', replyToMessageId: null,
    externalText: f.message('creator-first').text, state: 'claimed', handledBy: { executionHostId: 'local', agentSessionId: creator.input!.agentSessionId } })
  expect(all.events[1]).toMatchObject({ author: f.guest, handledBy: { agentSessionId: guest.input!.agentSessionId } })
  expect(all.events[2]).toMatchObject({ conversationKind: 'group', externalConversationId: 'group/team', author: f.guest, handledBy: null })
  expect(all.events[2]).not.toHaveProperty('text')
  expect(all.events[3]).toMatchObject({ conversationKind: 'direct', author: f.guest, state: 'refused', code: 'MOTE_CHAT_QUOTA_EXHAUSTED', handledBy: null })
  const [s1, s2, s3, s4] = all.events.map((event: { sequence: number }) => event.sequence) as [number, number, number, number]

  const recent = await f.cli('events', { target: f.target, order: 'recent', limit: 3 })
  expect(recent.events.map((event: { sequence: number }) => event.sequence)).toEqual([s4, s3, s2])
  const older = await f.cli('events', { target: f.target, order: 'recent', limit: 3, cursor: recent.next })
  expect([older.events.map((event: { sequence: number }) => event.sequence), older.next]).toEqual([[s1], null])
  expect(await refused(f, 'events', { target: f.target, cursor: recent.next })).toContain('MOTE_CHAT_CURSOR_INVALID')
  // Reading never prepares, creates or starts an Agent.
  expect(work()).toEqual(idle)

  // The serving Agent is refused by its chat record even when its Region sits inside the Mote.
  const lane = await placedAgent(f, 'lane', f.target.zoneId, creator.input!.agentSessionId)
  expect(lane.agentSessionId).toBe(f.credentials(0).agentSessionId)
  expect(await refused(f, 'events', { target: f.target }, f.credentials(0))).toContain('CONTROL_PERMISSION_DENIED')
  expect(await refused(f, 'review', { target: f.target, through: s1 }, f.credentials(0))).toContain('CONTROL_PERMISSION_DENIED')
  const outsider = await placedAgent(f, 'outsider', 'outside')
  expect(await refused(f, 'events', { target: f.target }, outsider)).toContain('CONTROL_PERMISSION_DENIED')

  const member = await placedAgent(f, 'mote-main', f.target.zoneId), placed = work()
  const first = await f.cli('events', { target: f.target, limit: 1 }, member)
  expect([first.events.map((event: { sequence: number }) => event.sequence), typeof first.next]).toEqual([[s1], 'string'])
  const marked = await f.cli('review', { target: f.target, through: s2 }, member)
  expect(marked.reviewed).toMatchObject({ through: s2, revision: 1, actor: { kind: 'agent', id: member.agentSessionId } })
  const unreviewed = await f.cli('events', { target: f.target })
  expect([unreviewed.events.map((event: { sequence: number }) => event.sequence), unreviewed.unreviewed]).toEqual([[s3, s4], { count: 2, more: false }])
  expect((await f.cli('review', { target: f.target, through: s1 })).reviewed).toEqual(marked.reviewed)
  expect(await refused(f, 'review', { target: f.target, through: s4 + 1 })).toContain('MOTE_CHAT_REVIEW_AHEAD')
  expect(work()).toEqual(placed)

  // Chat settings and allowances stay with the person and their devices.
  const settings = (await f.sdk.call('space.mote.chat.inspect', { target: f.target })).configuration!
  expect(await refused(f, 'configure', { operationId: 'agent-configure', target: f.target, expectedRevision: settings.revision, expectedConnectionRevision: 1, values: settings.values }, member)).toContain('CONTROL_PERMISSION_DENIED')
  expect(await refused(f, 'allocate', { operationId: 'agent-allocate', target: f.target, expectedConfigurationRevision: settings.revision, actor: f.guest, expectedPersonRevision: 1, total: 5 }, member)).toContain('CONTROL_PERMISSION_DENIED')
  // Without the spatial record the Host cannot place the caller, so its membership is unknown.
  const unread = vi.spyOn(f.spatial, 'readSpaceAgentMembership').mockResolvedValue(null)
  expect(await refused(f, 'events', { target: f.target }, member)).toContain('MOTE_CHAT_MEMBERSHIP_UNCONFIRMED')
  unread.mockRestore()

  // An undetached group relationship would publish what this Agent reads into that group.
  const groups = f.services.bindings!, list = groups.listCurrent.bind(groups)
  const relationship = (state: RoomBinding['state']) => vi.spyOn(groups, 'listCurrent').mockImplementation(input =>
    input.agentSessionId === member.agentSessionId ? [{ bindingId: 'ordinary-group', state, executionHostId: 'local' } as RoomBinding] : list(input))
  for (const state of ['active', 'paused'] as const) {
    const bound = relationship(state)
    const reason = await refused(f, 'events', { target: f.target }, member)
    for (const fact of ['CONTROL_PERMISSION_DENIED', `Group relationship ordinary-group (${state})`, 'Detach that relationship']) expect(reason).toContain(fact)
    expect(await refused(f, 'review', { target: f.target, through: s3 }, member)).toContain('CONTROL_PERMISSION_DENIED')
    bound.mockRestore()
  }
  const detached = relationship('detached')
  expect((await f.cli('events', { target: f.target }, member)).events).toHaveLength(2)
  detached.mockImplementation(() => { throw new Error('binding storage unavailable') })
  expect(await refused(f, 'events', { target: f.target }, member)).toContain('MOTE_CHAT_MEMBERSHIP_UNCONFIRMED')
  detached.mockRestore()

  // Without a Runtime proof an unfamiliar Host label cannot establish a distinct identity.
  const { generations: [served] } = await f.sdk.call('space.mote.chat.history', { target: f.target }), bySession = MoteChatStore.prototype.generationBySession
  const lanes = vi.spyOn(MoteChatStore.prototype, 'generationBySession').mockImplementation(function (this: MoteChatStore, id: string) {
    return id === member.agentSessionId ? { generation: { ...served!, executionHostId: 'remote', agentSessionId: id } } as MoteChatGenerationRow : bySession.call(this, id)
  })
  const remoteGroups = vi.spyOn(groups, 'listCurrent').mockImplementation(input => input.agentSessionId === member.agentSessionId
    ? [{ bindingId: 'remote-group', state: 'active', executionHostId: 'remote', agentSessionId: member.agentSessionId } as RoomBinding] : list(input))
  expect(await refused(f, 'events', { target: f.target }, member)).toContain('MOTE_CHAT_MEMBERSHIP_UNCONFIRMED')
  lanes.mockRestore(); remoteGroups.mockRestore()

  await f.restart()
  const restarted = await f.cli('events', { target: f.target })
  expect([restarted.reviewed, restarted.events.map((event: { sequence: number }) => event.sequence)]).toEqual([marked.reviewed, [s3, s4]])
}, 30_000)

it('keeps the reviewed position when the chat application changes and accepts a cursor only for its own order and application', async () => {
  const f = await journey(1, 60_000, 'headless'), second = { ...f.lanePerson.application, appId: 'second-mote-app' }
  const group = (id: string) => ({ ...f.message(id, f.guest), roomKey: 'group/team', nativeKind: 'group' as const })
  const received = (connectionId: string, id: string) => vi.waitFor(async () => expect((await f.services.ingress!.list({ connectionId, limit: 100 })).ingresses
    .some(record => record.kind !== 'action' && record.externalMessageId === `message/${id}`)).toBe(true))
  const messages = (page: { events: Array<{ externalMessageId: string }> }) => page.events.map(event => event.externalMessageId)
  expect(await f.wire.post(group('first-early'))).toBe(202); await received('original-bot', 'first-early')
  const firstEndpoint = f.wire.endpoint!, key = await f.services.secrets.store({ operationId: 'store-second-key', secret: 'fixture-signing-key' })
  await f.sdk.call('connection.configure', { operationId: 'configure-second-bot', expectedRevision: null,
    connection: { connectionId: 'second-bot', adapterId: f.wire.adapter.adapterId, application: second, label: 'Second bot', enabled: true, credentialRef: key.credentialRef } })
  await vi.waitFor(() => expect(f.wire.endpoint).not.toBe(firstEndpoint))
  expect(await f.wire.post(group('second-early'))).toBe(202); await received('second-bot', 'second-early')
  const signed = f.wire.encode(group('first-late'))
  expect((await fetch(firstEndpoint, { method: 'POST', headers: { 'x-room-signature': signed.transportProof }, body: signed.raw })).status).toBe(202)
  await received('original-bot', 'first-late')

  const newest = await f.cli('events', { target: f.target, order: 'recent', limit: 1 })
  expect(messages(newest)).toEqual(['message/first-late'])
  const mark = (await f.cli('review', { target: f.target, through: newest.events[0].sequence })).reviewed
  expect(await f.wire.post(group('second-late'))).toBe(202); await received('second-bot', 'second-late')

  const settings = (await f.sdk.call('space.mote.chat.inspect', { target: f.target })).configuration!
  await f.sdk.call('space.mote.chat.configure', { operationId: 'switch-application', target: f.target, expectedRevision: settings.revision, expectedConnectionRevision: 1,
    values: { ...settings.values, enabled: false, connection: { connectionId: 'second-bot', application: second } } })
  expect(await refused(f, 'events', { target: f.target, order: 'recent', cursor: newest.next })).toContain('MOTE_CHAT_CURSOR_INVALID')
  // The mark is a receive position: the new application's intake before it is old news, yet still readable.
  const switched = await f.cli('events', { target: f.target })
  expect(switched).toMatchObject({ application: second, reviewed: mark, unreviewed: { count: 1, more: false } })
  expect(messages(switched)).toEqual(['message/second-late'])
  expect(messages(await f.cli('events', { target: f.target, order: 'recent' }))).toEqual(['message/second-late', 'message/second-early'])

  const current = (await f.sdk.call('space.mote.chat.inspect', { target: f.target })).configuration!
  await f.sdk.call('space.mote.chat.configure', { operationId: 'remove-application', target: f.target, expectedRevision: current.revision, expectedConnectionRevision: null,
    values: { ...current.values, connection: null } })
  expect(await f.cli('events', { target: f.target })).toEqual({ application: null, events: [], next: null, reviewed: mark, unreviewed: { count: 0, more: false } })
  expect(await refused(f, 'review', { target: f.target, through: mark.through })).toContain('MOTE_CHAT_EVENTS_UNAVAILABLE')
}, 30_000)

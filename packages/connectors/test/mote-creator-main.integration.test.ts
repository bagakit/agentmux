import { expect, it, vi } from 'vitest'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { AgentMuxError, DurableAgentMuxMessageQueue, connectAgentMuxRpc } from '@agentmux/core'
import { runSourceObjectCli } from '../../core/test/helpers/source-object-cli.js'
import { objectCliEnvironment } from '../../core/test/helpers/object-cli-rpc.js'
import { settledConversationOpening } from '../../core/test/helpers/settled-conversation-opening.js'
import { MoteChatStore } from '../src/mote-chat-store.js'
import { feishuReactions } from './fixtures/feishu-reactions.js'
import { feishuConfig, feishuPayload, feishuSdkTransport } from './fixtures/feishu.js'
import { feishuPublicationHttp } from './fixtures/feishu-publication.js'
import { FeishuAdapter } from '../src/adapters/feishu/index.js'
import { moteChatJourneyFixture as journey } from './fixtures/mote-chat-journey.js'

const fixture = (bound = true) => journey(4, 60_000, 'headless', false, 'grok', undefined, bound ? 'bound' : 'unbound')

// A bound Main need not have a preference for *future* launches. Without it,
// the planner cannot incidentally warm the execution route before admission.
async function setLaunchPreference(directory: string, choice: 'none' | 'with-fallback') {
  const location = join(directory, 'MOTE.md')
  const document = (await readFile(location, 'utf8')).split('\n')
  const settings = JSON.parse(document[1]!)
  if (choice === 'none') delete settings.defaults.executorId
  else settings.defaults.fallbackExecutorIds = ['alternate']
  document[1] = JSON.stringify(settings)
  await writeFile(location, document.join('\n'))
}

it('bounds creator intake through first Core submission for an active Main', async ({ task }) => {
  const f = await fixture()
  await setLaunchPreference(f.topic.physicalDirectoryPath!, 'with-fallback')
  const metadata = vi.spyOn(f.store, 'readMetadata')
  const probes = {
    graph: vi.spyOn(f.spatial, 'read'),
    point: vi.spyOn(f.spatial, 'readSpaceZone'),
    file: vi.spyOn(f.mainFiles!, 'read'),
    session: vi.spyOn(f.client, 'readAgentSession'),
    executors: vi.spyOn(f.client, 'listHostExecutors')
  }
  expect(await f.wire.post(f.message('creator-cost'))).toBe(202)
  const record = await f.claimed('creator-cost')
  await vi.waitFor(async () => expect((await f.services.ingress!.inspect({ ingressId: record.ingressId })).inputReceipt?.status).toBe('terminal-confirmed'), { timeout: 8_000 })
  const start = f.submission.mock.invocationCallOrder[0]!
  const counts = Object.fromEntries(Object.entries(probes).map(([key, spy]) =>
    [key, spy.mock.invocationCallOrder.filter(index => index < start).length]))
  expect(counts.session).toBe(2)
  expect(counts.graph).toBe(0)
  expect(counts.file).toBeLessThanOrEqual(2)
  expect(counts.point).toBeLessThanOrEqual(7)
  expect(counts.executors).toBe(0)
  expect(record.input?.agentSessionId).toBe('original-main')
  expect(f.submission).toHaveBeenCalledOnce()
  expect(f.inner.kernel.input).toHaveBeenCalledOnce()
  const metadataReads = metadata.mock.invocationCallOrder.filter(index => index < f.inner.kernel.input.mock.invocationCallOrder[0]!).length
  expect(metadataReads).toBeLessThanOrEqual(9)
  Object.assign(task.meta, { benchmark: { 'active-main': { ...counts, metadataReads, inputs: f.inner.kernel.input.mock.calls.length } } })
})

it('delivers the authenticated creator to the original logical Main once and keeps Main internal', async () => {
  const f = await fixture()
  expect(f.start).toHaveBeenCalledOnce()
  expect(await f.wire.post(f.message('creator-main'))).toBe(202)
  const record = await f.claimed('creator-main')
  await vi.waitFor(async () => expect((await f.services.ingress!.inspect({ ingressId: record.ingressId })).inputReceipt?.status,
    JSON.stringify(f.submissionErrors)).toBe('terminal-confirmed'))
  expect(record.input).toMatchObject({ agentSessionId: 'original-main', expectedRun: { runId: 'native-run-1' },
    author: { kind: 'external', actor: f.creator, externalConversationId: f.message('creator-main').roomKey } })
  expect(f.prepare).not.toHaveBeenCalled(); expect(f.start).toHaveBeenCalledOnce()
  const main = await f.sdk.call('space.mote.dialogue.read', { target: f.target })
  expect(main.main.current?.sessionId).toBe('original-main')
  const original = await new DurableAgentMuxMessageQueue(f.client.agentMessageQueuePath()).readByOperationId(record.input!.operationId)
  expect(original?.envelope.sender).toMatchObject({ kind: 'external', actor: f.creator })
  const page = await settledConversationOpening(input => f.client.readAgentConversation(input),
    { hostId: 'local', agentSessionId: main.main.current!.sessionId, limit: 100 })
  expect(JSON.stringify(page.items)).toContain(record.externalMessageId)
  expect(JSON.stringify(page.items)).toContain(f.creator.userId)
  const relation = await f.sdk.call('connection.binding.inspect', { bindingId: record.input!.author.bindingId })
  expect(relation).toMatchObject({ inputOnly: true, binding: { inputOnly: true }, grants: [{ capabilities: ['input'] }] })
  expect((await f.sdk.call('connection.binding.ls', { agentSessionId: 'original-main', executionHostId: 'local' })).bindings).toEqual([])
  expect((await f.sdk.call('connection.api.identities', { agentSessionId: 'original-main' })).identities).toEqual([])
  await expect(f.sdk.call('connection.api.request', { operationId: 'main-has-no-api-identity',
    identity: { bindingId: record.input!.author.bindingId, bindingRevision: 1, connectionId: record.connectionId, connectionRevision: 1 },
    request: { method: 'GET', path: '/open-apis/im/v1/messages' } })).rejects.toMatchObject({ code: 'CONNECTION_API_IDENTITY_UNAVAILABLE' })
  await expect(f.sdk.call('connection.bind', { operationId: 'cannot-self-authorize-only-input', bindingId: 'forged-main-input',
    connectionId: record.connectionId, expectedConnectionRevision: 1, externalConversationId: record.externalConversationId,
    executionHostId: 'local', agentSessionId: 'original-main', scope: relation.binding!.scope,
    expectedSource: { providerId: 'grok', nativeSessionId: 'native-chat-1' }, inputOnly: true } as never)).rejects.toMatchObject({ code: 'INVALID_ROOM_BINDING_DATA' })
  const credentials = f.credentials(0)
  const events = await f.cli('events', { target: f.target, order: 'recent', limit: 5 }, credentials)
  expect(events.events).toMatchObject([{ handledBy: { executionHostId: 'local', agentSessionId: 'original-main' } }])
  expect((await f.cli('review', { target: f.target, through: events.events[0].sequence }, credentials)).reviewed.through).toBe(events.events[0].sequence)
  await f.reply('original-main', 'unrelated-main-reply', 'This internal work must stay in the App')
  await f.services.publication!.refresh()
  await new Promise(resolve => setTimeout(resolve, 50))
  expect(f.feishu!.messageCalls().filter(call => !call.path.includes('/reactions'))).toEqual([])
  expect(await f.wire.post(f.message('creator-main'))).toBe(202)
  await vi.waitFor(() => expect(f.inner.kernel.input).toHaveBeenCalledOnce())
  expect((await f.records())).toHaveLength(1)
})

const sharedChat = 'oc_shared_group'
const code = "  SELECT '```' AS sample;\n  -- @_user_1  "
const block = [[{ tag: 'code_block', language: 'SQL', text: code }]]
const nativeContent = (value: unknown) => typeof value === 'string' ? value : JSON.stringify(value)
it.each([
  {
    type: 'image', content: { image_key: 'original-image' }, invalidContent: { image_key: '' },
    originalBody: '[Image 1 not read; original Feishu resource "original-image"]'
  },
  {
    type: 'merge_forward', content: 'Merged and Forwarded Message', invalidContent: '',
    originalBody: '[Merged forward not read; original Feishu message "original-private-message"]'
  },
  {
    type: 'share_chat', content: { chat_id: sharedChat }, invalidContent: { chat_id: 'oc_group&openChatId=oc_other' },
    originalBody: `[转发的飞书群名片：${sharedChat}](https://applink.feishu.cn/client/chat/open?openChatId=${sharedChat})`
  },
  {
    type: 'post', content: { title: '', content: block, content_v2: block },
    invalidContent: { content: block, content_v2: [[{ ...block[0]![0], text: 'different' }]] },
    originalBody: '````SQL\n' + code + '\n````'
  }
])('delivers a native $type to the original private Main once', async ({ type, content, invalidContent, originalBody }) => {
  const author = 'original-external-user'
  const sourceChat = 'oc_original_private'
  const sdk = feishuSdkTransport()
  const http = await feishuPublicationHttp(call => call.path.includes('/application/v6/') ? {
    status: 200,
    body: { code: 0, data: { app: { app_id: feishuConfig.application.appId, creator_id: author } } }
  } : undefined)
  try {
    const f = await journey(0, 60_000, 'headless', false, 'grok', undefined, 'bound', 'signed-room', 'local', {
      adapter: new FeishuAdapter({ http: http.http }), application: feishuConfig.application, credential: 'fixture-credential'
    }, false)
    await vi.waitFor(() => expect(sdk.sockets).toHaveLength(1))
    const { configuration } = await f.cli('inspect', { target: f.target })
    const saved = await f.cli('configure', {
      operationId: 'confirm-feishu-private-creator', target: f.target,
      expectedRevision: configuration.revision, expectedConnectionRevision: 1, refreshCreator: true, values: configuration.values
    })
    expect(saved).toMatchObject({ configuration: { creator: { userId: author } } })
    const original = feishuPayload({
      chat_type: 'p2p', chat_id: sourceChat, message_id: 'original-private-message', message_type: type,
      mentions: [], content: nativeContent(content)
    })
    const invalid = structuredClone(original)
    invalid.header.event_id = 'invalid-private-message-event'
    invalid.event.message.message_id = 'invalid-private-message'
    invalid.event.message.content = nativeContent(invalidContent)
    await sdk.receive(invalid)
    await vi.waitFor(async () => expect((await f.records()).find(value => value.externalMessageId === 'invalid-private-message'))
      .toMatchObject({ state: 'refused', code: 'INGRESS_CONTENT_UNSUPPORTED', body: '' }))
    await sdk.receive(original)
    const expectedInput = {
      conversationKind: 'direct', externalConversationId: sourceChat, externalMessageId: 'original-private-message', body: originalBody,
      state: 'claimed', input: { agentSessionId: 'original-main', author: { actor: { userId: author }, externalConversationId: sourceChat } }
    }
    const accepted = async () => (await f.records()).find(value => value.externalMessageId === expectedInput.externalMessageId)
    await vi.waitFor(async () => expect(await accepted()).toMatchObject(expectedInput), { timeout: 8_000 })
    const record = await accepted()
    await vi.waitFor(async () => {
      const { inputReceipt } = await f.services.ingress!.inspect({ ingressId: record!.ingressId })
      expect(inputReceipt?.status, JSON.stringify(f.submissionErrors)).toBe('terminal-confirmed')
    }, { timeout: 8_000 })
    const queue = new DurableAgentMuxMessageQueue(f.client.agentMessageQueuePath())
    expect((await queue.readByOperationId(record!.input!.operationId))?.envelope.body).toBe(originalBody)
    const raw = f.services.database!.prepare('SELECT raw_payload FROM connection_ingress_event WHERE event_id=?').get(original.header.event_id)!
    expect(JSON.parse(String(raw.raw_payload))).toEqual(original)
    await sdk.receive(original)
    expect(await f.records()).toHaveLength(2)
    expect(sdk.ack()).toEqual([{ code: 200 }, { code: 200 }, { code: 200 }])
    expect(f.inner.kernel.input).toHaveBeenCalledOnce()
    expect(http.calls.some(call => call.path.includes(sharedChat) || call.path.includes('/messages/original-private-message/resources'))).toBe(false)
  } finally { await http.close() }
}, 30_000)

it('adds waiting and delivered reactions to the exact creator input without exporting Main', async () => {
  const remote = feishuReactions()
  const f = await journey(4, 60_000, 'headless', false, 'grok', remote.handle, 'bound')
  const submit = f.submission.getMockImplementation()!
  const held = Promise.withResolvers<void>()
  f.submission.mockImplementation(async (...args) => { await held.promise; return await submit(...args) })
  const event = f.message('main-creator-feedback')
  const path = '/open-apis/im/v1/messages/message%2Fmain-creator-feedback/reactions'
  const unrelated = remote.seed(path, 'THUMBSUP', { operator_type: 'user', operator_id: 'another-person' })
  const posts = () => remote.created.map(reaction => [reaction.path, reaction.reaction_type.emoji_type])
  expect(await f.wire.post(event)).toBe(202)
  const record = await f.claimed('main-creator-feedback')
  const audience = { connectionId: record.connectionId, bindingId: record.input!.author.bindingId, bindingRevision: record.input!.author.bindingRevision }
  const deliveries = () => f.sdk.call('connection.delivery.ls', audience)
  try {
    await vi.waitFor(async () => expect((await deliveries()).deliveries).toMatchObject([{ queryFeedback: { stage: 'received', ingressId: record.ingressId, messageId: record.externalMessageId }, receipt: { state: 'confirmed' } }]), { timeout: 4000 })
    expect(f.inner.kernel.input).not.toHaveBeenCalled()
    expect(posts()).toEqual([[path, 'OneSecond']])
  } finally { held.resolve() }
  await vi.waitFor(() => expect(f.inner.kernel.input).toHaveBeenCalledOnce())
  await vi.waitFor(() => expect(posts()).toEqual([[path, 'OneSecond'], [path, 'Get']]), { timeout: 7000 })
  await vi.waitFor(() => expect(remote.calls.filter(call => call.method === 'DELETE').map(call => call.path)).toEqual([path + '/reaction-2']), { timeout: 7000 })
  expect(remote.active).toEqual([unrelated, remote.created[1]])
  const delivered = (await deliveries()).deliveries.find(effect => effect.queryFeedback?.stage === 'dispatched')!
  expect(await f.sdk.call('connection.delivery.inspect', { operationId: delivered.operationId })).toMatchObject({
    delivery: { queryFeedback: { stage: 'dispatched', messageId: record.externalMessageId }, mapping: { reactionId: 'reaction-3' }, receipt: { state: 'confirmed' } }
  })
  const result = await runSourceObjectCli(['--endpoint', 'unix:' + f.endpoint.path, 'connection', 'delivery', 'inspect', '--operation-id', delivered.operationId],
    objectCliEnvironment(f.root), '', 20_000, new URL('../../core/test/fixtures/a2a-resumed-inbox/source-loader.mjs', import.meta.url))
  expect(result.code, result.stdout + result.stderr).toBe(0)
  expect(JSON.parse(result.stdout).result.delivery).toMatchObject({ operationId: delivered.operationId, mapping: { reactionId: 'reaction-3' } })
  expect(await f.wire.post(event)).toBe(202)
  await f.reply('original-main', 'unrelated-main-after-feedback', 'This unrelated reply stays local')
  await f.services.publication!.refresh()
  expect(f.feishu!.messageCalls()).toEqual(remote.calls)
  expect(posts()).toHaveLength(2)
}, 30000)

it('clears the original private Main reaction only when every fragment of its explicit reply is delivered', async () => {
  const remote = feishuReactions()
  const f = await journey(4, 60_000, 'headless', false, 'grok', remote.handle, 'bound')
  expect(await f.wire.post(f.message('main-fragment-cleanup'))).toBe(202)
  const record = await f.claimed('main-fragment-cleanup')
  await vi.waitFor(() => expect(remote.active.map(reaction => reaction.reaction_type.emoji_type)).toEqual(['Get']), { timeout: 5000 })
  const adapter = f.adapter.publication!, dispatch = adapter.dispatch.bind(adapter)
  const hold = Promise.withResolvers<void>(), last = Promise.withResolvers<void>()
  let bodySends = 0
  vi.spyOn(adapter, 'dispatch').mockImplementation(async (...args) => {
    if (args[0].request.method === 'POST' && args[0].address?.replyToMessageId === record.externalMessageId && ++bodySends === 2) {
      last.resolve()
      await hold.promise
    }
    return await dispatch(...args)
  })
  const reply = await f.cli('reply', { operationId: 'explicit-main-fragment-cleanup', ingressId: record.ingressId,
    body: Array.from({ length: 300 }, (_, i) => 'Reply paragraph ' + i + ' ' + 'a'.repeat(120)).join('\n\n'), mention: { kind: 'requester' } }, f.credentials(0))
  try {
    expect(reply.operation.deliveryOperationIds.length).toBeGreaterThan(1)
    await Promise.race([last.promise, new Promise((_, reject) => setTimeout(() => reject(Error('Expected a second native reply fragment')), 6000))])
    const original = await f.sdk.call('connection.delivery.inspect', { operationId: reply.operation.deliveryOperationIds[0] })
    expect(original.delivery?.state).toBe('confirmed')
    expect(original.delivery?.address?.mentionUserId).toBe(record.actor.userId)
    expect((await f.sdk.call('connection.delivery.inspect', { operationId: reply.operation.deliveryOperationIds[1] })).delivery?.address)
      .toEqual({ replyToMessageId: record.externalMessageId })
    expect(remote.active.map(reaction => reaction.reaction_type.emoji_type)).toEqual(['Get'])
  } finally { hold.resolve() }
  await vi.waitFor(() => expect(remote.active).toEqual([]), { timeout: 6000 })
}, 30000)

it('starts one Main for concurrent original creator messages and skips a missing first Executor', async () => {
  const f = await fixture(false)
  await writeFile(join(f.topic.physicalDirectoryPath!, 'MOTE.md'), '---\nversion: 1\ndefaults:\n  executorId: removed-executor\n  fallbackExecutorIds: [saved-chat]\n---\n')
  expect(await Promise.all([f.wire.post(f.message('first-dm-1')), f.wire.post(f.message('first-dm-2'))])).toEqual([202, 202])
  const first = await f.claimed('first-dm-1'), second = await f.claimed('first-dm-2')
  const main = (await f.sdk.call('space.mote.dialogue.read', { target: f.target })).main.current!
  expect(first.input).toMatchObject({ agentSessionId: main.sessionId, author: { kind: 'external', actor: f.creator } })
  expect(second.input).toMatchObject({ agentSessionId: main.sessionId, author: { kind: 'external', actor: f.creator } })
  expect(first.input!.operationId).not.toBe(second.input!.operationId)
  expect((await f.client.readAgentSession(main.sessionId))?.executorId).toBe('saved-chat')
  const inventory = await f.client.listHostExecutors()
  const fallback = inventory.executors.find(executor => executor.executorId === 'saved-chat')!
  const restored = vi.spyOn(f.client, 'listHostExecutors').mockResolvedValue({
    ...inventory, executors: [{ ...fallback, executorId: 'removed-executor', availability: 'available' }, ...inventory.executors]
  })
  expect(await f.wire.post(f.message('after-first-executor-returns'))).toBe(202)
  expect((await f.claimed('after-first-executor-returns')).input?.agentSessionId).toBe(main.sessionId)
  expect(f.start).toHaveBeenCalledOnce()
  expect(f.prepare).not.toHaveBeenCalled()
  restored.mockRestore()
})

it('recovers retained creator intake after a Host restart without another platform delivery', async () => {
  const f = await fixture(false), path = join(f.topic.physicalDirectoryPath!, 'MOTE.md')
  await writeFile(path, '---\nversion: 1\n---\n')
  const messages = ['retained-first', 'retained-second'].map(id => f.message(id))
  for (const message of messages) expect(await f.wire.post(message)).toBe(202)
  await vi.waitFor(async () => {
    expect(await f.records()).toMatchObject([
      { state: 'received', code: 'MOTE_CHAT_EXECUTOR_REQUIRED' },
      { state: 'received', code: 'MOTE_CHAT_EXECUTOR_REQUIRED' }
    ])
  })
  const original = await f.records()
  expect(f.start).not.toHaveBeenCalled()
  for (const record of original) {
    expect(record.input).toBeUndefined()
    // Model the persisted code from an older Host while retaining the verified original intake.
    f.services.database!.prepare("UPDATE connection_ingress_message SET record_json=json_set(record_json,'$.code',?) WHERE ingress_id=?")
      .run('MOTE_CHAT_MAIN_REQUIRED', record.ingressId)
  }

  await f.restart(() => writeFile(path, '---\nversion: 1\ndefaults:\n  executorId: saved-chat\n---\n'))

  const inspections = () => Promise.all(original.map(record => f.services.ingress!.inspect({ ingressId: record.ingressId })))
  await vi.waitFor(async () => expect((await inspections()).map(result => result.inputReceipt?.status))
    .toEqual(['terminal-confirmed', 'terminal-confirmed']), { timeout: 8000 })
  const main = (await f.sdk.call('space.mote.dialogue.read', { target: f.target })).main.current!
  const queue = new DurableAgentMuxMessageQueue(f.client.agentMessageQueuePath())
  const delivered = await inspections()
  for (const [index, before] of original.entries()) {
    const { ingress } = delivered[index]!
    expect(ingress).toMatchObject({ ingressId: before.ingressId, externalMessageId: before.externalMessageId,
      externalConversationId: before.externalConversationId, actor: before.actor, body: before.body, state: 'claimed',
      input: { agentSessionId: main.sessionId, author: { kind: 'external', actor: f.creator } } })
    expect(ingress!.code).toBeUndefined()
    const receipt = await queue.readByOperationId(ingress!.input!.operationId)
    expect(receipt?.envelope.sender).toMatchObject({ kind: 'external', actor: f.creator,
      externalMessageId: before.externalMessageId, externalConversationId: before.externalConversationId })
  }
  expect(f.start).toHaveBeenCalledOnce()
  expect(f.inner.kernel.input).toHaveBeenCalledTimes(messages.length)
  expect(f.prepare).not.toHaveBeenCalled()
  expect(await f.records()).toHaveLength(messages.length)
})

it('freezes old Main inputs through an unknown Core result, role replacement and service restart', async () => {
  const f = await fixture(), submit = f.client.submitAgentMessage.bind(f.client)
  let unavailable = true
  const hold = vi.spyOn(f.client, 'submitAgentMessage').mockImplementation(async (...args) => {
    if (unavailable) throw new Error('Original Core reply is unknown')
    return await submit(...args)
  })
  expect(await f.wire.post(f.message('old-main'))).toBe(202)
  const old = await f.claimed('old-main')
  expect(old.input!.agentSessionId).toBe('original-main')
  expect(f.inner.kernel.input).not.toHaveBeenCalled()
  const frozen = structuredClone(old.input)
  await f.bindMain('replacement-main')
  unavailable = false
  await f.restart()
  await f.services.ingress!.dispatch(old.ingressId)
  await vi.waitFor(async () => expect((await f.services.ingress!.inspect({ ingressId: old.ingressId })).inputReceipt?.status).toBe('terminal-confirmed'))
  expect((await f.services.ingress!.inspect({ ingressId: old.ingressId })).ingress).toMatchObject({ input: frozen })
  expect(await f.wire.post(f.message('new-main'))).toBe(202)
  const current = await f.claimed('new-main')
  expect(current.input!.agentSessionId).toBe('replacement-main')
  expect(current.input!.operationId).not.toBe(old.input!.operationId)
  await vi.waitFor(() => expect(f.inner.kernel.input).toHaveBeenCalledTimes(2))
  expect(await f.wire.post({ ...f.message('old-main'), deliveryKey: 'redelivered-after-rollover' })).toBe(202)
  expect((await f.records()).find(row => row.ingressId === old.ingressId)!.input).toEqual(frozen)
  expect(f.prepare).not.toHaveBeenCalled(); expect(f.start).toHaveBeenCalledTimes(2)
  hold.mockRestore()
})

it('revalidates the exact role before freezing a creator input and preserves the received message on conflict', async () => {
  const f = await fixture(), read = f.client.readAgentSession.bind(f.client)
  await setLaunchPreference(f.topic.physicalDirectoryPath!, 'none')
  let changed = false
  const location = join(f.topic.physicalDirectoryPath!, 'MOTE.md')
  vi.spyOn(f.client, 'readAgentSession').mockImplementation(async (...args) => {
    const session = await read(...args)
    if (args[0] === 'original-main' && !changed) {
      changed = true
      await writeFile(location, (await readFile(location, 'utf8')).replace('role-original-main', 'role-concurrent-writer'))
    }
    return session
  })
  expect(await f.wire.post(f.message('role-conflict'))).toBe(202)
  await vi.waitFor(async () => expect((await f.records())[0]).toMatchObject({ state: 'received', code: 'MOTE_MAIN_CHANGED' }))
  expect(new MoteChatStore(f.services.database!).admissionByIngress((await f.records())[0]!.ingressId)).toBeNull()
  expect(f.inner.kernel.input).not.toHaveBeenCalled(); expect(f.prepare).not.toHaveBeenCalled(); expect(f.start).toHaveBeenCalledOnce()
})

it('keeps a guest in an isolated original generation while the creator uses Main', async () => {
  const f = await fixture()
  expect(await f.wire.post(f.message('guest', f.guest))).toBe(202)
  const guest = await f.claimed('guest')
  expect(guest.input!.agentSessionId).toMatch(/^mote-chat-/u)
  expect(guest.input!.agentSessionId).not.toBe('original-main')
  expect(f.prepare).toHaveBeenCalledOnce(); expect(f.start).toHaveBeenCalledTimes(2)
  expect((await f.services.moteChat!.audience({ target: f.target })).people).toMatchObject([{ creator: false, total: 4, used: 1, remaining: 3 }])
  await f.reply(guest.input!.agentSessionId, 'guest-reply', 'Answer for this exact guest')
  await vi.waitFor(() => expect(f.feishu!.messageCalls().some(call => call.body.includes('Answer for this exact guest'))).toBe(true), { timeout: 4000 })
  expect(f.feishu!.messageCalls().filter(call => call.body.includes('Answer for this exact guest'))[0]!.body).toContain(f.message('guest', f.guest).roomKey)
  expect(await f.wire.post(f.message('creator'))).toBe(202)
  expect((await f.claimed('creator')).input!.agentSessionId).toBe('original-main')
})

it('recovers an ended Main in the same native conversation before freezing the new input Run', async () => {
  const f = await fixture()
  const original = (await f.client.readAgentSession('original-main'))!
  f.endRun(original.run.runId)
  const ensure = f.client.ensureAgentContinuity.bind(f.client)
  vi.spyOn(f.client, 'ensureAgentContinuity').mockImplementationOnce(async (...args) => {
    const missing = vi.spyOn(f.inner.kernel, 'status').mockRejectedValue(new Error('Original Runtime observation is temporarily unavailable'))
    try { return await ensure(...args) } finally { missing.mockRestore() }
  })
  expect(await f.wire.post(f.message('after-run-ended'))).toBe(202)
  await vi.waitFor(async () => expect((await f.records())[0]).toMatchObject({ state: 'received', code: 'INGRESS_RECOVERY_PENDING' }))
  expect(f.start).toHaveBeenCalledOnce(); expect(f.inner.kernel.input).not.toHaveBeenCalled()
  expect((await f.client.readAgentSession('original-main'))!.run).toEqual(original.run)
  const ingressId = (await f.records())[0]!.ingressId
  await f.services.ingress!.dispatch(ingressId)
  const record = await f.claimed('after-run-ended')
  await vi.waitFor(async () => expect((await f.services.ingress!.inspect({ ingressId: record.ingressId })).inputReceipt?.status,
    JSON.stringify(f.submissionErrors)).toBe('terminal-confirmed'))
  const recovered = (await f.client.readAgentSession('original-main'))!
  expect(recovered.agentSessionId).toBe(original.agentSessionId)
  expect(recovered.nativeHandle).toMatchObject({ sessionId: original.nativeHandle!.sessionId })
  expect(recovered.run.runId).not.toBe(original.run.runId)
  expect(record.input).toMatchObject({ agentSessionId: original.agentSessionId, expectedRun: recovered.run })
  expect(f.start).toHaveBeenCalledTimes(2); expect(f.prepare).not.toHaveBeenCalled()
  expect(f.inner.kernel.input).toHaveBeenCalledOnce()
  await f.restart()
  expect(await f.wire.post({ ...f.message('after-run-ended'), deliveryKey: 'after-resume-redelivery' })).toBe(202)
  expect((await f.records())[0]!.input).toEqual(record.input)
  expect(f.start).toHaveBeenCalledTimes(2); expect(f.inner.kernel.input).toHaveBeenCalledOnce()
})


it('claims the original message once after another owner resumes the same native Main', async () => {
  const f = await fixture()
  const original = (await f.client.readAgentSession('original-main'))!
  f.endRun(original.run.runId)
  const ensure = f.client.ensureAgentContinuity.bind(f.client)
  vi.spyOn(f.client, 'ensureAgentContinuity').mockImplementationOnce(async (...args) => {
    const missing = vi.spyOn(f.inner.kernel, 'status').mockRejectedValue(new Error('Original Runtime observation is temporarily unavailable'))
    try { return await ensure(...args) } finally { missing.mockRestore() }
  })
  expect(await f.wire.post(f.message('independent-resume'))).toBe(202)
  await vi.waitFor(async () => expect((await f.records())[0]).toMatchObject({ state: 'received', code: 'INGRESS_RECOVERY_PENDING' }))
  const intake = (await f.records())[0]!
  const pending = (await f.client.readAgentSession('original-main'))!.continuity!
  expect(pending).toMatchObject({ kind: 'pending', previousRun: original.run })
  expect(intake.input).toBeUndefined()

  const resumed = await f.client.ensureAgentContinuity({ agentSessionId: original.agentSessionId, expectedRun: original.run,
    operationId: 'independent-session-recovery', trigger: 'manual', policy: { continuationEnabled: false, reminderMode: 'off' } })
  expect(resumed).toMatchObject({ kind: 'resumed', session: { agentSessionId: original.agentSessionId }, previousRun: original.run })
  const current = (await f.client.readAgentSession('original-main'))!
  expect(current.nativeHandle?.sessionId).toBe(original.nativeHandle?.sessionId)
  expect(current.run).toEqual(resumed.continuity?.newRun)
  expect(current.continuityOperations?.[pending.operationId]).toEqual(pending)

  const read = f.client.readAgentSession.bind(f.client)
  const hideLineage = vi.spyOn(f.client, 'readAgentSession').mockImplementation(async (...args) => {
    const session = await read(...args)
    return session?.agentSessionId === original.agentSessionId ? { ...session, continuity: pending,
      continuityOperations: { [pending.operationId]: pending } } : session
  })
  await expect(f.services.ingress!.dispatch(intake.ingressId)).rejects.toMatchObject({ code: 'INGRESS_RECOVERY_PENDING' })
  expect((await f.records())[0]?.input).toBeUndefined()
  expect(f.inner.kernel.input).not.toHaveBeenCalled()
  hideLineage.mockRestore()

  await f.services.ingress!.dispatch(intake.ingressId)
  const claimed = await f.claimed('independent-resume')
  expect(claimed).toMatchObject({ ingressId: intake.ingressId, externalMessageId: intake.externalMessageId,
    input: { agentSessionId: original.agentSessionId, expectedRun: current.run } })
  await vi.waitFor(async () => expect((await f.services.ingress!.inspect({ ingressId: intake.ingressId })).inputReceipt?.status).toBe('terminal-confirmed'))
  expect(f.start).toHaveBeenCalledTimes(2)
  expect(f.inner.kernel.input).toHaveBeenCalledOnce()
})

it('reports the native input wait for the original creator message through the public CLI', async () => {
  const f = await fixture()
  const plan = vi.mocked(f.client.providers.get('grok').planPromptInput)
  const normal = plan.getMockImplementation()!
  const privateError = 'Original native queue observation detail'
  plan.mockImplementation(() => { throw new AgentMuxError(privateError, 'AGENT_NATIVE_INPUT_UNAVAILABLE') })
  expect(await f.wire.post(f.message('native-input-wait'))).toBe(202)
  const record = await f.claimed('native-input-wait')
  const inspect = () => f.services.ingress!.inspect({ ingressId: record.ingressId })
  await vi.waitFor(async () => expect((await inspect()).inputReceipt).toMatchObject({ status: 'waiting',
    control: { waiting: { phase: 'input-environment', failure: { code: 'AGENT_NATIVE_INPUT_UNAVAILABLE' } } } }))
  const before = (await inspect()).inputReceipt!
  const diagnosis = await f.cli('diagnose', { target: f.target }, f.credentials(0))
  expect(diagnosis.incoming.rows[0]).toMatchObject({ state: 'claimed', code: null, input: {
    status: 'waiting', failureCode: 'AGENT_NATIVE_INPUT_UNAVAILABLE', runtime: { target: 'original', state: 'running' },
    waiting: { phase: 'input-environment', reason: 'original-input-unconfirmed', wake: 'explicit-rejoin' } } })
  for (const privateValue of [privateError, record.ingressId, record.body, f.creator.userId])
    expect(JSON.stringify(diagnosis)).not.toContain(privateValue)
  expect(f.inner.kernel.input).not.toHaveBeenCalled()

  plan.mockImplementation(normal)
  await vi.waitFor(async () => expect((await inspect()).inputReceipt).toMatchObject({ key: before.key, status: 'terminal-confirmed' }), { timeout: 12_000 })
  expect((await inspect()).ingress?.input).toEqual(record.input)
  expect(f.inner.kernel.input).toHaveBeenCalledOnce()
  expect(f.start).toHaveBeenCalledOnce()
}, 25_000)

it('keeps the original Main receiving when reply route observation fails and recovers', async () => {
  const f = await fixture()
  const issue = 'private client directory read failed'
  f.otherClients.mockImplementation(() => { throw Error(issue) })
  for (const key of ['initial', 'following']) {
    expect(await f.wire.post(f.message(key))).toBe(202)
    const record = await f.claimed(key)
    expect(record.input?.agentSessionId).toBe('original-main')
    await vi.waitFor(async () => expect((await f.services.ingress!.inspect({ ingressId: record.ingressId })).inputReceipt?.status).toBe('terminal-confirmed'))
  }
  expect(f.otherClients).toHaveBeenCalled()
  expect(f.submission.mock.calls.map(([input]) => input.moteReply?.route)).toEqual(['unconfirmed', 'unconfirmed'])
  const report = await f.cli('diagnose', { target: f.target }, f.credentials(0))
  expect(report.incoming.rows).toHaveLength(2)
  for (const row of report.incoming.rows) expect(row).toMatchObject({ state: 'claimed', code: null, codeRecorded: false,
    noticeCode: 'MOTE_CHAT_REPLY_ROUTE_UNCONFIRMED', input: { status: 'terminal-confirmed' } })
  expect(JSON.stringify(report)).not.toContain(issue)
  f.otherClients.mockImplementation(() => [])
  expect(await f.wire.post(f.message('initial'))).toBe(202)
  const restored = await f.sdk.call('space.mote.chat.diagnose', { target: f.target })
  expect(restored.incoming!.rows.map(row => row.noticeCode)).toEqual([undefined, undefined])
  expect(f.inner.kernel.input).toHaveBeenCalledTimes(2)
  expect(f.start).toHaveBeenCalledOnce()
})

it('keeps Main authorization independent of the reply directory', async () => {
  const f = await fixture()
  f.otherClients.mockClear()
  expect(await f.wire.post(f.message('route-cost'))).toBe(202)
  const record = await f.claimed('route-cost')
  await vi.waitFor(async () => expect((await f.services.ingress!.inspect({ ingressId: record.ingressId })).inputReceipt?.status).toBe('terminal-confirmed'))
  expect(f.submission.mock.calls[0]![0].moteReply).toEqual({ ingressId: record.ingressId, route: 'original-owner' })
  expect(f.otherClients).toHaveBeenCalledOnce()
  f.otherClients.mockClear()
  for (let i = 0; i < 32; i++) expect(f.services.ingress!.queryAuthorized(record)).toBe(true)
  expect(f.otherClients).not.toHaveBeenCalled()
})

it('keeps a remote Main input healthy while retaining an explicit unconfirmed reply route', async () => {
  const f = await journey(4, 60_000, 'headless', false, 'grok', undefined, 'bound', 'signed-room', 'remote')
  const main = (await f.client.readAgentSession('original-main'))!
  expect(await f.wire.post(f.message('remote-main-input'))).toBe(202)
  const record = await f.claimed('remote-main-input')
  expect(record).toMatchObject({ state: 'claimed', input: { hostId: 'original-execution', agentSessionId: main.agentSessionId,
    expectedRun: main.run, author: { kind: 'external', actor: f.creator, authoritySource: { hostingRuntimeId: 'fixture-hosting-runtime', executionRuntimeId: 'fixture-execution-runtime' } } } })
  expect(record.code).toBeUndefined()
  await vi.waitFor(async () => {
    const inspection = await f.services.ingress!.inspect({ ingressId: record.ingressId })
    expect(inspection.inputReceipt?.status, JSON.stringify({ inspection, submissionErrors: f.submissionErrors, trace: f.wire.trace })).toBe('terminal-confirmed')
  }, { timeout: 4000 })
  expect(f.inner.kernel.input).toHaveBeenCalledOnce()
  const wire = vi.mocked(f.inner.kernel.input).mock.calls[0]![1].data
  expect(wire).toContain('amux connection reply --source ' + record.input!.messageId)
  const source = await f.main!.readCurrentMoteMain(f.target)
  expect(source.current).toMatchObject({ hostId: 'original-execution', sessionId: main.agentSessionId })
  expect((await f.client.runtimeSubject({ kind: 'terminal-run', runId: main.run.runId })).run.state).toBe('running')
  const report = await f.sdk.call('space.mote.chat.diagnose', { target: f.target })
  expect(report.incoming!.rows[0]).toMatchObject({ state: 'claimed', code: null, codeRecorded: false, noticeCode: 'MOTE_CHAT_REPLY_ROUTE_UNCONFIRMED', input: { status: 'terminal-confirmed' } })
  const input = { operationId: 'remote-explicit-original-owner', ingressId: record.ingressId, body: 'Explicit reply through the original hosting owner' }
  const execution = await connectAgentMuxRpc({ endpoint: f.executionEndpoint!, credentials: f.credentials(0) })
  try { await expect(execution.call('space.mote.chat.reply', { ...input, sourceMessageId: record.input!.messageId })).rejects.toMatchObject({ code: 'MOTE_CHAT_REPLY_ROUTE_UNCONFIRMED' }) } finally { await execution.dispose() }
  expect(f.wire.effects).toHaveLength(0)
  const reply = await f.cli('reply', input, f.credentials(0))
  expect(reply.operation.ingressId).toBe(record.ingressId)
  await vi.waitFor(() => expect(f.wire.effects).toHaveLength(1))
  expect(f.wire.effects[0]!.room).toBe(record.externalConversationId)
  expect(f.wire.effects[0]!.text).toBe(input.body)
  expect(f.start).toHaveBeenCalledOnce(); expect(f.prepare).not.toHaveBeenCalled()
  expect((await f.client.readAgentSession(main.agentSessionId))!.run).toEqual(main.run)
})

it.each(['active', 'paused'] as const)('preserves the incoming message when this owner already shares Main through an %s relationship', async state => {
  const f = await journey(4, 60_000, 'headless', false, 'grok', undefined, 'bound', 'signed-room')
  let binding = await f.shareMain('existing-' + state)
  if (state === 'paused') {
    const paused = await f.sdk.call('connection.binding.pause', { operationId: 'pause-existing', bindingId: binding.bindingId, expectedRevision: binding.revision })
    if (paused.state !== 'applied') throw Error('Original sharing pause not applied')
    binding = paused.binding
  }
  const main = (await f.client.readAgentSession('original-main'))!
  expect(await f.wire.post(f.message('private-with-sharing'))).toBe(202)
  await vi.waitFor(async () => expect((await f.records())[0]).toMatchObject({ state: 'received', code: 'MOTE_CHAT_MAIN_EXTERNAL_AUDIENCE' }))
  const original = (await f.records())[0]!
  expect((await f.sdk.call('connection.binding.inspect', { bindingId: binding.bindingId })).current?.state).toBe(state)
  expect((await f.client.runtimeSubject({ kind: 'terminal-run', runId: main.run.runId })).run.state).toBe('running')
  expect(f.inner.kernel.input).not.toHaveBeenCalled(); expect(f.start).toHaveBeenCalledOnce(); expect(f.prepare).not.toHaveBeenCalled()
  const report = await f.sdk.call('space.mote.chat.diagnose', { target: f.target })
  expect(report.incoming!.rows[0]).toMatchObject({ state: 'received', code: 'MOTE_CHAT_MAIN_EXTERNAL_AUDIENCE' })
  const detached = await f.sdk.call('connection.binding.detach', { operationId: 'explicit-original-detach', bindingId: binding.bindingId, expectedRevision: binding.revision })
  expect(detached.state).toBe('applied')
  await f.services.ingress!.dispatch(original.ingressId)
  await vi.waitFor(() => expect(f.inner.kernel.input).toHaveBeenCalledOnce())
  expect((await f.records())[0]!.ingressId).toBe(original.ingressId)
  expect(f.wire.effects).toHaveLength(0)
})

it.each(['local', 'remote'] as const)('revalidates this owner’s audience at the original Core claim on %s execution when sharing appears after Main admission', async execution => {
  const f = await journey(4, 60_000, 'headless', false, 'grok', undefined, 'bound', 'signed-room', execution), submit = f.client.submitAgentMessage.bind(f.client)
  let binding: Awaited<ReturnType<typeof f.shareMain>> | undefined
  vi.spyOn(f.client, 'submitAgentMessage').mockImplementationOnce(async (...args) => { binding = await f.shareMain('racing-sharing'); return await submit(...args) })
  expect(await f.wire.post(f.message('private-sharing-race'))).toBe(202)
  const original = await f.claimed('private-sharing-race')
  await vi.waitFor(() => expect(binding).toBeDefined(), { timeout: 4000 })
  await vi.waitFor(() => expect(f.submissionErrors).toContainEqual(expect.objectContaining({ code: execution === 'local' ? 'MOTE_CHAT_MAIN_EXTERNAL_AUDIENCE' : 'EXTERNAL_INPUT_AUTHORITY_UNCONFIRMED' })), { timeout: 4000 })
  expect(await f.sdk.call('connection.ingress.authority', { operationId: original.input!.operationId })).toMatchObject({ authority: 'refused', code: 'INGRESS_INPUT_OUTSIDE_SCOPE' })
  expect(f.inner.kernel.input).not.toHaveBeenCalled()
  expect((await f.services.ingress!.inspect({ ingressId: original.ingressId })).inputReceipt).toBeNull()
  const events = await f.sdk.call('space.mote.chat.events', { target: f.target, order: 'recent' })
  expect(events.events[0]).toMatchObject({ state: 'claimed', code: null, noticeCode: 'MOTE_CHAT_MAIN_EXTERNAL_AUDIENCE' })
  await f.sdk.call('connection.binding.detach', { operationId: 'explicit-detach-after-race', bindingId: binding!.bindingId, expectedRevision: binding!.revision })
  await vi.waitFor(() => expect(f.inner.kernel.input).toHaveBeenCalledOnce(), { timeout: 12000 })
  expect((await f.records())[0]!.input).toEqual(original.input)
  expect(f.start).toHaveBeenCalledOnce(); expect(f.prepare).not.toHaveBeenCalled()
})

it('discovers the readable exact remote Session before requiring cached Runtime owner metadata', async () => {
  const f = await journey(4, 60_000, 'headless', false, 'grok', undefined, 'bound', 'signed-room', 'remote')
  await setLaunchPreference(f.topic.physicalDirectoryPath!, 'none')
  const observation = f.coldExecutionOwnerObservation()
  const admission = vi.spyOn(MoteChatStore.prototype, 'saveAdmission')
  expect(observation.owner()).toBeNull()
  expect(await f.wire.post(f.message('cold-owner-main'))).toBe(202)
  const record = await f.claimed('cold-owner-main')
  await vi.waitFor(async () => expect((await f.services.ingress!.inspect({ ingressId: record.ingressId })).inputReceipt?.status).toBe('terminal-confirmed'))
  expect(observation.read).toHaveBeenCalledWith('original-main')
  const { forward } = observation
  const invoke = forward.mock.calls.findIndex(([method]) => method === 'runtime.invoke')
  expect(invoke).toBeGreaterThanOrEqual(0)
  expect(forward.mock.calls[invoke]![1]).toMatchObject({
    fence: { runtimeId: 'fixture-execution-runtime', ownerInstanceId: 'fixture-execution-owner' },
    invocation: { method: 'readAgentSession', args: ['original-main'] }
  })
  expect(forward.mock.invocationCallOrder[invoke]).toBeGreaterThan(observation.read.mock.invocationCallOrder[0]!)
  expect(forward.mock.invocationCallOrder[invoke]).toBeLessThan(admission.mock.invocationCallOrder[0]!)
  admission.mockRestore()
  expect(observation.owner()).toMatchObject({ runtimeId: 'fixture-execution-runtime' })
  expect(new MoteChatStore(f.services.database!).admissionByIngress(record.ingressId)).toMatchObject({ kind: 'main', binding: { executionRuntimeId: 'fixture-execution-runtime' } })
  expect(f.inner.kernel.input).toHaveBeenCalledOnce(); expect(f.start).toHaveBeenCalledOnce(); expect(f.prepare).not.toHaveBeenCalled()
})

it('retains a creator input when the selected Main is this owner’s original guest lane', async () => {
  const f = await journey(4, 60_000, 'headless', false, 'grok', undefined, 'bound', 'signed-room')
  expect(await f.wire.post(f.message('guest-before-main', f.guest))).toBe(202)
  const guest = await f.claimed('guest-before-main')
  await vi.waitFor(async () => expect((await f.services.ingress!.inspect({ ingressId: guest.ingressId })).inputReceipt?.status).toBe('terminal-confirmed'))
  const session = (await f.client.readAgentSession(guest.input!.agentSessionId))!
  await f.bindMain(session.agentSessionId, session)
  expect(await f.wire.post(f.message('creator-with-guest-main'))).toBe(202)
  await vi.waitFor(async () => expect((await f.records()).find(record => record.externalMessageId === 'message/creator-with-guest-main')).toMatchObject({ state: 'received', code: 'MOTE_CHAT_MAIN_EXTERNAL_AUDIENCE' }))
  expect(f.inner.kernel.input).toHaveBeenCalledOnce(); expect(f.start).toHaveBeenCalledTimes(2); expect(f.prepare).toHaveBeenCalledOnce()
  expect((await f.client.readAgentSession(session.agentSessionId))!.run).toEqual(session.run)
  expect((await f.client.runtimeSubject({ kind: 'terminal-run', runId: session.run.runId })).run.state).toBe('running')
  expect(f.wire.effects).toHaveLength(0)
})

it('matches this owner’s existing publication through a different Host alias by the exact Runtime and Session', async () => {
  const f = await journey(4, 60_000, 'headless', false, 'grok', undefined, 'bound', 'signed-room', 'remote')
  const reader = f.credentials(0)
  expect(await f.cli('events', { target: f.target }, reader)).toMatchObject({ events: [] })
  const relationship = f.services.bindings!, list = relationship.listCurrent.bind(relationship)
  const otherRuntime = vi.spyOn(relationship, 'listCurrent').mockImplementation(input => [
    ...list(input), { bindingId: 'same-session-on-another-runtime', executionHostId: 'other-host', executionRuntimeId: 'another-runtime',
      agentSessionId: reader.agentSessionId, state: 'active' } as ReturnType<typeof list>[number]
  ])
  try { expect(await f.cli('events', { target: f.target }, reader)).toMatchObject({ events: [] }) }
  finally { otherRuntime.mockRestore() }
  const binding = await f.shareMain('same-runtime-existing', 'same-runtime-alias')
  expect(binding).toMatchObject({ executionHostId: 'same-runtime-alias', executionRuntimeId: 'fixture-execution-runtime', agentSessionId: 'original-main' })
  const assertNoCrossChatAccess = async () => {
    for (const [action, input] of [['events', { target: f.target }], ['review', { target: f.target, through: 1 }]] as const) {
      const result = await f.cliRaw(action, input, reader)
      expect(result.code).not.toBe(0); expect(result.stdout + result.stderr).toContain('CONTROL_PERMISSION_DENIED')
      expect(result.stdout + result.stderr).toContain(binding.bindingId)
    }
  }
  await assertNoCrossChatAccess()
  const paused = await f.sdk.call('connection.binding.pause', { operationId: 'pause-alias', bindingId: binding.bindingId, expectedRevision: binding.revision })
  expect(paused.state).toBe('applied')
  await assertNoCrossChatAccess()
  expect(await f.wire.post(f.message('alias-private-main'))).toBe(202)
  await vi.waitFor(async () => expect((await f.records())[0]).toMatchObject({ state: 'received', code: 'MOTE_CHAT_MAIN_EXTERNAL_AUDIENCE' }))
  expect(f.inner.kernel.input).not.toHaveBeenCalled(); expect(f.start).toHaveBeenCalledOnce(); expect(f.prepare).not.toHaveBeenCalled()
  expect((await f.client.runtimeSubject({ kind: 'terminal-run', runId: 'native-run-1' })).run.state).toBe('running')
})

it('keeps the original confirmed input and recorded code separate from a later current audience notice', async () => {
  const f = await journey(4, 60_000, 'headless', false, 'grok', undefined, 'bound', 'signed-room')
  expect(await f.wire.post(f.message('confirmed-before-sharing'))).toBe(202)
  const original = await f.claimed('confirmed-before-sharing')
  await vi.waitFor(async () => expect((await f.services.ingress!.inspect({ ingressId: original.ingressId })).inputReceipt?.status).toBe('terminal-confirmed'))
  await f.shareMain('later-current-audience')
  const report = await f.sdk.call('space.mote.chat.diagnose', { target: f.target })
  expect(report.incoming!.rows[0]).toMatchObject({ state: 'claimed', code: null, codeRecorded: false, noticeCode: 'MOTE_CHAT_MAIN_EXTERNAL_AUDIENCE', input: { status: 'terminal-confirmed' } })
  const page = await f.sdk.call('space.mote.chat.events', { target: f.target, order: 'recent' })
  expect(page.events[0]).toMatchObject({ state: 'claimed', code: null, noticeCode: 'MOTE_CHAT_MAIN_EXTERNAL_AUDIENCE', handledBy: { agentSessionId: 'original-main' } })
  expect((await f.services.ingress!.inspect({ ingressId: original.ingressId })).ingress).toEqual(original)
  expect(f.inner.kernel.input).toHaveBeenCalledOnce()
})

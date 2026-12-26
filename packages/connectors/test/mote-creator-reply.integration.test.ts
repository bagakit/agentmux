import { expect, it, vi } from 'vitest'
import { realpath, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { connectAgentMuxRpc } from '@agentmux/core'
import { moteChatDiagnosisKey } from '@agentmux/core/mote-chat'
import { ScratchTopics } from '@agentmux/host/mote-resources'
import { saveObjectAvatarFile } from '../../../apps/host/src/object-avatar-files.js'
import { imagePng } from '../../../apps/desktop/test/fixtures/mote-identity-image.js'
import { FeishuAdapter } from '../src/adapters/feishu/index.js'
import { moteChatJourneyFixture as journey } from './fixtures/mote-chat-journey.js'
import { feishuConfig, feishuPayload, feishuSdkTransport } from './fixtures/feishu.js'
import { feishuCardElements, feishuPublicationHttp } from './fixtures/feishu-publication.js'
import { objectCliEnvironment, runCompiledObjectCli } from '../../core/test/helpers/object-cli-rpc.js'
import { runSourceObjectCli } from '../../core/test/helpers/source-object-cli.js'

const fixture = (protocol: 'feishu' | 'signed-room' = 'feishu') => journey(4, 60_000, 'headless', false, 'grok', undefined, 'bound', protocol)

async function connectionReplyCli(f: Awaited<ReturnType<typeof fixture>>, path: string, args: string[],
  run: (args: string[], env: NodeJS.ProcessEnv) => ReturnType<typeof runCompiledObjectCli> = runCompiledObjectCli) {
  const { agentSessionId, capability } = f.credentials(0)
  const result = await run(['--endpoint', 'unix:' + path, 'connection', 'reply', ...args],
    objectCliEnvironment(f.root, { AGENTMUX_AGENT_SESSION_ID: agentSessionId, AGENTMUX_AGENT_CAPABILITY: capability, NODE_NO_WARNINGS: '1' }))
  return JSON.parse(result.code === 0 ? result.stdout : result.stderr)
}

async function delivered(f: Awaited<ReturnType<typeof fixture>>, ingressId: string) {
  const transitions: unknown[] = []
  await vi.waitFor(async () => {
    const receipt = (await f.services.ingress!.inspect({ ingressId })).inputReceipt
    const observation = { status: receipt?.status, control: receipt?.control, observation: receipt?.observation }
    if (JSON.stringify(transitions.at(-1)) !== JSON.stringify(observation)) transitions.push(observation)
    expect(receipt?.status, JSON.stringify({ transitions, submissionErrors: f.submissionErrors })).toBe('terminal-confirmed')
  }, { timeout: 4000 })
}

it('discovers the exact reply capability in trusted input and sends through the real compiled CLI and original Outbox', async () => {
  const f = await fixture()
  expect(await f.wire.post(f.message('original-question'))).toBe(202)
  const source = await f.claimed('original-question'), credentials = f.credentials(0)
  const mid = source.input!.messageId
  await delivered(f, source.ingressId)
  expect(f.inner.kernel.input).toHaveBeenCalledOnce()
  for (const text of ['amux connection reply --source ' + mid, `amux connection reply inspect --source ${mid} --operation-id ID`, 'avoid polling in series', 'report uncertainty', 'Reply like a colleague in chat'])
    expect(f.inner.kernel.input).toHaveProperty('mock.calls.0.1.data', expect.stringContaining(text))
  await f.reply('original-main', 'private-internal-result', 'Internal Main work stays private')
  await f.services.publication!.refresh()
  const speechEffects = () => f.feishu!.messageCalls().filter(call => !/\/reactions(?:\/|$)/u.test(call.path))
  expect(speechEffects()).toEqual([])
  const input = { operationId: 'original-exact-reply', ingressId: source.ingressId, body: 'Answer only this original person' }
  const selector = ['--source', mid, '--operation-id', input.operationId]
  const empty = await connectionReplyCli(f, f.endpoint.path, ['inspect', ...selector])
  expect(empty, JSON.stringify(empty)).toMatchObject({ ok: false, error: { code: 'CONTROL_PERMISSION_DENIED' } })
  expect(await connectionReplyCli(f, f.endpoint.path, [...selector, '--text', input.body, '--mention', 'ou_other_person']))
    .toMatchObject({ ok: false, error: { code: 'CONNECTION_REPLY_MENTION_OUTSIDE_AUDIENCE' } })
  const reply = await connectionReplyCli(f, f.endpoint.path, [...selector, '--text', input.body, '--mention-back', '--wait-ms', '3000'])
  expect(reply, JSON.stringify(reply)).toMatchObject({ ok: true, result: { sourceMessageId: mid, operationId: input.operationId,
    deliveries: [{ state: 'confirmed', receipt: { state: 'confirmed', mapping: { address: { replyToMessageId: source.externalMessageId } } } }] } })
  expect(reply.result).not.toHaveProperty('body')
  expect(speechEffects()).toHaveLength(1)
  expect(speechEffects()[0]!.path).toBe('/open-apis/im/v1/messages/' + encodeURIComponent(source.externalMessageId) + '/reply')
  expect(JSON.parse(speechEffects()[0]!.body)).not.toHaveProperty('receive_id')
  expect(speechEffects()[0]!.body).toContain(input.body)
  expect(speechEffects()[0]!.body).toContain('<at id=' + source.actor.userId + '></at>')
  expect(speechEffects()[0]!.body).not.toContain('Internal Main work')
  await vi.waitFor(async () => expect(await connectionReplyCli(f, f.endpoint.path, ['inspect', ...selector]))
    .toMatchObject({ ok: true, result: { sourceMessageId: mid, deliveries: [{ state: 'confirmed',
      address: { replyToMessageId: source.externalMessageId, mentionUserId: source.actor.userId },
      receipt: { state: 'confirmed', mapping: { address: { replyToMessageId: source.externalMessageId, mentionUserId: source.actor.userId } } } }] } }))
  let inspection: Awaited<ReturnType<typeof f.cli>>
  await vi.waitFor(async () => { inspection = await f.cli('inspect', { operationId: input.operationId }, credentials); expect(inspection.deliveries).toMatchObject([{ state: 'confirmed' }]) })
  expect(inspection!.configuration).toBeNull()
  expect(inspection!.operation).not.toHaveProperty('configuration')
  expect(inspection!.operation.deliveryOperationIds).toEqual(reply.result.deliveries.map((delivery: { operationId: string }) => delivery.operationId))
  expect(inspection!.deliveries[0].reference.source).toEqual({ kind: 'mote-chat-reply', operationId: input.operationId, ingressId: source.ingressId })
  expect((await f.sdk.call('space.mote.chat.replies', { target: f.target, executionHostId: source.input!.hostId,
    agentSessionId: source.input!.agentSessionId })).replies).toEqual([{ ...input, messageId: mid,
    observedAt: inspection!.deliveries[0].receiptObservedAt, state: 'confirmed', confirmed: 1, total: 1 }])
  await f.restart()
  expect((await connectionReplyCli(f, f.endpoint.path, [...selector, '--text', input.body, '--mention-back'])).result.deliveryOperationIds)
    .toEqual(inspection!.operation.deliveryOperationIds)
  const changed = await f.cliRaw('reply', { ...input, body: 'Changed intent cannot reuse the operation' }, credentials)
  expect(changed.code).not.toBe(0); expect(changed.stdout + changed.stderr).toContain('MOTE_CHAT_OPERATION_CONFLICT')
  expect(speechEffects()).toHaveLength(1)
  expect(f.inner.kernel.input).toHaveBeenCalledOnce()
})

it('pages only original explicit private replies across a restart and refuses Agents and crossed scopes', async () => {
  const f = await fixture('signed-room')
  expect(await f.wire.post(f.message('private-source'))).toBe(202)
  const source = await f.claimed('private-source'), ingressId = source.ingressId
  await delivered(f, ingressId)
  const { hostId: executionHostId, agentSessionId, messageId } = source.input!
  const scope = { target: f.target, executionHostId, agentSessionId }, method = 'space.mote.chat.replies'
  await f.reply(agentSessionId, 'unrelated-native', 'Private work is not an explicit reply')
  expect(await f.sdk.call(method, scope)).toEqual({ ...scope, replies: [], next: null })
  const send = (operationId: string, body: string) =>
    f.sdk.call('space.mote.chat.reply', { operationId, ingressId, body }, { credentials: f.credentials(0) })
  const body = '  first\n' + '原文'.repeat(1400) + '\nlast  '
  const first = await send('multi-fragment', body)
  expect(first.operation.deliveryOperationIds).toHaveLength(2)
  await send('second-reply', 'Another explicit reply')
  const read = () => f.sdk.call(method, { ...scope, limit: 1 })
  await vi.waitFor(async () => expect((await read()).replies[0]?.state).toBe('confirmed'))
  const latest = await read()
  expect(latest.replies).toEqual([{ operationId: 'second-reply', messageId, ingressId, body: 'Another explicit reply',
    state: 'confirmed', confirmed: 1, total: 1, observedAt: expect.any(Number) }])
  expect(latest.next).toEqual(expect.any(String))
  await f.restart()
  const cursor = latest.next!
  const older = await f.sdk.call(method, { ...scope, cursor })
  const deliveries = (await f.sdk.call('space.mote.chat.inspect', { operationId: 'multi-fragment' })).deliveries!
  expect(older).toEqual({ ...scope, next: null, replies: [{ operationId: 'multi-fragment', messageId, ingressId, body, state: 'confirmed',
    confirmed: 2, total: 2, observedAt: Math.min(...deliveries.map(d => d.receiptObservedAt!)) }] })
  const cli = await runSourceObjectCli(['--endpoint', 'unix:' + f.endpoint.path, 'space', 'mote', 'chat', 'replies', '--input', '-'],
    objectCliEnvironment(f.root), JSON.stringify({ ...scope, limit: 1 }))
  expect(cli.code, cli.stderr).toBe(0)
  expect(JSON.parse(cli.stdout).result).toEqual(latest)
  for (const other of [{ ...scope, executionHostId: 'other' }, { ...scope, agentSessionId: 'other' }]) {
    expect((await f.sdk.call(method, other)).replies).toEqual([])
    await expect(f.sdk.call(method, { ...other, cursor })).rejects.toMatchObject({ code: 'MOTE_CHAT_CURSOR_INVALID' })
  }
  await expect(f.sdk.call(method, { ...scope, target: { ...scope.target, zoneId: 'other' } })).rejects.toThrow()
  await expect(f.sdk.call(method, scope, { credentials: f.credentials(0) })).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  await expect(f.services.moteChat!.replies(scope, { actor: { kind: 'agent', id: agentSessionId } })).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  expect(await f.services.moteChat!.replies({ ...scope, limit: 1 }, { actor: { kind: 'device', id: 'trusted' } })).toEqual(latest)
  const expired = new Error('Device disconnected')
  const assertCurrent = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(expired)
  await expect(f.services.moteChat!.replies(scope, { actor: { kind: 'device', id: 'trusted' }, assertCurrent })).rejects.toBe(expired)
  expect(f.wire.effects).toHaveLength(3)
})

it('refuses a crossed saved reply source, actor, payload or delivery without publishing or guessing', async () => {
  const f = await fixture('signed-room')
  expect(await f.wire.post(f.message('verified'))).toBe(202)
  const source = await f.claimed('verified'), ingressId = source.ingressId
  await delivered(f, ingressId)
  await f.sdk.call('space.mote.chat.reply', { operationId: 'verified-neighbor', ingressId, body: 'Other reply' }, { credentials: f.credentials(0) })
  const input = { operationId: 'original-verified', ingressId, body: 'Private reply' }
  const { operation } = await f.sdk.call('space.mote.chat.reply', input, { credentials: f.credentials(0) })
  const scope = { target: f.target, executionHostId: source.input!.hostId, agentSessionId: source.input!.agentSessionId }
  const read = () => f.sdk.call('space.mote.chat.replies', scope)
  await vi.waitFor(async () => expect((await read()).replies.map(row => row.state)).toEqual(['confirmed', 'confirmed']))
  const verified = await read(), neighbor = verified.replies[1]!
  const db = f.services.database!
  for (const [table, column, path, id] of [
    ['mote_chat_operation', 'intent_json', '$.actor.id', input.operationId],
    ['mote_chat_operation', 'intent_json', '$.input.body', input.operationId],
    ['mote_chat_reply', 'snapshot_json', '$.source.input.messageId', input.operationId],
    ['mote_chat_reply', 'snapshot_json', '$.proof.key.messageId', input.operationId],
    ['connector_publication_operation', 'operation_json', '$.payload.text', operation.deliveryOperationIds[0]!],
    ['connector_publication_operation', 'operation_json', '$.reference.source.ingressId', operation.deliveryOperationIds[0]!]
  ] as const) {
    const saved = db.prepare(`SELECT ${column} AS original FROM ${table} WHERE operation_id=?`).get(id)!
    db.prepare(`UPDATE ${table} SET ${column}=json_set(${column},?,'unrelated') WHERE operation_id=?`).run(path, id)
    try {
      if (table === 'connector_publication_operation' && path === '$.payload.text')
        await expect(f.sdk.call('space.mote.chat.reply', { ...input, waitMs: 3000 }, { credentials: f.credentials(0) }))
          .rejects.toMatchObject({ code: 'MOTE_CHAT_STORAGE_UNCONFIRMED' })
      expect(await read(), path).toEqual({ ...scope, replies: [neighbor], unavailable: 1, next: null })
      const page = await f.sdk.call('space.mote.chat.replies', { ...scope, limit: 1 })
      expect(page).toEqual({ ...scope, replies: [], unavailable: 1, next: expect.any(String) })
      expect(await f.sdk.call('space.mote.chat.replies', { ...scope, cursor: page.next! })).toEqual({ ...scope, replies: [neighbor], next: null })
    }
    finally { db.prepare(`UPDATE ${table} SET ${column}=? WHERE operation_id=?`).run(String(saved.original), id) }
  }
  const outbox = f.services.publication!.store, inspect = outbox.inspect.bind(outbox)
  const missing = vi.spyOn(outbox, 'inspect').mockImplementation(id => id === operation.deliveryOperationIds[0] ? null : inspect(id))
  try { expect((await read()).replies).toEqual([{ ...input, messageId: source.input!.messageId, state: 'unconfirmed', confirmed: 0, total: 1, observedAt: null }, neighbor]) }
  finally { missing.mockRestore() }
  expect(await read()).toEqual(verified)
  expect(f.wire.effects).toHaveLength(2)
})

it('keeps the exact renamed Main author in Feishu private replies while its optional avatar is slow or missing', async () => {
  const socket = feishuSdkTransport(), author = 'original-external-user', room = 'oc_original_private'
  let uploads = 0, uploadUnknown = false
  const platform = await feishuPublicationHttp(call => {
    if (call.path.includes('/application/v6/')) return { status: 200, body: { code: 0, data: { app: { app_id: feishuConfig.application.appId, creator_id: author } } } }
    if (call.path.endsWith('/im/v1/images')) {
      uploads++
      return { status: 200, body: { code: 0, data: uploadUnknown ? {} : { image_key: 'img_original_mote_' + uploads } } }
    }
  })
  try {
    const f = await journey(0, 60_000, 'headless', false, 'grok', undefined, 'bound', 'signed-room', 'local', {
      adapter: new FeishuAdapter({ http: platform.http }), application: feishuConfig.application, credential: 'fixture-credential',
    }, false)
    await vi.waitFor(() => expect(socket.sockets).toHaveLength(1))
    const { configuration } = await f.cli('inspect', { target: f.target })
    const saved = await f.cli('configure', { operationId: 'confirm-original-creator', target: f.target,
      expectedRevision: configuration.revision, expectedConnectionRevision: 1, refreshCreator: true, values: configuration.values })
    expect(saved.configuration.creator).toMatchObject({ userId: author })
    const originalDirectory = await realpath(f.topic.physicalDirectoryPath!)
    const image = await saveObjectAvatarFile(originalDirectory, imagePng())
    const setAvatar = (avatar: typeof image) => writeFile(f.configurationPath, JSON.stringify({
      ...f.config, appearance: { spaceObjectIcons: { [f.target.spaceId]: avatar } },
    }))
    await setAvatar(image)
    const rename = (name: string, expectedNameRevision: number) => f.sdk.call('agent.rename', {
      agentSessionId: 'original-main', name, expectedNameRevision, operationId: 'name-' + expectedNameRevision,
    })
    async function send(id: string) {
      const event = feishuPayload({ chat_type: 'p2p', chat_id: room, message_id: id, mentions: [], content: JSON.stringify({ text: 'Original private question' }) })
      event.header.event_id = 'event-' + id
      platform.seedParent(id, room)
      await socket.receive(event)
      const source = await vi.waitFor(async () => {
        const intake = (await f.records()).find(record => record.externalMessageId === id)
        expect(intake?.input?.agentSessionId).toBe('original-main')
        return intake!
      })
      await delivered(f, source.ingressId)
      const selector = ['--source', source.input!.messageId, '--operation-id', 'reply-' + id]
      const body = 'Original reply for ' + id.replaceAll('-', ' ')
      const reply = (...args: string[]) => connectionReplyCli(f, f.endpoint.path, args, runSourceObjectCli)
      const inspect = () => reply('inspect', ...selector, '--presentation')
      const submitted = await reply(...selector, '--text', body)
      expect(submitted, JSON.stringify(submitted)).toMatchObject({ ok: true })
      const receipt = await vi.waitFor(async () => {
        const saved = await inspect()
        expect(saved, JSON.stringify(saved)).toMatchObject({
          ok: true, result: { deliveries: [{ state: 'confirmed', address: { replyToMessageId: source.externalMessageId },
            receipt: { state: 'confirmed', mapping: { address: { replyToMessageId: source.externalMessageId } } } }] },
        })
        return saved.result.deliveries[0]
      }, { timeout: 7_000 })
      const replies = platform.messageCalls().filter(call => call.method === 'POST' && call.path === '/open-apis/im/v1/messages/' + encodeURIComponent(id) + '/reply')
      expect(replies).toHaveLength(1)
      const card = JSON.parse(JSON.parse(replies[0]!.body).content)
      const elements = feishuCardElements(card)
      expect(elements.map(element => element.content)).toContain(body)
      expect(JSON.stringify(receipt.presentation)).not.toContain('img_original_mote_')
      const original = f.services.publication!.store.inspect(receipt.operationId)!
      expect(original.prepared).not.toHaveProperty('authorPortrait')
      if (original.cardPreparation) expect(original.cardPreparation.prepared).not.toHaveProperty('authorPortrait')
      return { identity: elements[0], avatar: receipt.presentation?.avatar, deliveryOperationId: receipt.operationId, inspect,
        inspectLegacy: () => connectionReplyCli(f, f.endpoint.path, ['inspect', ...selector]) }
    }

    await rename('Original Main', 0)
    expect(await send('before-rename')).toMatchObject({
      identity: { text: { content: 'Original Main · Agent' }, icon: { tag: 'custom_icon', img_key: 'img_original_mote_1' } },
      avatar: { source: 'selected', preparation: 'available', upload: 'confirmed', render: 'custom' },
    })
    await rename('Renamed Main', 1)
    const renamed = await send('after-rename')
    expect(renamed).toMatchObject({
      identity: { text: { content: 'Renamed Main · Agent' }, icon: { tag: 'custom_icon', img_key: 'img_original_mote_1' } },
      avatar: { source: 'selected', preparation: 'available', upload: 'reused', render: 'custom' },
    })
    const detailed = await f.sdk.call('connection.delivery.inspect', { operationId: renamed.deliveryOperationId, includePresentation: true })
    expect(detailed.delivery?.presentation?.avatar).toEqual(renamed.avatar)
    const legacy = await renamed.inspectLegacy()
    expect(legacy, JSON.stringify(legacy)).toMatchObject({ ok: true, result: { deliveries: [{ state: 'confirmed' }] } })
    expect(legacy.result.deliveries[0].presentation?.avatar).toBeUndefined()
    const beforeRestart = platform.messageCalls().filter(call => call.method === 'POST' && call.path.endsWith('/reply')).length
    const sockets = socket.sockets.length
    await f.restart()
    await vi.waitFor(() => expect(socket.sockets.length).toBeGreaterThan(sockets))
    expect((await renamed.inspect()).result.deliveries[0].presentation.avatar).toEqual(renamed.avatar)
    expect(platform.messageCalls().filter(call => call.method === 'POST' && call.path.endsWith('/reply'))).toHaveLength(beforeRestart)
    expect(await send('after-host-reopen')).toMatchObject({
      identity: { text: { content: 'Renamed Main · Agent' }, icon: { tag: 'custom_icon', img_key: 'img_original_mote_1' } },
      avatar: { upload: 'reused', render: 'custom' },
    })

    await unlink(join(originalDirectory, '.agentmux', 'avatars', image.fileName))
    const missing = await send('missing-avatar')
    expect(missing).toMatchObject({
      identity: { text: { content: 'Renamed Main · Agent' }, icon: { tag: 'standard_icon', token: 'robot_outlined' } },
      avatar: { source: 'selected', preparation: 'unavailable', render: 'fallback' },
    })
    expect(missing.avatar).not.toHaveProperty('upload')
    expect(uploads).toBe(1)
    await saveObjectAvatarFile(originalDirectory, imagePng())

    const pending = Promise.withResolvers<void>()
    const read = ScratchTopics.prototype.avatarTargetDirectory
    const entered = Promise.withResolvers<void>()
    const slow = vi.spyOn(ScratchTopics.prototype, 'avatarTargetDirectory').mockImplementation(async function (this: ScratchTopics, ...args) {
      if (slow.mock.calls.length === 1) {
        entered.resolve()
        await pending.promise
      }
      return read.apply(this, args)
    })
    try {
      const reading = send('avatar-reading')
      await entered.promise
      expect(await reading).toMatchObject({
        identity: { text: { content: 'Renamed Main · Agent' } },
        avatar: { source: 'selected', preparation: 'unconfirmed', render: 'fallback' },
      })
      await rename('Latest Main', 2)
      expect(await send('renamed-during-avatar-read')).toMatchObject({
        identity: { text: { content: 'Latest Main · Agent' }, icon: { tag: 'standard_icon', token: 'robot_outlined' } },
        avatar: { preparation: 'unconfirmed', render: 'fallback' },
      })
      expect(slow).toHaveBeenCalledOnce()
      await setAvatar(await saveObjectAvatarFile(originalDirectory, imagePng(256, 256, [22, 110, 171])))
      expect(await send('replace-during-avatar-read')).toMatchObject({
        identity: { text: { content: 'Latest Main · Agent' }, icon: { tag: 'custom_icon', img_key: 'img_original_mote_2' } },
        avatar: { source: 'selected', preparation: 'available', upload: 'confirmed', render: 'custom' },
      })
    } finally {
      pending.resolve()
      slow.mockRestore()
    }
    await setAvatar(await saveObjectAvatarFile(originalDirectory, imagePng(256, 256, [29, 62, 173])))
    uploadUnknown = true
    expect(await send('unknown-avatar-upload')).toMatchObject({
      identity: { text: { content: 'Latest Main · Agent' }, icon: { tag: 'standard_icon', token: 'robot_outlined' } },
      avatar: { source: 'selected', preparation: 'available', upload: 'unknown', render: 'fallback' },
    })
    expect(uploads).toBe(3)
  } finally { await platform.close() }
}, 60_000)

it('retains confirmed Feishu body delivery when the native address details are missing or different', async () => {
  let room: string | undefined
  const f = await journey(4, 60_000, 'headless', false, 'grok', call => call.path.endsWith('/reply') && room ? {
    status: 200, body: { code: 0, data: { message_id: 'observed-body', chat_id: room, msg_type: 'interactive',
      parent_id: 'different-parent', mentions: [{ id_type: 'open_id', id: 'ou_different_actor' }] } }
  } : undefined, 'bound')
  expect(await f.wire.post(f.message('missing-address-proof'))).toBe(202)
  const source = await f.claimed('missing-address-proof')
  room = source.externalConversationId
  await delivered(f, source.ingressId)
  const exact = ['--source', source.input!.messageId, '--operation-id', 'body-only-proof']
  expect(await connectionReplyCli(f, f.endpoint.path, [...exact, '--text', 'Original body', '--mention', f.creator.userId])).toMatchObject({ ok: true })
  await vi.waitFor(async () => {
    const read = await connectionReplyCli(f, f.endpoint.path, ['inspect', ...exact])
    expect(read).toMatchObject({ ok: true, result: { deliveries: [{ address: { replyToMessageId: source.externalMessageId, mentionUserId: f.creator.userId },
      receipt: { state: 'confirmed', mapping: { messageId: 'observed-body' } } }] } })
    expect(read.result.deliveries[0].receipt.mapping).not.toHaveProperty('address')
  })
  expect(f.feishu!.messageCalls().filter(call => call.path.endsWith('/reply'))).toHaveLength(1)
})

it('uses the execution CLI to reply and read the same operation at the original Connector', async () => {
  const f = await journey(4, 60_000, 'headless', false, 'grok', undefined, 'bound', 'signed-room', 'remote')
  expect(await f.wire.post(f.message('original-remote-question'))).toBe(202)
  const original = await f.claimed('original-remote-question')
  await delivered(f, original.ingressId)
  expect(await f.wire.post(f.message('another-remote-question'))).toBe(202)
  const other = await f.claimed('another-remote-question')
  await delivered(f, other.ingressId)
  f.setExecutionReplyRoute(true)
  const credentials = f.credentials(0)
  const cli = async (action: 'reply' | 'inspect', input: object) => {
    const result = await runCompiledObjectCli(['--endpoint', 'unix:' + f.executionEndpoint!.path, 'space', 'mote', 'chat', action, '--input', '-'],
      objectCliEnvironment(f.root, { AGENTMUX_AGENT_SESSION_ID: credentials.agentSessionId, AGENTMUX_AGENT_CAPABILITY: credentials.capability, NODE_NO_WARNINGS: '1' }), JSON.stringify(input))
    return JSON.parse(result.code === 0 ? result.stdout : result.stderr)
  }
  const input = { operationId: '工单/原答复-1', ingressId: original.ingressId, body: 'Replies use the original conversation', sourceMessageId: original.input!.messageId }
  expect(await cli('reply', { ...input, ingressId: other.ingressId })).toMatchObject({ ok: false, error: { code: 'CONTROL_PERMISSION_DENIED' } })
  expect(f.wire.effects).toHaveLength(0)
  const saved = await cli('reply', { ...input, waitMs: 3000 })
  expect(saved).toMatchObject({ ok: true, result: { operation: { operationId: input.operationId, ingressId: original.ingressId },
    deliveries: [{ receipt: { state: 'confirmed' } }] } })
  await vi.waitFor(() => expect(f.wire.effects).toEqual([expect.objectContaining({ room: original.externalConversationId, text: input.body })]))
  const selector = { operationId: input.operationId, sourceMessageId: input.sourceMessageId }
  f.setExecutionReplyRoute(false)
  expect(await cli('inspect', selector)).toMatchObject({ ok: false, error: { code: 'MOTE_CHAT_REPLY_ROUTE_UNCONFIRMED' } })
  f.setExecutionReplyRoute(true)
  expect(await cli('inspect', selector)).toMatchObject({ ok: true, result: { operation: saved.result.operation } })
  expect(await cli('reply', input)).toMatchObject({ ok: true, result: { operation: saved.result.operation } })
  const replyFlags = ['--source', selector.sourceMessageId, '--operation-id', selector.operationId]
  expect(await connectionReplyCli(f, f.executionEndpoint!.path, [...replyFlags, '--text', input.body]))
    .toMatchObject({ ok: true, result: { ...selector, deliveries: [{ state: 'confirmed' }] } })
  expect(await connectionReplyCli(f, f.executionEndpoint!.path, ['inspect', '--source', other.input!.messageId, '--operation-id', selector.operationId]))
    .toMatchObject({ ok: false, error: { code: 'CONTROL_PERMISSION_DENIED' } })
  expect(f.wire.effects).toHaveLength(1)
  expect(f.start).toHaveBeenCalledOnce()
}, 40_000)

it('uses a second wire protocol and preserves every long reply fragment without sharing other Main output', async () => {
  const f = await fixture('signed-room')
  expect(await f.wire.post(f.message('fragment-source'))).toBe(202)
  const source = await f.claimed('fragment-source'), body = 'Complete authored answer. '.repeat(1000)
  await delivered(f, source.ingressId)
  const sdk = await connectAgentMuxRpc({ endpoint: f.endpoint, credentials: f.credentials(0) })
  try {
    const reply = await sdk.call('space.mote.chat.reply', { operationId: 'fragmented-reply', ingressId: source.ingressId, body, waitMs: 3000 })
    expect(reply.operation.deliveryOperationIds.length).toBeGreaterThan(1)
    expect(reply.deliveries.map(d => d.receipt?.state)).toEqual(reply.operation.deliveryOperationIds.map(() => 'confirmed'))
    expect(f.wire.effects).toHaveLength(reply.operation.deliveryOperationIds.length)
    expect(f.wire.effects.map(effect => effect.text).join('')).toBe(body)
    expect(f.wire.effects.every(effect => effect.room === source.externalConversationId)).toBe(true)
    await f.reply('original-main', 'unrelated-private-result', 'Do not include this unrelated private text')
    await f.services.publication!.refresh()
    expect(f.wire.effects.map(effect => effect.text).join('')).toBe(body)
    const ids = reply.operation.deliveryOperationIds, outbox = f.services.publication!.store
    const read = outbox.inspect.bind(outbox)
    const missing = vi.spyOn(outbox, 'inspect').mockImplementation(id => id === ids[0] ? null : read(id))
    try {
      const observed = await sdk.call('connection.reply.inspect', { sourceMessageId: source.input!.messageId, operationId: reply.operation.operationId })
      expect(observed.deliveryOperationIds).toEqual(ids)
      expect(observed.deliveries.map(delivery => delivery.operationId)).toEqual(ids.slice(1))
      expect(f.wire.effects).toHaveLength(ids.length)
    } finally { missing.mockRestore() }
  } finally { await sdk.dispose() }
})

it('requires the original claim and recipient while allowing its exact native semantic recovery', async () => {
  const f = await fixture('signed-room')
  expect(await f.wire.post(f.message('before-recovery'))).toBe(202)
  const source = await f.claimed('before-recovery'), original = (await f.client.readAgentSession('original-main'))!
  await delivered(f, source.ingressId)
  await f.bindMain('replacement-main')
  const wrong = await f.cliRaw('reply', { operationId: 'wrong-recipient', ingressId: source.ingressId, body: 'Wrong recipient must not send' }, f.credentials(1))
  expect(wrong.code).not.toBe(0); expect(wrong.stdout + wrong.stderr).toContain('CONTROL_PERMISSION_DENIED')
  const missing = await f.cliRaw('reply', { operationId: 'no-claim', ingressId: 'absent-original-claim', body: 'Missing source' }, f.credentials(0))
  expect(missing.code).not.toBe(0); expect(missing.stdout + missing.stderr).toContain('MOTE_CHAT_REPLY_SOURCE_UNCONFIRMED')
  f.endRun(original.run.runId)
  const recovery = await f.client.ensureAgentContinuity({ agentSessionId: original.agentSessionId, expectedRun: original.run,
    operationId: 'original-recipient-recovery', trigger: 'input', policy: { continuationEnabled: false, reminderMode: 'off' } })
  expect(recovery.kind).toBe('resumed')
  const resumed = await f.cli('reply', { operationId: 'reply-from-resumed-original', ingressId: source.ingressId, body: 'Original recipient after native recovery' }, f.credentials(2))
  await vi.waitFor(() => expect(f.wire.effects).toHaveLength(1))
  expect(f.wire.effects[0]!.room).toBe(source.externalConversationId)
  const otherInspect = await f.cliRaw('inspect', { operationId: resumed.operation.operationId }, f.credentials(1))
  expect(otherInspect.code).not.toBe(0); expect(otherInspect.stdout + otherInspect.stderr).toContain('CONTROL_PERMISSION_DENIED')
  expect(f.wire.effects).toHaveLength(1)
})

it('returns a definitive failure promptly without another platform attempt', async () => {
  const f = await fixture('signed-room')
  expect(await f.wire.post(f.message('platform-refusal'))).toBe(202)
  const source = await f.claimed('platform-refusal')
  await delivered(f, source.ingressId)
  const effects = vi.spyOn(f.wire.adapter.publication!, 'dispatch').mockResolvedValue({ state: 'not-applied', reason: 'platform-rejected' })
  try {
    const receipt = await f.sdk.call('connection.reply', { operationId: 'platform-refusal', sourceMessageId: source.input!.messageId,
      body: 'Private answer', waitMs: 30000 }, { credentials: f.credentials(0) })
    expect(receipt.deliveries).toMatchObject([{ state: 'not-applied', receipt: { state: 'not-applied', reason: 'platform-rejected' } }])
    expect(effects).toHaveBeenCalledOnce()
  } finally { effects.mockRestore() }
}, 15000)

it('keeps an applied reply with lost ACK inspect-only across owner restart without repeating its dispatch', async () => {
  const f = await fixture('signed-room')
  expect(await f.wire.post(f.message('unknown-reply'))).toBe(202)
  const source = await f.claimed('unknown-reply'), adapter = f.wire.adapter.publication!, dispatch = adapter.dispatch.bind(adapter), inspect = adapter.inspect!.bind(adapter)
  await delivered(f, source.ingressId)
  let readable = false
  const effects = vi.spyOn(adapter, 'dispatch').mockImplementation(async (...args) => { await dispatch(...args); throw new Error('Original platform ACK lost') })
  const observations = vi.fn<typeof inspect>(async (...args) => readable ? await inspect(...args) : null)
  adapter.inspect = observations
  const input = { operationId: 'original-unknown-reply', ingressId: source.ingressId, body: 'One original external effect' }
  const replies = async () => (await f.sdk.call('space.mote.chat.replies', { target: f.target, executionHostId: source.input!.hostId,
    agentSessionId: source.input!.agentSessionId })).replies
  const reply = await f.cli('reply', input, f.credentials(0))
  await vi.waitFor(() => expect(f.wire.effects).toHaveLength(1))
  await vi.waitFor(async () => expect((await f.cli('inspect', { operationId: input.operationId }, f.credentials(0))).deliveries).toMatchObject([{ state: 'unknown' }]))
  expect(await f.wire.post(f.message('unanswered-neighbor'))).toBe(202)
  const neighbor = await f.claimed('unanswered-neighbor')
  await delivered(f, neighbor.ingressId)
  const originalKey = moteChatDiagnosisKey(f.target, source.ingressId)
  const neighborKey = moteChatDiagnosisKey(f.target, neighbor.ingressId)
  const rows = async () => (await f.cli('diagnose', { target: f.target })).incoming.rows
  expect(await rows()).toEqual(expect.arrayContaining([
    expect.objectContaining({ key: originalKey, reply: { state: 'unconfirmed', confirmed: 0, total: 1 } }),
    expect.objectContaining({ key: neighborKey, reply: { state: 'not-started' } })
  ]))
  const redacted = await f.cli('diagnose', { target: f.target }, f.credentials(0))
  expect(redacted.incoming.rows.every((row: { reply?: unknown }) => row.reply === undefined)).toBe(true)
  const subscription = vi.spyOn(f.services.publication!.store, 'waitForReply')
  const waiting = f.services.moteChat!.reply({ ...input, waitMs: 30000 }, {
    actor: { kind: 'agent', id: f.credentials(0).agentSessionId }, agentHostId: source.input!.hostId
  })
  const stopped = expect(waiting).rejects.toMatchObject({ code: 'MOTE_CHAT_STORAGE_UNCONFIRMED' })
  await vi.waitFor(() => expect(subscription).toHaveBeenCalledOnce())
  await f.restart()
  await stopped
  expect(await replies()).toEqual([{ ...input, messageId: source.input!.messageId, observedAt: null, state: 'unconfirmed', confirmed: 0, total: 1 }])
  expect((await f.cli('reply', input, f.credentials(0))).operation).toEqual(reply.operation)
  expect(effects).toHaveBeenCalledOnce()
  readable = true; f.services.publication!.refresh()
  // A startup inspection can still own the lane. Its unchanged result waits for the next Host refresh.
  await vi.waitFor(async () => expect((await f.cli('inspect', { operationId: input.operationId }, f.credentials(0))).deliveries)
    .toMatchObject([{ state: 'confirmed' }]), { timeout: 8000 })
  expect((await rows()).find((row: { key: string }) => row.key === originalKey))
    .toHaveProperty('reply', { state: 'confirmed', confirmed: 1, total: 1 })
  expect(await replies()).toEqual([{ ...input, messageId: source.input!.messageId, observedAt: expect.any(Number), state: 'confirmed', confirmed: 1, total: 1 }])
  expect(effects).toHaveBeenCalledOnce(); expect(f.wire.effects).toHaveLength(1)
  expect(observations).toHaveBeenCalled()
  expect(observations.mock.calls.every(([prepared]) => reply.operation.deliveryOperationIds.includes(prepared.requestKey))).toBe(true)
})

it('does not turn a retained claim into reply authority before the original Core input is delivered', async () => {
  const f = await fixture('signed-room'), submit = f.client.submitAgentMessage.bind(f.client)
  let blocked = true
  vi.spyOn(f.client, 'submitAgentMessage').mockImplementation(async (...args) => {
    if (blocked) throw new Error('Original input has not reached Core')
    return await submit(...args)
  })
  expect(await f.wire.post(f.message('claimed-only'))).toBe(202)
  const source = await f.claimed('claimed-only'), input = { operationId: 'wait-for-original-delivery', ingressId: source.ingressId, body: 'Only after original delivery' }
  expect(f.inner.kernel.input).not.toHaveBeenCalled()
  const before = await f.cliRaw('reply', input, f.credentials(0))
  expect(before.code).not.toBe(0); expect(before.stdout + before.stderr).toContain('MOTE_CHAT_REPLY_INPUT_UNDELIVERED')
  expect(f.wire.effects).toHaveLength(0)
  expect((await f.cli('inspect', { operationId: input.operationId })).operation).toBeNull()
  blocked = false
  await f.services.ingress!.dispatch(source.ingressId)
  await delivered(f, source.ingressId)
  await f.cli('reply', input, f.credentials(0))
  await vi.waitFor(() => expect(f.wire.effects).toHaveLength(1))
  expect(f.inner.kernel.input).toHaveBeenCalledOnce()
})

it.each(['audience', 'binding', 'ingress', 'ordinal', 'count', 'duplicate'] as const)('rejects a wrong %s delivery DTO at the real public reply consumer while preserving its original operation', async fault => {
  const f = await fixture('signed-room')
  expect(await f.wire.post(f.message('codec-source'))).toBe(202)
  const source = await f.claimed('codec-source'), reply = f.services.moteChat!.reply.bind(f.services.moteChat!)
  await delivered(f, source.ingressId)
  const corrupt = vi.spyOn(f.services.moteChat!, 'reply').mockImplementationOnce(async (...args) => {
    const value = await reply(...args)
    return { ...value, deliveries: fault === 'duplicate' ? [...value.deliveries, ...value.deliveries] : value.deliveries.map(delivery => fault === 'audience'
      ? { ...delivery, target: { ...delivery.target, externalConversationId: 'another-private-person' } }
      : fault === 'binding' ? { ...delivery, bindingId: 'another-original-binding' }
      : fault === 'ingress' && delivery.reference.source.kind === 'mote-chat-reply' ? { ...delivery, reference: { ...delivery.reference, source: { ...delivery.reference.source, ingressId: 'another-original-ingress' } } }
      : { ...delivery, fragment: { ...delivery.fragment, ...(fault === 'ordinal' ? { ordinal: 1, count: 2 } : { count: delivery.fragment.count + 1 }) } }) }

  })
  const input = { operationId: 'codec-original-reply', ingressId: source.ingressId, body: 'Original audience survives malformed response' }
  const sdk = await connectAgentMuxRpc({ endpoint: f.endpoint, credentials: f.credentials(0) })
  try { await expect(sdk.call('space.mote.chat.reply', input)).rejects.toMatchObject({ code: 'CONTROL_PROTOCOL_ERROR' }) } finally { await sdk.dispose() }
  corrupt.mockRestore()
  await vi.waitFor(() => expect(f.wire.effects).toHaveLength(1))
  const inspected = await f.cli('inspect', { operationId: input.operationId }, f.credentials(0))
  expect(inspected.operation.ingressId).toBe(source.ingressId)
  expect(inspected.deliveries[0].target.externalConversationId).toBe(source.externalConversationId)
  expect(f.wire.effects[0]!.room).toBe(source.externalConversationId)
})

it('pauses a prepared reply on exact chat policy change while keeping its original receipt readable', async () => {
  const f = await fixture('signed-room')
  expect(await f.wire.post(f.message('paused-original'))).toBe(202)
  const source = await f.claimed('paused-original')
  await delivered(f, source.ingressId)
  const owner = Reflect.get(f.services.publication!, 'options').connections
  const resolve = owner.resolveCredential.bind(owner)
  let release!: () => void, entered!: () => void
  const held = new Promise<void>(done => { release = done }), arrived = new Promise<void>(done => { entered = done })
  const credential = vi.spyOn(owner, 'resolveCredential').mockImplementation(async (...args) => { entered(); await held; return await resolve(...args) })
  const input = { operationId: 'paused-reply', ingressId: source.ingressId, body: 'Retain this exact pending answer' }
  const original = await f.cli('reply', input, f.credentials(0))
  await arrived
  expect((await f.sdk.call('space.mote.chat.diagnose', { target: f.target })).incoming?.rows[0]?.reply)
    .toEqual({ state: 'saved', confirmed: 0, total: 1 })
  const configuration = (await f.sdk.call('space.mote.chat.inspect', { target: f.target })).configuration!
  const disabled = await f.sdk.call('space.mote.chat.configure', { operationId: 'pause-exact-chat', target: f.target, expectedRevision: configuration.revision,
    expectedConnectionRevision: 1, values: { ...configuration.values, enabled: false } })
  release(); credential.mockRestore()
  const inspection = await f.cli('inspect', { operationId: input.operationId }, f.credentials(0))
  expect(inspection.operation).toEqual(original.operation)
  expect(inspection.configuration).toBeNull()
  expect(inspection.deliveries).toMatchObject([{ state: 'pending' }])
  expect(f.wire.effects).toHaveLength(0)
  expect((await f.client.runtimeSubject({ kind: 'terminal-run', runId: source.input!.expectedRun.runId })).run.state).toBe('running')
  await f.sdk.call('space.mote.chat.configure', { operationId: 'resume-exact-chat', target: f.target, expectedRevision: disabled.configuration.revision,
    expectedConnectionRevision: 1, values: configuration.values })
  f.services.publication!.refresh()
  await vi.waitFor(() => expect(f.wire.effects).toHaveLength(1))
  expect((await f.cli('inspect', { operationId: input.operationId }, f.credentials(0))).operation).toEqual(original.operation)
})

it('preserves a legitimately saved original reply when this owner later shares the Session', async () => {
  const f = await fixture('signed-room')
  expect(await f.wire.post(f.message('reply-before-sharing'))).toBe(202)
  const source = await f.claimed('reply-before-sharing'); await delivered(f, source.ingressId)
  const owner = Reflect.get(f.services.publication!, 'options').connections, resolve = owner.resolveCredential.bind(owner)
  let release!: () => void, entered!: () => void
  const held = new Promise<void>(done => { release = done }), arrived = new Promise<void>(done => { entered = done })
  const credential = vi.spyOn(owner, 'resolveCredential').mockImplementation(async (...args) => { entered(); await held; return await resolve(...args) })
  const input = { operationId: 'legal-original-reply', ingressId: source.ingressId, body: 'Original person’s saved answer' }
  const reply = await f.cli('reply', input, f.credentials(0)); await arrived
  await f.shareMain('sharing-after-reply-admission')
  release(); credential.mockRestore()
  await vi.waitFor(() => expect(f.wire.effects.some(effect => effect.room === source.externalConversationId && effect.text === input.body)).toBe(true))
  const inspected = await f.cli('inspect', { operationId: input.operationId }, f.credentials(0))
  expect(inspected.operation).toEqual(reply.operation)
  expect(inspected.deliveries).toMatchObject([{ state: 'confirmed' }])
  expect((await f.cli('reply', input, f.credentials(0))).operation).toEqual(reply.operation)
  expect(f.wire.effects.filter(effect => effect.room === source.externalConversationId)).toHaveLength(1)
})

it.each([{ runtimeId: 'another-hosting-runtime', ownerInstanceId: 'fixture-instance' }, { runtimeId: 'fixture-original-core', ownerInstanceId: 'old-hosting-owner' }])('honors an explicit wrong or old hosting fence $runtimeId/$ownerInstanceId', async runtimeFence => {
  const f = await fixture('signed-room')
  expect(await f.wire.post(f.message('fenced-original'))).toBe(202)
  const source = await f.claimed('fenced-original'); await delivered(f, source.ingressId)
  const sdk = await connectAgentMuxRpc({ endpoint: f.endpoint, credentials: f.credentials(0) })
  const input = { operationId: 'wrong-hosting-fence-reply', ingressId: source.ingressId, body: 'No wrong owner effect' }
  try {
    await expect(sdk.call('space.mote.chat.reply', input, { runtimeFence })).rejects.toMatchObject({ code: runtimeFence.runtimeId === 'fixture-original-core' ? 'RUNTIME_OWNER_CHANGED' : 'RUNTIME_OWNER_MISMATCH' })
    await expect(sdk.call('space.mote.chat.inspect', { operationId: input.operationId }, { runtimeFence })).rejects.toMatchObject({ code: runtimeFence.runtimeId === 'fixture-original-core' ? 'RUNTIME_OWNER_CHANGED' : 'RUNTIME_OWNER_MISMATCH' })
    expect((await f.sdk.call('space.mote.chat.inspect', { operationId: input.operationId })).operation).toBeNull()
    expect(f.wire.effects).toHaveLength(0)
    await sdk.call('space.mote.chat.reply', input)
    await vi.waitFor(() => expect(f.wire.effects).toHaveLength(1))
  } finally { await sdk.dispose() }
})

it('rechecks the hosting fence after original Core proof and retains the request for its current owner', async () => {
  const f = await fixture('signed-room')
  expect(await f.wire.post(f.message('owner-changed-during-proof'))).toBe(202)
  const source = await f.claimed('owner-changed-during-proof'); await delivered(f, source.ingressId)
  const read = f.services.ingress!.inspect.bind(f.services.ingress!)
  const proof = vi.spyOn(f.services.ingress!, 'inspect').mockImplementationOnce(async (...args) => { const result = await read(...args); f.replaceHostingOwner(); return result })
  const sdk = await connectAgentMuxRpc({ endpoint: f.endpoint, credentials: f.credentials(0) })
  const input = { operationId: 'original-proof-fence', ingressId: source.ingressId, body: 'One reply at the correct owner' }
  try {
    await expect(sdk.call('space.mote.chat.reply', input, { runtimeFence: { runtimeId: 'fixture-original-core', ownerInstanceId: 'fixture-instance' } })).rejects.toMatchObject({ code: 'RUNTIME_OWNER_CHANGED' })
    expect(f.wire.effects).toHaveLength(0); proof.mockRestore()
    expect((await f.sdk.call('space.mote.chat.inspect', { operationId: input.operationId })).operation).toBeNull()
    await sdk.call('space.mote.chat.reply', input)
    await vi.waitFor(() => expect(f.wire.effects).toHaveLength(1))
  } finally { await sdk.dispose() }
})

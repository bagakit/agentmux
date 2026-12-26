import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it, vi } from 'vitest'
import type { ContextSignal, UserContextChannel } from '@agentmux/core'
import { fixture, person, ref, source, target } from './helpers/context-heartbeat.js'

const settings = { source, enabled: true, retention: 'full' } as const
const grant = { ...ref, source, target, userId: 'local' } as const
const archive = { ...grant, subscriptionId: 'archive', scope: { read: 'full', range: { from: 1, to: 20 } } } as const
const action = { ...ref, operationId: 'original' }
const denied = { code: 'CONTROL_PERMISSION_DENIED' }
const manual = ['account', 'history', 'on-demand', 'send', 'automation'] as const
const documents = ['account', 'document', 'automation'] as const
const note: ContextSignal = { id: 'item', at: 10, senderId: 'author', kind: 'text', text: 'Original text' }

function channel(capabilities: UserContextChannel['capabilities'] = ['account', 'history', 'send', 'automation']) {
  const collect = vi.fn<UserContextChannel['collect']>(async (_source, _cursor, current) => {
    await current()
    return { cursor: 'next', more: false, events: [note] }
  })
  const send = vi.fn<NonNullable<UserContextChannel['send']>>(async (_source, _input, current) => {
    await current()
    return { messageId: 'sent' }
  })
  return { adapterId: source.adapterId, capabilities, account: async () => source.accountId, collect, send }
}

afterEach(() => { vi.useRealTimers() })

it('keeps dated reading and manual checks on an on-demand adapter even when it exposes live methods', async () => {
  const adapter = channel(manual)
  const f = fixture(false, undefined, undefined, [adapter])
  const { owner } = f.host
  await expect(f.grant()).rejects.toMatchObject(denied)
  await expect(owner.call('context.source', { ...settings, continuous: true }, person)).rejects.toMatchObject(denied)
  await owner.call('context.source', settings, person)
  await owner.call('context.collect', { source }, person)
  const saved = await owner.call('context.subscribe', archive, person)
  await owner.call('context.sync', { subscriptionId: archive.subscriptionId }, person)
  const events = await owner.call('context.events', { subscriptionId: archive.subscriptionId }, person)
  expect(events.events).toMatchObject([{ text: note.text }])
  expect(saved.scope).toEqual(archive.scope)
  expect(adapter.collect).toHaveBeenCalledOnce()
  await expect(owner.call('context.approve', { source, subscriptionId: archive.subscriptionId,
    operationId: 'out', text: 'Send' }, person)).rejects.toMatchObject(denied)
  expect(owner.supportsAutomation(source.adapterId)).toBe(false)
  expect(() => owner.automationChannel(source.adapterId)).toThrow()
  expect(adapter.send).not.toHaveBeenCalled()
})

it('checks the mounted adapter after reopening without consuming a pending action or advancing a live cursor', async () => {
  const adapter = channel()
  const f = fixture(false, undefined, undefined, [adapter])
  await f.grant()
  await f.host.owner.call('context.approve', { ...action, source, text: 'Send' }, person)
  adapter.capabilities = manual
  f.reopen()
  const { owner } = f.host
  expect(await f.grant()).toMatchObject({ subscriptionId: ref.subscriptionId })
  await expect(f.sync()).rejects.toMatchObject(denied)
  expect(adapter.collect).not.toHaveBeenCalled()
  await expect(owner.call('context.send', action, person)).rejects.toMatchObject(denied)
  expect(adapter.send).not.toHaveBeenCalled()
  expect(await owner.call('context.inspect', action, person)).toMatchObject({ status: 'approved' })
  const paused = await owner.call('context.delivery', { ...ref, target, receiving: false, expectedRevision: 0 }, person)
  await expect(owner.call('context.delivery', { ...ref, target, receiving: true, expectedRevision: paused.deliveryRevision! },
    person)).rejects.toMatchObject(denied)
  expect((await owner.call('context.ls', { target }, person)).subscriptions).toMatchObject([{ receiving: false }])
  adapter.capabilities = ['history', 'send']
  f.reopen()
  await f.host.owner.call('context.delivery', { ...ref, target, receiving: true, expectedRevision: paused.deliveryRevision! }, person)
  expect(await f.host.owner.call('context.send', action, person)).toMatchObject({ status: 'sent' })
  expect(adapter.send).toHaveBeenCalledOnce()
})

it('does not run an existing scheduled check after its channel becomes manual, and still collects manually', async () => {
  vi.useFakeTimers()
  const adapter = channel()
  const f = fixture(false, undefined, undefined, [adapter])
  await f.host.owner.call('context.source', { ...settings, continuous: true }, person)
  adapter.capabilities = manual
  f.reopen()
  await vi.advanceTimersByTimeAsync(1100)
  expect(adapter.collect).not.toHaveBeenCalled()
  const { owner } = f.host
  await owner.call('context.source', { ...settings, continuous: false }, person)
  await owner.call('context.collect', { source }, person)
  expect(adapter.collect).toHaveBeenCalledOnce()
  expect((await owner.call('context.history', { source }, person)).events).toMatchObject([{ text: note.text }])
})

it('returns only unique mounted Human capabilities when requested, independent of Agent identities', async () => {
  const adapter = channel()
  const channels: UserContextChannel[] = [adapter]
  const f = fixture(false, undefined, undefined, channels)
  const saved = await f.host.owner.call('context.source', settings, person)
  await f.host.owner.call('context.collect', { source }, person)
  const agent = (await f.host.owner.call('context.connectors', {}, person)).connectors.find(c => c.identity === 'agent')!
  const other = { ...source, adapterId: agent.adapterId }
  const missing = { ...source, adapterId: 'not-mounted' }
  channels.push({ ...channel(), adapterId: missing.adapterId }, { ...channel(manual), adapterId: other.adapterId })
  f.reopen()
  for (const chosen of [other, missing]) await f.host.owner.call('context.source', { ...settings, source: chosen }, person)
  channels.splice(1, 1, channel())
  f.reopen()
  const { owner } = f.host
  const directory = await owner.call('context.connectors', {}, person)
  expect(directory.connectors).toContainEqual(agent)
  expect(directory.connectors.filter(item => item.identity === 'human')).toEqual([
    { identity: 'human', adapterId: other.adapterId, capabilities: ['account', 'history', 'on-demand'] }
  ])
  expect(owner.supportsAutomation(source.adapterId)).toBe(false)
  await expect(owner.call('context.collect', { source }, person)).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
  expect((await owner.call('context.history', { source }, person)).events).toMatchObject([{ text: note.text }])
  const page = await owner.call('context.sources', { includeCapabilities: true }, person)
  expect(page.sources).toHaveLength(3)
  for (const row of page.sources) {
    if (row.source.adapterId === other.adapterId) expect(row.capabilities).toEqual(['account', 'history', 'on-demand'])
    else expect(row).not.toHaveProperty('capabilities')
  }
  expect(saved).not.toHaveProperty('capabilities')
  const original = await owner.call('context.sources', { source: other }, person)
  expect(original.sources[0]).not.toHaveProperty('capabilities')
})

it('permits document metadata and exact retries without accepting chat grants or full retention', async () => {
  const adapter = { ...channel(documents), automationEvents: ['document'] as const }
  const f = fixture(false, undefined, undefined, [adapter])
  const { owner } = f.host
  await expect(owner.call('context.source', settings, person)).rejects.toMatchObject(denied)
  const saved = await owner.call('context.source', { ...settings, retention: 'metadata' }, person)
  const same = await owner.call('context.source', { ...settings, createOnly: true }, person)
  expect(same).toMatchObject({ existing: true, retention: 'metadata', revision: saved.revision })
  const list = await owner.call('context.sources', { source, includeCapabilities: true }, person)
  expect(list.sources[0]?.capabilities).toEqual(documents)
  await expect(f.grant()).rejects.toMatchObject(denied)
  await expect(owner.call('context.subscribe', { ...grant, scope: { read: 'summary' } }, person)).rejects.toMatchObject(denied)
  await owner.call('context.subscribe', { ...grant, scope: { read: 'metadata' } }, person)
  await expect(owner.call('context.approve', { ...action, source, text: 'Send' }, person)).rejects.toMatchObject(denied)
  expect(owner.supportsAutomation(source.adapterId)).toBe(true)
  adapter.collect.mockResolvedValueOnce({ cursor: 'doc', more: false, events: [{ ...note, kind: 'document', text: '' }] })
  await f.sync()
  expect((await owner.call('context.events', ref, person)).events).toMatchObject([{ kind: 'document', text: '' }])
})

it('does not advance a document cursor or store unrelated chat rows when a document adapter returns the wrong kind', async () => {
  const adapter = channel(documents)
  const { owner } = fixture(false, undefined, undefined, [adapter]).host
  await owner.call('context.source', { ...settings, retention: 'metadata' }, person)
  const failed = await owner.call('context.collect', { source }, person)
  expect(failed.issue).toBeTruthy()
  expect((await owner.call('context.history', { source }, person)).events).toEqual([])
  adapter.collect.mockResolvedValueOnce({ cursor: 'correct', more: false, events: [{ ...note, kind: 'document', text: '' }] })
  await owner.call('context.collect', { source }, person)
  expect(adapter.collect.mock.calls.map(args => args[1])).toEqual([null, null])
  expect((await owner.call('context.history', { source }, person)).events).toMatchObject([{ kind: 'document' }])
})

it('advertises only executable capabilities without denying an older approved chat sender', async () => {
  const sender = channel(['document', 'history'])
  const passive = { adapterId: 'partial', account: sender.account, collect: sender.collect,
    capabilities: ['account', 'history', 'send', 'range', 'topic-history', 'discover'] as const }
  const f = fixture(false, undefined, undefined, [sender, passive])
  const { owner } = f.host
  const { connectors } = await owner.call('context.connectors', {}, person)
  expect(connectors.filter(item => item.identity === 'human')).toEqual([
    { adapterId: source.adapterId, identity: 'human', capabilities: ['document', 'history', 'send'] },
    { adapterId: passive.adapterId, identity: 'human', capabilities: ['account', 'history'] }
  ])
  await f.grant()
  await owner.call('context.source', settings, person)
  await owner.call('context.approve', { ...action, source, text: 'Send' }, person)
  await owner.call('context.send', action, person)
  expect(sender.send).toHaveBeenCalledOnce()
})

it('does not offer chat rules for document observations or invent an undeclared document event', async () => {
  const adapter = { ...channel(documents), automationEvents: ['document', 'group'] as const }
  const channels: UserContextChannel[] = [adapter]
  const f = fixture(false, undefined, undefined, channels)
  const input = { ...grant, scope: { read: 'metadata' } } as const
  await f.host.owner.call('context.subscribe', input, person)
  const { hooks } = await f.host.automationHooks.call('automation.hooks', { ...ref, target }, person)
  expect(hooks[0]?.eventTypes).toEqual(['document'])
  const rule = { event: 'group', prompt: 'Review', thread: 'shared', debounceMs: 30000, maxWaitMs: 40000, revision: 0 } as const
  await expect(f.host.automationHooks.call('automation.hook', { ...ref, target, rule, enabled: true }, person)).rejects.toMatchObject(denied)
  channels[0] = channel(documents)
  f.reopen()
  expect(f.host.owner.supportsAutomation(source.adapterId)).toBe(false)
  expect((await f.host.owner.call('context.subscribe', input, person)).subscriptionId).toBe(ref.subscriptionId)
  expect(adapter.collect).not.toHaveBeenCalled()
})

it('keeps declared document mentions without enabling chat discovery on a conflicting document mount', async () => {
  const discoverAutomation = vi.fn<NonNullable<UserContextChannel['discoverAutomation']>>()
  const adapter = { ...channel(documents), automationEvents: ['document-mention', 'command', 'direct', 'reaction'] as const,
    openLiveWindow: () => 'live', discoverAutomation }
  const f = fixture(false, undefined, undefined, [adapter])
  await f.host.owner.call('context.subscribe', { ...grant, scope: { read: 'metadata' } }, person)
  const { hooks } = await f.host.automationHooks.call('automation.hooks', { ...ref, target }, person)
  expect(hooks[0]?.eventTypes).toEqual(['document-mention'])
  const policy = await f.host.automationHooks.call('automation.intake',
    { target, adapterId: source.adapterId, accountId: source.accountId, event: 'direct' }, person)
  expect(policy.supported).toBe(false)
  expect(discoverAutomation).not.toHaveBeenCalled()
})

it('retains a pending chat match without replaying it through a document-only remount', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  const chat = channel()
  const channels: UserContextChannel[] = [chat]
  const f = fixture(true, undefined, undefined, channels)
  await f.grant()
  const rule = { event: 'group', thread: 'reuse', prompt: 'Review', debounceMs: 0, maxWaitMs: 30000, revision: 0 } as const
  await f.host.automationHooks.call('automation.hook', { ...ref, target, rule, enabled: true }, person)
  const dispatch = vi.fn()
  const threads = { dispatch, isDispatching: () => false, inspectOccurrence: vi.fn(), reconcileOccurrence: vi.fn(), readHistory: vi.fn() }
  const start = () => f.host.runner.start({ threads, resource: async () => ({ path: '/homes' }) })
  start()
  chat.collect.mockResolvedValueOnce({ cursor: 'chat', more: false, events: [{ ...note, at: Date.now(), automationEvent: 'group' }] })
  await f.host.runner.poll()
  const adapter = { ...channel(documents), automationEvents: ['document', 'group'] as const }
  channels[0] = adapter
  f.reopen()
  start()
  vi.setSystemTime(Date.now()+16_000)
  await f.host.runner.poll()
  expect((await f.history()).events).toMatchObject([{ execution: { event: 'group', status: 'unknown' } }])
  expect(dispatch).not.toHaveBeenCalled()
  expect(adapter.collect).not.toHaveBeenCalled()
})

it('keeps old local rows after a document-only remount without asking it for chat attachments or avatars', async () => {
  const resource = vi.fn(async () => new Uint8Array([1]))
  const conversationAvatar = vi.fn(async () => undefined)
  const adapter = { ...channel(), messageParts: () => undefined, resource, conversationAvatar }
  const f = fixture(false, undefined, undefined, [adapter])
  await f.host.owner.call('context.source', settings, person)
  adapter.collect.mockResolvedValueOnce({ cursor: 'one', more: false, events: [{ ...note, resources: ['original'] }] })
  await f.host.owner.call('context.collect', { source }, person)
  conversationAvatar.mockClear()
  adapter.capabilities = documents
  f.reopen()
  const { owner } = f.host
  const { events } = await owner.call('context.history', { source }, person)
  expect(events).toMatchObject([{ text: note.text }])
  const page = await owner.call('context.sources', { source, rich: 'structured', includeCapabilities: true }, person)
  expect(page.sources[0]).not.toHaveProperty('canPreviewImages')
  await expect(owner.call('context.resource', { source, sequence: events[0]!.sequence, resourceId: 'original' }, person))
    .rejects.toMatchObject(denied)
  adapter.collect.mockResolvedValueOnce({ cursor: 'two', more: false, events: [{ ...note, id: 'edit', kind: 'document', text: '' }] })
  await owner.call('context.collect', { source }, person)
  expect(resource).not.toHaveBeenCalled()
  expect(conversationAvatar).not.toHaveBeenCalled()
})

async function remountDocument() {
  const original = channel()
  const channels: UserContextChannel[] = [original]
  const f = fixture(false, undefined, undefined, channels)
  await f.host.owner.call('context.source', settings, person)
  original.collect.mockResolvedValueOnce({ cursor: 'chat', more: false, events: [{ ...note, threadId: 'private-topic' }] })
  const { revision } = await f.host.owner.call('context.collect', { source }, person)
  const empty = { cursor: 'done', more: false, events: [] }
  const adapter = {
    ...channel(['document', 'topic-history', 'range']),
    openWindow: vi.fn<NonNullable<UserContextChannel['openWindow']>>(() => 'window'),
    collectTopic: vi.fn<NonNullable<UserContextChannel['collectTopic']>>(async () => empty),
    senderProfiles: vi.fn<NonNullable<UserContextChannel['senderProfiles']>>(async () => [])
  }
  adapter.collect.mockResolvedValue(empty)
  channels[0] = adapter
  f.reopen()
  return { f, adapter, owner: f.host.owner, request: { source, expectedRevision: revision } }
}

it('does not expose an old topic to a document-only mount and accepts it again on a mixed channel', async () => {
  const { f, owner, adapter, request } = await remountDocument()
  const input = { ...request, topic: { anchor: 1 } }
  await expect(owner.call('context.collect', input, person)).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
  expect(adapter.collectTopic).not.toHaveBeenCalled()
  const history = await owner.call('context.history', { source, topicId: 'private-topic', recent: true, order: 'sent' }, person)
  expect(history.events).toMatchObject([{ text: note.text }])
  adapter.capabilities = ['document', 'history', 'topic-history', 'range']
  f.reopen()
  await f.host.owner.call('context.collect', input, person)
  expect(adapter.collectTopic.mock.calls[0]?.[1]).toEqual({ id: note.id, threadId: 'private-topic' })
})

it('does not open a chat date window for document observations, preserving mixed channel backfill', async () => {
  const { f, owner, adapter, request } = await remountDocument()
  const input = { ...request, range: { from: 1, to: 20 } }
  await expect(owner.call('context.collect', input, person)).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
  expect(adapter.openWindow).not.toHaveBeenCalled()
  expect(adapter.collect).not.toHaveBeenCalled()
  adapter.capabilities = ['document', 'history', 'topic-history', 'range']
  f.reopen()
  await f.host.owner.call('context.collect', input, person)
  expect(adapter.openWindow).toHaveBeenCalledWith(source, null, input.range)
  expect(adapter.collect).toHaveBeenCalledOnce()
})

it('never advertises chat backfill or topic imports on a conflicting document mount', async () => {
  const { owner } = await remountDocument()
  const { connectors } = await owner.call('context.connectors', {}, person)
  expect(connectors.find(row => row.identity === 'human')?.capabilities).toEqual(['document'])
  const { sources } = await owner.call('context.sources', { source, includeCapabilities: true }, person)
  expect(sources[0]?.capabilities).toEqual(['document'])
  expect(sources[0]).not.toHaveProperty('canCollectTopic')
})

it('collects an empty document observation without sending archived chat authors to its directory', async () => {
  const { owner, adapter } = await remountDocument()
  await owner.call('context.collect', { source }, person)
  expect(adapter.collect).toHaveBeenCalledOnce()
  expect(adapter.senderProfiles).not.toHaveBeenCalled()
  expect((await owner.call('context.history', { source }, person)).events).toMatchObject([{ text: note.text }])
})

it('keeps a pending document Hook from opening a chat date window to verify edits', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  const adapter = {
    ...channel([...documents, 'edits', 'range']),
    automationEvents: ['document'] as const,
    openWindow: vi.fn<NonNullable<UserContextChannel['openWindow']>>((_source, _cursor, range) => range ? 'dates' : 'live')
  }
  const f = fixture(true, undefined, undefined, [adapter])
  await f.host.owner.call('context.subscribe', { ...grant, scope: { read: 'metadata' } }, person)
  const rule = { event: 'document', thread: 'reuse', prompt: 'Review', debounceMs: 0, maxWaitMs: 30000, revision: 0 } as const
  await f.host.automationHooks.call('automation.hook', { ...ref, target, rule, enabled: true }, person)
  const dispatch = vi.fn()
  const threads = { dispatch, isDispatching: () => false, inspectOccurrence: vi.fn(), reconcileOccurrence: vi.fn(), readHistory: vi.fn() }
  f.host.runner.start({ threads, resource: async () => ({ path: '/homes' }) })
  vi.setSystemTime(Date.now() + 1)
  const event: ContextSignal = { ...note, at: Date.now(), kind: 'document', text: '', automationEvent: 'document' }
  adapter.collect.mockResolvedValueOnce({ cursor: 'next', more: false, events: [event] })
  await f.host.runner.poll()
  await f.host.runner.poll()
  expect(adapter.openWindow.mock.calls.map(args => args[2])).toEqual([undefined])
  expect(adapter.collect).toHaveBeenCalledOnce()
  expect(dispatch).not.toHaveBeenCalled()
  expect((await f.history()).events).toMatchObject([{ execution: { event: 'document', status: 'unknown' } }])
})

it('publishes additional reader capabilities only when both the adapter and client support them', async () => {
  const adapter = { ...channel(['account', 'history', 'message-reactions']), inlineReactions: true as const }
  const { owner } = fixture(false, undefined, undefined, [adapter]).host
  await owner.call('context.source', settings, person)
  const acceptCapabilities = ['message-reactions']
  for (const input of [{}, { acceptCapabilities }]) {
    const listed = await owner.call('context.connectors', input, person)
    const actual = listed.connectors.find(item => item.identity === 'human' && item.adapterId === adapter.adapterId)!
    const page = await owner.call('context.sources', { source, includeCapabilities: true, ...input }, person)
    expect(actual.capabilities.includes('message-reactions')).toBe('acceptCapabilities' in input)
    expect(page.sources[0]?.capabilities).toEqual(actual.capabilities)
  }
})

it('negotiates personal scheduled history independently of live subscriptions, automation and sending', async () => {
  vi.useFakeTimers()
  const adapter = channel([...manual, 'scheduled-history'])
  const f = fixture(false, undefined, undefined, [adapter])
  const { owner } = f.host
  const original = await owner.call('context.source', settings, person)
  for (const input of [{}, { acceptCapabilities: ['message-reactions'] }, { acceptCapabilities: ['scheduled-history'] }]) {
    const listed = await owner.call('context.connectors', input, person)
    const entry = listed.connectors.find(item => item.identity === 'human' && item.adapterId === adapter.adapterId)!
    const page = await owner.call('context.sources', { source, includeCapabilities: true, ...input }, person)
    const accepted = input.acceptCapabilities?.includes('scheduled-history')
    expect(entry.capabilities).toEqual(['account', 'history', 'on-demand', ...(accepted ? ['scheduled-history'] : [])])
    expect(page.sources[0]?.capabilities).toEqual(entry.capabilities)
  }
  await vi.advanceTimersByTimeAsync(65_000)
  expect(adapter.collect).not.toHaveBeenCalled()
  const enabled = await owner.call('context.source', { ...settings, continuous: true, expectedRevision: original.revision }, person)
  expect(enabled).toMatchObject({ source, continuous: true, retention: settings.retention })
  await vi.advanceTimersByTimeAsync(1000)
  expect(adapter.collect).toHaveBeenCalledOnce()
  expect(adapter.collect.mock.calls[0]?.[0]).toEqual(source)
  expect(adapter.collect.mock.calls[0]?.[4]).toBeUndefined()
  expect((await owner.call('context.history', { source }, person)).events).toMatchObject([{ text: note.text }])
  await expect(f.grant()).rejects.toMatchObject(denied)
  await owner.call('context.subscribe', archive, person)
  await expect(owner.call('context.approve', { source, subscriptionId: archive.subscriptionId,
    operationId: 'out', text: 'Send' }, person)).rejects.toMatchObject(denied)
  expect(owner.supportsAutomation(source.adapterId)).toBe(false)
  expect(() => owner.automationChannel(source.adapterId)).toThrow()
  expect(adapter.send).not.toHaveBeenCalled()
  adapter.capabilities = ['account', 'on-demand', 'scheduled-history']
  await vi.advanceTimersByTimeAsync(60_000)
  expect(adapter.collect).toHaveBeenCalledOnce()
  const unavailable = await owner.call('context.sources', { source, includeCapabilities: true, acceptCapabilities: ['scheduled-history'] }, person)
  expect(unavailable.sources[0]?.capabilities).not.toContain('scheduled-history')
  expect(unavailable.sources[0]?.issue).toBeTruthy()
  adapter.capabilities = ['account', 'history', 'on-demand', 'scheduled-history']
  await vi.advanceTimersByTimeAsync(60_000)
  expect(adapter.collect).toHaveBeenCalledTimes(2)
  expect(adapter.collect.mock.calls[1]?.[1]).toBe('next')
  expect((await owner.call('context.sources', { source }, person)).sources[0]?.issue).toBeNull()
})

it('protects a personal check against a late page after opting out, without postponing other checks', async () => {
  vi.useFakeTimers()
  const adapter = channel(['history', 'on-demand', 'scheduled-history'])
  const first = Promise.withResolvers<Awaited<ReturnType<UserContextChannel['collect']>>>()
  adapter.collect.mockImplementationOnce(() => first.promise)
  const { owner } = fixture(false, undefined, undefined, [adapter]).host
  const policy = { ...settings, continuous: true }
  await owner.call('context.source', policy, person)
  await vi.advanceTimersByTimeAsync(600)
  const sibling = { ...source, channelId: 'sibling' }
  await owner.call('context.source', { ...policy, source: sibling }, person)
  await vi.advanceTimersByTimeAsync(400)
  expect(adapter.collect).toHaveBeenCalledTimes(2)
  const stopped = await owner.call('context.source', { ...policy, continuous: false }, person)
  expect(stopped.continuous).toBeFalsy()
  expect(adapter.collect.mock.calls[0]?.[3]?.aborted).toBe(true)
  first.resolve({ cursor: 'late', events: [note], more: true })
  await vi.advanceTimersByTimeAsync(60_000)
  expect((await owner.call('context.history', { source }, person)).events).toEqual([])
  expect((await owner.call('context.history', { source: sibling }, person)).events).toMatchObject([{ text: note.text }])
  expect(adapter.collect.mock.calls.map(([item]) => item.channelId)).toEqual([source.channelId, sibling.channelId, sibling.channelId])
})

it('releases a busy slot, retries the same cursor after timeout and never lets its late response replace the receipt', async () => {
  vi.useFakeTimers()
  const adapter = channel(['history', 'on-demand', 'scheduled-history'])
  const slow = Promise.withResolvers<Awaited<ReturnType<UserContextChannel['collect']>>>()
  adapter.collect.mockImplementationOnce(() => slow.promise)
  const { owner } = fixture(false, undefined, undefined, [adapter]).host
  for (let i = 0; i < 5; i++)
    await owner.call('context.source', { ...settings, continuous: true, source: { ...source, channelId: 'slot-' + i } }, person)
  await vi.advanceTimersByTimeAsync(1000)
  expect(adapter.collect).toHaveBeenCalledTimes(4)
  const delayed = adapter.collect.mock.calls[0]![0]
  await vi.advanceTimersByTimeAsync(1000)
  expect(adapter.collect).toHaveBeenCalledTimes(5)
  await vi.advanceTimersByTimeAsync(29_000)
  expect(adapter.collect.mock.calls[0]?.[3]?.aborted).toBe(true)
  expect((await owner.call('context.sources', { source: delayed }, person)).sources[0]?.issue).toBeTruthy()
  await vi.advanceTimersByTimeAsync(31_000)
  const attempts = adapter.collect.mock.calls.filter(([row]) => row.channelId === delayed.channelId)
  expect(attempts.map(([, cursor]) => cursor)).toEqual([null, null])
  slow.resolve({ cursor: 'late', events: [{ ...note, id: 'late' }], more: true })
  await vi.advanceTimersByTimeAsync(1000)
  const page = await owner.call('context.history', { source: delayed }, person)
  expect(page.events.map(row => row.id)).toEqual([note.id])
  expect((await owner.call('context.sources', { source: delayed }, person)).sources[0]?.issue).toBeNull()
})

it('continues the regular cursor beside a manual date range and honors a retry deadline across restart', async () => {
  vi.useFakeTimers()
  const adapter = {
    ...channel(['history', 'on-demand', 'scheduled-history', 'range']),
    openWindow: () => 'window'
  }
  const f = fixture(false, undefined, undefined, [adapter])
  const owner = f.host.owner
  await owner.call('context.source', { ...settings, continuous: true }, person)
  await vi.advanceTimersByTimeAsync(1000)
  const range = { from: 1, to: 20 }
  adapter.collect.mockResolvedValueOnce({ cursor: 'dated', more: true, events: [] })
  const pending = await owner.call('context.collect', { source, range }, person)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(adapter.collect.mock.calls.map(([, cursor]) => cursor)).toEqual(['window','window','next'])
  expect((await owner.call('context.sources', { source, includeCheckStatus: true }, person)).sources[0]).toMatchObject({
    range, more: true, revision: pending.revision, collectedAt: pending.collectedAt,
    checkStatus: { lastSuccessAt: Date.now(), received: 1, written: 0, more: false }
  })
  adapter.collect.mockResolvedValueOnce({ cursor: 'finished', more: false, events: [] })
  const done = await owner.call('context.collect', { source, expectedRevision: pending.revision }, person)
  expect(adapter.collect.mock.calls[3]?.[1]).toBe('dated')
  const retryAt = Date.now() + 150_000
  adapter.collect.mockRejectedValueOnce(Object.assign(new Error('wait'), { retryAt }))
  await vi.advanceTimersByTimeAsync(60_000)
  const failed = (await owner.call('context.sources', { source }, person)).sources[0]!
  expect(failed.collectedAt).toBe(done.collectedAt)
  expect(failed.issue).toContain(new Date(retryAt).toISOString())
  f.reopen()
  await vi.advanceTimersByTimeAsync(89_999)
  expect(adapter.collect).toHaveBeenCalledTimes(5)
  await vi.advanceTimersByTimeAsync(1)
  expect(adapter.collect.mock.calls.map(([, cursor]) => cursor)).toEqual(['window', 'window', 'next', 'dated', 'next', 'next'])
  expect((await f.host.owner.call('context.sources', { source }, person)).sources[0]?.issue).toBeNull()
})

it('continues an empty scheduled page after one second and returns to idle after its last receipt', async () => {
  vi.useFakeTimers()
  const adapter = channel(['history', 'on-demand', 'scheduled-history'])
  const { owner } = fixture(false, undefined, undefined, [adapter]).host
  adapter.collect.mockResolvedValueOnce({ cursor: 'resume', more: true, events: [] })
  adapter.collect.mockResolvedValueOnce({ cursor: 'saved', more: false, events: [note] })
  await owner.call('context.source', { ...settings, continuous: true }, person)
  await vi.advanceTimersByTimeAsync(1999)
  expect(adapter.collect).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(1)
  expect(adapter.collect.mock.calls.map(([, cursor]) => cursor)).toEqual([null, 'resume'])
  await vi.advanceTimersByTimeAsync(59_999)
  expect(adapter.collect).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(1)
  expect(adapter.collect.mock.calls[2]?.[1]).toBe('saved')
  await owner.call('context.source', { ...settings, enabled: false }, person)
  await vi.advanceTimersByTimeAsync(120_000)
  expect(adapter.collect).toHaveBeenCalledTimes(3)
  expect((await owner.call('context.history', { source }, person)).events).toMatchObject([{ text: note.text }])
})

it('persists the chosen first window with a new source and continues after restart without resetting duplicates', async () => {
  vi.useFakeTimers()
  const adapter = { ...channel(['history','all-history','on-demand','scheduled-history']),
    openLiveWindow: vi.fn(() => 'full'), openWindow: vi.fn(() => 'recent') }
  const f = fixture(false, undefined, undefined, [adapter])
  const request = { ...settings, createOnly:true, continuous:true, initialHistory:'all' } as const
  const first = await f.host.owner.call('context.source', request, person)
  expect(adapter.openLiveWindow).toHaveBeenCalledWith(source,0)
  expect(adapter.collect).not.toHaveBeenCalled()
  expect(first.collectedAt).toBeNull()
  f.reopen()
  adapter.collect.mockResolvedValueOnce({cursor:'resume',events:[],more:true})
  await vi.advanceTimersByTimeAsync(1_000)
  expect(adapter.collect.mock.calls[0]?.[1]).toBe('full')
  const same = await f.host.owner.call('context.source',{...request,continuous:false,retention:'metadata'},person)
  expect(same).toMatchObject({existing:true,continuous:true,retention:'full',more:true})
  expect(adapter.openLiveWindow).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(1_000)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(adapter.collect.mock.calls.map(call => call[1])).toEqual(['full','resume','next'])
  expect(adapter.openWindow).not.toHaveBeenCalled()
})

it('does not promise all-history without both the connector capability and a cursor constructor', async () => {
  const adapter = channel(['history','all-history'])
  const f = fixture(false, undefined, undefined, [adapter])
  const {owner} = f.host
  const input = { ...settings,createOnly:true,initialHistory:'all' } as const
  const catalogue = () => owner.call('context.connectors',{acceptCapabilities:['all-history']},person)
  const advertised = async () => (await catalogue()).connectors.find(row => row.identity === 'human' && row.adapterId === source.adapterId)?.capabilities
  expect(await advertised()).not.toContain('all-history')
  await expect(owner.call('context.source',input,person)).rejects.toMatchObject(denied)
  Object.assign(adapter,{openLiveWindow:()=>'full',capabilities:['history']})
  await expect(owner.call('context.source',input,person)).rejects.toMatchObject(denied)
  expect((await owner.call('context.sources',{},person)).sources).toHaveLength(0)
  await owner.call('context.source',settings,person)
  expect(await owner.call('context.source',input,person)).toMatchObject({existing:true})
  expect(adapter.collect).not.toHaveBeenCalled()
})

it('publishes quick completion immediately and cancels pending progress on close', async () => {
  vi.useFakeTimers()
  const adapter = channel(['history','on-demand','scheduled-history'])
  const f = fixture(false, undefined, undefined, [adapter])
  await f.host.owner.call('context.source',{...settings,continuous:true},person)
  const refresh = vi.fn()
  f.host.owner.watch(refresh,vi.fn(),new AbortController().signal)
  await vi.advanceTimersByTimeAsync(1000)
  expect(refresh).toHaveBeenCalledExactlyOnceWith({kind:'collection',source})
  expect((await f.host.owner.call('context.history',{source},person)).events[0]?.id).toBe(note.id)
  const slow = Promise.withResolvers<Awaited<ReturnType<UserContextChannel['collect']>>>()
  adapter.collect.mockImplementationOnce(()=>slow.promise)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(adapter.collect).toHaveBeenCalledTimes(2)
  expect(refresh).toHaveBeenCalledOnce()
  f.reopen()
  expect(adapter.collect.mock.calls[1]?.[3]?.aborted).toBe(true)
  slow.resolve({cursor:'retired',events:[{...note,id:'late'}],more:false})
  await vi.advanceTimersByTimeAsync(1000)
  expect(refresh).toHaveBeenCalledOnce()
  expect((await f.host.owner.call('context.history',{source},person)).events.map(event=>event.id)).toEqual([note.id])
})

it('reports only live attempts and committed counts while a frozen manual page stays resumable', async () => {
  vi.useFakeTimers()
  const slow = Promise.withResolvers<Awaited<ReturnType<UserContextChannel['collect']>>>()
  const adapter = {
    ...channel(['history', 'on-demand', 'scheduled-history', 'range']),
    openWindow: (_source: typeof source, _cursor: string | null, range?: { from: number; to: number }) => range ? 'manual-window' : 'recent-window',
    openLiveWindow: vi.fn(() => 'recent-window')
  }
  const f = fixture(false, undefined, undefined, [adapter])
  const automatic = { ...settings, continuous: true }
  const read = async () => (await f.host.owner.call('context.sources', { source, includeCheckStatus: true }, person)).sources[0]!
  const registered = await f.host.owner.call('context.source', automatic, person)
  expect(registered).not.toHaveProperty('checkStatus')
  expect((await f.host.owner.call('context.sources', {}, person)).sources[0]).not.toHaveProperty('checkStatus')
  const range = { from: 1, to: 20 }
  adapter.collect.mockResolvedValueOnce({ cursor: 'date-page', more: true, events: [] })
    .mockImplementationOnce(() => slow.promise)
  const pending = await f.host.owner.call('context.collect', { source, range }, person)
  const refreshed = vi.fn()
  const dispose = f.host.owner.watch(refreshed, vi.fn(), new AbortController().signal)
  await vi.advanceTimersByTimeAsync(1_000)
  const startedAt = Date.now()
  expect(adapter.collect.mock.calls[1]?.[1]).toBe('recent-window')
  expect((await read()).checkStatus).toEqual({ startedAt })
  await vi.advanceTimersByTimeAsync(499)
  expect(refreshed).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(refreshed).toHaveBeenCalledExactlyOnceWith({ kind: 'collection', source })
  expect((await read()).checkStatus).toEqual({ startedAt })
  const lastSuccessAt = Date.now()
  slow.resolve({ cursor: 'latest-2', more: true, events: [{ ...note, at: startedAt }] })
  await vi.advanceTimersByTimeAsync(0)
  expect(await read()).toMatchObject({ revision: pending.revision, range, more: true, collectedAt: pending.collectedAt,
    checkStatus: { lastSuccessAt, nextAt: lastSuccessAt + 1000, more: true, received: 1, written: 1 } })
  expect((await read()).checkStatus).not.toHaveProperty('startedAt')
  expect(refreshed).toHaveBeenCalledTimes(2)
  expect(refreshed).toHaveBeenLastCalledWith({ kind: 'collection', source })
  dispose()
  f.reopen()
  adapter.collect.mockRejectedValueOnce(new Error('unavailable'))
  await vi.advanceTimersByTimeAsync(1000)
  expect(adapter.collect.mock.calls[2]?.[1]).toBe('latest-2')
  expect(await read()).toMatchObject({ revision: pending.revision, range, issue: null,
    checkStatus: { issue: expect.any(String), lastSuccessAt, nextAt: Date.now() + 60_000, more: true, received: 1, written: 1 } })
  f.reopen()
  adapter.collect.mockResolvedValueOnce({ cursor: 'latest-3', more: false, events: [] })
  await vi.advanceTimersByTimeAsync(60_000)
  expect(adapter.collect.mock.calls[3]?.[1]).toBe('latest-2')
  expect((await read()).checkStatus).toEqual({ lastSuccessAt: Date.now(), nextAt: Date.now() + 60_000,
    more: false, received: 0, written: 0 })
  await f.host.owner.call('context.collect', { source, expectedRevision: pending.revision }, person)
  expect(adapter.collect.mock.calls[4]?.[1]).toBe('date-page')
  expect((await read()).coverage).toBe('unknown')
  await f.host.owner.call('context.source', { ...automatic, continuous: false }, person)
  expect(await read()).not.toHaveProperty('checkStatus')
  await f.host.owner.call('context.source', automatic, person)
  expect((await read()).checkStatus).not.toHaveProperty('lastSuccessAt')
})

it('gives both the full import and the recent cursor time to advance, even after a failed history page', async () => {
  vi.useFakeTimers()
  const adapter = {
    ...channel(['history','all-history','on-demand','scheduled-history']),
    openLiveWindow: vi.fn((_source, from: number) => from ? 'latest' : 'full')
  }
  let history = 0
  let latest = 0
  adapter.collect.mockImplementation(async (_source, cursor) => {
    if (cursor?.startsWith('latest')) return { cursor: 'latest-' + (++latest), more: true, events: [note] }
    if (!history++) throw new Error('temporarily unavailable')
    return { cursor: 'full-' + history, more: true, events: [] }
  })
  const f = fixture(false, undefined, undefined, [adapter])
  await f.host.owner.call('context.source', { ...settings, continuous: true, createOnly: true, initialHistory: 'all' }, person)
  await vi.advanceTimersByTimeAsync(1000)
  expect(adapter.collect.mock.calls[0]?.[1]).toBe('full')
  const originalStart = Date.now()
  const stalled = (await f.host.owner.call('context.sources', { source }, person)).sources[0]!
  expect(stalled.issue).toBeTruthy()
  f.reopen()
  vi.setSystemTime(Date.now() + 3_600_000)
  await vi.advanceTimersByTimeAsync(1_000)
  expect(adapter.openLiveWindow).toHaveBeenLastCalledWith(source, originalStart)
  expect(adapter.collect.mock.calls[1]?.[1]).toBe('latest')
  expect((await f.host.owner.call('context.sources', { source }, person)).sources[0]).toMatchObject({
    revision: stalled.revision, issue: stalled.issue
  })
  expect((await f.host.owner.call('context.history', { source }, person)).events).toMatchObject([{ id: note.id }])
  await vi.advanceTimersByTimeAsync(5000)
  expect(adapter.collect.mock.calls.map(([, cursor]) => cursor)).toEqual([
    'full','latest','full','latest-1','full-2','latest-2','full-3'
  ])
  expect((await f.host.owner.call('context.history', { source }, person)).events).toHaveLength(1)
})

it('lets an in-flight manual continuation and an automatic read commit independently', async () => {
  vi.useFakeTimers()
  const manualPage = Promise.withResolvers<Awaited<ReturnType<UserContextChannel['collect']>>>()
  const recentPage = Promise.withResolvers<Awaited<ReturnType<UserContextChannel['collect']>>>()
  const adapter = {
    ...channel(['history', 'on-demand', 'scheduled-history', 'range']),
    openWindow: (_s: typeof source, _cursor: string | null, range?: { from: number; to: number }) => range ? 'old' : 'recent'
  }
  const f = fixture(false, undefined, undefined, [adapter])
  const { owner } = f.host
  await owner.call('context.source', { ...settings, continuous: true }, person)
  adapter.collect.mockResolvedValueOnce({ cursor: 'old-2', more: true, events: [] })
    .mockImplementationOnce(() => manualPage.promise).mockImplementationOnce(() => recentPage.promise)
  const range = { from: 1, to: 20 }
  const first = await owner.call('context.collect', { source, range }, person)
  const manualRead = owner.call('context.collect', { source, expectedRevision: first.revision }, person)
  await vi.advanceTimersByTimeAsync(1000)
  expect(adapter.collect.mock.calls.map(([, cursor]) => cursor)).toEqual(['old', 'old-2', 'recent'])
  manualPage.resolve({ cursor: 'old-end', more: false, events: [note] })
  const done = await manualRead
  recentPage.resolve({ cursor: 'newer', more: false, events: [{ ...note, at: 100, id: 'new' }] })
  await vi.advanceTimersByTimeAsync(0)
  const actual = (await owner.call('context.sources', { source, includeCheckStatus:true }, person)).sources[0]!
  expect(actual).toMatchObject({ revision: done.revision, range, more: false, issue: null,
    checkStatus: { received: 1, written: 1, lastSuccessAt: Date.now() } })
  expect((await owner.call('context.history', { source }, person)).events.map(row => row.id).sort()).toEqual(['item', 'new'])
})

it('does not advance a recent cursor when quota admission fails, and commits it after storage recovers', async () => {
  vi.useFakeTimers()
  const adapter = {
    ...channel(['history', 'on-demand', 'scheduled-history', 'range']),
    openWindow: (_s: typeof source, _cursor: string | null, range?: { from: number; to: number }) => range ? 'old' : 'recent'
  }
  const f = fixture(false, undefined, 1, [adapter])
  await f.host.owner.call('context.source', { ...settings, continuous: true }, person)
  adapter.collect.mockResolvedValueOnce({ cursor: 'old-2', more: true, events: [] })
  const pending = await f.host.owner.call('context.collect', { source, range: { from: 1, to: 20 } }, person)
  await vi.advanceTimersByTimeAsync(1000)
  const observe = async () => (await f.host.owner.call('context.sources', { source, includeCheckStatus: true }, person)).sources[0]!
  const failed = await observe()
  expect(failed).toMatchObject({ revision: pending.revision, issue: null, checkStatus: { issue: expect.stringMatching(/quota/i) } })
  expect(failed.checkStatus).not.toHaveProperty('written')
  expect((await f.host.owner.call('context.history', { source }, person)).events).toHaveLength(0)
  f.reopen(1024 * 1024 * 1024)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(adapter.collect.mock.calls.map(([, cursor]) => cursor)).toEqual(['old', 'recent', 'recent'])
  expect(await observe()).toMatchObject({ revision: pending.revision, checkStatus: { received: 1, written: 1 } })
})

it('retains the original page when a connector cannot construct the independent window', async () => {
  vi.useFakeTimers()
  const adapter = {
    ...channel(['history', 'on-demand', 'scheduled-history']),
    openLiveWindow() { throw new Error('recent window unavailable') }
  }
  const f = fixture(false, undefined, undefined, [adapter])
  adapter.collect.mockResolvedValueOnce({ cursor: 'consume', more: true, events: [] })
    .mockRejectedValueOnce(new Error('unavailable'))
  await f.host.owner.call('context.source', { ...settings, continuous: true }, person)
  await vi.advanceTimersByTimeAsync(62_000)
  expect(adapter.collect.mock.calls.map(([, cursor]) => cursor)).toEqual([null, 'consume', 'consume'])
  expect((await f.host.owner.call('context.history', { source }, person)).events).toMatchObject([{ id: note.id }])
})

it.each(['personal', 'shared'] as const)('expires a stalled %s page without letting it publish or block another check', async mode => {
  vi.useFakeTimers()
  const adapter = channel()
  const f = fixture(false, undefined, undefined, [adapter])
  const { owner } = f.host
  if (mode === 'shared') await f.grant()
  else await owner.call('context.source', { ...settings, continuous: true }, person)
  let release!: () => void
  adapter.collect.mockImplementationOnce(async () => {
    await new Promise<void>(resolve => { release = resolve })
    return { cursor: 'stale', more: false, events: [{ ...note, id: 'stale' }] }
  })
  const first = mode === 'shared' ? f.sync() : owner.call('context.collect', { source }, person)
  const failure = vi.fn()
  void first.catch(failure)
  await vi.advanceTimersByTimeAsync(59_999)
  expect(adapter.collect).toHaveBeenCalledOnce()
  expect(failure).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(failure).toHaveBeenCalledWith(expect.objectContaining({ code:'CONTROL_TIMEOUT' }))
  expect(adapter.collect.mock.calls[0]![3]?.aborted).toBe(true)
  if (mode === 'shared') await f.sync()
  else await vi.advanceTimersByTimeAsync(1000)
  expect(adapter.collect.mock.calls.map(call => call[1])).toEqual([null,null])
  release()
  await vi.advanceTimersByTimeAsync(0)
  const page = mode === 'shared' ? await owner.call('context.events', ref, person)
    : await owner.call('context.history', { source }, person)
  expect(page.events.map(row => row.id)).toEqual([note.id])
})

it('cancels a joined check independently from its page owner and coalesces the other readers', async () => {
  vi.useFakeTimers()
  const adapter = channel()
  const { host: {owner} } = fixture(false, undefined, undefined, [adapter])
  await owner.call('context.source', settings, person)
  let release!: () => void
  adapter.collect.mockImplementationOnce(async () => {
    await new Promise<void>(resolve => { release = resolve })
    return { cursor:'first', more:false, events:[note] }
  })
  const first = owner.call('context.collect', {source}, person)
  await vi.advanceTimersByTimeAsync(0)
  const cancel = new AbortController()
  const failure = vi.fn()
  void owner.call('context.collect', {source}, { ...person, signal:cancel.signal }).catch(failure)
  const readers = Array.from({length:18}, () => owner.call('context.collect',{source},person))
  await vi.advanceTimersByTimeAsync(0)
  cancel.abort(new Error('Reader closed'))
  await vi.advanceTimersByTimeAsync(0)
  expect(failure).toHaveBeenCalledWith(cancel.signal.reason)
  expect(adapter.collect.mock.calls[0]![3]?.aborted).toBe(false)
  release()
  await Promise.all([first,...readers])
  expect(adapter.collect).toHaveBeenCalledOnce()
  expect((await owner.call('context.history',{source},person)).events.map(row => row.id)).toEqual([note.id])
})

it('leaves room for another ready account without scanning the rest of the due queue', async () => {
  vi.useFakeTimers()
  const adapter = channel()
  const { host: {owner} } = fixture(false, undefined, undefined, [adapter])
  const account = vi.spyOn(adapter,'account')
  const other = { ...source, accountId:'other' }
  adapter.collect.mockImplementation(async actual => {
    if (actual.accountId === source.accountId) return new Promise<never>(() => {})
    return { cursor:'ok', more:false, events:[note] }
  })
  for (let i = 0; i < 4; i++)
    await owner.call('context.source', { ...settings, continuous:true, source:{ ...source, channelId:'slow-' + i } }, person)
  await owner.call('context.source', { ...settings, continuous:true, source:other }, person)
  for (let i = 0; i < 64; i++)
    await owner.call('context.source', { ...settings, continuous:true, source:{ ...source, channelId:'tail-' + i } }, person)
  const parse = JSON.parse
  let inspected = 0
  vi.spyOn(JSON,'parse').mockImplementation((value:string) => {
    if (value.includes('tail-')) inspected++
    return parse(value)
  })
  await vi.advanceTimersByTimeAsync(1000)
  expect(adapter.collect).toHaveBeenCalledTimes(4)
  expect((await owner.call('context.history',{source:other},person)).events.map(row => row.id)).toEqual([note.id])
  expect(inspected).toBeLessThanOrEqual(3)
  expect(account).not.toHaveBeenCalled()
})

it('retains and defers an unreadable due entry without losing the next healthy check', async () => {
  vi.useFakeTimers()
  const adapter = channel()
  const { host: {owner}, path } = fixture(false, undefined, undefined, [adapter])
  await owner.call('context.source', { ...settings, continuous:true }, person)
  const db = new DatabaseSync(path)
  try {
    db.exec(`INSERT INTO channels(source) VALUES ('broken');
      INSERT INTO personal_sources(source,enabled,retention) VALUES ('broken',1,'full');
      INSERT INTO personal_checks VALUES ('broken',-1)`)
    await vi.advanceTimersByTimeAsync(1000)
    expect(adapter.collect).toHaveBeenCalledOnce()
    expect(db.prepare("SELECT due FROM personal_checks WHERE source='broken'").get()?.due).toBeGreaterThan(Date.now())
    expect((await owner.call('context.history',{source},person)).events.map(row => row.id)).toEqual([note.id])
    await vi.advanceTimersByTimeAsync(60_000)
    expect(adapter.collect).toHaveBeenCalledTimes(2)
  } finally { db.close() }
})

it('keeps a manual provider retry deadline across reopen without delaying a sibling automatic check', async () => {
  vi.useFakeTimers()
  const adapter = channel()
  const f = fixture(false, undefined, undefined, [adapter])
  const sibling = { ...source, channelId:'sibling' }
  for (const item of [source,sibling]) await f.host.owner.call('context.source',{...settings,continuous:true,source:item},person)
  adapter.collect.mockRejectedValueOnce(Object.assign(Error('limited'),{ retryAt:Date.now() + 90_000 }))
  const failed = await f.host.owner.call('context.collect',{source},person)
  expect(failed.issue).toBeTruthy()
  f.reopen()
  await vi.advanceTimersByTimeAsync(89_999)
  expect(adapter.collect.mock.calls.map(call => call[0].channelId)).toEqual([source.channelId,sibling.channelId,sibling.channelId])
  await vi.advanceTimersByTimeAsync(1)
  expect(adapter.collect.mock.calls.at(-1)?.slice(0,2)).toEqual([source,null])
})

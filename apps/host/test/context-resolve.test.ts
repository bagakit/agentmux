import { execFileSync } from 'node:child_process'
import { DatabaseSync, StatementSync } from 'node:sqlite'
import { expect, it, vi } from 'vitest'
import { AgentMuxError, type ContextResolution, type ContextSignal, type UserContextCaller, type UserContextChannel,
  type UserContextMethod, type UserContextParamsMap } from '@agentmux/core'
import { prepareReplyIndexes } from '../src/context/human/signals.js'
import { sourceKey } from '../src/context/human/sources.js'
import { contextPreview } from '../src/context/mote/resolve.js'
import { fixture, identity, other, person, ref, source, target } from './helpers/context-heartbeat.js'

const main = { ...person, agent: { hostId: 'local', agentSessionId: 'private' } }
const grant = { ...ref, target, userId: 'local' as const, source }
const archive = { subscriptionId: 'archive' }
const range = { from: 100, to: 200 }
const denied = { code: 'CONTROL_PERMISSION_DENIED' }
const message = (id: string, at: number, fields?: Partial<ContextSignal>): ContextSignal =>
  ({ id, at, senderId: 'author', kind: 'text', text: id, ...fields })

function setup() {
  const collect = vi.fn<UserContextChannel['collect']>()
  const messageParts = vi.fn<NonNullable<UserContextChannel['messageParts']>>()
  const resource = vi.fn<NonNullable<UserContextChannel['resource']>>()
  const account = vi.fn(async () => source.accountId)
  const sample = fixture(false, source.accountId, undefined, [{ adapterId: source.adapterId, collect, messageParts, resource, account }])
  function call<Method extends UserContextMethod>(method: Method, input: UserContextParamsMap[Method], caller: UserContextCaller = person) {
    return sample.host.owner.call(method, input, caller)
  }
  async function append(events: ContextSignal[], subscription: typeof ref | 'personal' = ref) {
    collect.mockImplementationOnce(async (_source, _cursor, check) => {
      await check()
      return { events, more: false, cursor: String(collect.mock.calls.length) }
    })
    const result = subscription === 'personal' ? await call('context.collect', { source }) : await call('context.sync', subscription)
    expect(result.issue).toBeNull()
  }
  const resolve = (sequence: number, subscription = ref) => call('context.resolve', { ...subscription, sequence }, main)
  const delivery = (receiving: boolean, expectedRevision: number) =>
    call('context.delivery', { ...ref, target, receiving, expectedRevision })
  return { sample, call, append, resolve, delivery, collect, messageParts, resource, account }
}

it.each(['context.resolve', 'context.events'] as const)('binds %s to the current private Main and original delivery revision', async method => {
  const { sample, call, append, delivery, messageParts, collect } = setup()
  await sample.grant()
  await append([message('one', 100)])
  const read = (caller: UserContextCaller = main) => method === 'context.resolve'
    ? call(method, { ...ref, sequence: 1 }, caller)
    : call(method, { ...ref, withContext: true }, caller)
  await expect(read(person)).rejects.toMatchObject(denied)
  await expect(read({ ...main, agent: { ...main.agent, hostId: 'remote' } })).rejects.toMatchObject(denied)
  await expect(read({ ...main, agent: { ...main.agent, agentSessionId: 'executor', runId: 'run', submissionId: 'hit' } }))
    .rejects.toMatchObject(denied)
  sample.changeMote('replacement')
  await expect(read()).rejects.toMatchObject(denied)
  sample.changeMote(identity.moteId)
  sample.assertOwnAgent.mockRejectedValueOnce(new AgentMuxError('External audience', 'CONTROL_PERMISSION_DENIED'))
  await expect(read()).rejects.toMatchObject(denied)
  sample.assertOwnAgent.mockImplementationOnce(async () => {
    sample.changeMain('successor')
    sample.changeMain(main.agent.agentSessionId)
  })
  await expect(read()).rejects.toMatchObject({ code: 'MOTE_MAIN_CHANGED' })
  sample.assertOwnAgent.mockImplementationOnce(async () => {
    await delivery(false, 0)
    await delivery(true, 1)
  })
  await expect(read()).rejects.toMatchObject(denied)
  expect(messageParts).not.toHaveBeenCalled()
  await read()
  expect(messageParts).toHaveBeenCalledOnce()
  await delivery(false, 2)
  sample.reopen()
  await expect(read()).rejects.toMatchObject(denied)
  expect(await call('context.events', ref)).toMatchObject({ events: [{ sequence: 1 }], subscription: { reviewed: 0, pending: true } })
  await delivery(true, 3)
  await read()
  sample.assertOwnAgent.mockImplementationOnce(async () => { await call('context.revoke', ref) })
  await expect(read()).rejects.toMatchObject(denied)
  sample.reopen()
  await expect(read()).rejects.toMatchObject(denied)
  expect(messageParts).toHaveBeenCalledTimes(2)
  expect(collect).toHaveBeenCalledOnce()
})

it('resolves cross-page references inside each grant without disclosing a hidden parent or its personal labels', async () => {
  const { sample, call, append, resolve, messageParts, resource, collect, account } = setup()
  await sample.grant()
  await sample.grant('elsewhere', 'different-room')
  await call('context.source', { source, enabled: true, retention: 'full', displayName: 'personal title' })
  await call('context.subscribe', { ...grant, ...archive, target: other, scope: { read: 'full', range } })
  const threadId = 'root'
  await append([message(threadId, 110), ...Array.from({ length: 21 }, (_, index) => message(`noise-${index}`, 150))])
  await append([message('anchor', 150, { parentId: 'parent', threadId }),
    message('far', 115, { threadId }), message('after', 152, { threadId }), message('before', 149, { threadId })])
  const original = await resolve(23)
  expect(original.items.map(item => [item.relation, item.text])).toEqual([
    ['anchor', 'anchor'], ['root', 'root'], ['topic', 'before'], ['topic', 'after'], ['topic', 'far']
  ])
  expect(original.incomplete).toBe(true)
  await append([message('parent', 150, { text: 'wrong chat' })], { subscriptionId: 'elsewhere' })
  await append([message('parent', range.from, { threadId, senderName: 'original signature', mentions: [],
    mentionLabels: [{ key: 'tag', name: 'private label' }] })], 'personal')
  messageParts.mockImplementation(event => event.mentionLabels ? [{ kind: 'text', text: 'private label' }] : undefined)
  expect(await resolve(23)).toEqual(original)
  await expect(resolve(27)).rejects.toMatchObject(denied)
  await expect(resolve(27, archive)).rejects.toMatchObject(denied)
  await expect(resolve(28)).rejects.toMatchObject(denied)
  expect(messageParts.mock.calls.map(([event]) => event.id)).not.toContain('parent')
  const request = { ...archive, after: 22, limit: 2 }
  const plain = await call('context.events', request, main)
  expect(plain).not.toHaveProperty('contexts')
  expect(plain.events[0]).toMatchObject({ parentId: 'parent', threadId })
  const page = await call('context.events', { ...request, withContext: true }, main)
  expect(page).toEqual({ ...plain, events: [
    { id: 'anchor', at: 150, senderId: 'author', kind: 'text', sequence: 23, text: 'anchor', truncated: false },
    { id: 'far', at: 115, senderId: 'author', kind: 'text', sequence: 24, text: 'far', truncated: false }
  ], contexts: [await resolve(23, archive), await resolve(24, archive)] })
  const resolution = page.contexts![0]!
  expect(resolution).toMatchObject({ ...archive, source, sequence: 23, read: 'full' })
  expect(resolution).not.toHaveProperty('incomplete')
  expect(resolution.items.map(item => [item.relation, item.sequence, item.text])).toEqual([
    ['anchor', 23, 'anchor'], ['parent', 28, 'parent'], ['root', 1, 'root'], ['topic', 26, 'before'], ['topic', 25, 'after']
  ])
  expect(JSON.stringify(resolution)).not.toMatch(/private label|personal title|original signature|wrong chat/)
  expect(messageParts.mock.calls.every(([event, format]) => !('mentionLabels' in event) && format === 'styled')).toBe(true)
  for (const item of resolution.items) {
    const { events } = await call('context.events', { ...archive, after: item.sequence - 1, limit: 1 }, main)
    expect(events[0]).toMatchObject({ sequence: item.sequence, at: item.at, text: item.text, senderId: item.senderId, kind: item.kind })
  }
  expect(page.subscription).toMatchObject({ reviewed: 0, pending: true })
  expect(collect).toHaveBeenCalledTimes(4)
  expect(resource).not.toHaveBeenCalled()
  expect(account).not.toHaveBeenCalled()
})

it('keeps an absent reference indistinguishable from a hidden one and rejects old anchors after reopening', async () => {
  const { sample, call, append, resolve, messageParts } = setup()
  await call('context.source', { source, enabled: true, retention: 'full' })
  await call('context.subscribe', { ...grant, scope: { read: 'full', range } })
  await append([
    message('anchor', 100, { parentId: 'hidden-parent', threadId: 'handle' }),
    message('handle', 101, { threadId: 'different-topic' }),
    message('unrelated', 102), message('reply', 110, { threadId: 'handle' }),
    message('orphan', 199, { parentId: 'before' })
  ], 'personal')
  const first = await resolve(1)
  expect(first.items.map(item => [item.relation, item.sequence])).toEqual([['anchor', 1], ['topic', 4]])
  expect(first.incomplete).toBe(true)
  const orphan = await resolve(5)
  expect(orphan).toMatchObject({ items: [{ sequence: 5 }], incomplete: true })
  await append([message('before', 99), message('hidden-parent', 200, { threadId: 'handle' })], 'personal')
  expect(await resolve(1)).toEqual(first)
  expect(await resolve(5)).toEqual(orphan)
  expect(JSON.stringify(first)).not.toContain('hidden-parent')
  expect(messageParts.mock.calls.map(([event]) => event.id)).toEqual(['anchor', 'reply', 'orphan', 'anchor', 'reply', 'orphan'])
  await append([message('anchor', 150, { text: 'edited', updatedAt: 210 })], 'personal')
  sample.reopen()
  messageParts.mockClear()
  const absent = await resolve(404).catch(error => error)
  expect(absent).toMatchObject(denied)
  for (const sequence of [1, 6, 7]) await expect(resolve(sequence)).rejects.toEqual(absent)
  expect(messageParts).not.toHaveBeenCalled()
  expect((await resolve(8)).items[0]).toMatchObject({ at: 100, text: 'edited' })
  await append([message('anchor', 150, { deleted: true, text: '', parentId: 'reply' })], 'personal')
  await expect(resolve(8)).rejects.toEqual(absent)
  expect((await resolve(9)).items).toEqual([
    { relation: 'anchor', sequence: 9, senderId: 'author', kind: 'text', at: 100, state: 'withdrawn' }
  ])
})

it('uses actual sent distance and same-millisecond positions when no visible relationship exists', async () => {
  const { call, append, resolve } = setup()
  await call('context.source', { source, enabled: true, retention: 'full' })
  await call('context.subscribe', { ...grant, scope: { read: 'full', range } })
  await append([message('left', 149), message('right', 151), message('tie-before', 150), message('far', 180),
    message('center', 150), message('old', 101), message('tie-after', 150), message('late', 199)], 'personal')
  const center = await resolve(5)
  expect(center.items.map(item => [item.relation, item.sequence])).toEqual([
    ['anchor', 5], ['neighbor', 3], ['neighbor', 7], ['neighbor', 1], ['neighbor', 2]
  ])
  expect(center).not.toHaveProperty('incomplete')
  await append([message('hidden-reply', 200, { parentId: 'center' }), message('early', 99)], 'personal')
  expect(await resolve(5)).toEqual(center)
  expect((await resolve(6)).items.map(item => item.sequence)).toEqual([6, 1, 3, 5, 7])
  expect((await resolve(8)).items.map(item => item.sequence)).toEqual([8, 4, 2, 7, 5])
  await append([message('visible-reply', 175, { parentId: 'center' })], 'personal')
  expect((await resolve(5)).items.map(item => [item.relation, item.sequence])).toEqual([['anchor', 5], ['topic', 11]])
})

it('only replaces neighbors for a direct reply visible to this source, archive and half-open range', async () => {
  const { sample, call, append, resolve } = setup()
  await sample.grant()
  await sample.grant('elsewhere', 'other-room')
  await call('context.source', { source, enabled: true, retention: 'full' })
  await call('context.subscribe', { ...grant, ...archive, target: other, scope: { read: 'full', range } })
  await append([message('center', 150), message('before', 149), message('after', 151), message('left', 148), message('right', 152)])
  const links = { parentId: 'center', threadId: 'separate-thread' }
  const neighbors = await resolve(1, archive)
  expect(neighbors.items.map(item => [item.relation, item.sequence])).toEqual([
    ['anchor', 1], ['neighbor', 2], ['neighbor', 3], ['neighbor', 4], ['neighbor', 5]
  ])
  await append([message('elsewhere', 150, links)], { subscriptionId: 'elsewhere' })
  await append([message('early', range.from - 1, links), message('late', range.to, links)], 'personal')
  expect(await resolve(1, archive)).toEqual(neighbors)
  await append([message('personal', range.from, links)], 'personal')
  const shared = await resolve(1)
  expect(shared.items).toEqual(neighbors.items)
  expect((await resolve(1, archive)).items.map(item => [item.relation, item.sequence])).toEqual([['anchor', 1], ['topic', 9]])
  await append([message('shared', range.to - 1, links)])
  sample.reopen()
  expect((await resolve(1)).items.map(item => item.sequence)).toEqual([1, 10])
  expect((await resolve(1, archive)).items.map(item => item.sequence)).toEqual([1, 10, 9])
  await append([message('shared', range.to - 1, { updatedAt: 220, threadId: 'separate-thread' })])
  expect(await resolve(1)).toEqual(shared)
  expect((await resolve(1, archive)).items.map(item => item.sequence)).toEqual([1, 9])
})

it('keeps direct replies ahead of other topic messages and projects a matching reply just once', async () => {
  const { sample, append, resolve, messageParts } = setup()
  await sample.grant()
  const threadId = 'root'
  await append([message(threadId, 100), message('parent', 120, { threadId }), message('anchor', 150, { threadId, parentId: 'parent' }),
    message('near', 151, { threadId }), message('same-topic', 170, { parentId: 'anchor', threadId }),
    message('different-topic', 180, { parentId: 'anchor', threadId: 'another' }), message('other', 152, { threadId })])
  expect((await resolve(3)).items.map(item => [item.relation, item.sequence])).toEqual([
    ['anchor', 3], ['parent', 2], ['root', 1], ['topic', 5], ['topic', 6]
  ])
  expect(messageParts.mock.calls.map(([event]) => event.id)).toEqual(['anchor', 'parent', 'root', 'same-topic', 'different-topic'])
})

it('deduplicates direct parents, roots and self references without consuming the remaining topic slots', async () => {
  const { sample, append, resolve, messageParts } = setup()
  await sample.grant()
  const threadId = 'original'
  await append([message(threadId, 149, { threadId }), message('one', 151, { threadId }),
    message('two', 148, { threadId }), message('three', 153, { threadId }), message('far', 199, { threadId }),
    message('reply', 150, { parentId: threadId, threadId }), message('self', 149, { threadId: 'self', parentId: 'self' })])
  expect((await resolve(6)).items.map(item => [item.relation, item.sequence])).toEqual([
    ['anchor', 6], ['parent', 1], ['topic', 2], ['topic', 3], ['topic', 4]
  ])
  expect(messageParts.mock.calls.map(([event]) => event.id)).toEqual(['reply', 'original', 'one', 'two', 'three'])
  expect((await resolve(7)).items.map(item => item.sequence)).toEqual([7])
})

it('follows a confirmed thread through the parent only while the parent can provide that relationship', async () => {
  const { sample, append, resolve } = setup()
  await sample.grant()
  const threadId = 'root'
  await append([message(threadId, 100), message('parent', 120, { threadId }),
    message('topic', 130, { threadId }), message('anchor', 140, { parentId: 'parent' })])
  expect((await resolve(4)).items.map(item => [item.relation, item.sequence])).toEqual([
    ['anchor', 4], ['parent', 2], ['root', 1], ['topic', 3]
  ])
  await append([message('parent', 120, { threadId, text: '', deleted: true })])
  expect((await resolve(4)).items.map(item => [item.relation, item.sequence, item.state])).toEqual([
    ['anchor', 4, 'available'], ['parent', 5, 'withdrawn']
  ])
})

it('only previews the visible anchor and carries its truncation independently of the original payload', () => {
  const identity = { kind: 'card', at: 150, senderId: 'author', sequence: 1 } as const
  const original = { ...identity, id: 'card', senderName: 'private', mentions: ['member'], resources: ['resource'],
    mentionLabels: [{ key: 'tag', name: 'personal' }], parentId: 'outside', threadId: 'topic', truncated: true,
    get text(): string { throw new Error('The raw payload cannot supply a preview') } }
  const anchor = { ...identity, relation: 'anchor' as const }
  const result: ContextResolution = { ...ref, source, sequence: 1, read: 'full', items: [
    { ...anchor, state: 'available', text: 'visible' },
    { ...identity, sequence: 2, relation: 'parent', state: 'available', text: 'parent' }
  ] }
  const expected = { ...identity, id: 'card', text: 'visible', truncated: false }
  expect(contextPreview(result, original)).toEqual(expected)
  result.items[0] = { ...anchor, state: 'available', text: 'visible', truncated: true }
  expect(contextPreview(result, expected)).toEqual({ ...expected, truncated: true })
  for (const state of ['unavailable', 'withheld', 'metadata', 'withdrawn'] as const) {
    result.items[0] = { ...anchor, state }
    const flags = state === 'withdrawn' ? { deleted: true as const } : state === 'metadata' ? { retained: 'metadata' as const } : {}
    expect(contextPreview(result, { ...expected, ...flags, truncated: true })).toEqual({ ...expected, ...flags, text: '' })
  }
})

it.each(['full', 'summary'] as const)('truncates %s previews without splitting a surrogate pair', async read => {
  const { call, append, resolve } = setup()
  await call('context.subscribe', { ...grant, scope: { read } })
  const short = '字'.repeat(239)
  const exact = '字'.repeat(238) + '🌻'
  await append([message('split', 100, { text: short + '🌻' }), message('exact', 101, { text: exact }),
    message('whole', 102, { text: exact + '字' })])
  const { events } = await call('context.events', ref, main)
  const expected = [{ text: short, truncated: true }, { text: exact, truncated: false }, { text: exact, truncated: true }]
  expect(events).toMatchObject(expected)
  for (const [index, event] of events.entries()) {
    const resolution = await resolve(event.sequence)
    expect(contextPreview(resolution, event)).toEqual({ ...event, ...expected[index] })
  }
})

it.each(['summary', 'metadata'] as const)('uses the exact %s eligibility from events without projecting any bodies', async read => {
  const { sample, call, append, resolve, messageParts } = setup()
  await call('context.subscribe', { ...grant, scope: { read } })
  const long = '字'.repeat(241)
  await append([message('empty', 101, { text: '' }), message('long', 102, { text: long, parentId: 'empty' }),
    message('marked', 103, { automationEvent: 'mention' }), message('unresolved', 104, { mentions: [] }),
    message('file', 105, { resources: ['hidden-key'] }), message('card', 106, { kind: 'card' }),
    message('limited', 107, { retained: 'metadata', text: '' }), message('gone', 108, { deleted: true, text: '' }),
    message('document', 109, { kind: 'document', text: '' })])
  sample.reopen()
  const plain = await call('context.events', ref, main)
  const { contexts, ...page } = await call('context.events', { ...ref, withContext: true }, main)
  expect(page).toEqual(plain)
  expect(contexts).toHaveLength(9)
  const restricted = read === 'summary' ? 'withheld' : 'metadata'
  const allowed = read === 'summary' ? 'available' : 'metadata'
  const expected = [allowed, allowed, restricted, restricted, restricted, restricted, 'metadata', 'withdrawn', 'metadata']
  for (const [index, event] of plain.events.entries()) {
    const { at, sequence, senderId, kind, text, truncated } = event
    const state = expected[index]
    const body = state === 'available' ? { text, ...(truncated && { truncated: true }) } : {}
    expect(contexts![index]).toEqual({ ...ref, source, sequence, read,
      items: [{ relation: 'anchor', at, sequence, senderId, kind, state, ...body }] })
    expect(await resolve(sequence)).toEqual(contexts![index])
  }
  expect(plain.events.map(event => event.text)).toEqual(['', read === 'summary' ? long.slice(0, 240) : '', '', '', '', '', '', '', ''])
  expect(messageParts).not.toHaveBeenCalled()
})

it('shares one text and media budget across selected parts and preserves repeated positions without resource access', async () => {
  const { sample, append, resolve, messageParts, resource } = setup()
  await sample.grant()
  const raw = { kind: 'card' as const, resources: ['key'], text: '{"callback":"hidden"}' }
  const threadId = 'root'
  const long = '字'.repeat(4087)
  const name = 'r'.repeat(256)
  await append([message('anchor', 150, { ...raw, threadId, parentId: 'parent' }),
    message('parent', 140, { threadId, text: long + '🌻' }), message(threadId, 120, raw),
    message('next', 151, { threadId }), message('broken', 152, { ...raw, threadId })])
  messageParts.mockImplementation(event => {
    if (event.id === 'anchor') return [
      { kind: 'text', text: '**海报**', format: 'markdown' },
      { kind: 'image', name: 'excluded', resourceId: 'stale' },
      ...Array.from({ length: 6 }, () => ({ kind: 'image' as const, name: '图', resourceId: 'key' }))
    ]
    if (event.id === threadId) return Array.from({ length: 3 }, () => ({ kind: 'file' as const, name, resourceId: 'key' }))
    if (event.id === 'broken') throw new Error('private decoder failure')
  })
  const { items } = await resolve(1)
  expect(items.map(item => item.text)).toEqual(['海报图图图图图图', long, 'r', '', undefined])
  expect(items.map(item => item.truncated)).toEqual([undefined, true, true, true, undefined])
  expect(items.flatMap(item => item.media ?? [])).toEqual([
    ...Array.from({ length: 6 }, () => ({ kind: 'image', name: '图' })), { kind: 'file', name }, { kind: 'file', name }
  ])
  expect(items.at(-1)).toEqual({ relation: 'topic', kind: 'card', sequence: 5, senderId: 'author', at: 152, state: 'unavailable' })
  expect(JSON.stringify(items)).not.toMatch(/callback|hidden|excluded|key|failure/)
  expect(resource).not.toHaveBeenCalled()
})

it('keeps an unreadable card separate from real empty text, retained metadata and a withdrawal', async () => {
  const { sample, append, resolve, messageParts } = setup()
  await sample.grant()
  await append([message('card', 100, { kind: 'card', text: '{"hidden":true}' }), message('empty', 101, { text: '' }),
    message('retained', 102, { text: '', retained: 'metadata' }), message('gone', 103, { text: '', deleted: true })])
  const { items } = await resolve(1)
  expect(items.map(item => item.state)).toEqual(['unavailable', 'available', 'metadata', 'withdrawn'])
  expect(items.map(item => item.text)).toEqual([undefined, '', undefined, undefined])
  expect((await resolve(3)).items).toHaveLength(1)
  expect((await resolve(4)).items).toHaveLength(1)
  expect(messageParts.mock.calls.map(([event]) => event.id)).toEqual(['card', 'empty'])
})

it('only prepares indexes for active full grants and rolls back optional pages beyond quota', async () => {
  const { sample, call, append, resolve } = setup()
  await call('context.subscribe', { ...grant, scope: { read: 'summary' } })
  await call('context.subscribe', { ...grant, ...archive, target: other, receiving: false, scope: { read: 'full', range } })
  await append([message('center', 150), message('reply', 152, { parentId: 'center', threadId: 'elsewhere' })])
  const database = new DatabaseSync(sample.path)
  const indexes = () => database.prepare(`SELECT name FROM sqlite_master WHERE type='index'
    AND name IN ('by_channel_parent','by_personal_parent') ORDER BY name`).all().map(row => row.name)
  const key = sourceKey(source)
  try {
    prepareReplyIndexes(database, key, () => true)
    expect(indexes()).toEqual([])
    await call('context.delivery', { ...archive, target: other, receiving: true, expectedRevision: 0 })
    database.exec('DROP INDEX IF EXISTS by_channel_parent; DROP INDEX IF EXISTS by_personal_parent; VACUUM')
    const pageSize = Number(database.prepare('PRAGMA page_size').get()!.page_size)
    const size = () => Number(database.prepare('PRAGMA page_count').get()!.page_count) * pageSize
    const quota = size()
    const samples: number[] = []
    prepareReplyIndexes(database, key, () => {
      samples.push(size())
      return samples.at(-1)! <= quota
    })
    expect(Math.max(...samples)).toBeGreaterThan(quota)
    expect(database.isTransaction).toBe(false)
    expect(size()).toBe(quota)
    expect(indexes()).toEqual([])
    const version = database.prepare('PRAGMA data_version').get()
    const limited = await resolve(1, archive)
    expect(limited.items.map(item => item.sequence)).toEqual([1, 2])
    expect(limited).not.toHaveProperty('incomplete')
    expect(database.prepare('PRAGMA data_version').get()).toEqual(version)
    prepareReplyIndexes(database, key, () => true)
    expect(indexes()).toEqual(['by_channel_parent', 'by_personal_parent'])
    const indexBytes = size() - quota
    prepareReplyIndexes(database, key, () => true)
    expect(size() - quota).toBe(indexBytes)
    expect(await resolve(1, archive)).toEqual(limited)
    console.log(JSON.stringify({ probe: 'mote-reply-index', indexBytes, rolledBackBytes: Math.max(...samples) - quota }))
  } finally { database.close() }
})

it('retries missing reply indexes on the next authorized write without reopening or rebuilding on reads', async () => {
  const { sample, call, append, resolve } = setup()
  await sample.grant()
  await call('context.source', { source, enabled: true, retention: 'full' })
  await call('context.subscribe', { ...grant, ...archive, target: other, scope: { read: 'full', range } })
  for (const read of ['metadata', 'summary'] as const) {
    await call('context.subscribe', { ...grant, subscriptionId: read, target: { ...target, spaceId: read }, scope: { read, range } })
  }
  const reply = { parentId: 'center', threadId: 'separate-thread' }
  await append([message('center', 150), message('unrelated', 149), message('shared', 170, reply)])
  await append([message('personal', 155, reply), message('outside', range.to, reply)], 'personal')
  const database = new DatabaseSync(sample.path)
  try {
    database.exec('DROP INDEX IF EXISTS by_channel_parent; DROP INDEX IF EXISTS by_personal_parent')
    const execute = DatabaseSync.prototype.exec
    const attempts: string[] = []
    let blocked = true
    const fault = vi.spyOn(DatabaseSync.prototype, 'exec').mockImplementation(function(this: DatabaseSync, sql: string) {
      const index = /CREATE INDEX IF NOT EXISTS by_(channel|personal)_parent/u.exec(sql)
      if (index) {
        attempts.push(index[1]!)
        if (blocked) throw new Error('Index creation failed')
      }
      execute.call(this, sql)
    })
    try {
      sample.reopen()
      const version = database.prepare('PRAGMA data_version').get()
      expect((await call('context.events', ref, main)).events).toHaveLength(3)
      await expect(resolve(404)).rejects.toMatchObject(denied)
      for (const subscriptionId of ['metadata', 'summary']) expect((await resolve(1, { subscriptionId })).items).toHaveLength(1)
      expect((await resolve(1)).items.map(item => item.sequence)).toEqual([1, 3])
      expect((await resolve(1, archive)).items.map(item => item.sequence)).toEqual([1, 4, 3])
      expect((await call('context.events', { ...archive, withContext: true }, main)).contexts).toHaveLength(4)
      expect(attempts).toEqual([])
      expect(database.prepare('PRAGMA data_version').get()).toEqual(version)
      await append([message('new', 152, reply)])
      expect(attempts).toContain('channel')
      expect((await resolve(1, archive)).items.map(item => item.sequence)).toEqual([1, 6, 4, 3])
      blocked = false
      attempts.length = 0
      await append([message('next', 153, reply)], 'personal')
      expect(attempts).toEqual(['channel', 'personal'])
      await append([message('unrelated-2', 149)])
      expect(attempts).toEqual(['channel', 'personal'])
    } finally { fault.mockRestore() }
    expect((await resolve(1, archive)).items.map(item => item.sequence)).toEqual([1, 6, 7, 4, 3])
    const indexes = database.prepare(`SELECT name FROM sqlite_master WHERE type='index'
      AND name IN ('by_channel_parent','by_personal_parent') ORDER BY name`).all()
    expect(indexes.map(row => row.name)).toEqual(['by_channel_parent', 'by_personal_parent'])
  } finally { database.close() }
})

function traceReads() {
  const queries: string[] = []
  function track(method: 'get' | 'all') {
    const read = StatementSync.prototype[method]
    return vi.spyOn(StatementSync.prototype, method).mockImplementation(function(this: StatementSync, ...args: unknown[]) {
      const result = Reflect.apply(read, this, args)
      if (/^(?:SELECT|PRAGMA index_list)\b.*\b(?:personal_)?signals\b/su.test(this.sourceSQL)) queries.push(this.expandedSQL)
      return result
    })
  }
  const get = track('get')
  const all = track('all')
  function steps(path: string) {
    expect(queries.length).toBeGreaterThan(0)
    const stats = execFileSync('sqlite3', ['-batch', '-bail', '-readonly', path], {
      input: '.mode off\n.stats vmstep\n' + queries.join(';\n') + ';\n', encoding: 'utf8'
    })
    const counts = Array.from(stats.matchAll(/^VM-steps:\s+(\d+)/gm), match => Number(match[1]))
    expect(counts).toHaveLength(queries.length)
    queries.length = 0
    return counts.reduce((sum, count) => sum + count, 0)
  }
  return { get, all, steps, stop() { get.mockRestore(); all.mockRestore() } }
}

it('bounds missing-index reads, reports a gap instead of neighbors and keeps indexed replies from the other table', async () => {
  const { sample, call, append, resolve, messageParts } = setup()
  await sample.grant()
  await call('context.source', { source, enabled: true, retention: 'full' })
  await call('context.subscribe', { ...grant, ...archive, target: other, scope: { read: 'full', range } })
  const links = { parentId: 'center', threadId: 'other-thread' }
  await append([message('center', 150), message('shared', 190, links)])
  await append([message('personal', 110, links), message('outside', range.to, links)], 'personal')
  const database = new DatabaseSync(sample.path)
  function grow(first: number, last: number) {
    for (const [offset, table] of ['signals', 'personal_signals'].entries()) {
      database.prepare(`WITH RECURSIVE noise(seq) AS (VALUES(?) UNION ALL SELECT seq+2 FROM noise WHERE seq+2<=?)
        INSERT INTO ${table}(seq,source,native,data)
        SELECT seq,?,'noise-'||seq,json_object('id','noise-'||seq,'senderId','author','kind','text',
          'at',149+seq%3,'threadId','noise','parentId','unrelated','text','noise') FROM noise`)
        .run(first + offset, last, JSON.stringify(source))
    }
  }
  async function measure() {
    const version = database.prepare('PRAGMA data_version').get()
    messageParts.mockClear()
    const trace = traceReads()
    try {
      const shared = await resolve(1)
      const liveSteps = trace.steps(sample.path)
      const dated = await resolve(1, archive)
      const rangeSteps = trace.steps(sample.path)
      for (const result of [shared, dated]) {
        expect(result.incomplete).toBe(true)
        expect(result.items.map(item => item.sequence)).toEqual([1])
      }
      expect(messageParts.mock.calls.map(([event]) => event.id)).toEqual(['center', 'center'])
      expect(database.prepare('PRAGMA data_version').get()).toEqual(version)
      return { liveSteps, rangeSteps }
    } finally { trace.stop() }
  }
  try {
    grow(5, 260)
    database.exec('DROP INDEX by_personal_parent')
    const partial = await resolve(1, archive)
    expect(partial.incomplete).toBe(true)
    expect(partial.items.map(item => item.sequence)).toEqual([1, 2])
    database.exec('DROP INDEX by_channel_parent')
    const small = await measure()
    grow(261, 2052)
    const large = await measure()
    console.log(JSON.stringify({ probe: 'mote-context-unindexed', small, large }))
    expect.soft(large.liveSteps).toBeLessThanOrEqual(small.liveSteps * 2)
    expect.soft(large.rangeSteps).toBeLessThanOrEqual(small.rangeSteps * 2)
    await append([message('resume', 150)])
    const recovered = await resolve(1, archive)
    expect(recovered).not.toHaveProperty('incomplete')
    expect(recovered.items.map(item => item.sequence)).toEqual([1, 3, 2])
  } finally { database.close() }
})

it('bounds indexed reads and projections as unrelated history grows in both archives', async () => {
  const { sample, call, append, resolve, messageParts } = setup()
  await sample.grant()
  await call('context.subscribe', { ...grant, ...archive, target: other, scope: { read: 'full', range } })
  const threadId = 'root'
  await append([message(threadId, 110), message('reply', 150, { threadId, parentId: threadId }),
    message('first', 149, { threadId, parentId: 'reply' }), message('second', 151, { threadId: 'new-topic', parentId: 'reply' }),
    message('third', 153, { parentId: 'reply' }),
    message('center', 160), message('left', 159), message('right', 161), message('early', 158), message('later', 162)])
  await call('context.review', { ...archive, sequence: 2 }, main)
  const database = new DatabaseSync(sample.path)
  function grow(first: number, last: number) {
    for (const [offset, table] of ['signals', 'personal_signals'].entries()) {
      database.prepare(`WITH RECURSIVE noise(position) AS (VALUES(?) UNION ALL SELECT position+2 FROM noise WHERE position+2<=?)
        INSERT INTO ${table}(seq,source,native,data)
        SELECT position,?,'extra-'||position,json_object('id','extra-'||position,'senderId','author','kind','text',
          'at',CASE WHEN position%6<2 THEN 150 WHEN position%6<4 THEN 99 ELSE 200 END,
          'parentId',CASE WHEN position%6<2 THEN 'other-parent' ELSE 'reply' END,
          'threadId',CASE WHEN position%6<2 THEN 'other-topic' ELSE 'root' END,'text','noise') FROM noise`)
        .run(first + offset, last, JSON.stringify(source))
    }
  }
  async function observe() {
    const version = database.prepare('PRAGMA data_version').get()
    messageParts.mockClear()
    const trace = traceReads()
    const { get, all } = trace
    try {
      const steps: number[] = []
      for (const subscription of [ref, archive]) {
        expect((await resolve(2, subscription)).items.map(item => item.sequence)).toEqual([2, 1, 3, 4, 5])
        expect((await resolve(6, subscription)).items.map(item => item.sequence)).toEqual([6, 7, 8, 9, 10])
        steps.push(trace.steps(sample.path))
      }
      const reads = [...get.mock.results, ...all.mock.results].flatMap(result => result.value ?? [])
      const statements = [...get.mock.contexts, ...all.mock.contexts] as StatementSync[]
      const plans = statements.flatMap(statement =>
        database.prepare('EXPLAIN QUERY PLAN ' + statement.sourceSQL).all().map(row => row.detail))
      expect(plans.filter(step => /SCAN |TEMP B-TREE/.test(String(step)))).toEqual([])
      expect(database.prepare('PRAGMA data_version').get()).toEqual(version)
      expect(messageParts).toHaveBeenCalledTimes(20)
      const bodies = reads.filter(row => typeof row.data === 'string')
      expect(bodies).toHaveLength(20)
      return { rows: reads.length, bytes: Buffer.byteLength(JSON.stringify(reads)), projections: messageParts.mock.calls.length,
        liveSteps: steps[0]!, rangeSteps: steps[1]! }
    } finally { trace.stop() }
  }
  try {
    grow(10001, 10048)
    const version = database.prepare('PRAGMA data_version').get()
    expect((await resolve(2, archive)).items.map(item => item.sequence)).toEqual([2, 1, 3, 4, 5])
    expect(database.prepare('PRAGMA data_version').get()).toEqual(version)
    sample.reopen()
    expect((await call('context.ls', { ...archive, target: other }, main)).subscriptions).toMatchObject([{ reviewed: 2, pending: true }])
    const small = await observe()
    grow(10049, 12048)
    const large = await observe()
    console.log(JSON.stringify({ probe: 'mote-context-read', small, large }))
    expect.soft(large.liveSteps).toBeLessThanOrEqual(small.liveSteps * 2)
    expect.soft(large.rangeSteps).toBeLessThanOrEqual(small.rangeSteps * 2)
    expect(large).toEqual({ ...small, liveSteps: large.liveSteps, rangeSteps: large.rangeSteps })
    await append([message(threadId, 110, { text: 'changed', updatedAt: 300 })])
    expect((await resolve(2, archive)).items[1]).toMatchObject({ relation: 'parent', sequence: 12049, text: 'changed' })
  } finally { database.close() }
})

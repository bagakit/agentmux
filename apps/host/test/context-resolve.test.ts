import { DatabaseSync, StatementSync } from 'node:sqlite'
import { expect, it, vi } from 'vitest'
import { AgentMuxError, type ContextSignal, type UserContextCaller, type UserContextChannel,
  type UserContextMethod, type UserContextParamsMap } from '@agentmux/core'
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
  const page = await call('context.events', { ...request, withContext: true }, main)
  expect(page).toEqual({ ...plain, contexts: [await resolve(23, archive), await resolve(24, archive)] })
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

it('bounds indexed reads and projections as unrelated history grows in both archives', async () => {
  const { sample, call, append, resolve, messageParts } = setup()
  await sample.grant()
  await call('context.subscribe', { ...grant, ...archive, target: other, scope: { read: 'full', range } })
  const threadId = 'root'
  await append([message(threadId, 110), message('reply', 150, { threadId, parentId: threadId }),
    message('first', 149, { threadId }), message('second', 151, { threadId }), message('third', 153, { threadId }),
    message('center', 160), message('left', 159), message('right', 161), message('early', 158), message('later', 162)])
  const database = new DatabaseSync(sample.path)
  function grow(first: number, last: number) {
    for (const [offset, table] of ['signals', 'personal_signals'].entries()) {
      database.prepare(`WITH RECURSIVE noise(position) AS (VALUES(?) UNION ALL SELECT position+2 FROM noise WHERE position+2<=?)
        INSERT INTO ${table}(seq,source,native,data)
        SELECT position,?,'extra-'||position,json_object('id','extra-'||position,'senderId','author','kind','text',
          'at',CASE WHEN position%4<2 THEN 150 ELSE 200 END,
          'threadId',CASE WHEN position%4<2 THEN 'other-topic' ELSE 'root' END,'text','noise') FROM noise`)
        .run(first + offset, last, JSON.stringify(source))
    }
  }
  async function observe() {
    const version = database.prepare('PRAGMA data_version').get()
    messageParts.mockClear()
    const get = vi.spyOn(StatementSync.prototype, 'get')
    const all = vi.spyOn(StatementSync.prototype, 'all')
    const start = performance.now()
    try {
      for (const subscription of [ref, archive]) {
        expect((await resolve(2, subscription)).items.map(item => item.sequence)).toEqual([2, 1, 3, 4, 5])
        expect((await resolve(6, subscription)).items.map(item => item.sequence)).toEqual([6, 7, 8, 9, 10])
      }
      const elapsed = performance.now() - start
      const reads = [...get.mock.results, ...all.mock.results].flatMap(result => result.value ?? [])
      const statements = [...get.mock.contexts, ...all.mock.contexts] as StatementSync[]
      const plans = statements.flatMap(statement =>
        database.prepare('EXPLAIN QUERY PLAN ' + statement.sourceSQL).all().map(row => row.detail))
      expect(plans.filter(step => /SCAN |TEMP B-TREE/.test(String(step)))).toEqual([])
      expect(database.prepare('PRAGMA data_version').get()).toEqual(version)
      expect(messageParts).toHaveBeenCalledTimes(20)
      const bodies = reads.filter(row => typeof row.data === 'string')
      expect(bodies).toHaveLength(20)
      return { rows: reads.length, bytes: Buffer.byteLength(JSON.stringify(reads)), projections: messageParts.mock.calls.length, elapsed }
    } finally {
      get.mockRestore()
      all.mockRestore()
    }
  }
  try {
    grow(11, 26)
    const small = await observe()
    grow(27, 2058)
    const large = await observe()
    console.log(JSON.stringify({ probe: 'mote-context-read', small, large }))
    expect(large).toEqual({ ...small, elapsed: expect.any(Number) })
    await append([message(threadId, 110, { text: 'changed', updatedAt: 300 })])
    expect((await resolve(2, archive)).items[1]).toMatchObject({ relation: 'parent', sequence: 2059, text: 'changed' })
  } finally { database.close() }
})

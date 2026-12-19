import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { parseUserContextParams, parseUserContextResult, requiresLocalContextUser,
  type UserContextParamsMap, type UserContextResultMap } from '../src/context/amux.js'
import { isHumanSourceMethod } from '../src/context/human-sources.js'
import type { ContextSearch, ContextSearchResult } from '../src/context/search.js'
import type { AgentMuxRpcCorePort } from '../src/public-rpc-service.js'

const method = 'context.search'
const source = { adapterId: 'example', accountId: 'personal', channelId: 'room' }
const other = { ...source, accountId: 'other' }
const range = { from: 10, to: 50 }
const revision = '0123456789abcdef'.repeat(4)
const cursor = { at: 40, sequence: 7, revision }
const input = { sources: [source], text: '查' } satisfies UserContextParamsMap[typeof method]
const hit = {
  ref: { source, sequence: 6 }, version: 'a'.repeat(64), at: 40, kind: 'post', senderId: 'author-A', senderName: 'Στέλλα 李', displayName: 'Design',
  field: 'body', snippet: '🙂查找', start: 2, length: 1, mediaCount: 0
} satisfies ContextSearchResult['items'][number]
const page = { items: [hit], checked: 1, sourceCount: 1, next: null } satisfies UserContextResultMap[typeof method]
const empty = { ...page, items: [], checked: 0 }
const position = { ...cursor, sequence: hit.ref.sequence, revision: revision.slice(0,32) + 'b'.repeat(32) }
const params = (value: unknown) => parseUserContextParams(method, value)
const result = (value: unknown, request: ContextSearch = input) => parseUserContextResult(method, value, request)

function rejectInput(value: unknown) {
  expect(() => params(value)).toThrow(expect.objectContaining({ code: 'INVALID_CONTROL_REQUEST' }))
}

function rejectPage(value: unknown, request: ContextSearch = input) {
  expect(() => result(value, request)).toThrow(expect.objectContaining({ code: 'CONTROL_PROTOCOL_ERROR' }))
}

it('requires explicit personal sources and preserves the full connector, account and conversation identity', () => {
  expect(isHumanSourceMethod(method)).toBe(true)
  expect(requiresLocalContextUser(method)).toBe(true)
  const selected = Array.from({ length: 8 }, (_, index) => ({ ...source, channelId: String(index) }))
  for (const sources of ['all', selected, [source, other, { ...source, adapterId: 'another' }]]) {
    expect(params({ ...input, sources })).toEqual({ ...input, sources })
  }
  const request = { ...input, range, cursor, senderId: hit.senderId, media: 'image', limit: 20 }
  const parsed = params(request)
  expect(parsed).toEqual(request)
  expect(parsed.sources[0]).not.toBe(source)
  expect(parsed.range).not.toBe(range)
  expect(parsed.cursor).not.toBe(cursor)
  const reversed = { channelId: source.channelId, accountId: source.accountId, adapterId: source.adapterId }
  for (const sources of [undefined, null, '*', 'ALL', source, [], [...selected, source], [source, reversed],
    Array(1), Object.assign([source], { subscriptionId: 'grant' }),
    [null], [{ ...source, channelId: '' }], [{ ...source, accountId: '\ud800' }], [{ ...source, label: 'private' }]]) {
    rejectInput({ ...input, sources })
  }
  for (const extra of [{ agentSessionId: 'main' }, { subscriptionId: 'grant' }, { userId: 'local' }, { read: 'full' },
    { after: 3 }, { source }, { senderId: hit.senderId, sender: 'A' }, { senderId: hit.senderId, sources: 'all' },
    { senderId: hit.senderId, sources: [source, other] }]) rejectInput({ ...input, ...extra })
  for (const senderId of [undefined, '', false, '\n', '\udfff', 'x'.repeat(4097)]) rejectInput({ ...input, senderId })
})

it('bounds literal search and sender terms in UTF-16 while accepting short and multilingual text', () => {
  for (const term of ['李', 'Σ', 'a b', '👩‍💻', 'e\u0301', '🙂'.repeat(128), '文'.repeat(256)]) {
    const request = { ...input, text: term, sender: term }
    expect(params(request)).toEqual(request)
  }
  for (const term of [undefined, null, 1, '', ' ', ' leading', 'trailing　', '\u00a0text', 'a\tb', 'a\nb', 'a\0b',
    'a\x7fb', 'a\u0085b', '\ud800', 'b\udfff', '🙂'.repeat(128) + 'x', '文'.repeat(257)]) {
    rejectInput({ ...input, text: term })
    rejectInput({ ...input, sender: term })
  }
  for (const value of [null, [], {}, { text: '查' }, { sources: 'all' }]) rejectInput(value)
})

it('validates media, limits, half-open time windows and the complete continuation on input and output', () => {
  for (const media of ['image', 'file', 'audio', 'video', 'link']) {
    const request = { ...input, media, limit: 1 }
    expect(params(request)).toEqual(request)
  }
  for (const media of [undefined, null, 'text', 'all', ['file']]) rejectInput({ ...input, media })
  for (const limit of [undefined, null, '10', 0, 1.5, 21]) rejectInput({ ...input, limit })
  for (const range of [undefined, null, { from: 1, to: 1 }, { from: -1, to: 2 }, { from: 3, to: 2 },
    { from: 0, to: 0.5 }, { from: 0, to: 2 ** 53 }, { from: 0, to: 1, cursor }]) rejectInput({ ...input, range })
  const request = { ...input, range }
  const start = { ...cursor, at: range.from, sequence: 2 }
  expect(params({ ...request, cursor: start }).cursor).toEqual(start)
  for (const next of [null, undefined, {}, 'platform', { at: 1, sequence: 1 }, { ...cursor, token: 'private' },
    ...[range.from - 1, range.to, 20.5, '20'].map(at => ({ ...cursor, at })),
    ...[0, -1, 0.5, 2 ** 53, '1'].map(sequence => ({ ...cursor, sequence })),
    ...[null, revision.toUpperCase(), revision.slice(1), revision + 'a', 'g'.repeat(64)].map(revision => ({ ...cursor, revision }))]) {
    rejectInput({ ...request, cursor: next })
    if (next !== null) rejectPage({ ...empty, checked: 100, next }, request)
  }
})

it('checks the highlighted literal in original UTF-16 offsets without folding the prefix or expanding patterns', () => {
  for (const [text, match] of [['查', '查'], ['Σ', 'ς'], ['𐐀', '𐐨'], ['a.+[?](*)$\\', 'A.+[?](*)$\\'], ['👩‍💻', '👩‍💻']] as const) {
    const prefix = 'İ🙂\n'
    const item = { ...hit, snippet: prefix + match, start: prefix.length, length: match.length }
    const request = params({ ...input, text })
    const [actual] = result({ ...page, items: [item] }, request).items
    expect(actual!.snippet.slice(actual!.start, actual!.start + actual!.length)).toBe(match)
    rejectPage({ ...page, items: [{ ...item, start: item.start - 1 }] }, request)
  }
  const full = { ...hit, snippet: '🙂'.repeat(255) + '查阅', start: 510 }
  expect(result({ ...page, items: [full] }).items).toEqual([full])
  for (const extra of [{ start: 0 }, { start: 1 }, { start: -1 }, { start: 1.5 }, { start: 4 }, { length: 0 },
    { length: 2 }, { length: 5 }, { length: 0.5 }, { snippet: '🙂阅查' }, { snippet: '🙂查\ud800' },
    { ...full, snippet: full.snippet + 'x' }, { snippet: null }]) rejectPage({ ...page, items: [{ ...hit, ...extra }] })
  rejectPage(page, { ...input, text: '.' })
})

it('binds sender and media filters to the matching originals, independently of the highlighted field', () => {
  for (const sender of ['AUTHOR-a', 'στέ', '李']) expect(result(page, { ...input, sender })).toEqual(page)
  for (const sender of ['Design', '.*', 'AΣ']) rejectPage(page, { ...input, sender })
  expect(result(page, { ...input, senderId: hit.senderId })).toEqual(page)
  rejectPage(page, { ...input, senderId: 'author-a' })
  const named = { ...hit, field: 'sender', snippet: hit.senderName, start: 0 }
  const request = { ...input, text: 'σ', sender: 'AUTHOR' }
  expect(result({ ...page, items: [named] }, request).items).toEqual([named])
  rejectPage({ ...page, items: [{ ...named, snippet: 'Σ another' }] }, request)
  const byId = { ...named, snippet: hit.senderId, length: 6 }
  expect(result({ ...page, items: [byId] }, { ...input, text: 'Author' }).items).toEqual([byId])
  const link = { ...hit, field: 'link', snippet: 'https://example.test/a+b', start: 21, length: 3 }
  expect(result({ ...page, items: [link] }, { ...input, text: 'A+B', media: 'link' }).items).toEqual([link])
  expect(result(page, { ...input, media: 'link' })).toEqual(page)
  const withMedia = { ...page, items: [{ ...hit, mediaCount: 2 }] }
  for (const media of ['image', 'file', 'audio', 'video'] as const) {
    expect(result(withMedia, { ...input, media })).toEqual(withMedia)
    rejectPage(page, { ...input, media })
  }
})

it('rejects foreign references, invalid metadata and extra fields at every receipt level', () => {
  for (const wrong of [other, { ...source, adapterId: 'another' }, { ...source, channelId: 'another' },
    { ...source, accountId: '' }, { ...source, token: 'private' }]) {
    rejectPage({ ...page, items: [{ ...hit, ref: { ...hit.ref, source: wrong } }] })
  }
  for (const ref of [null, {}, { ...hit.ref, sequence: 0 }, { ...hit.ref, sequence: 1.5 }, { ...hit.ref, id: 'raw' }]) {
    rejectPage({ ...page, items: [{ ...hit, ref }] })
  }
  for (const extra of [{ senderId: ' ' }, { senderId: 'a\0b' }, { senderName: undefined }, { senderName: 'x'.repeat(257) },
    { senderName: '\ud800' }, { displayName: '\n' }, { displayName: 'x'.repeat(4097) }, { kind: 'document' },
    { kind: 'unknown' }, { field: 'metadata' }, { version: undefined }, { version: 'old' }, { mediaCount: -1 }, { mediaCount: 0.5 }, { mediaCount: 2 ** 53 },
    { mediaCount: '1' }, { event: {} }, { subscriptionId: 'grant' }, { deleted: true }]) {
    rejectPage({ ...page, items: [{ ...hit, ...extra }] })
  }
  for (const extra of [{ items: [null] }, { items: 'bad' }, { next: undefined }, { raw: true }]) rejectPage({ ...page, ...extra })
  const read = vi.fn(() => hit)
  rejectPage({ ...page, items: Object.defineProperty([hit], 0, { get: read }) })
  expect(read).not.toHaveBeenCalled()
})

it('requires strictly descending sent positions and unique local sequences across accounts and pages', () => {
  const request = { ...input, sources: [source, other], range, cursor }
  const tied = { ...hit, ref: { source: other, sequence: 5 } }
  const earlier = { ...hit, at: range.from, ref: { source, sequence: 8 } }
  const valid = { ...page, items: [hit, tied, earlier], checked: 3, sourceCount: 2 }
  expect(result(valid, request)).toEqual(valid)
  expect(result(valid, { ...request, sources: 'all' })).toEqual(valid)
  rejectPage({ ...valid, sourceCount: 1 }, { ...request, sources: 'all' })
  for (const items of [[tied, hit], [earlier, hit], [hit, hit], [hit, { ...earlier, ref: hit.ref }],
    [{ ...hit, at: cursor.at + 1 }], [{ ...hit, ref: earlier.ref }], [{ ...hit, ref: { source, sequence: cursor.sequence } }],
    [{ ...earlier, ref: { source, sequence: cursor.sequence } }]]) rejectPage({ ...valid, items }, request)
  for (const at of [range.from - 1, range.to, 20.5, -1, 2 ** 53]) {
    rejectPage({ ...page, items: [{ ...hit, at }] }, { ...input, range })
  }
})

it('advances across empty scans and binds the next cursor to the last checked position and revision', () => {
  const request = { ...input, range, cursor }
  const after = { ...cursor, at: 30, sequence: 9, revision: revision.slice(0,32) + 'c'.repeat(32) }
  const scanned = { ...empty, checked: 100, next: after }
  expect(result(scanned, request)).toEqual(scanned)
  expect(result({ ...scanned, items: [hit] }, request).next).toEqual(after)
  expect(result({ ...page, next: position }, { ...request, limit: 1 }).next).toEqual(position)
  const nextInput = params({ ...input, range, cursor: result(scanned, request).next })
  const item = { ...hit, at: after.at }
  expect(result({ ...page, items: [item] }, nextInput).items).toEqual([item])
  rejectPage(page, nextInput)
  for (const next of [cursor, { ...after, revision }, { ...after, revision: 'a'.repeat(64) }, { ...after, sequence: cursor.sequence },
    { ...cursor, at: cursor.at + 1 }, { ...cursor, sequence: cursor.sequence + 1 }]) rejectPage({ ...scanned, next }, request)
  rejectPage({ ...empty, next: position }, request)
  rejectPage({ ...page, next: after }, request)
  rejectPage({ ...page, checked: 100, next: after }, { ...request, limit: 1 })
  for (const next of [{ ...position, at: position.at - 1 }, { ...position, sequence: 8 }, { ...position, at: cursor.at + 1 }]) {
    rejectPage({ ...page, checked: 100, next }, request)
  }
})

it('counts originals separately from hits and enforces the default and explicit page sizes', () => {
  const all = { sources: 'all', text: input.text } as const
  const noSources = { ...empty, sourceCount: 0 }
  expect(result(noSources, all)).toEqual(noSources)
  expect(result({ ...empty, sourceCount: 12 }, all).sourceCount).toBe(12)
  rejectPage({ ...noSources, checked: 1 }, all)
  rejectPage(noSources)
  rejectPage({ ...empty, sourceCount: 2 })
  for (const sourceCount of [-1, 1.5, '1', 2 ** 53, undefined]) rejectPage({ ...empty, sourceCount }, all)
  for (const checked of [undefined, '1', 0, -1, 1.5, 101]) rejectPage({ ...page, checked })
  const items = Array.from({ length: 21 }, (_, index) => ({ ...hit, ref: { source, sequence: 21 - index } }))
  const full = { ...page, items: items.slice(0, 20), checked: 100 }
  expect(result(full, { ...input, limit: 20 })).toEqual(full)
  expect(result({ ...full, items: items.slice(0, 10) }).items).toHaveLength(10)
  rejectPage({ ...full, items: items.slice(0, 11) })
  rejectPage({ ...full, items }, { ...input, limit: 20 })
  rejectPage({ ...full, items: items.slice(0, 2) }, { ...input, limit: 1 })
})

it('counts unavailable originals within the checked budget separately from matches and misses', () => {
  const partial = { ...page, checked: 3, skipped: 1 }
  expect(result(partial)).toEqual(partial)
  const unavailable = { ...empty, checked: 100, skipped: 100, next: cursor }
  expect(result(unavailable)).toEqual(unavailable)
  for (const skipped of [undefined, null, 0, -1, 1.5, '1', 3, 101]) rejectPage({ ...partial, skipped })
  rejectPage({ ...empty, skipped: 1 })
  rejectInput({ ...input, skipped: 1 })
})

it('allows only the local user to search over Unix RPC and reuses the returned reference for a point read', async () => {
  const { AgentMuxControlServer } = await import('../src/public-rpc-server.js')
  const { connectAgentMuxRpc } = await import('../src/public-rpc-client.js')
  const directory = await mkdtemp(join(tmpdir(), 'amx-search-'))
  const event = { id: 'original', kind: hit.kind, at: hit.at, senderId: hit.senderId, senderName: hit.senderName, text: hit.snippet }
  const original = { ...hit.ref, event }
  const partial = { ...page, checked: 2, skipped: 1 }
  const call = vi.fn().mockResolvedValueOnce({ ...page, items: [{ ...hit, start: 0 }] })
    .mockResolvedValueOnce(partial).mockResolvedValueOnce(original)
  const credentials = { agentSessionId: 'caller', capability: 'test-caller' }
  const authorizeRetainedAgentCaller = vi.fn(async (capability: string, agentSessionId: string) => {
    expect({ capability, agentSessionId }).toEqual(credentials)
    return { agentSessionId, hostId: 'local' }
  })
  const client = { authorizeRetainedAgentCaller } as unknown as AgentMuxRpcCorePort
  const server = new AgentMuxControlServer({ socketPath: join(directory, 'search.sock'), userContext: { call },
    coreClients: () => [{ hostId: 'local', client }] })
  try {
    await server.start()
    const endpoint = { transport: 'unix', path: server.path } as const
    const principal = { kind: 'user', id: `local-user:${process.getuid?.() ?? 'current'}` } as const
    for (const context of [{ transport: 'unix' }, { transport: 'unix', principal: { ...principal, kind: 'device' } },
      { transport: 'unix', principal: { ...principal, id: 'other' } }, { transport: 'http', principal }, { transport: 'relay', principal }] as const) {
      await expect(server.callRpc(method, input, context)).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
    }
    const agent = await connectAgentMuxRpc({ endpoint, credentials })
    try {
      await expect(agent.call(method, input)).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
      expect(authorizeRetainedAgentCaller).toHaveBeenCalledWith(credentials.capability, credentials.agentSessionId)
    } finally { agent.dispose() }
    const user = await connectAgentMuxRpc({ endpoint })
    try {
      await expect(user.call(method, { ...input, text: ' ' })).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
      expect(call).not.toHaveBeenCalled()
      await expect(user.call(method, input)).rejects.toMatchObject({ code: 'CONTROL_PROTOCOL_ERROR' })
      const found = await user.call(method, input)
      expect(found).toEqual(partial)
      expect(call).toHaveBeenLastCalledWith(method, input, expect.objectContaining({ assertCurrent: expect.any(Function) }))
      const match = found.items[0]!
      const point = { ...match.ref, expectedVersion: match.version }
      await expect(user.call('context.item', point)).resolves.toEqual(original)
      expect(call).toHaveBeenLastCalledWith('context.item', point, expect.anything())
      await expect(user.call('context.item', { ...point, expectedVersion: '' })).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
      await expect(user.call('context.history', { source, expectedVersion: match.version })).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
      expect(call).toHaveBeenCalledTimes(3)
    } finally { user.dispose() }
  } finally {
    await server.stop()
    await rm(directory, { recursive: true, force: true })
  }
}, 30_000)

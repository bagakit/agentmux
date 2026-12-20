import { expect, it } from 'vitest'
import { parseUserContextParams, parseUserContextResult, requiresLocalContextUser } from '../src/context/amux.js'
import { parseContextSignal } from '../src/context/human.js'
import { parseContextMessageReactions } from '../src/context/reactions.js'

const source = { adapterId: 'chat', accountId: 'account', channelId: 'room' }
const request = { source, recent: true, bodies: true, rich: 'structured', reactions: true } as const
const original = { id: 'm', senderId: 'author', at: 12, text: 'Hello', kind: 'text' } as const
const event = { ...original, sequence: 7, truncated: false }
const group = { key: 'hello', emoji: '👋🏽', label: 'Hello', count: 3, names: ['Sam', 'Sam'], self: true } as const
const row = { messageId: original.id, reactions: [group, { key: 'later', label: 'Later', count: 1 }] }
const result = { source, events: [event], next: null, reactions: [row] }

it('keeps reaction observations local and opt-in without changing the message or requiring an observation', () => {
  expect(requiresLocalContextUser('context.history')).toBe(true)
  expect(parseUserContextParams('context.history', request)).toEqual(request)
  expect(parseUserContextResult('context.history', result, request)).toEqual(result)
  const { reactions: _, ...plain } = result
  expect(parseUserContextResult('context.history', plain, request)).toEqual(plain)
  const { reactions: enabled, ...legacy } = request
  expect(parseUserContextResult('context.history', plain, legacy)).toEqual(plain)
  expect(() => parseUserContextResult('context.history', result, legacy)).toThrow()
  expect(() => parseContextSignal({ ...original, reactions: row.reactions })).toThrow()
  expect(() => parseUserContextParams('context.item', { source, sequence: 7, reactions: enabled })).toThrow()
  for (const change of [{ reactions: false }, { rich: 'detailed' }, { rich: true }, { bodies: false }]) {
    expect(() => parseUserContextParams('context.history', { ...request, ...change })).toThrow()
  }
  expect(() => parseUserContextParams('context.history', { source, recent: true, reactions: true })).toThrow()
})

it('binds each group to an eligible original on this page exactly once', () => {
  const extra = { ...event, id: 'n', sequence: 6 }
  const page = { ...result, events: [event, extra] }
  for (const change of [
    { reactions: [row, row] },
    { reactions: [{ ...row, messageId: 'elsewhere' }] },
    { events: [{ ...event, senderId: 'system' }] },
    { events: [{ ...event, text: '', kind: 'document' }] },
    { events: [{ ...event, text: '', retained: 'metadata' }] },
    { events: [{ ...event, text: '', deleted: true }] },
    { source: { ...source, accountId: 'other' } }
  ]) {
    expect(() => parseUserContextResult('context.history', { ...page, ...change }, request)).toThrow()
  }
})

it('distinguishes an explicit removal from unconfirmed, ambiguous or malformed data', () => {
  const empty = { messageId: 'm', reactions: [] }
  expect(parseContextMessageReactions(empty)).toEqual(empty)
  expect(parseContextMessageReactions(row)).toEqual(row)
  for (const change of [{ count: 0 }, { count: 1.1 }, { count: 1 }, { names: [] }, { names: ['a\nb'] },
    { names: ['x'.repeat(129)] }, { label: ' ' }, { emoji: '\u202e!' }, { self: false }, { userId: 'not a label' }]) {
    expect(() => parseContextMessageReactions({ messageId: 'm', reactions: [{ ...group, ...change }] })).toThrow()
  }
  for (const reactions of [undefined, null, [group, group], Array.from({ length: 33 }, (_, i) => ({ ...group, key: String(i) }))]) {
    expect(() => parseContextMessageReactions({ messageId: 'm', reactions })).toThrow()
  }
})

it('limits combined private display data by encoded bytes across messages', () => {
  const groups = Array.from({ length: 14 }, (_, i) => ({
    key: String(i), label: 'Custom', count: 8, names: Array(8).fill('名'.repeat(128))
  }))
  const first = { messageId: 'm', reactions: groups }
  const page = { ...result, reactions: [first] }
  expect(parseUserContextResult('context.history', page, request)).toEqual(page)
  const overflow = { ...page, events: [event, { ...event, id: 'n', sequence: 6 }],
    reactions: [first, { ...first, messageId: 'n' }] }
  expect(() => parseUserContextResult('context.history', overflow, request)).toThrow()
})

it('negotiates extended capabilities without widening legacy readers or accepting unknown results', () => {
  const acceptCapabilities = ['message-reactions', 'next-client-feature']
  const directory = { connectors: [{ identity: 'human', adapterId: 'chat', capabilities: ['history', 'message-reactions'] }] }
  expect(parseUserContextParams('context.connectors', { acceptCapabilities })).toEqual({ acceptCapabilities })
  expect(parseUserContextResult('context.connectors', directory, { acceptCapabilities })).toEqual(directory)
  expect(() => parseUserContextResult('context.connectors', directory, {})).toThrow()
  expect(() => parseUserContextResult('context.connectors', { connectors: [
    { ...directory.connectors[0], capabilities: ['next-client-feature'] }
  ] }, { acceptCapabilities })).toThrow()
  expect(() => parseUserContextParams('context.sources', { source, acceptCapabilities })).toThrow()
  for (const names of [[], ['history', 'history'], ['not a capability'], [23], 'history']) {
    expect(() => parseUserContextParams('context.connectors', { acceptCapabilities: names })).toThrow()
  }
})

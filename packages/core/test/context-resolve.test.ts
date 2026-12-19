import { describe, expect, it } from 'vitest'
import { parseUserContextResult, type ContextSubscription } from '../src/context/amux.js'
import type { ContextResolution } from '../src/context/resolve.js'
import { parseRpcNativeResult } from '../src/rpc-native-codec.js'

const source = { adapterId: 'example', accountId: 'personal', channelId: 'team' }
const ref = { subscriptionId: 'project' }
const address = { ...ref, sequence: 7 }
const request = { ...ref, withContext: true as const }
const subscription: ContextSubscription = {
  ...ref, source, userId: 'local', active: true, receiving: true, deliveryRevision: 2,
  target: { spaceId: 'mote', zoneId: 'home', expectedResource: { hostId: 'local', workspaceId: 'project', workspacePath: '/project' } },
  scope: { read: 'full', range: { from: 10, to: 30 } }, reviewed: 5, pending: true, collectedAt: null, more: false, issue: null
}
const { receiving, deliveryRevision, ...legacy } = subscription
const identity = { relation: 'anchor', sequence: 7, at: 20, senderId: 'author', kind: 'text' } as const
const anchor = { ...identity, state: 'available', text: 'reply' } as const
const parent = { ...anchor, relation: 'parent', sequence: 4, at: 10, text: 'original' } as const
const result = { ...address, source, read: 'full', items: [anchor, parent] } satisfies ContextResolution
const event = { id: 'second', at: 20, senderId: 'author', kind: 'text', text: 'reply', sequence: 7, truncated: false } as const
const page = { subscription, events: [event], next: 7 }
const enriched = { ...page, contexts: [result] }
const protocol = expect.objectContaining({ code: 'CONTROL_PROTOCOL_ERROR' })
const resolve = (raw: unknown) => parseRpcNativeResult('context.resolve', raw, address)
const events = (raw: unknown) => parseRpcNativeResult('context.events', raw, request)

describe('Mote context resolution in the public RPC codec', () => {
  it('binds a point read to the exact subscription and sequence and rejects untrusted fields', () => {
    expect(resolve(result)).toEqual(result)
    for (const raw of [null, [], { ...result, subscriptionId: 'other' }, { ...result, sequence: 9 },
      { ...result, read: ['full'] }, { ...result, source: { ...source, channelId: '' } }, { ...result, source: { ...source, displayName: 'private' } },
      { ...result, items: null }, { ...result, items: [] }, { ...result, items: [null] }, { ...result, incomplete: false }, { ...result, missing: 1 }])
      expect(() => resolve(raw)).toThrowError(protocol)
    for (const extra of [{ sequence: 8 }, { at: -1 }, { at: 1.5 }, { senderId: '' }, { kind: 'unknown' }, { relation: ['anchor'] },
      { state: 'unknown' }, { state: ['available'] }, { text: null }, { truncated: false }, { id: 'native' }, { parentId: 'hidden' },
      { senderName: 'private' }, { mentionLabels: [] }, { resources: [] }, { reason: 'outside scope' }])
      expect(() => resolve({ ...result, items: [{ ...anchor, ...extra }] })).toThrowError(protocol)
  })

  it('keeps one anchor, ordered relations and distinct positive sequences, with neighbors as a separate fallback', () => {
    const root = { ...parent, relation: 'root', sequence: 1 }
    const topic = { ...parent, relation: 'topic', sequence: 9 }
    const neighbor = { ...parent, relation: 'neighbor', sequence: 6 }
    const related = [anchor, parent, root, topic, { ...topic, sequence: 8 }]
    for (const items of [related, [anchor, root], [anchor, topic], [anchor, neighbor, { ...neighbor, sequence: 8 }]])
      expect(resolve({ ...result, items })).toEqual({ ...result, items })
    for (const items of [[parent, anchor], [anchor, { ...anchor, sequence: 2 }], [anchor, { ...parent, sequence: 0 }],
      [anchor, { ...parent, sequence: 7 }], [anchor, parent, { ...root, sequence: 4 }], [anchor, root, parent],
      [anchor, parent, { ...parent, sequence: 2 }], [anchor, topic, root], [anchor, topic, neighbor], [anchor, neighbor, topic],
      [...related, { ...topic, sequence: 2 }]])
      expect(() => resolve({ ...result, items })).toThrowError(protocol)
  })

  it('shares UTF-16 and media budgets across all items of one resolution', () => {
    const name = '文'.repeat(256)
    const media = ['file', 'image', 'audio', 'video'].map(kind => ({ kind, name }))
    const first = { ...anchor, text: '📝'.repeat(2047), media }
    const second = { ...parent, text: '正文', media, truncated: true }
    const bounded = { ...result, items: [first, second] }
    expect(resolve(bounded)).toEqual(bounded)
    expect(() => resolve({ ...result, items: [first, { ...second, text: '正文多' }] })).toThrowError(protocol)
    expect(() => resolve({ ...result, items: [first, { ...second, media: [...media, { kind: 'file' }] }] })).toThrowError(protocol)
    for (const extra of [null, {}, [null], [{ kind: 'link' }], [{ kind: 'file', resourceId: 'private' }],
      [{ kind: 'image', url: 'private' }], [{ kind: 'audio', name: name + '多' }], [{ kind: 'video', name: 1 }],
      [{ kind: 'file', name: '文'.repeat(255) + '\ud83d' }]])
      expect(() => resolve({ ...result, items: [{ ...anchor, media: extra }] })).toThrowError(protocol)
  })

  it('preserves unavailable projections and known gaps without inventing content or hidden identities', () => {
    const partial = { ...result, items: [{ ...identity, state: 'unavailable' }], incomplete: true }
    expect(resolve(partial)).toEqual(partial)
    const unavailable = { ...page, events: [{ ...event, text: '' }], contexts: [partial] }
    expect(events(unavailable)).toEqual(unavailable)
    expect(() => events({ ...unavailable, events: [event] })).toThrowError(protocol)
    expect(() => events({ ...unavailable, events: [{ ...event, text: '', truncated: true }] })).toThrowError(protocol)
    expect(() => resolve({ ...partial, missingParentId: 'hidden' })).toThrowError(protocol)
    const empty = { ...result, items: [{ ...anchor, text: '' }] }
    expect(resolve(empty)).toEqual(empty)
    for (const state of ['withheld', 'metadata', 'withdrawn', 'unavailable']) {
      const item = { ...identity, state }
      const receipt = { ...result, read: state === 'withheld' ? 'summary' : 'full', items: [item] }
      expect(resolve(receipt)).toEqual(receipt)
      for (const extra of [{ text: '' }, { truncated: true }, { media: [] }, { media: [{ kind: 'file' }] }])
        expect(() => resolve({ ...receipt, items: [{ ...item, ...extra }] })).toThrowError(protocol)
    }
    expect(() => resolve({ ...result, items: [{ ...identity, state: 'available' }] })).toThrowError(protocol)
    expect(events(enriched)).toEqual(enriched)
  })

  it('keeps ordinary events unchanged and requires an explicit one-to-one result even on empty pages', () => {
    const plain = { ...page, subscription: legacy, events: [{ ...event, parentId: 'first', resources: ['asset'] }] }
    expect(parseRpcNativeResult('context.events', plain, ref)).toEqual(plain)
    expect(() => parseRpcNativeResult('context.events', enriched, ref)).toThrowError(protocol)
    expect(() => events(page)).toThrowError(protocol)
    const empty = { subscription, events: [], next: null }
    expect(events({ ...empty, contexts: [] })).toEqual({ ...empty, contexts: [] })
    expect(() => parseUserContextResult('context.events', { ...empty, contexts: [] }, ref)).toThrowError(protocol)
    expect(() => events(empty)).toThrowError(protocol)
    for (const contexts of [null, {}, [], [undefined], [result, result]])
      expect(() => events({ ...page, contexts })).toThrowError(protocol)
    const later = { ...event, id: 'third', sequence: 8, at: 29, text: 'follow-up' }
    const other = { ...result, sequence: 8, items: [{ ...anchor, sequence: 8, at: 29, text: later.text }] }
    const pair = { ...page, events: [...page.events, later], next: null, contexts: [result, other] }
    expect(events(pair)).toEqual(pair)
    expect(() => events({ ...pair, events: [event, { ...later, text: event.text }] })).toThrowError(protocol)
    expect(() => events({ ...pair, contexts: [other, result] })).toThrowError(protocol)
    expect(() => events({ ...pair, contexts: [result, result] })).toThrowError(protocol)
    expect(() => parseRpcNativeResult('context.events', pair, { ...request, limit: 1 })).toThrowError(protocol)
    expect(() => parseRpcNativeResult('context.events', pair, { ...request, after: 7 })).toThrowError(protocol)
  })

  it('requires explicit receiving and a delivery revision even on empty enriched pages', () => {
    for (const receipt of [enriched, { ...enriched, events: [], contexts: [], next: null }]) {
      for (const grant of [{ ...legacy, deliveryRevision }, { ...legacy, receiving }, { ...subscription, receiving: false }])
        expect(() => events({ ...receipt, subscription: grant })).toThrowError(protocol)
      const initial = { ...receipt, subscription: { ...subscription, deliveryRevision: 0 } }
      expect(events(initial)).toEqual(initial)
    }
  })

  it('checks the original subscription, source, read, anchor identity and half-open range for every related item', () => {
    for (const extra of [{ subscriptionId: 'other' }, { read: 'summary', items: [anchor] },
      ...['adapterId', 'channelId', 'accountId'].map(field => ({ source: { ...source, [field]: 'other' } })),
      ...[{ at: 21 }, { senderId: 'other' }, { kind: 'card' }].map(change => ({ items: [{ ...anchor, ...change }] })),
      ...[9, 30].map(at => ({ items: [anchor, { ...parent, at }] }))])
      expect(() => events({ ...page, contexts: [{ ...result, ...extra }] })).toThrowError(protocol)
    for (const extra of [{ receiving: false }, { active: false, receiving: false }, { subscriptionId: 'other' }, { scope: { read: 'summary' } }])
      expect(() => events({ ...enriched, subscription: { ...subscription, ...extra } })).toThrowError(protocol)
    const { scope, ...live } = subscription
    expect(events({ ...enriched, subscription: live })).toEqual({ ...enriched, subscription: live })
    expect(() => events({ ...enriched, subscription: live, contexts: [{ ...result, read: 'summary', items: [anchor] }] })).toThrowError(protocol)
  })

  it('keeps native identifiers and personal or automation fields out of all enriched previews', () => {
    const neighbor = { ...result, items: [anchor, { ...parent, relation: 'neighbor' }] }
    const nearby = { ...page, contexts: [neighbor] }
    expect(events(nearby)).toEqual(nearby)
    for (const extra of [{ parentId: 'first' }, { threadId: 'topic' }, { resources: ['asset'] }, { mentions: ['author'] },
      { senderName: 'private' }, { updatedAt: 21 }, { updatedAt: 21, updatedAtUs: 21000 }, { automationEvent: 'group' },
      { edited: true }, { mentions: ['author'], mentionLabels: [{ key: 'tag', name: 'private' }] }])
      for (const receipt of [enriched, nearby])
        expect(() => events({ ...receipt, events: [{ ...event, ...extra }] })).toThrowError(protocol)
    expect(() => resolve({ ...neighbor, incomplete: true })).toThrowError(protocol)
  })

  it('binds card previews to the visible anchor instead of raw callbacks or related text', () => {
    const card = { ...event, kind: 'card', text: 'Visible title' }
    const context = { ...result, items: [{ ...anchor, kind: card.kind, text: card.text }, parent] }
    const receipt = { ...page, events: [card], contexts: [context] }
    expect(events(receipt)).toEqual(receipt)
    const raw = JSON.stringify({ title: card.text, callback: { id: 'hidden' } })
    for (const text of [raw, parent.text, 'Visible', ''])
      expect(() => events({ ...receipt, events: [{ ...card, text }] })).toThrowError(protocol)
    const plain = { ...page, events: [{ ...card, text: raw }] }
    expect(parseRpcNativeResult('context.events', plain, ref)).toEqual(plain)
  })

  it('uses the longest complete UTF-16 prefix and propagates either cause of truncation', () => {
    const before = '文'.repeat(239)
    const exact = '文'.repeat(238) + '📝'
    for (const [body, text, truncated] of [[before + '📝', before, true], [exact, exact, false],
      [exact + '余', exact, true], [before + '字余', before + '字', true]] as const) {
      const contexts = [{ ...result, items: [{ ...anchor, text: body }] }]
      const preview = { ...event, text, truncated }
      const receipt = { ...page, events: [preview], contexts }
      expect(events(receipt)).toEqual(receipt)
      expect(() => events({ ...receipt, events: [{ ...preview, truncated: !truncated }] })).toThrowError(protocol)
      expect(() => events({ ...receipt, events: [{ ...preview, text: before + '\ud83d' }] })).toThrowError(protocol)
    }
    const short = { ...page, events: [{ ...event, truncated: true }], contexts: [{ ...result, items: [{ ...anchor, truncated: true }] }] }
    expect(events(short)).toEqual(short)
    expect(() => events({ ...short, events: [event] })).toThrowError(protocol)
  })

  it('rejects unpaired surrogates in anchors, related excerpts and even matching summaries', () => {
    for (const text of ['\ud800', '文\udfff字', '文'.repeat(239) + '\ud83d']) {
      const item = { ...anchor, text }
      expect(() => resolve({ ...result, items: [item] })).toThrowError(protocol)
      expect(() => resolve({ ...result, items: [anchor, { ...parent, text }] })).toThrowError(protocol)
      const summary = { ...result, read: 'summary', items: [item] }
      const limited = { ...page, subscription: { ...subscription, scope: { read: 'summary' } } }
      expect(() => events({ ...limited, events: [{ ...event, text }], contexts: [summary] })).toThrowError(protocol)
    }
  })

  it('allows only a text summary identical to its preview and keeps restricted metadata private', () => {
    const summary = { ...result, read: 'summary', items: [anchor] }
    const limited = { subscription: { ...subscription, scope: { read: 'summary' } }, events: [event], next: null, contexts: [summary] }
    expect(events(limited)).toEqual(limited)
    for (const text of ['文'.repeat(239), '📝'.repeat(120)]) {
      const truncated = { ...anchor, text, truncated: true }
      const long = { ...limited, events: [{ ...event, text, truncated: true }], contexts: [{ ...summary, items: [truncated] }] }
      expect(events(long)).toEqual(long)
      expect(() => events({ ...long, events: [{ ...event, text }] })).toThrowError(protocol)
    }
    for (const extra of [{ text: 'substitute' }, { state: 'withheld', text: '' }, { media: [] }])
      expect(() => events({ ...limited, contexts: [{ ...summary, items: [{ ...anchor, ...extra }] }] })).toThrowError(protocol)
    for (const extra of [{ senderName: 'personal' }, { threadId: 'thread' }, { mentions: [] }, { resources: ['asset'] },
      { parentId: 'other' }, { updatedAt: 21 }, { automationEvent: 'group' }])
      expect(() => events({ ...limited, events: [{ ...event, ...extra }] })).toThrowError(protocol)
    const hidden = { ...limited, events: [{ ...event, text: '' }], contexts: [{ ...summary, items: [{ ...identity, state: 'withheld' }] }] }
    expect(events(hidden)).toEqual(hidden)
    expect(() => events({ ...hidden, events: [event] })).toThrowError(protocol)
    expect(() => events({ ...hidden, contexts: [summary] })).toThrowError(protocol)
    expect(() => resolve({ ...summary, incomplete: true })).toThrowError(protocol)
    for (const items of [[anchor, parent], [{ ...anchor, kind: 'card' }], [{ ...anchor, text: '文'.repeat(241) }],
      [{ ...anchor, text: '文'.repeat(238), truncated: true }],
      [{ ...anchor, media: [{ kind: 'image' }] }], [{ ...anchor, truncated: true }]])
      expect(() => resolve({ ...summary, items })).toThrowError(protocol)
  })

  it('prevents metadata grants, retention and withdrawals from regaining a body', () => {
    const metadata = { ...result, read: 'metadata', items: [{ ...identity, state: 'metadata' }] }
    const limited = { ...page, events: [{ ...event, text: '' }], subscription: { ...subscription, scope: { read: 'metadata' } }, contexts: [metadata] }
    expect(events(limited)).toEqual(limited)
    for (const items of [[anchor], [{ ...anchor, text: '' }], [...metadata.items, { ...identity, relation: 'parent', sequence: 4, state: 'metadata' }]])
      expect(() => resolve({ ...metadata, items })).toThrowError(protocol)
    expect(() => resolve({ ...result, items: [{ ...anchor, kind: 'document' }] })).toThrowError(protocol)
    for (const change of [{ deleted: true }, { retained: 'metadata' }]) {
      const state = change.deleted ? 'withdrawn' : 'metadata'
      const original = { ...page, events: [{ ...event, text: '', ...change }], contexts: [{ ...result, items: [{ ...identity, state }] }] }
      expect(events(original)).toEqual(original)
      expect(() => events({ ...original, contexts: [result] })).toThrowError(protocol)
    }
  })
})

import { describe, expect, it } from 'vitest'
import { parseConnectionDelivery, parseConnectionDeliveryParams, parseConnectionDeliveryReceipt, parseConnectionDeliveryResult, connectionDiagnosisSourceCodes, type ConnectionDelivery } from '../src/connections.js'
import { deliveryFact } from './fixtures/connection-delivery.js'

const scope = { connectionId: 'original-connection', bindingId: 'original-binding', bindingRevision: 3 }
describe('finite original delivery DTO', () => {
  it('preserves each queue fate separately from the original receipt and accepts exact opaque platform and source references', () => {
    const original = deliveryFact(), receipt = { state: 'not-applied' as const, reason: 'platform-rejected' as const }
    const facts: ConnectionDelivery[] = [original, { ...original, state: 'dispatching' }, { ...original, state: 'unknown', reason: 'effect-unconfirmed', receipt: { state: 'unknown', reason: 'effect-unconfirmed' } },
      { ...original, state: 'confirmed', mapping: { messageId: 'message/成员', threadId: 'thread@example.test' }, receipt: { state: 'confirmed', mapping: { messageId: 'message/成员', threadId: 'thread@example.test' } } },
      { ...original, state: 'not-applied', reason: 'platform-rejected', receipt }, { ...original, state: 'superseded', receipt },
      { ...original, state: 'cancelled', reason: 'original-speech-withdrawn', receipt }, { ...original, state: 'pending', receipt }]
    for (const fact of facts) expect(parseConnectionDelivery(fact)).toEqual(fact)
    const captured: ConnectionDelivery = { ...original, reference: { ...original.reference, source: { kind: 'captured', recordId: 'original-capture' } } }
    expect(parseConnectionDelivery(captured)).toEqual(captured)
  })
  it('validates surplus withdrawal ordinals without turning an absent mapping into a dispatched withdrawal', () => {
    const original = deliveryFact(), mapping = { messageId: 'old-fragment' }
    expect(parseConnectionDelivery({ ...original, effect: 'withdraw', fragment: { ordinal: 4, count: 0 }, state: 'pending' }).fragment).toEqual({ ordinal: 4, count: 0 })
    expect(parseConnectionDelivery({ ...original, effect: 'withdraw', fragment: { ordinal: 4, count: 1 }, state: 'confirmed', mapping }).mapping).toEqual(mapping)
    for (const fragment of [{ ordinal: -1, count: 1 }, { ordinal: 1, count: 1 }, { ordinal: 0, count: 0 }, { ordinal: 0.5, count: 2 }]) expect(() => parseConnectionDelivery({ ...original, fragment })).toThrow()
    expect(() => parseConnectionDelivery({ ...original, effect: 'withdraw', state: 'unknown', reason: 'effect-unconfirmed' })).toThrow()
    expect(() => parseConnectionDelivery({ ...original, state: 'confirmed' })).toThrow()
    expect(() => parseConnectionDelivery({ ...original, predecessorOperationId: original.operationId })).toThrow()
  })
  it('rejects private bodies, prepared wire, raw diagnostics and untrusted runtime object fields without echoing their values', () => {
    const original = deliveryFact(), secret = 'private-adapter-data'
    const invalid = [{ ...original, payload: secret }, { ...original, prepared: secret }, { ...original, ordinal: 2 }, { ...original, diagnostic: secret },
      { ...original, target: { ...original.target, authorization: secret } }, { ...original, mapping: { messageId: 'message', headers: secret } },
      { ...original, reference: { ...original.reference, source: { ...original.reference.source, diagnostic: secret } } },
      { ...original, receipt: { state: 'confirmed', mapping: { messageId: 'message' }, diagnostic: secret } }, { ...original, state: 'unknown', reason: secret }]
    for (const value of invalid) {
      try { parseConnectionDelivery(value); throw new Error('Expected invalid delivery') } catch (error) { expect((error as Error).message).not.toContain(secret); expect(error).toHaveProperty('code', 'INVALID_CONNECTION_DELIVERY_DATA') }
    }
    let reads = 0
    expect(() => parseConnectionDelivery(Object.defineProperty({ ...original }, 'mapping', { enumerable: true, get: () => { reads++; return secret } }))).toThrow()
    expect(reads).toBe(0)
    expect(() => parseConnectionDelivery(Object.assign(Object.create({ privileged: true }), original))).toThrow()
    expect(() => parseConnectionDelivery({ ...original, operationId: 'operation\nother' })).toThrow()
  })
  it('accepts only safe receipt reasons and consistent confirmed original mappings', () => {
    for (const reason of ['effect-unconfirmed', 'platform-rejected', 'adapter-unavailable', 'platform-unavailable', 'rate-limited', 'thread-unavailable', 'unsupported-format']) expect(parseConnectionDeliveryReceipt({ state: 'not-applied', reason })).toEqual({ state: 'not-applied', reason })
    for (const value of [{ state: 'unknown', reason: 'original-speech-withdrawn' }, { state: 'confirmed', mapping: { messageId: 'message' }, reason: 'platform-rejected' }, { state: 'not-applied', reason: 'platform-rejected', mapping: { messageId: 'message' } }]) expect(() => parseConnectionDeliveryReceipt(value)).toThrow()
    expect(() => parseConnectionDelivery({ ...deliveryFact(), state: 'confirmed', mapping: { messageId: 'original' }, receipt: { state: 'confirmed', mapping: { messageId: 'other' } } })).toThrow()
  })
  it('preserves redacted avatar stages independently of message delivery', () => {
    const delivery = { ...deliveryFact(), state: 'confirmed', mapping: { messageId: 'original' } }
    const avatar = { source: 'selected', preparation: 'available', upload: 'unknown', render: 'fallback' }
    expect(parseConnectionDelivery({ ...delivery, presentation: { avatar } }).presentation?.avatar).toEqual(avatar)
    expect(parseConnectionDelivery(delivery)).not.toHaveProperty('presentation')
    expect(parseConnectionDeliveryParams('connection.delivery.inspect', { operationId: delivery.operationId, includePresentation: true }))
      .toEqual({ operationId: delivery.operationId, includePresentation: true })
    expect(() => parseConnectionDeliveryParams('connection.delivery.inspect', { operationId: delivery.operationId, includePresentation: false })).toThrow()
    for (const attempted of [{ render: ['custom'] }, { source: 'false-observation' }, { upload: 'unknown', imageKey: 'private' }, { path: 'private' }])
      expect(() => parseConnectionDelivery({ ...delivery, presentation: { avatar: attempted } })).toThrow()
  })
  it('correlates bounded pages and continuations with the exact requested Connection and Binding revision', () => {
    const first = deliveryFact('z-first'), second = deliveryFact('a-second')
    expect(parseConnectionDeliveryResult('connection.delivery.ls', { deliveries: [first, second], next: second.operationId }, { ...scope, limit: 2 })).toEqual({ deliveries: [first, second], next: second.operationId })
    for (const value of [{ deliveries: [first, first], next: null }, { deliveries: [first], next: 'foreign' }, { deliveries: [], next: first.operationId },
      { deliveries: [{ ...first, bindingRevision: 2 }], next: null }, { deliveries: [{ ...first, bindingId: 'other' }], next: null }, { deliveries: [{ ...first, target: { ...first.target, connectionId: 'other' } }], next: null }]) expect(() => parseConnectionDeliveryResult('connection.delivery.ls', value, scope)).toThrow()
    expect(() => parseConnectionDeliveryResult('connection.delivery.ls', { deliveries: [first, second], next: null }, { ...scope, limit: 1 })).toThrow()
    expect(() => parseConnectionDeliveryResult('connection.delivery.ls', { deliveries: [first], next: null }, { ...scope, after: first.operationId })).toThrow()
    for (const limit of [0, 101, 1.5, Infinity]) expect(() => parseConnectionDeliveryParams('connection.delivery.ls', { ...scope, limit })).toThrow()
    expect(() => parseConnectionDeliveryParams('connection.delivery.ls', { ...scope, bindingRevision: 0 })).toThrow()
    expect(() => parseConnectionDeliveryParams('connection.delivery.retry', { operationId: first.operationId, actor: { kind: 'user', id: 'forged' } })).toThrow()
  })
  it('reports a finite current worker observation even when no delivery exists, without claiming an effect receipt', () => {
    const value = { deliveries: [], next: null, observation: { state: 'unknown', reason: 'source-gap' } }
    expect(parseConnectionDeliveryResult('connection.delivery.ls', value, scope)).toEqual(value)
    for (const state of ['unknown', 'ready', 'unavailable', 'disabled']) expect(parseConnectionDeliveryResult('connection.delivery.ls', { ...value, observation: { state } }, scope)).toEqual({ ...value, observation: { state } })
    for (const observation of [{ state: 'confirmed' }, { state: 'unknown', reason: 'raw-adapter-error' }, { state: 'ready', receipt: { state: 'confirmed' } }, null]) expect(() => parseConnectionDeliveryResult('connection.delivery.ls', { ...value, observation }, scope)).toThrow()
    expect(() => parseConnectionDelivery({ ...deliveryFact(), state: new String('pending') })).toThrow()
  })
  it('correlates inspections and retries with the original operation without manufacturing missing facts', () => {
    const original = deliveryFact()
    expect(parseConnectionDeliveryResult('connection.delivery.inspect', { delivery: null }, { operationId: original.operationId })).toEqual({ delivery: null })
    const source = { kind: 'message' as const, attempt: 1 }, continuation = { source, acceptedAt: 1 }
    expect(parseConnectionDeliveryResult('connection.delivery.retry', { delivery: original, continuation }, { operationId: original.operationId, source })).toEqual({ delivery: original, continuation })
    expect(() => parseConnectionDeliveryResult('connection.delivery.retry', { delivery: original, continuation: { ...continuation, source: { kind: 'message', attempt: 2 } } }, { operationId: original.operationId, source })).toThrow()
    for (const source of [undefined, { kind: 'message', attempt: 0 }, { kind: 'avatar', attempt: 1 }]) expect(() => parseConnectionDeliveryParams('connection.delivery.retry', { operationId: original.operationId, source })).toThrow()
    for (const method of ['connection.delivery.inspect', 'connection.delivery.retry'] as const) expect(() => parseConnectionDeliveryResult(method, { delivery: original }, { operationId: 'foreign', source: { kind: 'message', attempt: 1 } } as never)).toThrow()
    expect(() => parseConnectionDeliveryResult('connection.delivery.retry', { delivery: null }, { operationId: original.operationId, source: { kind: 'message', attempt: 1 } })).toThrow()
  })
})

it('keeps only finite original source evidence independently of platform effects', () => {
  const sourceObservation = { state: 'unavailable', reason: 'source-gap', code: 'AGENT_SESSION_HISTORY_SOURCE_CHANGED', codeRecorded: true, checkpointKey: 'a'.repeat(64) }
  const page = { deliveries: [], next: null, sourceObservation, effectObservation: { state: 'unknown', reason: 'effect-unconfirmed' } }
  for (const code of connectionDiagnosisSourceCodes) expect(parseConnectionDeliveryResult('connection.delivery.ls', { ...page, sourceObservation: { ...sourceObservation, code } }, scope)).toEqual({ ...page, sourceObservation: { ...sourceObservation, code } })
  expect(parseConnectionDeliveryResult('connection.delivery.ls', { ...page, sourceObservation: { ...sourceObservation, code: null } }, scope).sourceObservation?.codeRecorded).toBe(true)
  const ready = { state: 'ready', code: null, codeRecorded: false, checkpointKey: sourceObservation.checkpointKey }
  expect(parseConnectionDeliveryResult('connection.delivery.ls', { ...page, sourceObservation: ready }, scope)).toEqual({ ...page, sourceObservation: ready })
  for (const invalid of [
    { ...sourceObservation, code: 'AGENT_SESSION_HISTORY_PRIVATE_DIAGNOSTIC' },
    { ...sourceObservation, codeRecorded: false }, { ...sourceObservation, state: 'ready' },
    { ...sourceObservation, checkpointKey: 'opaque private cursor' }, { ...sourceObservation, exception: 'private failure' },
    { ...ready, codeRecorded: true }, { ...sourceObservation, reason: undefined }
  ]) expect(() => parseConnectionDeliveryResult('connection.delivery.ls', { ...page, sourceObservation: invalid }, scope)).toThrow()
  // Historical owners without these observations remain explicit rather than inventing a successful read.
  expect(parseConnectionDeliveryResult('connection.delivery.ls', { deliveries: [], next: null }, scope)).toEqual({ deliveries: [], next: null })
})

it('retains native query milestones and rejects a reaction mapped to another query or effect', () => {
  const base = deliveryFact()
  for (const stage of ['received', 'started', 'completed'] as const) {
    const delivery: ConnectionDelivery = { ...base, reference: { ...base.reference, source: { kind: 'ingress', ingressId: 'original-ingress' } },
      queryFeedback: { stage, ingressId: 'original-ingress', messageId: 'original-native-query' },
      state: 'confirmed', mapping: { messageId: 'original-native-query', reactionId: 'native-reaction' },
      receipt: { state: 'confirmed', mapping: { messageId: 'original-native-query', reactionId: 'native-reaction' } } }
    expect(parseConnectionDeliveryResult('connection.delivery.inspect', { delivery }, { operationId: delivery.operationId })).toEqual({ delivery })
    for (const changed of [
      { ...delivery, effect: 'withdraw' }, { ...delivery, reference: { ...delivery.reference, source: { kind: 'ingress', ingressId: 'another-ingress' } } }, { ...delivery, queryFeedback: { ...delivery.queryFeedback, stage: 'idle' } },
      { ...delivery, queryFeedback: { ...delivery.queryFeedback, messageId: 'foreign-query' } },
      { ...delivery, mapping: { ...delivery.mapping, reactionId: 'foreign-reaction' } },
      { ...delivery, predecessorOperationId: 'another-stage' }, { ...delivery, reference: base.reference },
      { ...delivery, queryFeedback: undefined }, { ...delivery, queryTurn: { turnId: 'private-native-proof' } }
    ]) expect(() => parseConnectionDelivery(changed)).toThrow()
  }
})

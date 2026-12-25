import { afterEach, expect, it, vi } from 'vitest'
import type { AgentMuxMessageEventReference, AgentMuxRpcResult } from '@agentmux/core'
import { collaborationSubjectKey, createCollaborationProjector } from '../src/renderer/src/lib/agent-collaboration'
import { api } from '../src/renderer/src/lib/api'
import { focusCommunicationTrace, receivedMessageTrace, focusMessageTrace, mergeTimelineMessages, projectFocusCommunication, readCollaborationMessage, readFocusOriginalMessage } from '../src/renderer/src/lib/focus-communication-trace'
import type { FocusMessageConnection, TimelineMessage } from '../src/renderer/src/lib/focus-timeline-messages'

const owner = { hostId: 'local', agentSessionId: 'a' }
const original: AgentMuxMessageEventReference = {
  messageId: 'request', senderSessionId: 'a', recipientSessionId: 'b', threadId: 'topic', replyTo: null
}
const pair: FocusMessageConnection = {
  kind: 'communication', from: 'card-a', to: 'card-b', sender: 'Author', recipient: 'Reviewer',
  sent: 1, received: 1, coverage: 'Earlier events exist'
}
function letter(ref: AgentMuxMessageEventReference, sequence: number, subject = owner, incarnation = 'journal') {
  const { messageId, senderSessionId, recipientSessionId } = ref
  return { messageId, senderSessionId, recipientSessionId, from: 'card-' + senderSessionId,
    key: JSON.stringify([subject.hostId, incarnation, messageId]), at: 100 - sequence,
    trace: focusMessageTrace(subject, incarnation, ref, sequence)! } satisfies TimelineMessage
}

it('draws each original once across opposite participant windows, ordered by time, without counting receipt-only evidence', () => {
  const peer = { ...owner, agentSessionId: 'b' }
  const reply = { ...original, messageId: 'reply', senderSessionId: 'b', recipientSessionId: 'a', replyTo: 'request' }
  const request = letter(original, 3)
  const answer = letter(reply, 8)
  const delivered = { ...request, arrival: { kind: 'delivered' as const, at: 110 } }
  const submitted = { ...letter(original, 3, peer), arrival: { kind: 'submitted' as const, at: 108 } }
  const sources = [
    { ...pair, sent: 3, messages: [delivered, answer] },
    { ...pair, from: 'card-b', to: 'card-a', sender: 'Reviewer', recipient: 'Author', messages: [letter(reply, 8, peer), submitted] },
    { ...pair, to: 'card-c', sent: 4, received: 0 }
  ]
  const merged = mergeTimelineMessages(sources)
  expect(merged).toEqual([{ ...pair, from: 'card-b', to: 'card-a', sender: 'Reviewer', recipient: 'Author',
    messages: [answer, submitted] }])
  expect(merged[0]!.messages![1]).toBe(submitted)
  expect(receivedMessageTrace(sources, request.key)).toBe(submitted.trace)
  expect(receivedMessageTrace([...sources].reverse(), request.key)).toBe(submitted.trace)
  expect(receivedMessageTrace(sources, request.key, request.trace.id)).toBe(request.trace)
  const conflict = letter({ ...original, threadId: 'unrelated' }, 3, peer)
  expect(receivedMessageTrace([...sources, { ...pair, messages: [conflict] }], request.key)).toBeUndefined()
  expect(mergeTimelineMessages([...sources].reverse())).toEqual(merged)
  expect(focusCommunicationTrace(sources, request.trace.id).map(step => step.message)).toEqual([delivered, answer])
})

it('preserves distinct journals and pairs, preferring a traceable original even when sources arrive in reverse order', () => {
  const request = letter(original, 3)
  const { trace, ...unqualified } = request
  const remote = letter(original, 4, { ...owner, hostId: 'remote' })
  const replaced = letter(original, 2, owner, 'replacement')
  const other = letter({ ...original, messageId: 'separate', recipientSessionId: 'c' }, 1)
  const sources = [
    { ...pair, messages: [unqualified, remote] }, { ...pair, messages: [request, replaced] },
    { ...pair, to: 'card-c', messages: [other] }
  ]
  const merged = mergeTimelineMessages(sources)
  expect(merged).toEqual([
    { ...pair, sent: 3, received: 0, messages: [remote, request, replaced] },
    { ...pair, to: 'card-c', received: 0, messages: [other] }
  ])
  expect(merged[0]!.messages![1]!.trace).toBe(trace)
  expect(mergeTimelineMessages([...sources].reverse())).toEqual(merged)
})

it('omits an original with conflicting track assignments while keeping its participant trace readable', () => {
  const request = letter(original, 3)
  const source = { ...pair, messages: [request] }
  expect(mergeTimelineMessages([source, { ...source, to: 'alias' }, source])).toEqual([])
  expect(focusCommunicationTrace([source], request.trace.id)[0]?.message).toBe(request)
})

it('follows the original journal sequence across peers and both directions, independent of clocks and display groups', () => {
  const request = letter(original, 3)
  const reply = letter({ ...original, messageId: 'reply', senderSessionId: 'b', recipientSessionId: 'a', replyTo: 'request' }, 8)
  const otherThread = letter({ ...original, messageId: 'separate', threadId: 'separate' }, 4)
  const sameThread = letter({ ...original, messageId: 'related', recipientSessionId: 'c' }, 6)
  const trace = focusCommunicationTrace([
    { ...pair, to: 'card-c', recipient: 'Reviewer', received: 0, messages: [sameThread] },
    { ...pair, sent: 2, messages: [reply, otherThread, request] }
  ], request.trace.id)
  expect(trace.map(({ message, from, to, sender, recipient }) =>
    [message.messageId, message.trace.replyTo, from, to, sender, recipient])).toEqual([
    ['request', null, 'card-a', 'card-b', 'Author', 'Reviewer'],
    ['related', null, 'card-a', 'card-c', 'Author', 'Reviewer'],
    ['reply', 'request', 'card-b', 'card-a', 'Reviewer', 'Author']
  ])
  expect(trace[0]!.message).toBe(request)
  expect(trace[0]!.coverage).toBe(pair.coverage)
})

it('keeps identical thread and message IDs separate across Hosts, selected participants and journal replacements', () => {
  const request = letter(original, 3)
  const fromPeer = letter(original, 3, { ...owner, agentSessionId: 'b' })
  const remote = letter(original, 3, { ...owner, hostId: 'other' })
  const replaced = letter(original, 3, owner, 'replacement')
  const edges = [fromPeer, remote, replaced].map(message => ({ ...pair, messages: [message] }))
  expect(focusCommunicationTrace(edges, request.trace.id)).toEqual([])
  expect(focusCommunicationTrace([{ ...pair, messages: [letter({ ...original }, 3)] }], request.trace.id)[0]?.message.key).toBe(request.key)
})

it('does not infer a thread from missing metadata, an aggregate count, or a coincident same-pair arrow', () => {
  const request = letter(original, 3)
  const { trace, ...unqualified } = request
  expect(focusMessageTrace(owner, null, original, 3)).toBeUndefined()
  expect(focusMessageTrace(owner, 'journal', { ...original, threadId: ' ' }, 3)).toBeUndefined()
  expect(focusMessageTrace(owner, 'journal', original, 0)).toBeUndefined()
  expect(focusCommunicationTrace([pair, { ...pair, messages: [unqualified] }], trace.id)).toEqual([])
})

const qualified = { ...original, senderRunId: 'send-run', recipientRunId: 'target-run',
  senderRuntimeId: 'sender-runtime', recipientRuntimeId: 'recipient-runtime' }
const recipient = { hostId: 'remote', agentSessionId: 'b' }
const incoming = { ...letter(qualified, 3, recipient), senderRunId: qualified.senderRunId, recipientRunId: qualified.recipientRunId }
// The latest event is a delivery, while the durable body still belongs to the original message at sequence 3.
const latest: AgentMuxRpcResult<'message.events'> = {
  hostId: recipient.hostId, participantSessionId: recipient.agentSessionId, incarnation: 'journal', messageId: original.messageId,
  latest: true, afterSequence: 0, beforeSequence: null, throughSequence: 17, nextAfterSequence: null, nextBeforeSequence: 12,
  broadcastOperationId: null, events: [{ sequence: 12, kind: 'delivery', at: 110, state: 'delivered', messages: [qualified] }]
}
const saved: NonNullable<AgentMuxRpcResult<'message.read'>['message']> = {
  inputOrigin: null, sequence: 3, delivery: { state: 'delivered', at: 110 },
  envelope: { ...qualified, schema: 'agentmux.a2a.v1', operationId: 'send', correlationId: 'request', workspaceId: null,
    sender: { kind: 'agent-session', agentSessionId: 'a' }, recipient: { kind: 'agent-session', agentSessionId: 'b' },
    createdAt: incoming.at, body: 'Review the change' }
}
function transport() {
  return {
    events: vi.spyOn(api.sessions, 'messageEvents').mockResolvedValue(latest),
    body: vi.spyOn(api.sessions, 'readMessage').mockResolvedValue({ hostId: recipient.hostId, message: saved })
  }
}
afterEach(() => { vi.restoreAllMocks() })

it('keeps the intervening original to an absent peer without borrowing another Host or drawing a second pair', () => {
  const absent = { ...original, messageId: 'handover', recipientSessionId: 'c' }
  const reply = { ...original, messageId: 'answer', senderSessionId: 'b', recipientSessionId: 'a', replyTo: 'request' }
  const { relations } = createCollaborationProjector()([{ subject: owner, incarnation: 'journal', spawns: [], events: [
    { sequence: 1, kind: 'message', at: 10, messages: [original] },
    { sequence: 2, kind: 'message', at: 15, messages: [absent] },
    { sequence: 3, kind: 'delivery', at: 17, state: 'delivered', messages: [absent] },
    { sequence: 4, kind: 'message', at: 20, messages: [reply] },
    { sequence: 5, kind: 'message', at: 22, messages: [{ ...absent, messageId: 'separate', threadId: 'other' }] },
    { sequence: 6, kind: 'delivery', at: 23, state: 'delivered', messages: [{ ...absent, messageId: 'receipt-only' }] }
  ] }])
  const selected = { card: { id: 'view-a', hostId: 'local', name: 'Author' }, subject: owner, runtimeId: undefined }
  const hosts = new Map([
    [collaborationSubjectKey({ ...owner, agentSessionId: 'b' }), { id: 'view-b', hostId: 'local', name: 'Reviewer' }],
    [collaborationSubjectKey({ hostId: 'other', agentSessionId: 'c' }), { id: 'view-c', hostId: 'other', name: 'Other Host' }]
  ])
  const project = () => projectFocusCommunication(relations, selected, { hosts, runtimes: new Map() }, pair.coverage)
  const { messages, unplaced } = project()
  expect(messages).toHaveLength(1)
  expect(messages[0]).toMatchObject({ sender: 'Author', recipient: 'Reviewer', sent: 1, received: 1 })
  expect(unplaced).toHaveLength(2)
  const id = messages[0]!.messages![0]!.trace!.id
  const steps = focusCommunicationTrace(messages, id, unplaced)
  expect(steps.map(step => [step.message.messageId, step.sender, step.recipient])).toEqual([
    ['request', 'Author', 'Reviewer'], ['handover', 'Author', 'c'], ['answer', 'Reviewer', 'Author']
  ])
  expect(steps[1]).toMatchObject({ from: steps[0]!.from, to: undefined, coverage: pair.coverage,
    message: { at: 15, arrival: { at: 17, kind: 'delivered' }, trace: { sequence: 2 } } })
  hosts.set(collaborationSubjectKey({ ...owner, agentSessionId: 'c' }), { id: 'view-c', hostId: 'local', name: 'Partner' })
  const restored = project()
  const visible = focusCommunicationTrace(restored.messages, id, restored.unplaced)
  expect(visible.map(step => step.message.key)).toEqual(steps.map(step => step.message.key))
  expect(visible[1]!.recipient).toBe('Partner')
  expect(visible[1]!.to).toBeDefined()
})

it('reads an incoming original with an ambiguous sender card only through the confirmed recipient', async () => {
  const { events, body } = transport()
  const { relations } = createCollaborationProjector()([{ subject: recipient, incarnation: 'journal', spawns: [], events: [
    { sequence: 3, kind: 'message', at: incoming.at, messages: [qualified] }, ...latest.events
  ] }])
  const selected = { card: { id: 'view-b', hostId: recipient.hostId, name: 'Reviewer' }, subject: recipient, runtimeId: qualified.recipientRuntimeId }
  const cards = { hosts: new Map([[collaborationSubjectKey({ ...recipient, agentSessionId: 'a' }), selected.card]]),
    runtimes: new Map([[JSON.stringify([qualified.senderRuntimeId, 'a']), null]]) }
  const { messages, unplaced } = projectFocusCommunication(relations, selected, cards, pair.coverage)
  expect(messages).toEqual([])
  const steps = focusCommunicationTrace(messages, incoming.trace.id, unplaced)
  expect(steps).toHaveLength(1)
  expect(steps[0]).toMatchObject({ from: undefined, sender: 'a', recipient: 'Reviewer', message: { from: undefined, key: incoming.key } })
  expect(steps[0]!.to).toBeDefined()
  expect(events).not.toHaveBeenCalled()
  await expect(readFocusOriginalMessage(steps[0]!.message, () => true)).resolves.toBe(saved)
  expect(body).toHaveBeenCalledExactlyOnceWith(recipient, 'request')
  expect(projectFocusCommunication(relations, { ...selected, runtimeId: 'wrong' }, cards, pair.coverage)).toEqual({ messages: [], unplaced: [] })
})

it('reads just the disclosed incoming original on its participant and accepts a later delivery sequence', async () => {
  const { events, body } = transport()
  const steps = focusCommunicationTrace([{ ...pair, messages: [incoming] }], incoming.trace.id)
  expect(events).not.toHaveBeenCalled()
  expect(body).not.toHaveBeenCalled()
  await expect(readFocusOriginalMessage(steps[0]!.message, () => true)).resolves.toBe(saved)
  expect(events).toHaveBeenCalledExactlyOnceWith(recipient, { latest: true, messageId: 'request', limit: 1 })
  expect(body).toHaveBeenCalledExactlyOnceWith(recipient, 'request')
})

it('keeps Map reading available from its original participant and receipt evidence without a timeline anchor', async () => {
  const { events, body } = transport()
  events.mockResolvedValue({ ...latest, hostId: owner.hostId, participantSessionId: owner.agentSessionId })
  body.mockResolvedValue({ hostId: owner.hostId, message: saved })
  await expect(readCollaborationMessage({ ...original, subject: owner, incarnation: 'journal' }, () => true)).resolves.toBe(saved)
  expect(events).toHaveBeenCalledExactlyOnceWith(owner, { latest: true, messageId: 'request', limit: 1 })
  expect(body).toHaveBeenCalledExactlyOnceWith(owner, 'request')
})

it.each([{ incarnation: 'new-journal' }, { hostId: 'elsewhere' }, { participantSessionId: 'other' }, { messageId: 'other' }])(
  'does not start a body read after qualification returned a different source %j', async change => {
    const { events, body } = transport()
    events.mockResolvedValue({ ...latest, ...change })
    await expect(readFocusOriginalMessage(incoming, () => true)).rejects.toThrow('source journal changed')
    expect(events).toHaveBeenCalledTimes(1)
    expect(body).not.toHaveBeenCalled()
  })

it('drops a superseded request both during qualification and after the body request starts', async () => {
  const { events, body } = transport()
  let active = true
  const pending = readFocusOriginalMessage(incoming, () => active)
  active = false
  await expect(pending).rejects.toThrow('reading surface closed')
  expect(events).toHaveBeenCalledTimes(1)
  expect(body).not.toHaveBeenCalled()
  active = true
  body.mockImplementationOnce(async () => {
    active = false
    return { hostId: recipient.hostId, message: saved }
  })
  await expect(readFocusOriginalMessage(incoming, () => active)).rejects.toThrow('reading surface closed')
  expect(body).toHaveBeenCalledTimes(1)
})

const conflictingEnvelopes: Array<[string, Partial<typeof saved.envelope>]> = [
  ['message', { messageId: 'other' }], ['thread', { threadId: 'other' }], ['reply', { replyTo: 'other' }],
  ['sender session', { senderSessionId: 'other' }], ['recipient session', { recipientSessionId: 'other' }],
  ['sender', { sender: { kind: 'agent-session', agentSessionId: 'other' } }],
  ['recipient', { recipient: { kind: 'agent-session', agentSessionId: 'other' } }],
  ['sender Runtime', { senderRuntimeId: 'other' }], ['recipient Runtime', { recipientRuntimeId: 'other' }],
  ['sender Run', { senderRunId: 'other' }], ['target Run', { recipientRunId: 'other' }]
]
it.each(conflictingEnvelopes)('rejects a conflicting %s in a returned original', async (_, change) => {
  const { body } = transport()
  body.mockResolvedValue({ hostId: recipient.hostId, message: { ...saved, envelope: { ...saved.envelope, ...change } } })
  await expect(readFocusOriginalMessage(incoming, () => true)).rejects.toThrow('source did not match')
  expect(body).toHaveBeenCalledTimes(1)
})

it('distinguishes a wrong Host, a receipt in place of an original and a missing original, then retries on the same source', async () => {
  const { body } = transport()
  body.mockResolvedValueOnce({ hostId: 'elsewhere', message: saved })
    .mockResolvedValueOnce({ hostId: recipient.hostId, message: { ...saved, sequence: 12 } })
    .mockResolvedValueOnce({ hostId: recipient.hostId, message: null })
  const read = () => readFocusOriginalMessage(incoming, () => true)
  await expect(read()).rejects.toThrow('source did not match')
  await expect(read()).rejects.toThrow('source did not match')
  await expect(read()).resolves.toBeNull()
  await expect(read()).resolves.toBe(saved)
  expect(body.mock.calls).toEqual(Array(4).fill([recipient, 'request']))
})

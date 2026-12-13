import { expect, it } from 'vitest'
import type { AgentTimelineSnapshot } from '@agentmux/core'
import { projectConversationRecords } from '@agentmux/client-ui/conversation-records'
import { focusContextIdentityKey } from '../src/renderer/src/lib/focus-context-identity'
import { createFocusTimelineRecords, focusPreviewOrigin, type FocusTimelinePartition } from '../src/renderer/src/lib/focus-timeline-records'

function captured(hostId: string, ids: string[]): FocusTimelinePartition {
  const reference = { hostId, agentSessionId: 'original' }
  const timeline: AgentTimelineSnapshot = { agentSessionId: reference.agentSessionId, revision: 1,
    items: ids.map((id, index) => ({ id, agentSessionId: reference.agentSessionId, kind: 'user_message',
      source: 'native-hook', status: 'complete', createdAt: 100 + index, updatedAt: 100 + index,
      title: 'Recorded speech', content: 'Same body', authorHuman: true })) }
  const messages = projectConversationRecords({ agentSessionId: reference.agentSessionId, executionHostId: hostId, timeline })
  return { scope: hostId, reference, timeline, messages, page: null, work: null,
    loading: false, error: null, observationError: null, held: false, frozen: false }
}

it('keeps a read empty page distinct from an unobserved source without inventing a track', () => {
  const empty = captured('a', []), pending = { ...captured('b', []), timeline: undefined, loading: true }
  const records = createFocusTimelineRecords()(new Map([['a', empty], ['b', pending]]), new Map())
  expect(records.readMessagesByReference.get(focusContextIdentityKey('a', 'original'))).toEqual([])
  expect(records.readMessagesByReference.has(focusContextIdentityKey('b', 'original'))).toBe(false)
  expect(records.readInputTracks).toEqual([])
})

it('routes original public IDs once, reuses untouched pages and forgets released sources', () => {
  const project = createFocusTimelineRecords(), first = captured('a', ['same', 'second']), next = captured('a', ['same', 'third'])
  const a = focusContextIdentityKey('a', 'original'), b = focusContextIdentityKey('b', 'original')
  const pages = new Map([['a1', first], ['a2', { ...next, scope: 'a2' }], ['b', captured('b', ['same'])]])
  const one = project(pages, new Map())
  expect(one.readMessagesByReference.get(a)?.map(message => message.rawId)).toEqual(['same', 'second', 'third'])
  expect(one.readMessagesByReference.get(a)?.[0]).toBe(first.messages[0])
  pages.set('b', captured('b', ['other']))
  const two = project(pages, new Map())
  expect(two.readMessagesByReference.get(a)).toBe(one.readMessagesByReference.get(a))
  expect(two.recordedMessageTracks.get(a)).toBe(one.recordedMessageTracks.get(a))
  expect(two.readMessagesByReference.get(b)?.map(message => message.rawId)).toEqual(['other'])
  pages.delete('b')
  const three = project(pages, new Map([[a, { key: 'new-track', sessionId: 'original', identity: undefined }]]))
  expect(three.readMessagesByReference.has(b)).toBe(false)
  expect(three.readInputTracks.map(track => track.key)).toEqual(['new-track'])
  expect(three.recordedMessageTracks.get(a)?.get(first.messages[0]!.id)).toBe('new-track')
})

it('matches both presentation and execution addresses before assigning a preview to a mounted reader', () => {
  const original = captured('execution', ['same']), other = captured('other', ['same'])
  const presentationReference = { hostId: 'display', agentSessionId: 'mounted' }
  const page = { ...original, presentationReference, runtimeId: 'runtime' }
  const { sources } = createFocusTimelineRecords()(new Map([['other', other], ['execution', page]]), new Map())
  const track = { sessionId: 'mounted', key: 'shown', inputReference: presentationReference, segments: [], identity: undefined, current: undefined }
  expect(focusPreviewOrigin(sources, track, original.messages[0]!)).toEqual({ scope: page.scope, runtimeId: 'runtime', presentationReference })
  expect(focusPreviewOrigin(sources, track, other.messages[0]!)).toBeUndefined()
  expect(focusPreviewOrigin(sources, { ...track, sessionId: 'different' }, original.messages[0]!)).toBeUndefined()
})

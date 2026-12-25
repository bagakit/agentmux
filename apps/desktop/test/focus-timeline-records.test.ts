import { focusClipCues } from '../src/renderer/src/lib/focus-work-clips'
import { expect, it } from 'vitest'
import { focusQuestionTrail, focusRecordAddress, resolveFocusMatches } from '../src/renderer/src/lib/focus-question-trail'
import type { AgentConversationRecord } from '@agentmux/core/conversation'
import type { AgentTimelineSnapshot } from '@agentmux/core'
import { projectConversationRecords } from '@agentmux/client-ui/conversation-records'
import { focusContextIdentityKey } from '../src/renderer/src/lib/focus-context-identity'
import { createFocusTimelineRecords, focusPreviewOrigin, focusQuestionSource, type FocusTimelinePartition } from '../src/renderer/src/lib/focus-timeline-records'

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

it('pairs a mounted question with its observed work, never a same-ID local conversation', () => {
  const presentationReference = { hostId: 'display', agentSessionId: 'mounted' }
  const mounted = { ...captured('local', ['question']), scope: 'reader', runtimeId: 'remote', presentationReference }
  const local = { ...captured('local', ['question']), work: { tracks: new Map(), firstAt: 100, items: [], trimmed: false, error: null } }
  const work = { tracks: new Map(), firstAt: 100, items: [], trimmed: true, error: null }
  const observed = { ...captured('display', []), reference: presentationReference, scope: 'work', work }
  const project = createFocusTimelineRecords()
  const pages = new Map<string, FocusTimelinePartition>([['mounted', mounted], ['local', local]])
  const read = (runtimeId: string) => {
    const { sources, workByReference } = project(pages, new Map())
    return focusQuestionSource(sources, workByReference, { scope: 'reader', runtimeId, presentationReference })
  }
  expect(read('remote')?.work).toBeUndefined()
  pages.set('work', observed)
  expect(read('remote')?.work).toBe(work)
  expect(read('changed')).toBeUndefined()
})

it('traces one unambiguous native turn and revalidates a pinned group against the live page', () => {
  const make = (id: string, at: number, human = false, turnId = 't'): AgentConversationRecord => {
    const kind = human ? 'user-message' : 'assistant-message'
    const contentParts = [{ kind: 'text' as const, text: id, contentEligibility: 'public' as const }]
    return { id, rawId: id, agentSessionId: 'original', executionHostId: 'local', sourceHostId: 'source',
      role: 'message', author: human ? { kind: 'human' } : { kind: 'agent', agentSessionId: 'original' },
      kind, recordedAt: at, content: id, contentParts,
      source: { kind: 'native', recordId: id, providerId: 'test', nativeSessionId: 'n' },
      original: { kind: 'native', item: { kind, id, turnId, contentParts, startedAt: at } } }
  }
  const question = make('question', 20, true), reply = make('answer', 31), first = make('first', 22)
  const items = [reply, make('other-turn', 30, false, 'u'), first, question, make('before', 18), make('future', 101),
    { ...make('host', 26), executionHostId: 'other' }, { ...make('origin', 27), sourceHostId: 'elsewhere' },
    { ...make('peer', 26), agentSessionId: 'other' },
    { ...make('private', 28), contentParts: [{ kind: 'text' as const, text: 'hidden', contentEligibility: 'private' as const }] },
    { ...make('native', 29), source: { kind: 'native' as const, recordId: 'native', providerId: 'test', nativeSessionId: 'another' } }]
  expect(focusQuestionTrail(question, items, undefined, 100)).toEqual({ kind: 'turn', records: [question, first, reply] })
  expect(focusQuestionTrail(question, [...items, make('more', 23, true)], undefined, 100)).toBeUndefined()
  const undated = make('second', 25, true)
  delete undated.recordedAt
  expect(focusQuestionTrail(question, [...items, undated], undefined, 100)).toBeUndefined()
  expect(focusQuestionTrail(reply, items, undefined, 100)).toBeUndefined()
  expect(focusQuestionTrail(question, [...items, { ...question }], undefined, 100)).toBeUndefined()
  expect(focusQuestionTrail(question, items, undefined, 100, [reply])).toBeUndefined()
  const group = [question, reply]
  const refreshed = { ...reply }
  const hits = focusQuestionTrail(question, items, undefined, 100, group)!.records.map(focusRecordAddress)
  expect(resolveFocusMatches(hits, [question, refreshed], true).records[1]).toBe(refreshed)
  expect(resolveFocusMatches(hits, [question, first, refreshed, reply], true).records).toEqual([question, undefined])
  for (const page of [[reply], [first, question, reply], [make('question', 21, true), reply]]) {
    expect(resolveFocusMatches(hits, page, true).matches.size).toBe(0)
  }
  expect(resolveFocusMatches(hits, [reply], false).matches.has(reply)).toBe(true)
  expect(focusQuestionTrail(question, [question, first, refreshed], undefined, 100, group)?.records[1]).toBe(refreshed)
  expect(focusQuestionTrail(question, [question, first, make('answer', 33)], undefined, 100, group)?.records).toEqual([question])
})

it('locates an adopted human question without publishing its unconfirmed native excerpt', () => {
  const source = { providerId: 'test', nativeSessionId: 'n' }, agentSessionId = 's', turnId = 'turn'
  const key = { kind: 'prompt' as const, agentSessionId, submissionId: 'q', expectedRun: { runId: 'r' } }
  const content = 'Question'
  const records = projectConversationRecords({ agentSessionId, executionHostId: 'local',
    timeline: { agentSessionId, sourceHostId: 'local', revision: 1, items: [
      { agentSessionId, id: 'recorded', kind: 'user_message', source: 'user', authorHuman: true, inputRef: key,
        content, publicContent: 'confirmed', createdAt: 10, updatedAt: 10, title: 'Input', status: 'complete' }
    ] },
    historyPage: { agentSessionId, sourceHostId: 'local', source, nextCursor: null, items: [
      { id: 'q', kind: 'user-message', turnId, startedAt: 12, conversation: { nativeInput: { source, semanticItemId: 'q', turnId, clientCorrelation: 'amux-input-v1.q' }, adoptedInput: { key } },
        contentParts: [{ kind: 'text', text: content, contentEligibility: 'unconfirmed' }] },
      { id: 'mail', kind: 'user-message', turnId, startedAt: 16, collaboration: { kind: 'message', source, sender: 'Reviewer' },
        contentParts: [{ kind: 'text', text: 'Verified', contentEligibility: 'unconfirmed' }] },
      { id: 'a', kind: 'assistant-message', turnId, startedAt: 25, messagePhase: 'final',
        contentParts: [{ kind: 'text', text: 'Done', contentEligibility: 'public' }] }
    ] } })
  const question = records.find(item => item.author?.kind === 'human')!
  expect(question.original.kind).toBe('native')
  expect(focusClipCues(records, agentSessionId).map(item => item.text)).toEqual(['Done'])
  expect(focusQuestionTrail(question, records, undefined, 80)?.records.map(item => item.rawId)).toEqual(['q', 'mail', 'a'])
})

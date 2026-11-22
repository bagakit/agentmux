// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { api } from '../src/renderer/src/lib/api'
import { SessionTimelineGaps } from '../src/renderer/src/lib/session-timeline-gaps'
import { useAppStore } from '../src/renderer/src/store'
import type { RuntimeEvent, RuntimeSnapshot } from '../src/shared/contracts'
import { composerSession } from './helpers/composer-dom-fixture'

const initial = useAppStore.getState()

function presentation(id: string, hostId: string, agentSessionId: string) {
  const session = composerSession(id)
  return { ...session, hostId, control: { ...session.control, agentSessionId, hostId } }
}

afterEach(() => {
  useAppStore.setState(initial, true)
  vi.restoreAllMocks()
})

it('resolves a discarded mutation against current Host and Session bindings once', () => {
  const gaps = new SessionTimelineGaps()
  gaps.add('owner', 'shared')
  gaps.add('owner', 'shared')
  gaps.add('another-owner', 'another-session')
  const sessions = [
    presentation('shared', 'neighbor', 'shared'),
    presentation('original-alias', 'owner', 'shared'),
    presentation('another-session', 'owner', 'different-session'),
    presentation('other-alias', 'another-owner', 'another-session')
  ]
  expect([...gaps.drain(sessions)]).toEqual(['original-alias', 'other-alias'])
  expect([...gaps.drain(sessions)]).toEqual([])
})

it('repairs a quiet source once a later cut resolves its conflicting display slot', () => {
  const gaps = new SessionTimelineGaps()
  gaps.add('owner', 'first')
  const sessions = [presentation('slot', 'owner', 'first'), presentation('slot', 'neighbor', 'second')]
  expect([...gaps.drain(sessions)]).toEqual([])
  expect([...gaps.drain([sessions[0]!])]).toEqual(['slot'])
  expect([...gaps.drain([sessions[0]!])]).toEqual([])
})

it.each(['overflow', 'between cuts'])('repairs quiet original history after %s without reading its neighbor', async phase => {
  const original = presentation('quiet-tab', 'remote', 'shared')
  const neighbor = presentation('shared', 'local', 'shared')
  const snapshot: RuntimeSnapshot = { sessions: [neighbor, original], recoveryCandidates: [] }
  useAppStore.setState({ sessions: snapshot.sessions, timelines: {}, agentSteerQueues: {},
    agentComposerDrafts: { [neighbor.id]: 'Keep this draft' } })
  const firstCut = Promise.withResolvers<RuntimeSnapshot>()
  const membership = vi.spyOn(api.sessions, 'snapshot').mockResolvedValue(snapshot)
  membership.mockReturnValueOnce(firstCut.promise)
  vi.spyOn(api.sessions, 'syncRuntimeBindings').mockResolvedValue([])
  vi.spyOn(api.sessions, 'nameMetadata').mockResolvedValue({ sessionNameMetadata: [] })
  const reread = vi.spyOn(api.sessions, 'timeline').mockResolvedValue({ agentSessionId: 'shared', revision: 7, items: [] })
  vi.spyOn(api.sessions, 'timelineObservations').mockResolvedValue([])
  const apply = useAppStore.getState().applyEvent
  const evidence = { source: 'native-hook', observedAt: 1 } as const
  apply({ type: 'core', hostId: 'local', event: { type: 'connection-state', state: 'restored',
    evidence: { source: 'run-process', observedAt: 1 } } })
  const lost: RuntimeEvent = { type: 'core', hostId: 'remote', event: { type: 'agent-timeline', agentSessionId: 'shared',
    evidence, revision: 7, mutation: { type: 'append', agentSessionId: 'shared', item: {
      id: 'last-original', agentSessionId: 'shared', status: 'complete', kind: 'assistant_message',
      source: 'native-hook', createdAt: 1, updatedAt: 1, title: 'Original response', content: 'Kept history'
    } } } }
  if (phase === 'overflow') {
    apply(lost)
    for (let index = 0; index < 300; index++) {
      apply({ type: 'core', hostId: 'local', event: { type: 'agent-status', agentSessionId: 'shared', state: 'working', evidence } })
    }
  } else {
    // After the first membership cut, the Agent emits one last update and falls quiet.
    vi.mocked(api.sessions.syncRuntimeBindings).mockImplementationOnce(async () => { apply(lost); return [] })
  }
  firstCut.resolve(snapshot)
  await vi.waitFor(() => expect(membership).toHaveBeenCalledTimes(2))
  expect(reread.mock.calls).toEqual([[original.control]])
  const state = useAppStore.getState()
  expect(state.timelines[original.id]?.revision).toBe(7)
  expect(state.timelines[neighbor.id]).toBeUndefined()
  expect(state.agentComposerDrafts[neighbor.id]).toBe('Keep this draft')
})

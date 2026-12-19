// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import * as agentTime from '@agentmux/core/agent-time'
import type { DesktopAgentSessionDisplay } from '../src/shared/contracts'
import { createAgentDirectorySelector } from '../src/renderer/src/lib/agent-directory'
import { api } from '../src/renderer/src/lib/api'
import { createFocusProjectionSelector, type FocusContext } from '../src/renderer/src/lib/focus-context'
import { focusSourceMembers, focusSourceReadingKey, mergeFocusSourceReadings } from '../src/renderer/src/lib/focus-source-model'
import { sessionNameMetadataRecord } from '../src/renderer/src/lib/session-name-metadata'
import { useFocusSources } from '../src/renderer/src/lib/use-focus-sources'
import { recoveryCandidateSession, useAppStore } from '../src/renderer/src/store'
import { composerDOM, composerSession } from './helpers/composer-dom-fixture'
import { installFocusDirectorySource } from './helpers/focus-agent-directory-source'

const dom = composerDOM()
const subject = composerSession('original')
const { hostId, agentSessionId, run } = subject.control
const nativeHandle = { kind: 'provider' as const, providerId: subject.providerId, sessionId: 'original-native' }
const observation = (state: 'unknown' | 'ambiguous' | 'changed', selected = false) => ({
  nativeHandle, nativeSourceObservation: { state, run, observedAt: 5, reason: 'Source observation', candidates: [nativeHandle] },
  ...(selected ? { nativeBinding: { source: 'user-selected' as const, run, observedAt: 6 } } : {})
})
const metadata = (retainedTaskCompletedAt: number) => sessionNameMetadataRecord([{
  hostId, agentSessionId, providerId: subject.providerId, executorId: subject.executorId, label: subject.label,
  workspacePath: subject.workspacePath, state: 'active', retainedTaskCompletedAt
}])

function readers() {
  const project = createFocusProjectionSelector(), directory = createAgentDirectorySelector()
  return () => {
    const state = useAppStore.getState(), focus = project(state, true, 'metadata')
    const row = focus.contexts.find(row => row.id === subject.id)!
    const entry = directory(state).find(entry => entry.agentSessionId === agentSessionId)!
    expect(focus.laneContexts.find(lane => lane.id === subject.id)).toMatchObject({ lastActivityAt: row.lastActivityAt })
    expect(entry).toMatchObject({ lastActivityAt: row.lastActivityAt, lastCompletedAt: row.lastCompletedAt ?? null })
    return { row, entry }
  }
}

it('keeps a delivered turn through Working and a late directory, then honors Core withdrawal and restoration', () => {
  const read = readers(), history = vi.spyOn(api.sessions, 'timelineObservations')
  const done = Date.now() - 500, working = done + 100
  useAppStore.setState({ sessions: [subject], timelines: {}, sessionNameMetadata: metadata(done - 200), loading: false })
  const publish = (session: Partial<DesktopAgentSessionDisplay>, updatedAt: number) => useAppStore.getState().applyEvent({
    type: 'core', hostId, event: { type: 'agent-session', session: {
      kind: 'agent', agentSessionId, hostId, run, retiredRuns: [], providerId: subject.providerId, executorId: subject.executorId,
      workspacePath: subject.workspacePath, createdAt: subject.createdAt, updatedAt, ...session
    } }
  })
  publish({ semanticStatus: { state: 'done', source: 'native-hook', observedAt: done, stateEnteredAt: done } }, done)
  expect(read().row).toMatchObject({ lastActivityAt: done, lastCompletedAt: done, bucket: 'idle' })
  const next = { semanticStatus: { state: 'working' as const, source: 'native-hook' as const, observedAt: working, stateEnteredAt: working },
    retainedTaskActivityAt: working, retainedTaskCompletedAt: done }
  publish(next, working)
  expect(read().row).toMatchObject({ lastActivityAt: working, lastCompletedAt: done, bucket: 'working' })
  useAppStore.setState({ sessionNameMetadata: metadata(done - 100) })
  expect(read().row.lastCompletedAt).toBe(done)
  publish({ ...next, ...observation('changed') }, working + 1)
  useAppStore.setState({ sessionNameMetadata: metadata(done) })
  expect(read().entry).toMatchObject({ lastActivityAt: null, lastCompletedAt: null })
  publish({ ...next, ...observation('ambiguous', true) }, working + 2)
  useAppStore.setState({ sessionNameMetadata: {} })
  expect(read().row).toMatchObject({ lastActivityAt: working, lastCompletedAt: done })
  publish({ semanticStatus: next.semanticStatus }, working + 3)
  expect(read().entry).toMatchObject({ lastActivityAt: working, lastCompletedAt: null })
  expect(history).not.toHaveBeenCalled()
})

it.each([1, 64])('changes only completion with %i unrelated loaded histories and reuses their facts', count => {
  const read = readers(), times = vi.spyOn(agentTime, 'projectAgentTimelineTimes')
  const peers = Array.from({ length: count }, (_, index) => composerSession(`peer-${index}`))
  const sessions = [{ ...subject, retainedTaskActivityAt: 90, retainedTaskCompletedAt: 20 }, ...peers]
  const timelines = Object.fromEntries(peers.map(peer => [peer.id, { agentSessionId: peer.id, sourceHostId: hostId, revision: 1, items: [] }]))
  useAppStore.setState({ sessions, timelines, sessionNameMetadata: {} })
  expect(read().entry.lastCompletedAt).toBe(20)
  expect(times).toHaveBeenCalled()
  times.mockClear()
  useAppStore.setState({ sessionNameMetadata: metadata(50) })
  const newer = read()
  expect(newer.entry).toMatchObject({ lastActivityAt: 90, lastCompletedAt: 50 })
  useAppStore.setState({ sessions: [{ ...subject, retainedTaskActivityAt: 90, retainedTaskCompletedAt: 40 }, ...peers] })
  expect(read().entry).toBe(newer.entry)
  useAppStore.setState({ sessionNameMetadata: {} })
  expect(read().entry.lastCompletedAt).toBe(40)
  useAppStore.setState({ sessions: [{ ...subject, retainedTaskActivityAt: 90, retainedTaskCompletedAt: 30 }, ...peers] })
  expect(read().entry.lastCompletedAt).toBe(30)
  expect(times).not.toHaveBeenCalled()
})

it('refreshes the same unobserved Run from membership without losing its original recovery notice', async () => {
  const candidate = { ...subject, agentSessionId, run, retainedTaskCompletedAt: 10 }
  const pending = recoveryCandidateSession(candidate, { kind: 'pending', detail: 'Checking the original Run' })
  const read = readers()
  useAppStore.setState({ sessions: [pending], recoveryCandidates: [candidate], timelines: {}, sessionNameMetadata: metadata(8), loading: false })
  const recover = vi.spyOn(api.sessions, 'recover')
  const snapshot = vi.spyOn(api.sessions, 'snapshot')
  vi.spyOn(api.sessions, 'nameMetadata').mockResolvedValue({ sessionNameMetadata: [] })
  vi.spyOn(api.sessions, 'historySources').mockResolvedValue({ sources: [], warnings: [] })
  async function resync(state: 'changed' | 'ambiguous' | 'unknown', updatedAt: number, selected = false) {
    const value = { ...candidate, ...observation(state, selected), updatedAt }
    snapshot.mockResolvedValueOnce({ sessions: [], observedHostIds: [hostId], recoveryCandidates: [value] })
    useAppStore.getState().applyEvent({ type: 'core', hostId, event: { type: 'connection-state', state: 'restored',
      observationOrigin: { kind: 'runtime-connection', boundary: 'consumer-core' }, evidence: { source: 'run-process', observedAt: updatedAt } } })
    await vi.waitFor(() => expect(useAppStore.getState().recoveryCandidates[0]?.updatedAt).toBe(updatedAt))
    expect(useAppStore.getState().sessions[0]).toMatchObject({ control: subject.control, status: pending.status, runUnobserved: true })
    return read().entry.lastCompletedAt
  }
  expect(read().entry).toMatchObject({ lastCompletedAt: 10, lastActivityAt: 10 })
  expect(await resync('changed', 2)).toBeNull()
  expect(await resync('unknown', 3)).toBe(10)
  expect(await resync('ambiguous', 4)).toBeNull()
  expect(await resync('ambiguous', 5, true)).toBe(10)
  expect(recover).not.toHaveBeenCalled()
})

it('uses the original mounted Session for both Source Focus and its directory, even while the reader is closed', async () => {
  const activity = installFocusDirectorySource(), directory = createAgentDirectorySelector()
  const state = useAppStore.getState(), space = Object.keys(state.mountedSpaceObservations)[0]!
  const snapshot = state.mountedSpaceObservations[space]!.snapshot!
  const loaded = state.mountedSpaceSessions[space]!
  const source = focusSourceMembers(snapshot, loaded).find(member => member.sid === 'pinned-foreign')!
  const readingKey = focusSourceReadingKey(snapshot, source.member, source.runtimeId!)
  const original = source.observed!.session
  const read = () => directory(useAppStore.getState()).find(entry => entry.agentSessionId === source.sid)!
  let context: FocusContext | undefined
  function Consumer() {
    const projection = useFocusSources({ visible: true, contexts: [], onCloseOriginal: () => {} })
    context = projection.contexts.find(item => item.access?.identity.agentSessionId === source.sid)
    return null
  }
  const publishReading = (lastCompletedAt: number) => useAppStore.setState(state => ({
    focusSourceDirectoryReadings: mergeFocusSourceReadings(state.focusSourceDirectoryReadings, state.mountedSpaceObservations,
      new Map([[snapshot, new Map([[readingKey, { name: 'Original task', recap: null, lastActivityAt: activity, lastCompletedAt }]])]]))
  }))
  const publishMember = async (changes: Partial<typeof original>) => {
    const fact = Object.values(loaded.members)[0]!
    const session = { ...original, ...changes, run }
    const updated = { ...fact, state: { ...source.observed!, session } }
    const members = { [Object.keys(loaded.members)[0]!]: updated }
    await act(async () => useAppStore.setState({ mountedSpaceSessions: { [space]: { ...loaded, members, lastConfirmed: members } } }))
  }
  await dom.render(<Consumer />)
  await publishMember({ retainedTaskCompletedAt: activity - 3 })
  expect(context).toMatchObject({ lastActivityAt: activity, lastCompletedAt: activity - 3, liveAgent: false, actionable: false })
  expect(read()).toMatchObject({ lastActivityAt: activity, lastCompletedAt: activity - 3 })
  publishReading(activity - 2)
  expect(read().lastCompletedAt).toBe(activity - 2)
  publishReading(activity - 1)
  expect(read().lastCompletedAt).toBe(activity - 1)
  for (const conflict of ['changed', 'ambiguous'] as const) {
    await publishMember(observation(conflict))
    expect(context?.lastActivityAt).toBeNull()
    expect(context?.lastCompletedAt).toBeUndefined()
    expect(read()).toMatchObject({ lastActivityAt: null, lastCompletedAt: null })
  }
  await publishMember({ ...observation('ambiguous', true), retainedTaskCompletedAt: activity })
  expect(context?.lastCompletedAt).toBe(activity)
  expect(read().lastCompletedAt).toBe(activity)
  await publishMember({ ...observation('unknown'), retainedTaskCompletedAt: activity })
  expect(read().lastCompletedAt).toBe(activity)
  expect(context?.lastActivityAt).toBe(activity)
})

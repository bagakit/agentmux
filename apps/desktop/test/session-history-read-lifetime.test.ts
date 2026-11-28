// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { fixturePath } from '../scripts/lib/fixture-values.mjs'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore, type AgentSteerQueueEntry } from '../src/renderer/src/store'
import type { AgentTimelineItem, AgentTimelineSnapshot, SessionSnapshot } from '../src/shared/contracts'

const presentationId = 'saved-presentation'
const initial = useAppStore.getState()
const state = useAppStore.getState
const observe = () => state().resyncTimeline(presentationId, { observationOnly: true })
const history = () => state().timelines[presentationId]
const consumers: Array<() => void> = []

afterEach(() => {
  for (const release of consumers.splice(0)) release()
  useAppStore.setState(initial, true)
  vi.restoreAllMocks()
})

function session(hostId = 'original-host', agentSessionId = 'original-agent', runId = 'original-run'): Extract<SessionSnapshot, { kind: 'agent' }> {
  return { kind: 'agent', id: presentationId, hostId, providerId: 'codex', executorId: 'codex',
    workspacePath: fixturePath('original-workspace'), label: 'Original Agent', createdAt: 1, updatedAt: 1,
    processState: 'running', status: { state: 'working', source: 'native-hook', observedAt: 1 },
    capabilities: { terminal: true, timeline: 'complete-events', permission: 'respond', providerResume: true, replyCorrelation: 'none' },
    latestOutputBytes: 0, control: { kind: 'agent', hostId, agentSessionId, run: { runId } } }
}

function snapshot(agentSessionId: string, revision: number, id: string): AgentTimelineSnapshot {
  return { agentSessionId, revision, items: [{ id, agentSessionId, kind: 'user_message', status: 'complete',
    source: 'user', title: 'Prompt', content: id, createdAt: revision, updatedAt: revision }] }
}

function pendingHistory() {
  let resolve!: (value: AgentTimelineSnapshot) => void
  let reject!: (error: Error) => void
  const promise = new Promise<AgentTimelineSnapshot>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}

const original = session()
const otherHost = session('other-host', original.control.agentSessionId, 'other-run')
const conflictingPresentations = [
  { order: 'original first', sessions: [original, otherHost] },
  { order: 'original last', sessions: [otherHost, original] }
]
const conflictingReplies = conflictingPresentations.flatMap(conflict =>
  (['success', 'failure'] as const).map(outcome => ({ ...conflict, outcome })))
const originalQueue = [
  { operationId: 'captured', runId: original.control.run.runId, text: 'Captured intent', status: 'queued' as const },
  { operationId: 'queued', runId: original.control.run.runId, text: 'Queued intent', status: 'queued' as const }
]

function reconnectToOriginalHost() {
  state().applyEvent({ type: 'core', hostId: original.hostId, event: {
    type: 'connection-state', state: 'restored', evidence: { source: 'run-process', observedAt: 2 }
  } })
}

const historyTransports = ['single', 'membership'] as const
const runReplacement = session(original.hostId, original.control.agentSessionId, 'replacement-run')

async function beginQueuedHistoryRead(transport: typeof historyTransports[number], flushAgentSteerQueue: typeof initial.flushAgentSteerQueue) {
  useAppStore.setState({ sessions: transport === 'single' ? [original] : [], flushAgentSteerQueue })
  if (transport === 'single') {
    const pending = pendingHistory()
    const read = vi.spyOn(api.sessions, 'timeline').mockReturnValue(pending.promise)
    useAppStore.setState({ agentSteerQueues: { [presentationId]: originalQueue } })
    const operation = state().resyncTimeline(presentationId)
    expect(read).toHaveBeenCalledExactlyOnceWith(original.control)
    return async (value: AgentTimelineSnapshot) => { pending.resolve(value); await operation }
  }

  const pending = Promise.withResolvers<Awaited<ReturnType<typeof api.sessions.timelineObservations>>>()
  const source = { hostId: original.control.hostId, agentSessionId: original.control.agentSessionId }
  vi.spyOn(api.sessions, 'snapshot').mockResolvedValue({ sessions: [original], recoveryCandidates: [] })
  const read = vi.spyOn(api.sessions, 'timelineObservations').mockReturnValue(pending.promise)
  reconnectToOriginalHost()
  consumers.push(state().observeTimeline(presentationId, original.control))
  await vi.waitFor(() => expect(read).toHaveBeenCalledExactlyOnceWith([source]))
  useAppStore.setState({ agentSteerQueues: { [presentationId]: originalQueue } })
  return async (value: AgentTimelineSnapshot) => { pending.resolve([{ source, timeline: value }]); await pending.promise }
}

const wakeCases = historyTransports.flatMap(transport => [
  { change: 'retains its control and queue', active: original, wake: true },
  { change: 'switches Host', active: session('other-host'), wake: false },
  { change: 'switches original Session', active: session(original.hostId, 'other-agent'), wake: false },
  { change: 'switches Run', active: runReplacement, wake: false },
  { change: 'replaces the queue by reference', active: original, wake: false }
].map(testCase => ({ transport, ...testCase })))

it.each(wakeCases)('rechecks the $transport history wake when a subscriber $change', async ({ transport, change, active, wake }) => {
  const flush = vi.fn().mockResolvedValue(undefined)
  const finish = await beginQueuedHistoryRead(transport, flush)
  const returned = snapshot(original.control.agentSessionId, 5, 'prompt:captured')
  let reconciled: AgentSteerQueueEntry[] | undefined
  const unsubscribe = useAppStore.subscribe(current => {
    if (reconciled || current.timelines[presentationId]?.revision !== returned.revision) return
    const queue = current.agentSteerQueues[presentationId]
    if (queue?.length !== 1) return
    reconciled = queue
    if (!wake) useAppStore.setState({ sessions: [active], agentSteerQueues: { [presentationId]:
      change === 'replaces the queue by reference' ? queue.slice() : queue } })
  })

  try {
    await finish(returned)
    expect(reconciled).toEqual(originalQueue.slice(1))
    expect(state().sessions[0]?.control).toEqual(active.control)
    if (change === 'replaces the queue by reference') expect(state().agentSteerQueues[presentationId]).not.toBe(reconciled)
    if (wake) expect(flush).toHaveBeenCalledExactlyOnceWith(presentationId)
    else expect(flush).not.toHaveBeenCalled()
  } finally {
    unsubscribe()
  }
})

it.each(historyTransports)('keeps durable %s history across a Run change without reconciling its replacement queue', async transport => {
  const flush = vi.fn().mockResolvedValue(undefined)
  const finish = await beginQueuedHistoryRead(transport, flush)
  const replacementQueue = originalQueue.map(item => ({ ...item, runId: runReplacement.control.run.runId }))
  const returned = snapshot(original.control.agentSessionId, 5, 'prompt:captured')
  useAppStore.setState({ sessions: [runReplacement], agentSteerQueues: { [presentationId]: replacementQueue } })

  await finish(returned)
  expect(history()).toEqual(returned)
  expect(state().agentSteerQueues[presentationId]).toBe(replacementQueue)
  expect(flush).not.toHaveBeenCalled()
})

it.each(conflictingPresentations)('keeps the original queue and skips a gap read for conflicting Hosts with $order', async ({ sessions }) => {
  const { agentSessionId, hostId, run } = original.control
  const cached = snapshot(agentSessionId, 1, 'prompt:captured')
  const timeline = vi.spyOn(api.sessions, 'timeline').mockResolvedValue(snapshot(agentSessionId, 3, 'other-page'))
  const flushAgentSteerQueue = vi.fn().mockResolvedValue(undefined)
  useAppStore.setState({ sessions, timelines: { [presentationId]: cached },
    agentSteerQueues: { [presentationId]: originalQueue }, flushAgentSteerQueue })

  await state().resyncTimeline(presentationId)
  expect(timeline).not.toHaveBeenCalled()
  state().applyEvent({ type: 'core', hostId, event: { type: 'agent-timeline', agentSessionId, sourceHostId: hostId,
    revision: 3, mutation: { type: 'append', agentSessionId, item: { ...cached.items[0]!, id: 'missing-page' } },
    evidence: { source: 'user', observedAt: 3, run } } })
  await Promise.resolve()

  expect(timeline).not.toHaveBeenCalled()
  expect(history()).toBe(cached)
  expect(state().agentSteerQueues[presentationId]).toBe(originalQueue)
  expect(flushAgentSteerQueue).not.toHaveBeenCalled()
})

it.each(conflictingReplies)('ignores a normal history $outcome after a conflict with $order', async ({ sessions, outcome }) => {
  const pending = pendingHistory(), { agentSessionId } = original.control
  const returned = snapshot(agentSessionId, 3, 'prompt:captured')
  const timeline = vi.spyOn(api.sessions, 'timeline').mockReturnValue(pending.promise)
  const reportError = vi.spyOn(state(), 'reportError')
  const flushAgentSteerQueue = vi.fn().mockResolvedValue(undefined)
  useAppStore.setState({ sessions: [original], agentSteerQueues: { [presentationId]: originalQueue }, flushAgentSteerQueue })
  const reader = state().resyncTimeline(presentationId)
  useAppStore.setState({ sessions })
  if (outcome === 'success') pending.resolve(returned)
  else pending.reject(new Error('Original history is unavailable'))
  await reader

  expect(timeline).toHaveBeenCalledExactlyOnceWith(original.control)
  expect(reportError).not.toHaveBeenCalled()
  expect(history()).toBeUndefined()
  expect(state().agentSteerQueues[presentationId]).toBe(originalQueue)
  expect(flushAgentSteerQueue).not.toHaveBeenCalled()
})

it.each(conflictingPresentations)('keeps both Host facts and reads no history during a membership cut with $order', async ({ sessions }) => {
  const canonical = sessions.map(session => ({ ...session, label: 'New membership fact' }))
  vi.spyOn(api.sessions, 'snapshot').mockResolvedValue({ sessions: canonical, recoveryCandidates: [] })
  const synced = vi.spyOn(api.sessions, 'syncRuntimeBindings').mockResolvedValue([])
  const batch = vi.spyOn(api.sessions, 'timelineObservations').mockResolvedValue([])
  const single = vi.spyOn(api.sessions, 'timeline')
  const flushAgentSteerQueue = vi.fn().mockResolvedValue(undefined)
  useAppStore.setState({ sessions, agentSteerQueues: { [presentationId]: originalQueue }, flushAgentSteerQueue })

  reconnectToOriginalHost()
  await vi.waitFor(() => expect(synced).toHaveBeenCalledOnce())

  expect(batch).not.toHaveBeenCalled()
  expect(single).not.toHaveBeenCalled()
  expect(state().sessions).toEqual(sessions)
  expect(state().agentSteerQueues[presentationId]).toBe(originalQueue)
  expect(flushAgentSteerQueue).not.toHaveBeenCalled()
})

it.each(conflictingReplies)('keeps the queue and Run notices after membership read $outcome with $order', async ({ sessions, outcome }) => {
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof api.sessions.timelineObservations>>>()
  const source = { hostId: original.control.hostId, agentSessionId: original.control.agentSessionId }
  vi.spyOn(api.sessions, 'snapshot').mockResolvedValue({ sessions: [original], recoveryCandidates: [] })
  const batch = vi.spyOn(api.sessions, 'timelineObservations').mockReturnValue(pending.promise)
  const reportError = vi.spyOn(state(), 'reportError')
  const flushAgentSteerQueue = vi.fn().mockResolvedValue(undefined)
  useAppStore.setState({ sessions: [], flushAgentSteerQueue })
  reconnectToOriginalHost()
  consumers.push(state().observeTimeline(presentationId, original.control))

  try {
    await vi.waitFor(() => expect(batch).toHaveBeenCalledExactlyOnceWith([source]))
    useAppStore.setState({ sessions, agentSteerQueues: { [presentationId]: originalQueue } })
    if (outcome === 'success') pending.resolve([{ source, issue: { code: 'ORIGINAL_HISTORY_UNAVAILABLE', message: 'Original history is unavailable' } }])
    else pending.reject(new Error('Original history transport is unavailable'))
    await pending.promise.catch(() => undefined)

    expect(state().sessions).toEqual(sessions)
    expect(reportError).not.toHaveBeenCalled()
    expect(history()).toBeUndefined()
    expect(state().agentSteerQueues[presentationId]).toBe(originalQueue)
    expect(flushAgentSteerQueue).not.toHaveBeenCalled()
  } finally {
    pending.resolve([])
    await pending.promise.catch(() => undefined)
  }
})

it.each([
  { changed: 'Host', outcome: 'success', next: session('new-host') },
  { changed: 'Host', outcome: 'failure', next: session('new-host') },
  { changed: 'original Session', outcome: 'success', next: session('original-host', 'new-agent') },
  { changed: 'original Session', outcome: 'failure', next: session('original-host', 'new-agent') }
])('starts the replacement $changed read immediately and keeps it after the old $outcome settles', async ({ outcome, next }) => {
  const original = session()
  const oldHistory = snapshot(original.control.agentSessionId, 9, 'old-history')
  const newHistory = snapshot(next.control.agentSessionId, 1, 'new-history')
  const first = pendingHistory(), second = pendingHistory()
  const timeline = vi.spyOn(api.sessions, 'timeline').mockResolvedValue(newHistory)
    .mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
  const reportError = vi.spyOn(state(), 'reportError')
  useAppStore.setState({ sessions: [original] })
  const oldRead = observe()
  useAppStore.setState({ sessions: [next] })
  const newRead = observe()

  try {
    expect(timeline.mock.calls).toEqual([[original.control], [next.control]])
    if (outcome === 'failure') first.reject(new Error('Original history is unavailable'))
    else first.resolve(oldHistory)
    await oldRead
    expect(history()).toBeUndefined()
    expect(reportError).not.toHaveBeenCalled()

    const joinedRead = observe()
    expect(timeline).toHaveBeenCalledTimes(2)
    second.resolve(newHistory)
    await Promise.all([newRead, joinedRead])
    expect(history()).toEqual(newHistory)
  } finally {
    first.resolve(oldHistory)
    second.resolve(newHistory)
    await Promise.all([oldRead, newRead])
  }
})

it('rejects a retired read when the same original source is selected again with a new read', async () => {
  const original = session(), other = session('other-host')
  const first = pendingHistory(), second = pendingHistory(), third = pendingHistory()
  const oldHistory = snapshot(original.control.agentSessionId, 9, 'old-history')
  const newHistory = snapshot(original.control.agentSessionId, 1, 'current-history')
  vi.spyOn(api.sessions, 'timeline').mockResolvedValue(newHistory)
    .mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise).mockReturnValueOnce(third.promise)
  useAppStore.setState({ sessions: [original] })
  const oldRead = observe()
  useAppStore.setState({ sessions: [other] })
  const intermediateRead = observe()
  useAppStore.setState({ sessions: [original] })
  const newRead = observe()

  try {
    first.resolve(oldHistory)
    second.resolve(oldHistory)
    await Promise.all([oldRead, intermediateRead])
    expect(history()).toBeUndefined()
    third.resolve(newHistory)
    await newRead
    expect(history()).toEqual(newHistory)
  } finally {
    first.resolve(oldHistory)
    second.resolve(oldHistory)
    third.resolve(newHistory)
    await Promise.all([oldRead, intermediateRead, newRead])
  }
})

it('releases the old observation when the actual Renderer subscription is disposed', async () => {
  vi.spyOn(useAppStore.persist, 'hasHydrated').mockReturnValue(true)
  vi.spyOn(api.sessions, 'snapshot').mockResolvedValue({ sessions: [], recoveryCandidates: [] })
  const dispose = await state().initialize()
  const original = session(), { agentSessionId } = original.control
  const oldHistory = snapshot(agentSessionId, 9, 'old-observation'), newHistory = snapshot(agentSessionId, 1, 'new-observation')
  const first = pendingHistory(), second = pendingHistory()
  const timeline = vi.spyOn(api.sessions, 'timeline').mockResolvedValue(newHistory)
    .mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
  useAppStore.setState({ sessions: [original] })
  const oldRead = observe()
  dispose()
  const newRead = observe()

  try {
    expect(timeline.mock.calls).toEqual([[original.control], [original.control]])
    first.resolve(oldHistory)
    await oldRead
    expect(history()).toBeUndefined()
    second.resolve(newHistory)
    await newRead
    expect(history()).toEqual(newHistory)
  } finally {
    first.resolve(oldHistory)
    second.resolve(newHistory)
    await Promise.all([oldRead, newRead])
  }
})

it.each(['success', 'failure'] as const)('keeps the current Run notice when the original read ends in %s', async outcome => {
  const original = session(), next = session(original.hostId, original.control.agentSessionId, 'new-run')
  const currentNotice = { run: next.control.run, code: 'CURRENT_RUN_HISTORY_NOTICE', message: 'Current Run history observation is unconfirmed' }
  const retained = snapshot(original.control.agentSessionId, 2, 'retained-original-history')
  const pending = pendingHistory()
  const timeline = vi.spyOn(api.sessions, 'timeline').mockReturnValue(pending.promise)
  const reportError = vi.spyOn(state(), 'reportError')
  useAppStore.setState({ sessions: [original] })
  const originalRead = observe()
  useAppStore.setState({ sessions: [{ ...next, timelineObservation: currentNotice }] })
  const joinedRead = observe()

  if (outcome === 'success') pending.resolve(retained)
  else pending.reject(new Error('Retired Run history error'))
  await Promise.all([originalRead, joinedRead])
  expect(timeline.mock.calls).toEqual([[original.control]])
  expect(history()).toEqual(outcome === 'success' ? retained : undefined)
  expect(state().sessions).toEqual([{ ...next, timelineObservation: currentNotice }])
  expect(reportError).not.toHaveBeenCalled()
})

it.each([
  { changed: 'original Session', next: session('original-host', 'new-agent'), sourceHostId: 'original-runtime' },
  { changed: 'confirmed Host', next: session('new-host'), sourceHostId: 'new-runtime' }
])('accepts the $changed history despite a higher revision cached under the same presentation', async ({ next, sourceHostId }) => {
  const original = session()
  const oldHistory = { ...snapshot(original.control.agentSessionId, 9, 'old-history'), sourceHostId: 'original-runtime' }
  const newHistory = { ...snapshot(next.control.agentSessionId, 1, 'new-history'), sourceHostId }
  vi.spyOn(api.sessions, 'timeline').mockResolvedValueOnce(oldHistory).mockResolvedValueOnce(newHistory)
  useAppStore.setState({ sessions: [original] })
  await observe()
  expect(history()).toEqual(oldHistory)

  useAppStore.setState({ sessions: [next] })
  await observe()
  expect(history()).toEqual(newHistory)
})

it.each(['original-runtime', undefined])('retains the higher revision when its source Host %s agrees or is unknown', async sourceHostId => {
  const original = session(), { agentSessionId } = original.control
  const cached = { ...snapshot(agentSessionId, 9, 'newer-history'), ...(sourceHostId ? { sourceHostId } : {}) }
  const older = { ...snapshot(agentSessionId, 1, 'older-history'), sourceHostId: 'original-runtime' }
  vi.spyOn(api.sessions, 'timeline').mockResolvedValue(older)
  useAppStore.setState({ sessions: [original], timelines: { [presentationId]: cached } })

  await observe()
  expect(history()).toBe(cached)
})

it.each(['success', 'failure'] as const)('lets an actual Runtime gap reconcile after the reader closes and the first observation ends in %s', async outcome => {
  const original = session(), { agentSessionId, hostId, run } = original.control
  const queue = [
    { operationId: 'captured', runId: run.runId, text: 'Captured intent', status: 'queued' as const },
    { operationId: 'queued', runId: run.runId, text: 'Queued intent', status: 'queued' as const }
  ]
  const retained = snapshot(agentSessionId, 3, 'prompt:captured')
  const flushAgentSteerQueue = vi.fn().mockResolvedValue(undefined)
  const first = pendingHistory(), trailing = pendingHistory()
  const timeline = vi.spyOn(api.sessions, 'timeline').mockResolvedValue(retained)
    .mockReturnValueOnce(first.promise).mockReturnValueOnce(trailing.promise)
  useAppStore.setState({ sessions: [original], agentSteerQueues: { [presentationId]: queue }, flushAgentSteerQueue })
  const close = state().observeTimeline(presentationId, original.control)
  consumers.push(close)
  const observation = observe()
  const gapItem: AgentTimelineItem = { ...retained.items[0]!, id: 'missing-captured-page' }
  state().applyEvent({ type: 'core', hostId, event: { type: 'agent-timeline', agentSessionId, sourceHostId: hostId,
    revision: 3, mutation: { type: 'append', agentSessionId, item: gapItem }, evidence: { source: 'user', observedAt: 3, run } } })

  try {
    expect(timeline).toHaveBeenCalledTimes(1)
    close()
    if (outcome === 'success') first.resolve(retained)
    else first.reject(new Error('Current Run history is temporarily unavailable'))
    await vi.waitFor(() => expect(timeline).toHaveBeenCalledTimes(2))
    expect(history()).toEqual(outcome === 'success' ? retained : undefined)
    if (outcome === 'failure') expect(state().errorNoticeContext?.subject).toEqual(original.control)
    expect(state().agentSteerQueues[presentationId]).toBe(queue)
    expect(flushAgentSteerQueue).not.toHaveBeenCalled()

    trailing.resolve(retained)
    await observation
    expect(state().agentSteerQueues[presentationId]).toEqual(queue.slice(1))
    expect(flushAgentSteerQueue).toHaveBeenCalledExactlyOnceWith(presentationId)
    expect(state().sessions[0]?.control).toBe(original.control)
  } finally {
    first.resolve(retained)
    trailing.resolve(retained)
    await observation
  }
})

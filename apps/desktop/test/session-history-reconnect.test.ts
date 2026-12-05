// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { conversationRevision } from '@agentmux/core/conversation'
import type { AgentTimelineSnapshot, RuntimeEvent, RuntimeSnapshot, SessionHistoryReference, SessionTimelineObservation } from '../src/shared/contracts'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { composerConfig, composerSession } from './helpers/composer-dom-fixture'

const initial = useAppStore.getState()
const consumers: Array<() => void> = []
const config = { ...composerConfig, hosts: [...composerConfig.hosts,
  { id: 'remote', kind: 'ssh' as const, label: 'Remote Host', hostname: 'remote.invalid' },
  { id: 'neighbor', kind: 'ssh' as const, label: 'Neighbor Host', hostname: 'neighbor.invalid' }] }

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}

function agent(id: string, hostId = 'local', sourceId = id) {
  const session = composerSession(id)
  return { ...session, hostId, control: { ...session.control, hostId, agentSessionId: sourceId } }
}

function timeline(source: SessionHistoryReference, content = `Recorded history on ${source.hostId}`): AgentTimelineSnapshot {
  return { agentSessionId: source.agentSessionId, revision: 1, items: [{
    agentSessionId: source.agentSessionId, id: 'original-reply', kind: 'assistant_message', status: 'complete',
    source: 'native-hook', title: 'Reply', content, createdAt: 1, updatedAt: 1
  }] }
}

function observe(session: ReturnType<typeof agent>, previouslyRead = false) {
  if (previouslyRead) {
    useAppStore.setState(state => ({ timelines: { ...state.timelines,
      [session.id]: { agentSessionId: session.control.agentSessionId, revision: 0, items: [] } } }))
  }
  const release = useAppStore.getState().observeTimeline(session.id, session.control)
  consumers.push(release)
  return release
}

function restore(hostId: string) {
  useAppStore.getState().applyEvent({ type: 'core', hostId, event: { type: 'connection-state', state: 'restored',
    observationOrigin: { kind: 'runtime-connection', boundary: 'consumer-core' }, evidence: { source: 'run-process', observedAt: 20 } } })
}

function observeUnknown(session: ReturnType<typeof agent>) {
  useAppStore.getState().applyEvent({ type: 'core', hostId: session.hostId, event: { type: 'agent-status', state: 'working',
    agentSessionId: session.control.agentSessionId, evidence: { source: 'native-hook', run: session.control.run, observedAt: 20 } } })
}

function historyGap(original: ReturnType<typeof agent>, revision: number, item = timeline(original.control).items[0]!) {
  useAppStore.getState().applyEvent({ type: 'core', hostId: original.hostId, event: { type: 'agent-timeline',
    agentSessionId: original.control.agentSessionId, sourceHostId: original.hostId, revision,
    mutation: { type: 'append', agentSessionId: original.control.agentSessionId, item },
    stream: { epoch: 'original-timeline', sequence: revision, revision, origin: 'beginning', gaps: [] },
    position: { id: item.id, sequence: revision, firstSequence: revision, revision: conversationRevision(item) },
    evidence: { source: 'native-hook', observedAt: revision, run: original.control.run } } })
}

function harness(sessions: RuntimeSnapshot['sessions']) {
  useAppStore.setState({ config, sessions, timelines: {}, tabs: {}, layouts: {}, agentSteerQueues: {}, pendingAgentLaunches: {}, errorNoticeContext: null })
  const value: RuntimeSnapshot = { sessions, recoveryCandidates: [] }
  const snapshot = vi.spyOn(api.sessions, 'snapshot').mockResolvedValue(value)
  const histories = vi.spyOn(api.sessions, 'timelineObservations').mockImplementation(async sources =>
    sources.map(source => ({ source, timeline: timeline(source) })))
  vi.spyOn(api.sessions, 'nameMetadata').mockResolvedValue({ sessionNameMetadata: [] })
  const reconciled = vi.spyOn(api.sessions, 'syncRuntimeBindings').mockResolvedValue([])
  return { snapshot, histories, reconciled, value }
}

afterEach(() => {
  for (const release of consumers.splice(0)) release()
  useAppStore.setState(initial, true)
  vi.restoreAllMocks()
})

it('restoring one Host repairs only its observed original timeline, including an aliased Session', async () => {
  const original = agent('saved-alias', 'local', 'canonical-local'), sameHost = agent('local-peer')
  const unrelated = agent('remote-agent', 'remote', 'canonical-local')
  const { histories, reconciled } = harness([original, sameHost, unrelated])
  const retained = timeline(unrelated.control, 'Original remote history')
  useAppStore.setState({ timelines: { [unrelated.id]: retained } })
  observe(original, true)

  restore(original.hostId)

  await vi.waitFor(() => expect(reconciled).toHaveBeenCalledOnce())
  await vi.waitFor(() => expect(useAppStore.getState().timelines[original.id]).toEqual(timeline(original.control)))
  expect(histories.mock.calls).toEqual([[
    [{ hostId: 'local', agentSessionId: 'canonical-local' }]
  ]])
  expect(useAppStore.getState().timelines[sameHost.id]).toBeUndefined()
  expect(useAppStore.getState().timelines[unrelated.id]).toBe(retained)
})

it('discovers membership without reading history until an exact consumer opens it', async () => {
  const existing = agent('existing'), remote = agent('existing-remote', 'remote'), discovered = agent('new-original')
  const { value, snapshot, histories } = harness([existing, remote])
  const read = vi.spyOn(api.sessions, 'timeline').mockResolvedValue(timeline(discovered.control))
  snapshot.mockResolvedValue({ ...value, sessions: [...value.sessions, discovered] })

  observeUnknown(discovered)

  await vi.waitFor(() => expect(useAppStore.getState().sessions.map(session => session.id)).toEqual([existing.id, remote.id, discovered.id]))
  expect(histories).not.toHaveBeenCalled()
  expect(read).not.toHaveBeenCalled()

  observe(discovered)
  await vi.waitFor(() => expect(useAppStore.getState().timelines[discovered.id]).toEqual(timeline(discovered.control)))
  expect(read).toHaveBeenCalledExactlyOnceWith(discovered.control)
})

it('keeps a cold gap by exact source without pulling background histories', async () => {
  const cold = Array.from({ length: 64 }, (_, index) => agent(`cold-${index}`))
  const target = cold[20]!, sibling = agent('remote-same-canonical-id', 'remote', target.control.agentSessionId)
  const { histories, reconciled } = harness([...cold, sibling])
  const accepted = timeline(target.control, 'Previously read original result')
  const recovered = { ...timeline(target.control, 'The quiet source after its gap'), revision: 20 }
  const read = vi.spyOn(api.sessions, 'timeline').mockResolvedValue(recovered)
  useAppStore.setState({ timelines: { [target.id]: accepted }, agentComposerDrafts: { [target.id]: 'Original unsent draft' } })

  for (const source of [...cold, sibling]) historyGap(source, 20)
  restore(sibling.hostId)
  await vi.waitFor(() => expect(reconciled).toHaveBeenCalledOnce())
  expect(histories).not.toHaveBeenCalled()
  expect(read).not.toHaveBeenCalled()
  expect(useAppStore.getState().timelines[target.id]).toBe(accepted)

  observe(target)
  await vi.waitFor(() => expect(useAppStore.getState().timelines[target.id]).toEqual(recovered))
  expect(read).toHaveBeenCalledExactlyOnceWith(target.control)
  expect(Object.keys(useAppStore.getState().timelines)).toEqual([target.id])
  expect(useAppStore.getState().agentComposerDrafts[target.id]).toBe('Original unsent draft')
})

it('rechecks a previously read Session on reveal after its Host reconnected while hidden', async () => {
  const original = agent('hidden-on-reconnect'), { histories, reconciled } = harness([original])
  const held = timeline(original.control, 'Original accepted history')
  const reopened = { ...timeline(original.control, 'After reconnect'), revision: 2 }
  const read = vi.spyOn(api.sessions, 'timeline').mockResolvedValueOnce(held).mockResolvedValue(reopened)
  const hide = useAppStore.getState().observeTimeline(original.id, original.control)
  await vi.waitFor(() => expect(useAppStore.getState().timelines[original.id]).toEqual(held))
  hide()
  read.mockClear()

  restore(original.hostId)
  await vi.waitFor(() => expect(reconciled).toHaveBeenCalledOnce())
  expect(histories).not.toHaveBeenCalled()
  expect(read).not.toHaveBeenCalled()
  expect(useAppStore.getState().timelines[original.id]).toMatchObject({ bodyAvailable: false })
  expect(useAppStore.getState().timelines[original.id]?.items[0]?.content).toBeUndefined()

  observe(original)
  await vi.waitFor(() => expect(useAppStore.getState().timelines[original.id]).toEqual(reopened))
  expect(read).toHaveBeenCalledExactlyOnceWith(original.control)
})

it('keeps a failed demand visible on its original Run and keeps the reader retryable', async () => {
  const original = agent('failed-observation')
  harness([original])
  const accepted = timeline(original.control)
  const read = vi.spyOn(api.sessions, 'timeline').mockRejectedValueOnce(Error('Original history owner is busy')).mockResolvedValue(accepted)
  const hide = useAppStore.getState().observeTimeline(original.id, original.control)
  try {
    await vi.waitFor(() => expect(useAppStore.getState().sessions[0]).toMatchObject({ control: original.control, processState: 'running',
      timelineObservation: { run: original.control.run, message: 'Original history owner is busy' } }))
  } finally { hide() }
  observe(original)
  expect(read).toHaveBeenCalledOnce()

  await useAppStore.getState().resyncTimeline(original.id, { observationOnly: true })
  expect(useAppStore.getState().timelines[original.id]).toEqual(accepted)
  expect(useAppStore.getState().sessions[0]).not.toHaveProperty('timelineObservation')
})

it('opens an already identified source while its membership read is still pending', async () => {
  const original = agent('open-during-membership'), { value, snapshot, histories, reconciled } = harness([original])
  const pending = deferred<RuntimeSnapshot>()
  snapshot.mockReturnValueOnce(pending.promise)
  const accepted = timeline(original.control)
  const read = vi.spyOn(api.sessions, 'timeline').mockResolvedValue(accepted)

  restore(original.hostId)
  observe(original)
  try {
    await vi.waitFor(() => expect(useAppStore.getState().timelines[original.id]).toEqual(accepted))
    expect(read).toHaveBeenCalledExactlyOnceWith(original.control)
    expect(reconciled).not.toHaveBeenCalled()
  } finally { pending.resolve(value) }
  await vi.waitFor(() => expect(reconciled).toHaveBeenCalledOnce())
  expect(histories).not.toHaveBeenCalled()

  useAppStore.setState({ timelines: {} })
  observe(original)
  await vi.waitFor(() => expect(useAppStore.getState().timelines[original.id]).toEqual(accepted))
  expect(read).toHaveBeenCalledTimes(2)
})

it('keeps established placement-only members without reading their histories', async () => {
  const known = { ...agent('bound'), toolExecution: {
    bindingId: 'original-binding', resourceHostId: 'remote', resourceRuntimeId: 'original-remote-runtime', workspacePath: '/source/project'
  } }
  const idle = agent('idle-remote', 'remote')
  const { value, snapshot, histories } = harness([known, idle])
  const placed = { ...known, workPlacement: { agentHostId: 'local', resourceHostId: 'neighbor' } }
  snapshot.mockResolvedValue({ ...value, sessions: [placed, idle] })

  useAppStore.getState().setConfig({ ...config, hosts: config.hosts.filter(host => host.id !== 'remote') })

  await vi.waitFor(() => expect(useAppStore.getState().sessions[0]).toMatchObject({ workPlacement: placed.workPlacement, control: known.control }))
  expect(snapshot).toHaveBeenCalled()
  expect(histories).not.toHaveBeenCalled()
})

it('uses the original captured receipt to settle the exact frozen input during placement reconciliation', async () => {
  const original = { ...agent('submitted'), toolExecution: { bindingId: 'original-binding', resourceHostId: 'remote',
    resourceRuntimeId: 'original-remote-runtime', workspacePath: '/source/project' } }
  const queued = agent('unsent', 'neighbor')
  const { histories } = harness([original, queued])
  const operationId = 'original-input'
  useAppStore.setState({ agentSteerQueues: {
    [original.id]: [{ operationId, text: 'Originally submitted input', status: 'deferred', awaitingExplicitSend: true,
      promptCondition: { expectedRun: original.control.run, afterSubmissionId: null } }],
    [queued.id]: [{ operationId: 'unsent-input', text: 'Unsent input', status: 'queued', awaitingExplicitSend: true, promptCondition: null }]
  } })
  histories.mockImplementation(async sources => sources.map(source => ({ source, timeline: {
    ...timeline(source), items: [{ ...timeline(source).items[0]!, id: `prompt:${operationId}`, kind: 'user_message' }]
  } })))

  useAppStore.getState().setConfig({ ...config, hosts: config.hosts.filter(host => host.id !== 'remote') })

  await vi.waitFor(() => expect(useAppStore.getState().agentSteerQueues[original.id]).toBeUndefined())
  expect(histories).toHaveBeenCalledExactlyOnceWith([{ hostId: original.hostId, agentSessionId: original.id }])
  expect(useAppStore.getState().agentSteerQueues[queued.id]).toHaveLength(1)
})

it('publishes confirmed work through partial and overflow cuts and retains the later restored Host', async () => {
  const local = agent('local-original'), remote = agent('remote-original', 'remote'), untouched = agent('unaffected', 'neighbor')
  const { snapshot, histories, value } = harness([local, remote, untouched])
  const partial = deferred<RuntimeSnapshot>(), complete = deferred<RuntimeSnapshot>()
  snapshot.mockReturnValueOnce(partial.promise).mockReturnValueOnce(complete.promise)
  observe(local, true)
  observe(remote, true)

  restore(local.hostId)
  restore(remote.hostId)
  for (let index = 0; index < 257; index++) {
    const output: RuntimeEvent = { type: 'core', hostId: local.hostId, event: {
      type: 'terminal-output', run: local.control.run, dataBytes: new Uint8Array([65]),
      evidence: { source: 'run-process', run: local.control.run, observedAt: 20, outputByteRange: { startByte: index, endByte: index + 1 } }
    } }
    useAppStore.getState().applyEvent(output)
  }
  partial.resolve({ ...value, sessions: [local, untouched], runtimeEndpointWarnings: [{ hostId: remote.hostId,
    step: 'Reading Runtime state', code: 'RUNTIME_UNAVAILABLE', message: 'Original Runtime unavailable', recovery: 'Retry its connection' }] })

  await vi.waitFor(() => expect(useAppStore.getState().timelines[local.id]).toEqual(timeline(local.control)))
  await vi.waitFor(() => expect(snapshot.mock.calls.length).toBeGreaterThanOrEqual(2))
  expect(histories).toHaveBeenCalledExactlyOnceWith([{ hostId: local.hostId, agentSessionId: local.id }])
  expect(useAppStore.getState().timelines[remote.id]?.revision).toBe(0)

  complete.resolve(value)
  await vi.waitFor(() => expect(useAppStore.getState().timelines[remote.id]).toEqual(timeline(remote.control)))
  expect(histories.mock.calls).toEqual([
    [[{ hostId: local.hostId, agentSessionId: local.id }]], [[{ hostId: remote.hostId, agentSessionId: remote.id }]]
  ])
})

it('admits history returned by one Host while another Host is still reading', async () => {
  const fast = agent('fast-member'), slow = agent('slow-member', 'remote')
  const { snapshot, histories } = harness([])
  snapshot.mockResolvedValue({ sessions: [fast, slow], recoveryCandidates: [] })
  observe(fast)
  observe(slow)
  const waiting = deferred<SessionTimelineObservation[]>()
  histories.mockImplementation(sources => sources.some(source => source.hostId === slow.hostId) ? waiting.promise
    : Promise.resolve(sources.map(source => ({ source, timeline: timeline(source) }))))

  restore(fast.hostId)
  restore(slow.hostId)

  try {
    await vi.waitFor(() => expect(useAppStore.getState().timelines[fast.id]).toEqual(timeline(fast.control)))
    await vi.waitFor(() => expect(histories).toHaveBeenCalledTimes(2))
    expect(useAppStore.getState().timelines[slow.id]).toBeUndefined()
  } finally {
    waiting.resolve([{ source: slow.control, timeline: timeline(slow.control) }])
  }
  await vi.waitFor(() => expect(useAppStore.getState().timelines[slow.id]).toEqual(timeline(slow.control)))
})

it('coalesces a reconnect with an exact in-flight observation and still checks the newer history', async () => {
  const original = agent('observed-original', 'local', 'original-session')
  const { histories, reconciled } = harness([original])
  const pending = deferred<AgentTimelineSnapshot>()
  const newer = { ...timeline(original.control, 'History recovered after reconnect'), revision: 2 }
  const history = vi.spyOn(api.sessions, 'timeline').mockReturnValueOnce(pending.promise).mockResolvedValue(newer)

  const observation = useAppStore.getState().resyncTimeline(original.id, { observationOnly: true })
  observe(original)
  restore(original.hostId)
  try {
    await vi.waitFor(() => expect(reconciled).toHaveBeenCalledOnce())
    expect(histories).not.toHaveBeenCalled()
    expect(history).toHaveBeenCalledExactlyOnceWith(original.control)
  } finally {
    pending.resolve(timeline(original.control, 'History before reconnect'))
    await observation
  }
  expect(history.mock.calls).toEqual([[original.control], [original.control]])
  expect(useAppStore.getState().timelines[original.id]).toEqual(newer)
})

it.each(['reader', 'explicit refresh'] as const)('skips the reconnect follow-up when the in-flight history loses its last reader after a $0 starts it', async initialRead => {
  const original = agent('observed-before-close', 'local', 'exact-session-before-close')
  const { histories, reconciled } = harness([original])
  const pending = deferred<AgentTimelineSnapshot>()
  const earlier = timeline(original.control, 'The original in-flight history')
  const newer = { ...timeline(original.control, 'The exact saved history after reconnect'), revision: 2 }
  const history = vi.spyOn(api.sessions, 'timeline').mockReturnValueOnce(pending.promise).mockResolvedValue(newer)
  if (initialRead === 'explicit refresh') void useAppStore.getState().resyncTimeline(original.id, { observationOnly: true })
  const close = useAppStore.getState().observeTimeline(original.id, original.control)
  consumers.push(close)
  const observation = useAppStore.getState().resyncTimeline(original.id, { observationOnly: true })

  restore(original.hostId)
  try {
    await vi.waitFor(() => expect(reconciled).toHaveBeenCalledOnce())
    expect(histories).not.toHaveBeenCalled()
    close()
    pending.resolve(earlier)
    await observation
    expect(history, 'reconnect must not re-read after the last reader closes').toHaveBeenCalledExactlyOnceWith(original.control)
    expect(useAppStore.getState().timelines[original.id]).toEqual(initialRead === 'reader' ? undefined : earlier)

    observe(original)
    await vi.waitFor(() => expect(useAppStore.getState().timelines[original.id]).toEqual(newer))
    expect(history.mock.calls).toEqual([[original.control], [original.control]])
  } finally {
    pending.resolve(newer)
    await observation
  }
})

it('uses one exact read when the same cut has a reconnect and a timeline gap', async () => {
  const original = agent('buffered-original')
  const { histories } = harness([original])
  observe(original, true)
  const first = timeline(original.control)
  const item = { ...first.items[0]!, id: 'buffered-reply', content: 'After the missing revision' }
  const page = { ...first, items: [...first.items, item], revision: 2 }
  const history = vi.spyOn(api.sessions, 'timeline').mockResolvedValue(page)

  restore(original.hostId)
  historyGap(original, 2, item)

  await vi.waitFor(() => expect(useAppStore.getState().timelines[original.id]).toEqual(page))
  expect(history).toHaveBeenCalledExactlyOnceWith(original.control)
  expect(histories).not.toHaveBeenCalled()
})

it('preserves the newer exact Host history when an older reconnect result returns later', async () => {
  const original = agent('reconnected-twice')
  const { histories } = harness([original])
  observe(original, true)
  const pending = deferred<SessionTimelineObservation[]>()
  histories.mockReturnValueOnce(pending.promise)

  restore(original.hostId)
  await vi.waitFor(() => expect(histories).toHaveBeenCalledOnce())
  restore(original.hostId)

  try {
    await vi.waitFor(() => expect(useAppStore.getState().timelines[original.id]).toEqual(timeline(original.control)))
    expect(histories).toHaveBeenCalledTimes(2)
  } finally {
    pending.resolve([{ source: original.control, timeline: timeline(original.control, 'Older history at the same revision') }])
    await pending.promise
  }
  expect(useAppStore.getState().timelines[original.id]).toEqual(timeline(original.control))
})

it.each(['failure', 'equal revision', 'higher revision', 'previous source'] as const)(
  'keeps a newer independent read while publishing a late batch %s to its own aliases', async outcome => {
    const first = agent('visible', 'local', 'original'), sibling = agent('second-slot', 'local', 'original')
    const { histories } = harness([first, sibling])
    observe(first, true)
    observe(sibling, true)
    const pending = deferred<SessionTimelineObservation[]>()
    histories.mockReturnValueOnce(pending.promise)
    restore(first.hostId)
    await vi.waitFor(() => expect(histories).toHaveBeenCalledOnce())
    const fresh = timeline(first.control, 'Foreground result')
    vi.spyOn(api.sessions, 'timeline').mockResolvedValue(fresh)
    const late = { ...timeline(first.control, 'Batch result'), revision: outcome === 'equal revision' ? 1 : 2,
      ...(outcome === 'previous source' ? { sourceHostId: 'previous-owner' } : {}) }
    try {
      await useAppStore.getState().resyncTimeline(first.id, { observationOnly: true })
    } finally {
      pending.resolve([outcome === 'failure'
        ? { source: first.control, issue: { code: 'HISTORY_UNAVAILABLE', message: 'Older read failed' } }
        : { source: first.control, timeline: late }])
      await pending.promise
    }
    const state = useAppStore.getState()
    expect(state.timelines[first.id]).toEqual(outcome === 'higher revision' ? late : fresh)
    expect(state.sessions.find(s => s.id === first.id)).not.toHaveProperty('timelineObservation')
    if (outcome === 'failure') expect(state.sessions.find(s => s.id === sibling.id))
      .toHaveProperty('timelineObservation.code', 'HISTORY_UNAVAILABLE')
    else expect(state.timelines[sibling.id]).toEqual(late)
  })

it.for([1, 32])('keeps late membership bodies only for current consumers after %i background receipts settle', async (count, { task }) => {
  const cold = Array.from({ length: count }, (_, index) => agent(`settled-${index}`))
  const visible = agent('opened-during-read'), pending = agent('still-awaiting-receipt')
  const sessions = [...cold, visible, pending]
  const { histories } = harness(sessions)
  const read = vi.spyOn(api.sessions, 'timeline').mockImplementation(async source => timeline(source, 'Reopened'))
  const delayed = deferred<SessionTimelineObservation[]>()
  histories.mockReturnValueOnce(delayed.promise)
  const receipt = (target: typeof visible) => ({
    ...timeline(target.control).items[0]!, id: `prompt:input-${target.id}`, kind: 'user_message' as const
  })
  useAppStore.setState({ agentSteerQueues: Object.fromEntries(sessions.map(target => [target.id, [{
    operationId: `input-${target.id}`, text: 'Submitted', status: 'deferred' as const, awaitingExplicitSend: true,
    promptCondition: { expectedRun: target.control.run, afterSubmissionId: null }
  }]])) })

  restore(visible.hostId)
  await vi.waitFor(() => expect(histories.mock.calls[0]?.[0]).toHaveLength(sessions.length))
  observe(visible)
  for (const target of [...cold, visible]) historyGap(target, 1, receipt(target))
  await vi.waitFor(() => expect(Object.keys(useAppStore.getState().agentSteerQueues)).toEqual([pending.id]))
  const before = useAppStore.getState().timelines
  expect(cold.every(target => before[target.id]?.bodyAvailable === false)).toBe(true)

  let materialized = 0
  delayed.resolve(sessions.map(target => {
    const body = timeline(target.control)
    return { source: target.control, timeline: { ...body, revision: 2,
      get items() { if (target !== pending && target !== visible) materialized++; return [receipt(target), ...body.items] } } }
  }))
  await vi.waitFor(() => expect(useAppStore.getState().agentSteerQueues).toEqual({}))
  const state = useAppStore.getState()
  expect(state.timelines[visible.id]?.items[1]?.content).toBe('Recorded history on local')
  expect(materialized).toBe(0)
  expect(cold.every(target => state.timelines[target.id] === before[target.id])).toBe(true)
  expect(histories).toHaveBeenCalledOnce()
  expect(read).not.toHaveBeenCalled()

  observe(cold[0]!)
  await vi.waitFor(() => expect(useAppStore.getState().timelines[cold[0]!.id]?.items[0]?.content).toBe('Reopened'))
  expect(read).toHaveBeenCalledExactlyOnceWith(cold[0]!.control)
  Object.assign(task.meta, { benchmark: { [`settled-${count}`]: {
    settled: count, coldItemReads: materialized, batchRequests: histories.mock.calls.length, reopenRequests: read.mock.calls.length
  } } })
})

it.each(['history', 'source failure', 'transport failure'] as const)(
  'keeps the new Run’s notice and input when a reader takes over an in-flight batch with %s', async outcome => {
    const original = agent('handoff'), peer = agent('unchanged')
    const { histories } = harness([original, peer])
    const pending = deferred<SessionTimelineObservation[]>()
    histories.mockReturnValueOnce(pending.promise)
    const release = observe(original, true)
    observe(peer, true)
    restore(original.hostId)
    await vi.waitFor(() => expect(histories.mock.calls[0]?.[0]).toHaveLength(2))

    const run = { runId: 'next-run' }
    const notice = { run, code: 'CURRENT_RUN_NOTICE', message: 'Current observation pending' }
    const next = { ...original, control: { ...original.control, run }, timelineObservation: notice }
    // An unsent input cannot keep the body alive. Only the new reader can.
    const queue = [{ operationId: 'captured', text: 'New input', status: 'queued' as const,
      runId: run.runId, awaitingExplicitSend: true as const, promptCondition: null }]
    useAppStore.setState({ sessions: [next, peer], agentSteerQueues: { [next.id]: queue } })
    observe(next)
    release()

    const body = timeline(original.control)
    const recorded = { ...body, items: [{ ...body.items[0]!, kind: 'user_message' as const, id: 'prompt:captured' }] }
    const issue = { code: 'HISTORY_UNAVAILABLE', message: 'Previous read failed' }
    if (outcome === 'transport failure') pending.reject(new Error(issue.message))
    else pending.resolve(outcome === 'history'
      ? [{ source: original.control, timeline: recorded }, { source: peer.control, timeline: timeline(peer.control) }]
      : [{ source: original.control, issue }, { source: peer.control, issue }])

    // The unchanged peer proves the batch reached the Store, including on failure.
    await vi.waitFor(() => {
      const state = useAppStore.getState()
      if (outcome === 'history') expect(state.timelines[peer.id]).toEqual(timeline(peer.control))
      else expect(state.sessions.find(s => s.id === peer.id)).toHaveProperty('timelineObservation.code',
        outcome === 'source failure' ? issue.code : 'TIMELINE_OBSERVATION_FAILED')
    })
    const state = useAppStore.getState()
    if (outcome === 'history') expect(state.timelines[next.id]).toEqual(recorded)
    expect(state.sessions.find(s => s.id === next.id)).toMatchObject({ control: next.control, timelineObservation: notice })
    expect(state.agentSteerQueues[next.id]).toEqual(queue)
  })

it('reports a failed membership batch only to consumers still waiting for it', async () => {
  const settled = agent('settled-before-failure'), visible = agent('visible-during-failure')
  const { histories } = harness([settled, visible])
  const delayed = deferred<SessionTimelineObservation[]>()
  histories.mockReturnValueOnce(delayed.promise.then(() => { throw new Error('Batch unavailable') }))
  useAppStore.setState({ agentSteerQueues: { [settled.id]: [{
    operationId: 'submitted', text: 'Submitted', status: 'deferred', awaitingExplicitSend: true,
    promptCondition: { expectedRun: settled.control.run, afterSubmissionId: null }
  }], [visible.id]: [{
    operationId: 'pending', text: 'Pending', status: 'deferred', awaitingExplicitSend: true,
    promptCondition: { expectedRun: visible.control.run, afterSubmissionId: null }
  }] } })
  restore(visible.hostId)
  await vi.waitFor(() => expect(histories.mock.calls[0]?.[0]).toHaveLength(2))
  observe(visible)
  historyGap(settled, 1, { ...timeline(settled.control).items[0]!, id: 'prompt:submitted', kind: 'user_message' })
  await vi.waitFor(() => expect(Object.keys(useAppStore.getState().agentSteerQueues)).toEqual([visible.id]))
  const published = new Set<string>()
  consumers.push(useAppStore.subscribe(state => {
    for (const session of state.sessions) if (session.kind === 'agent' && session.timelineObservation) published.add(session.id)
  }))
  delayed.resolve([])
  await vi.waitFor(() => expect(useAppStore.getState().sessions.find(s => s.id === visible.id))
    .toHaveProperty('timelineObservation.code', 'TIMELINE_OBSERVATION_FAILED'))
  expect([...published]).toEqual([visible.id])
})

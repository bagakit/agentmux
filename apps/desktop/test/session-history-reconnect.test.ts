// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { conversationRevision } from '@agentmux/core/conversation'
import type { AgentTimelineSnapshot, RuntimeEvent, RuntimeSnapshot, SessionHistoryReference, SessionTimelineObservation } from '../src/shared/contracts'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { composerConfig, composerSession } from './helpers/composer-dom-fixture'

const initial = useAppStore.getState()
const config = { ...composerConfig, hosts: [...composerConfig.hosts,
  { id: 'remote', kind: 'ssh' as const, label: 'Remote Host', hostname: 'remote.invalid' },
  { id: 'neighbor', kind: 'ssh' as const, label: 'Neighbor Host', hostname: 'neighbor.invalid' }] }

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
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

function restore(hostId: string) {
  useAppStore.getState().applyEvent({ type: 'core', hostId, event: { type: 'connection-state', state: 'restored',
    observationOrigin: { kind: 'runtime-connection', boundary: 'consumer-core' }, evidence: { source: 'run-process', observedAt: 20 } } })
}

function observeUnknown(session: ReturnType<typeof agent>) {
  useAppStore.getState().applyEvent({ type: 'core', hostId: session.hostId, event: { type: 'agent-status', state: 'working',
    agentSessionId: session.control.agentSessionId, evidence: { source: 'native-hook', run: session.control.run, observedAt: 20 } } })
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
  useAppStore.setState(initial, true)
  vi.restoreAllMocks()
})

it('restoring one Host repairs only its original timelines, including an aliased Session', async () => {
  const original = agent('saved-alias', 'local', 'canonical-local'), sameHost = agent('local-peer')
  const unrelated = agent('remote-agent', 'remote', 'canonical-local')
  const { histories, reconciled } = harness([original, sameHost, unrelated])
  const retained = timeline(unrelated.control, 'Original remote history')
  useAppStore.setState({ timelines: { [unrelated.id]: retained } })

  restore(original.hostId)

  await vi.waitFor(() => expect(reconciled).toHaveBeenCalledOnce())
  await vi.waitFor(() => expect(useAppStore.getState().timelines[original.id]).toEqual(timeline(original.control)))
  expect(histories.mock.calls).toEqual([[
    [{ hostId: 'local', agentSessionId: 'canonical-local' }, { hostId: 'local', agentSessionId: sameHost.id }]
  ]])
  expect(useAppStore.getState().timelines).toMatchObject({ [sameHost.id]: timeline(sameHost.control) })
  expect(useAppStore.getState().timelines[unrelated.id]).toBe(retained)
})

it('reads newly discovered membership without pulling other histories even on the same Host', async () => {
  const existing = agent('existing'), remote = agent('existing-remote', 'remote'), discovered = agent('new-original')
  const { value, snapshot, histories } = harness([existing, remote])
  snapshot.mockResolvedValue({ ...value, sessions: [...value.sessions, discovered] })

  observeUnknown(discovered)

  await vi.waitFor(() => expect(useAppStore.getState().timelines[discovered.id]).toEqual(timeline(discovered.control)))
  expect(histories).toHaveBeenCalledExactlyOnceWith([{ hostId: discovered.hostId, agentSessionId: discovered.id }])
  expect(useAppStore.getState().sessions.map(session => session.id)).toEqual([existing.id, remote.id, discovered.id])
})

it('keeps established placement-only members without reading their histories', async () => {
  const known = { ...agent('bound'), toolExecution: {
    bindingId: 'original-binding', resourceHostId: 'remote', resourceRuntimeId: 'original-remote-runtime', workspacePath: '/source/project'
  } }
  const idle = agent('idle-remote', 'remote')
  const { value, snapshot, histories, reconciled } = harness([known, idle])
  const placed = { ...known, workPlacement: { agentHostId: 'local', resourceHostId: 'neighbor' } }
  snapshot.mockResolvedValue({ ...value, sessions: [placed, idle] })

  useAppStore.getState().setConfig({ ...config, hosts: config.hosts.filter(host => host.id !== 'remote') })

  await vi.waitFor(() => expect(reconciled).toHaveBeenCalledOnce())
  expect(useAppStore.getState().sessions[0]).toMatchObject({ workPlacement: placed.workPlacement, control: known.control })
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
  await vi.waitFor(() => expect(snapshot).toHaveBeenCalledTimes(2))
  expect(histories).toHaveBeenCalledExactlyOnceWith([{ hostId: local.hostId, agentSessionId: local.id }])
  expect(useAppStore.getState().timelines[remote.id]).toBeUndefined()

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
  const waiting = deferred<SessionTimelineObservation[]>()
  histories.mockImplementation(sources => sources.some(source => source.hostId === slow.hostId) ? waiting.promise
    : Promise.resolve(sources.map(source => ({ source, timeline: timeline(source) }))))

  restore(fast.hostId)

  try {
    await vi.waitFor(() => expect(useAppStore.getState().timelines[fast.id]).toEqual(timeline(fast.control)))
    expect(histories).toHaveBeenCalledTimes(2)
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

it('uses one exact read when the same cut has a reconnect and a timeline gap', async () => {
  const original = agent('buffered-original')
  const { histories } = harness([original])
  const first = timeline(original.control)
  const item = { ...first.items[0]!, id: 'buffered-reply', content: 'After the missing revision' }
  const page = { ...first, items: [...first.items, item], revision: 2 }
  const history = vi.spyOn(api.sessions, 'timeline').mockResolvedValue(page)

  restore(original.hostId)
  useAppStore.getState().applyEvent({ type: 'core', hostId: original.hostId, event: { type: 'agent-timeline',
    agentSessionId: original.id, sourceHostId: original.hostId, revision: 2, mutation: { type: 'append', agentSessionId: original.id, item },
    stream: { epoch: 'original-timeline', sequence: 2, revision: 2, origin: 'beginning', gaps: [] },
    position: { id: item.id, sequence: 2, firstSequence: 2, revision: conversationRevision(item) },
    evidence: { source: 'native-hook', observedAt: 2, run: original.control.run } } })

  await vi.waitFor(() => expect(useAppStore.getState().timelines[original.id]).toEqual(page))
  expect(history).toHaveBeenCalledExactlyOnceWith(original.control)
  expect(histories).not.toHaveBeenCalled()
})

it('preserves the newer exact Host history when an older reconnect result returns later', async () => {
  const original = agent('reconnected-twice')
  const { histories } = harness([original])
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

const { fixturePath: _hygiene_fixturePath } = await vi.hoisted(async () => await import("../scripts/lib/fixture-values.mjs"))
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentTimelineItem } from '@agentmux/core'
import { conversationRevision } from '@agentmux/core/conversation'
vi.hoisted(() => { vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', true) })
import type { RuntimeEvent, SessionSnapshot } from '../src/shared/contracts'
import { api } from '../src/renderer/src/lib/api'
import { reconcileDeliveredSteers } from '../src/renderer/src/lib/steer-queue-delivery'
import { useAppStore } from '../src/renderer/src/store'

const initial = useAppStore.getState()
afterEach(() => { useAppStore.setState(initial, true); vi.restoreAllMocks() })

function session(): Extract<SessionSnapshot, { kind: 'agent' }> {
  return {
    id: 's', kind: 'agent', providerId: 'codex', executorId: 'codex', hostId: 'local',
    workspacePath: _hygiene_fixturePath("repo"), label: 'Agent', createdAt: 1, updatedAt: 1,
    processState: 'running', status: { state: 'working', source: 'native-hook', observedAt: 1 },
    capabilities: { terminal: true, timeline: 'complete-events', permission: 'respond', providerResume: true, replyCorrelation: 'none' },
    latestOutputBytes: 0,
    control: { kind: 'agent', hostId: 'local', agentSessionId: 's', run: { runId: 'r' } }
  }
}

function message(operationId: string, overrides: Partial<AgentTimelineItem> = {}): AgentTimelineItem {
  return { id: `prompt:${operationId}`, agentSessionId: 's', kind: 'user_message', status: 'complete',
    source: 'user', title: 'Prompt', content: 'same words', createdAt: 1, updatedAt: 1, ...overrides }
}

function timelineEvent(item: AgentTimelineItem, runId = 'r'): RuntimeEvent {
  return { type: 'core', hostId: 'local', event: {
    type: 'agent-timeline', sourceHostId: 'local', agentSessionId: 's', revision: 1,
    stream: { epoch: 'original-captured-stream', sequence: 1, revision: 1, origin: 'beginning', gaps: [] },
    position: { id: item.id, firstSequence: 1, sequence: 1, revision: conversationRevision(item) },
    mutation: { type: 'append', agentSessionId: 's', item },
    evidence: { source: 'user', observedAt: 2, run: { runId } }
  } }
}

const queued = { operationId: 'sent-operation', runId: 'r', text: 'same words', status: 'queued' as const }
const originalCondition = { expectedRun: { runId: 'r' }, afterSubmissionId: null }

describe('pending Outbox converges with durable Core delivery', () => {
  it.each(['captured', 'goal'] as const)('routes the %s event to its original local view without confusing receipt owners', async origin => {
    const submit = vi.spyOn(api.sessions, 'submitPrompt').mockResolvedValue(undefined)
    const view = { ...session(), id: 'local-view' }
    const goal = { ...queued, operationId: 'controlled', awaitingExplicitSend: true as const,
      goalDispatch: { goalId: 'goal', operationId: 'dispatch' } }
    const pending = [{ ...queued, awaitingExplicitSend: true as const }, goal]
    const item = message(origin === 'goal' ? goal.operationId : queued.operationId)
    const event = timelineEvent(item)
    const initialQueues = { [view.id]: pending }
    const drafts = { [view.id]: 'Unsent text' }
    useAppStore.setState({ sessions: [view, { ...view, id: 'second-view' }], agentSteerQueues: initialQueues,
      agentComposerDrafts: drafts, timelines: {} })
    const original = useAppStore.getState()
    original.applyEvent(event)
    expect(useAppStore.getState().timelines).toBe(original.timelines)
    useAppStore.setState({ sessions: [{ ...view, hostId: 'remote' }] })
    original.applyEvent(event)
    expect(useAppStore.getState().timelines).toBe(original.timelines)
    useAppStore.setState({ sessions: [{ ...view, control: { ...view.control, hostId: 'remote' } }] })
    original.applyEvent(event)
    expect(useAppStore.getState().timelines).toBe(original.timelines)
    useAppStore.setState({ sessions: [view] })
    original.applyEvent(timelineEvent(item, 'other-run'))
    original.applyEvent({ ...event, hostId: 'remote' })
    expect(useAppStore.getState().timelines).toBe(original.timelines)
    expect(useAppStore.getState().agentSteerQueues).toBe(initialQueues)
    original.applyEvent(event)
    await Promise.resolve()
    const current = useAppStore.getState()
    expect(current.timelines[view.id]).toMatchObject({ agentSessionId: 's', items: [{ id: item.id }] })
    expect(current.timelines.s).toBeUndefined()
    expect(current.agentSteerQueues[view.id]).toEqual(origin === 'goal' ? pending : [goal])
    expect(current.sessions[0]!.control).toBe(view.control)
    expect(current.agentComposerDrafts).toBe(drafts)
    expect(submit).not.toHaveBeenCalled()
  })

  it.each([
    ['no original queue', {}],
    ['archived input', { s: [{ ...queued, archived: true as const }] }],
    ['input with an original Goal receipt owner', { s: [{ ...queued, goalDispatch: { goalId: 'goal', operationId: 'dispatch' } }] }]
  ])('skips both history and Session lookup for %s', (_description, agentSteerQueues) => {
    const readSessions = vi.fn(() => [session()])
    const readTimelines = vi.fn(() => ({ s: { agentSessionId: 's', revision: 1, items: [message(queued.operationId)] } }))
    const state = { agentSteerQueues, get sessions() { return readSessions() }, get timelines() { return readTimelines() } }
    expect(reconcileDeliveredSteers(state, 's')).toBe(state)
    expect(readSessions).not.toHaveBeenCalled()
    expect(readTimelines).not.toHaveBeenCalled()
  })

  it('restored successful operations leave pending without submitting again, even if the Run ended', async () => {
    const stopped = { ...session(), processState: 'exited' as const }
    useAppStore.setState({ sessions: [stopped],
      agentSteerQueues: JSON.parse(JSON.stringify({ s: [queued] })),
      timelines: JSON.parse(JSON.stringify({ s: { agentSessionId: 's', revision: 1, items: [message(queued.operationId)] } })) })
    const submit = vi.spyOn(api.sessions, 'submitPrompt').mockResolvedValue(undefined)
    await useAppStore.getState().flushAgentSteerQueue('s')
    expect(useAppStore.getState().agentSteerQueues.s).toBeUndefined()
    expect(submit).not.toHaveBeenCalled()
  })

  it('preserves an identical-text unsent operation and sends only that remaining operation', async () => {
    const unsent = { ...queued, operationId: 'new-operation', promptCondition: originalCondition }
    useAppStore.setState({ sessions: [session()], agentSteerQueues: { s: [queued, unsent] },
      timelines: { s: { agentSessionId: 's', revision: 1, items: [message(queued.operationId)] } } })
    const submit = vi.spyOn(api.sessions, 'submitPrompt').mockResolvedValue(undefined)
    await useAppStore.getState().flushAgentSteerQueue('s', unsent.operationId)
    expect(submit.mock.calls.map((call) => call[2])).toEqual([unsent.operationId])
    expect(useAppStore.getState().agentSteerQueues.s).toBeUndefined()
  })

  it.each([
    { kind: 'assistant_message' as const },
    { status: 'streaming' as const },
    { agentSessionId: 'other' },
    { id: 'native-transcript-message' }
  ])('does not confuse other evidence with delivery: %j', async (overrides) => {
    useAppStore.setState({ sessions: [{ ...session(), processState: 'exited' }], agentSteerQueues: { s: [queued] },
      timelines: { s: { agentSessionId: 's', revision: 1, items: [message(queued.operationId, overrides)] } } })
    await useAppStore.getState().flushAgentSteerQueue('s')
    expect(useAppStore.getState().agentSteerQueues.s).toEqual([queued])
  })

  it('a delivery event clears pending before its RPC returns; a late rejection cannot revive it', async () => {
    useAppStore.setState({ sessions: [session()], agentSteerQueues: { s: [{ ...queued, promptCondition: originalCondition }] } })
    let reject!: (error: Error) => void
    const submit = vi.spyOn(api.sessions, 'submitPrompt').mockImplementation(() => new Promise<void>((_resolve, fail) => { reject = fail }))
    const drain = useAppStore.getState().flushAgentSteerQueue('s', queued.operationId)
    await vi.waitFor(() => expect(submit).toHaveBeenCalledTimes(1))
    try {
      useAppStore.getState().applyEvent(timelineEvent(message(queued.operationId)))
      expect(useAppStore.getState().agentSteerQueues.s).toBeUndefined()
    } finally {
      reject(new Error('reply channel disconnected after Core committed delivery'))
      await drain
    }
    expect(useAppStore.getState().agentSteerQueues.s).toBeUndefined()
    expect(useAppStore.getState().agentSteerInFlight.s).toBeUndefined()
    expect(submit).toHaveBeenCalledTimes(1)
  })

  it('timeline gap recovery clears delivered queue entries without issuing a retry', async () => {
    useAppStore.setState({ sessions: [session()], agentSteerQueues: { s: [queued] } })
    vi.spyOn(api.sessions, 'timeline').mockResolvedValue({ agentSessionId: 's', revision: 2, items: [message(queued.operationId)] })
    const submit = vi.spyOn(api.sessions, 'submitPrompt').mockResolvedValue(undefined)
    await useAppStore.getState().resyncTimeline('s')
    expect(useAppStore.getState().agentSteerQueues.s).toBeUndefined()
    expect(submit).not.toHaveBeenCalled()
  })

  it('unrelated activity events do not wake a deferred pending send', async () => {
    const pending = { ...queued, status: 'deferred' as const, error: 'not ready' }
    useAppStore.setState({ sessions: [session()], agentSteerQueues: { s: [pending] } })
    const submit = vi.spyOn(api.sessions, 'submitPrompt').mockResolvedValue(undefined)
    useAppStore.getState().applyEvent(timelineEvent(message('other-operation', { kind: 'tool_call' })))
    await Promise.resolve()
    expect(useAppStore.getState().agentSteerQueues.s).toEqual([pending])
    expect(submit).not.toHaveBeenCalled()
  })
})


it.each(['before rejection', 'after rejection', 'snapshot after rejection'] as const)(
  'keeps the independently selected tail when durable head delivery arrives %s', async (ordering) => {
    const tail = { ...queued, operationId: 'tail', text: 'next words', promptCondition: originalCondition }
    useAppStore.setState({ sessions: [session()], agentSteerQueues: { s: [{ ...queued, promptCondition: originalCondition }, tail] }, timelines: {} })
    let reject!: (error: Error) => void
    const submit = vi.spyOn(api.sessions, 'submitPrompt')
      .mockImplementationOnce(() => new Promise<void>((_resolve, fail) => { reject = fail }))
      .mockResolvedValue(undefined)
    const drain = useAppStore.getState().flushAgentSteerQueue('s', queued.operationId)
    void useAppStore.getState().flushAgentSteerQueue('s', tail.operationId)
    await vi.waitFor(() => expect(submit.mock.calls.map((call) => call[2])).toEqual([queued.operationId]))
    if (ordering === 'before rejection') useAppStore.getState().applyEvent(timelineEvent(message(queued.operationId)))
    reject(new Error('reply lost after durable delivery'))
    await drain
    if (ordering === 'after rejection') useAppStore.getState().applyEvent(timelineEvent(message(queued.operationId)))
    if (ordering === 'snapshot after rejection') {
      vi.spyOn(api.sessions, 'timeline').mockResolvedValue({ agentSessionId: 's', revision: 1, items: [message(queued.operationId)] })
      await useAppStore.getState().resyncTimeline('s')
    }
    await vi.waitFor(() => expect(submit.mock.calls.map((call) => call[2])).toEqual([queued.operationId, tail.operationId]))
    await vi.waitFor(() => expect(useAppStore.getState().agentSteerQueues.s).toBeUndefined())
  }
)

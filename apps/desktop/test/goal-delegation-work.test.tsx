import { seedStoredDemand } from '../../../test/fixtures/stored-demand.mjs'
import { fixtureEpoch as _reshape_fixtureEpoch } from "../../../test/fixture-values.mjs"
// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DemandDelegation, DemandDispatch, GoalStartObservation } from '@agentmux/demand'
import { openDemandStore } from '@agentmux/demand'
import { AGENTMUX_CONTROL_SCHEMA_VERSION } from '@agentmux/core/control'
import type { GoalDelegationObservation, GoalDelegationResult } from '@agentmux/core/goal-delegation'
import type { RuntimeEvent } from '../src/shared/contracts'
import type { DemandRecord } from '../src/renderer/src/lib/global-demand-board'
import { goalDelegationRows } from '../src/renderer/src/lib/goal-delegation-presentation'
import { goalNextStep } from '../src/renderer/src/lib/goal-presentation'
import { goalStartRows } from '../src/renderer/src/lib/goal-start-presentation'
import { createGoalDelegationEvents } from '../src/renderer/src/lib/goal-delegation-events'
import { currentDemandIndex, currentDemandKey } from '../src/renderer/src/lib/goal-current-work'
import { applyGoalDelegationResult, beginGoalDelegationRead } from '../src/renderer/src/lib/goal-delegation-work'
import { GoalDelegationWork } from '../src/renderer/src/components/GoalDelegationWork'
import { GoalExecution } from '../src/renderer/src/components/GoalExecution'
import { MoteCurrentWork } from '../src/renderer/src/components/MoteCurrentWork'
import { moteGoalContext } from '../src/renderer/src/lib/mote-goals'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { moteAgent, moteTopics, scratchWorkspace, seedMoteWorkface } from './fixtures/mote-workface'
import { openHostGoalTransport } from './helpers/host-goal-transport'
import { PMO_TEAMS_TOPIC_ID, scratchTopicDirectoryName } from '@agentmux/host/mote-model'

function delegation(): DemandDelegation {
  return { operationId: 'original-operation', sourceMessageId: 'original-message', hostId: 'original-host',
    ownerAgentSessionId: 'original-owner', workerAgentSessionId: 'original-worker', ownerRunId: 'owner-run', workerRunId: 'original-run',
    threadId: 'original-thread', text: 'Preserve original work', alignmentRevision: 1, criterionIds: ['AC'],
    preparedAt: _reshape_fixtureEpoch(0, 0, 10), linkedAt: _reshape_fixtureEpoch(0, 0, 11), capturedCriteria: [{ id: 'AC', text: 'Original success criterion' }] }
}
function report(): NonNullable<DemandDelegation['report']> {
  return { operationId: 'original-report', replyMessageId: 'original-reply', authorAgentSessionId: 'original-worker', submittedAt: _reshape_fixtureEpoch(0, 0, 20),
    grounding: { alignmentRevision: 1, summary: 'Original worker result', checks: [{ criterionId: 'AC', outcome: 'met', evidence: ['original-result.md:12'], note: 'Original evidence' }] } }
}
function goal(d = delegation()): DemandRecord {
  return { id: 'original-goal', title: 'Original Goal', description: 'Original user request', status: 'in_progress', priority: 'normal',
    projectId: null, projectName: null, source: 'session', sessionIds: [], assigneeSessionIds: ['original-owner', 'original-worker'], supervisorSessionId: 'original-owner',
    createdAt: _reshape_fixtureEpoch(0, 0, 1), updatedAt: _reshape_fixtureEpoch(0, 0, 1), delegations: [d] }
}
function observation(state: 'running' | 'exited' | 'interrupted' = 'running'): GoalDelegationObservation {
  const original = delegation()
  return { operationId: original.operationId, workerRun: { runId: original.workerRunId, state }, communication: {
    hostId: original.hostId, dispatch: { sourceMessageId: original.sourceMessageId, ownerAgentSessionId: original.ownerAgentSessionId,
      workerAgentSessionId: original.workerAgentSessionId, threadId: original.threadId, openedAt: _reshape_fixtureEpoch(0, 0, 11), originAwaits: false, events: [] },
    source: {} as never, replies: [], identityDiagnostics: [] } }
}
function result(record: DemandRecord): GoalDelegationResult {
  return { goalId: record.id, goalUpdatedAt: record.updatedAt, diskDurability: 'confirmed', delegations: record.delegations ?? [], observations: record.delegationObservations ?? (record.delegations?.length ? [observation()] : []),
    ...(record.dispatches ? { dispatches: record.dispatches, startObservations: record.startObservations ?? [] } : {}),
    ...(record.grounding ? { grounding: record.grounding } : {}) }
}

it('applies a collected report while leaving the last Goal observations visible until the next query', () => {
  const first = { ...goal(), delegationObservations: [observation()], delegationObservationIssue: 'Original partial observation' }
  const demands = useAppStore.getState().demands
  useAppStore.setState({ demands: { [first.id]: first } })
  try {
    const collected = { ...delegation(), report: report(), collection: { operationId: 'original-collect', replyMessageId: 'original-reply',
      collector: { kind: 'user' as const, id: 'original-user' }, collectedAt: first.updatedAt + 1, groundingSubmissionId: 'original-result' } }
    const saved = { goalId: first.id, goalUpdatedAt: first.updatedAt + 1, diskDurability: 'confirmed' as const, delegations: [collected] }
    applyGoalDelegationResult(saved)
    expect(useAppStore.getState().demands[first.id]).toMatchObject({ delegations: [collected],
      delegationObservations: first.delegationObservations, delegationObservationIssue: first.delegationObservationIssue })
    applyGoalDelegationResult({ ...saved, observations: [] })
    expect(useAppStore.getState().demands[first.id]?.delegationObservations).toEqual([])
    expect(useAppStore.getState().demands[first.id]).not.toHaveProperty('delegationObservationIssue')
  } finally { useAppStore.setState({ demands }); currentDemandIndex(demands) }
})

function finiteStart() {
  return { operationId: 'original-start', agentSessionId: 'original-worker', hostId: 'original-host', runId: 'original-run',
    execution: 'finite', prompt: 'Original finite Goal work', stage: 'confirmed', preparedAt: _reshape_fixtureEpoch(0, 0, 10), submittedAt: _reshape_fixtureEpoch(0, 0, 11),
    receipt: { kind: 'core-prompt', itemId: 'prompt:original-start', createdAt: _reshape_fixtureEpoch(0, 0, 12) } } satisfies DemandDispatch
}
function startObservation(): GoalStartObservation {
  const start = finiteStart()
  return { operationId: start.operationId, responsibility: 'working', originalRun: { runId: start.runId, state: 'running' },
    input: { state: 'confirmed', proof: { kind: 'core-prompt', agentSessionId: start.agentSessionId, runId: start.runId,
      operationId: start.operationId, acknowledged: true, prompt: start.prompt,
      inputKey: { kind: 'prompt', agentSessionId: start.agentSessionId, expectedRun: { runId: start.runId }, submissionId: start.operationId } } } }
}

it('finite Start reading requires actual input and exact Run while Goal-level results retain unknown worker association', () => {
  const record = { ...goal(), delegations: [], dispatches: [finiteStart()] }
  expect(goalNextStep(record)).toBe('Task start unconfirmed · Check original input')
  const observed = startObservation()
  expect(goalStartRows({ ...record, startObservations: [observed] })[0]!.state).toBe('working')
  expect(goalStartRows({ ...record, startObservations: [{ ...observed, input: { state: 'unknown' } }] })[0]!.state).toBe('unknown')
  expect(goalStartRows({ ...record, startObservations: [{ ...observed, originalRun: { runId: 'another-run', state: 'exited' } }] })[0]!.state).toBe('unknown')
  expect(goalNextStep({ ...record, startObservations: [{ ...observed, originalRun: { runId: 'original-run', state: 'exited' } }] }))
    .toBe('Agent ended · Check Goal results or continue')
  const grounding = { ...report().grounding, submissionId: 'goal-result', submittedAt: _reshape_fixtureEpoch(0, 0, 30), acceptedAt: null }
  const goalResult = { grounding, association: 'unknown' as const, basis: 'unknown' as const, changedSinceStart: null }
  expect(goalStartRows({ ...record, startObservations: [{ ...observed, goalResult }] })[0]!.state).toBe('working')
  const review = { ...observed, goalResult: { ...goalResult, basis: 'captured' as const, changedSinceStart: true } }
  expect(goalNextStep({ ...record, startObservations: [review] })).toBe('Goal results need review · Start association unknown')
  expect(goalStartRows({ ...record, delegationObservationIssue: 'Read unavailable', startObservations: [review] })[0])
    .toMatchObject({ state: 'review', issue: 'Read unavailable' })
})

describe('original delegation reading facts', () => {
  it('requires the original observed Run and never interprets Goal status or another Run as completion', () => {
    const record = goal()
    expect(goalNextStep(record)).toBe('Delegation observation unknown')
    // A Goal marked Done without an accepted report points at the missing verification (behavior SSOT goals-and-demand
    // 「状态、筛选与路由队列」). Status never reads as completion, and the original delegation stays unknown.
    expect(goalNextStep({ ...record, status: 'done' })).toBe('Marked done · No verification report')
    const markedDone = { ...record, status: 'done' as const }
    expect(goalDelegationRows(markedDone)[0]!.state).toBe('unknown')
    expect(goalDelegationRows({ ...record, delegationObservations: [{ ...observation('exited'), workerRun: { runId: 'replacement-run', state: 'exited' } }] })[0]!.state).toBe('unknown')
    expect(goalNextStep({ ...record, delegationObservations: [observation('exited')] })).toBe('No report · Continue the original Agent')
    const { communication: _communication, ...exitOnly } = observation('exited')
    expect(goalNextStep({ ...record, delegationObservations: [exitOnly] })).toBe('Agent ended · Check report or continue')
    expect(goalNextStep({ ...record, delegationObservations: [{ ...observation('exited'), unknown: 'Communication observation unavailable' }] })).toBe('Agent ended · Check report or continue')
    const { linkedAt: _linkedAt, ...unlinked } = delegation()
    expect(goalNextStep({ ...goal(unlinked), delegationObservations: [observation('exited')] })).toBe('Delegation observation unknown')
    expect(goalNextStep({ ...record, delegationObservations: [observation('interrupted')] })).toBe('Interrupted · Continue the original Agent')
  })
  it('does not turn worker_done communication into a business result', () => {
    const observed = { ...observation(), communication: { dispatch: { ...delegation(), openedAt: _reshape_fixtureEpoch(0, 0, 1), originAwaits: false,
      events: [{ kind: 'worker_done', replyMessageId: 'communication-reply', at: _reshape_fixtureEpoch(0, 0, 2) }] }, source: {}, replies: [], identityDiagnostics: [] } } as unknown as GoalDelegationObservation
    expect(goalDelegationRows({ ...goal(), delegationObservations: [observed] })[0]).toMatchObject({ state: 'working', next: 'Working · No result report' })
  })
  it('shows exact protocol question/escalation responsibility and reply identity', () => {
    for (const kind of ['question', 'escalation'] as const) {
      const observed = { ...observation(), communication: { dispatch: { ...delegation(), openedAt: _reshape_fixtureEpoch(0, 0, 1), originAwaits: true,
        events: [{ kind, replyMessageId: 'original-question', at: _reshape_fixtureEpoch(0, 0, 2) }] }, source: {}, replies: [], identityDiagnostics: [] } } as unknown as GoalDelegationObservation
      expect(goalDelegationRows({ ...goal(), delegationObservations: [observed] })[0]).toMatchObject({ state: 'question', replyMessageId: 'original-question' })
    }
  })
  it('keeps an answered original question waiting on the worker without resolving an escalation or hiding Run exit', () => {
    const observed: any = structuredClone(observation())
    observed.communication!.dispatch.originAwaits = true
    observed.communication!.dispatch.events = [{ kind: 'question', replyMessageId: 'question', at: _reshape_fixtureEpoch(0, 0, 12) }]
    observed.communication!.replies = [{ envelope: { replyTo: 'question', sender: { kind: 'agent-session', agentSessionId: 'original-owner' },
      senderSessionId: 'original-owner', recipientSessionId: 'original-worker', threadId: 'original-thread' } } as never]
    expect(goalDelegationRows({ ...goal(), delegationObservations: [observed] })[0]!.next).toBe('Task owner replied · Awaiting worker')
    observed.communication!.dispatch.events[0]!.kind = 'escalation'
    expect(goalDelegationRows({ ...goal(), delegationObservations: [observed] })[0]!.next).toBe('Follow-up sent · Blocker needs verification')
    expect(goalDelegationRows({ ...goal(), delegationObservations: [observed] })[0]!.state).toBe('question')
    observed.workerRun!.state = 'exited'
    expect(goalDelegationRows({ ...goal(), delegationObservations: [observed] })[0]!.next).toBe('No report · Continue the original Agent')
    observed.workerRun!.state = 'running'
    observed.communication!.dispatch.events[0]!.kind = 'question'
    for (const field of ['replyTo', 'senderSessionId', 'recipientSessionId', 'threadId'] as const) {
      const changed = structuredClone(observed)
      ;(changed.communication!.replies[0]!.envelope as unknown as Record<string, unknown>)[field] = 'another-original'
      expect(goalDelegationRows({ ...goal(), delegationObservations: [changed] })[0]!.next).toBe('Question needs a reply')
    }
  })
  it('does not mistake a same-SID worker follow-up on another Runtime for the owner answer', () => {
    const d = { ...delegation(), ownerAgentSessionId: 'same-session', workerAgentSessionId: 'same-session', workerHostId: 'worker-host',
      runtimeIdentity: { ownerRuntimeId: 'owner-runtime', workerRuntimeId: 'worker-runtime' } }
    const observed: any = structuredClone(observation())
    observed.communication.dispatch.originAwaits = true
    observed.communication.dispatch.events = [{ kind: 'question', replyMessageId: 'question', at: 1 }]
    observed.communication.replies = [{ envelope: { messageId: 'follow-up', replyTo: 'question', threadId: d.threadId,
      sender: { kind: 'agent-session', agentSessionId: 'same-session' }, senderSessionId: 'same-session', recipientSessionId: 'same-session',
      senderRuntimeId: 'worker-runtime', recipientRuntimeId: 'owner-runtime' } }]
    expect(goalDelegationRows({ ...goal(d), delegationObservations: [observed] })[0]!.next).toBe('Question needs a reply')
    observed.communication.replies[0].envelope.senderRuntimeId = 'owner-runtime'
    observed.communication.replies[0].envelope.recipientRuntimeId = 'worker-runtime'
    expect(goalDelegationRows({ ...goal(d), delegationObservations: [observed] })[0]!.next).toBe('Task owner replied · Awaiting worker')
    observed.communication.replies[0].deliveryMode = 'outbox'
    expect(goalDelegationRows({ ...goal(d), delegationObservations: [observed] })[0]!.next).toBe('Reply prepared · Delivery unconfirmed')
    observed.communication.replies[0].peerInbox = { kind: 'recipient-inbox' }
    expect(goalDelegationRows({ ...goal(d), delegationObservations: [observed] })[0]!.next).toBe('Task owner replied · Awaiting worker')
  })
  it('separates reported, collected and exact human-accepted results while keeping observation failures visible', () => {
    const d = { ...delegation(), report: report() }, record = { ...goal(d), delegationObservationIssue: 'Original observation unavailable' }
    expect(goalDelegationRows(record)[0]).toMatchObject({ state: 'report', issue: 'Original observation unavailable', next: 'Report ready to collect' })
    const collection = { operationId: 'original-collection', replyMessageId: 'original-reply', collector: { kind: 'user' as const, id: 'original-user' }, collectedAt: _reshape_fixtureEpoch(0, 0, 30), groundingSubmissionId: 'original-submission' }
    const collected = goal({ ...d, collection })
    expect(goalNextStep(collected)).toBe('Collected · Awaiting your review')
    const grounding = { ...report().grounding, submissionId: 'original-submission', submittedAt: _reshape_fixtureEpoch(0, 0, 30), acceptedAt: _reshape_fixtureEpoch(0, 0, 40) }
    expect(goalDelegationRows({ ...collected, grounding })[0]!.state).toBe('accepted')
    expect(goalDelegationRows({ ...collected, grounding: { ...grounding, submissionId: 'another-result' } })[0]!.state).toBe('collected')
  })
})

it('indexes one event bridge by exact source/Host/Run and changed Goal, ignoring terminal and unrelated traffic', () => {
  let session!: (event: RuntimeEvent) => void, domain!: (goalIds: string[]) => void
  const stopSessions = vi.fn(), stopDomain = vi.fn()
  const sessions = vi.fn(listener => { session = listener; return stopSessions }), demands = vi.fn(listener => { domain = listener; return stopDomain })
  const observe = createGoalDelegationEvents({ sessions, demands }), first = vi.fn(), second = vi.fn()
  const releaseFirst = observe('first', [delegation(), { ...delegation(), operationId: 'second-source', sourceMessageId: 'second-message' }], first)
  const releaseSecond = observe('second', [{ ...delegation(), hostId: 'another-host', sourceMessageId: 'another-message', workerRunId: 'another-run' }], second)
  expect(sessions).toHaveBeenCalledTimes(1); expect(demands).toHaveBeenCalledTimes(1)
  const dataBytes = new TextEncoder().encode('output')
  for (let i = 0; i < 100; i++) {
    session({ type: 'core', hostId: 'original-host', event: { type: 'terminal-output', run: { runId: 'original-run' }, dataBytes,
      evidence: { source: 'terminal-output', observedAt: i,
        outputByteRange: { startByte: i * dataBytes.length, endByte: (i + 1) * dataBytes.length } } } })
    session({ hostId: 'original-host', event: { type: 'process-state', run: { runId: 'unrelated-' + i }, state: 'exited' } } as RuntimeEvent)
    domain(['unrelated-goal-' + i])
  }
  session({ hostId: 'wrong-host', event: { type: 'process-state', run: { runId: 'original-run' }, state: 'exited' } } as RuntimeEvent)
  expect(first).not.toHaveBeenCalled(); expect(second).not.toHaveBeenCalled()
  session({ hostId: 'original-host', event: { type: 'dispatch-changed', sourceMessageId: 'original-message' } } as RuntimeEvent)
  session({ hostId: 'original-host', event: { type: 'process-state', run: { runId: 'original-run' }, state: 'exited' } } as RuntimeEvent)
  domain(['first', 'first']); session({ hostId: 'original-host', event: { type: 'connection-state', state: 'restored' } } as RuntimeEvent)
  expect(first).toHaveBeenCalledTimes(4); expect(second).not.toHaveBeenCalled()
  releaseFirst(); domain(['first']); expect(first).toHaveBeenCalledTimes(4)
  expect(stopSessions).not.toHaveBeenCalled()
  releaseSecond(); expect(stopSessions).toHaveBeenCalledTimes(1); expect(stopDomain).toHaveBeenCalledTimes(1)
})

it('finite Start adds only its original Host and Run to the existing event bridge', () => {
  let notify!: (event: RuntimeEvent) => void
  const events = vi.fn(listener => { notify = listener; return vi.fn() })
  const observe = createGoalDelegationEvents({ sessions: events, demands: () => vi.fn() }), changed = vi.fn()
  const release = observe('original-goal', [], changed, [finiteStart()])
  for (let index = 0; index < 100; index++) notify({ hostId: 'original-host', event: { type: 'process-state', run: { runId: 'unrelated-' + index }, state: 'exited' } } as RuntimeEvent)
  notify({ hostId: 'another-host', event: { type: 'process-state', run: { runId: 'original-run' }, state: 'exited' } } as RuntimeEvent)
  expect(changed).not.toHaveBeenCalled()
  notify({ hostId: 'original-host', event: { type: 'process-state', run: { runId: 'original-run' }, state: 'exited' } } as RuntimeEvent)
  expect(changed).toHaveBeenCalledTimes(1); expect(events).toHaveBeenCalledTimes(1)
  release()
})

it('indexes remote worker responsibility and events by the worker Host while retaining the owner source', () => {
  const d = { ...delegation(), workerHostId: 'worker-host' }, record = goal(d)
  const index = currentDemandIndex({ [record.id]: record })
  expect(index.get(currentDemandKey('worker-host', d.workerAgentSessionId))?.goals[0]?.goalId).toBe(record.id)
  expect(index.get(currentDemandKey(d.hostId, d.workerAgentSessionId))).toBeUndefined()
  let notify!: (event: RuntimeEvent) => void
  const changed = vi.fn(), observe = createGoalDelegationEvents({ sessions: listener => { notify = listener; return () => {} }, demands: () => () => {} })
  const release = observe(record.id, [d], changed)
  notify({ hostId: d.hostId, event: { type: 'process-state', run: { runId: d.workerRunId }, state: 'exited' } } as RuntimeEvent)
  expect(changed).not.toHaveBeenCalled()
  notify({ hostId: 'worker-host', event: { type: 'process-state', run: { runId: d.workerRunId }, state: 'exited' } } as RuntimeEvent)
  notify({ hostId: d.hostId, event: { type: 'dispatch-changed', sourceMessageId: d.sourceMessageId } } as RuntimeEvent)
  notify({ hostId: 'worker-host', event: { type: 'dispatch-changed', sourceMessageId: d.sourceMessageId } } as RuntimeEvent)
  expect(changed).toHaveBeenCalledTimes(3)
  release()
})

const initial = useAppStore.getState()
const originalExecuteControl = initial.executeControl
let root: Root, container: HTMLDivElement
let notifyDomain: (goalIds: string[]) => void
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
  vi.spyOn(api.demands, 'onChanged').mockImplementation(listener => { notifyDomain = ids => listener(ids, false); return () => {} })
  vi.spyOn(api.sessions, 'onEvent').mockReturnValue(() => {})
  vi.spyOn(useAppStore.getState(), 'executeControl').mockImplementation((request, signal, options) =>
    request.operation === 'focus' ? Promise.resolve({ operation: 'focus', navigation: { state: 'applied' }, issues: [] } as never)
      : originalExecuteControl(request, signal, options))
  useAppStore.setState({ demands: {}, sessions: [] })
})
afterEach(async () => {
  await act(async () => root.unmount()); container.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); useAppStore.setState(initial, true)
})
async function settle() { await act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve() }) }
async function mount(record: DemandRecord, component: ReactNode = createElement(GoalDelegationWork, { demand: record })) {
  useAppStore.setState({ demands: { [record.id]: record } })
  await act(async () => root.render(component)); await settle()
}
function button(label: string) {
  const found = [...container.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === label)
  expect(found, label).toBeDefined(); return found!
}
async function click(label: string) { await act(async () => button(label).click()); await settle() }

describe('mounted original Goal delegation consumer', () => {
  it('shows independent reviewer input separately from the original manual review action', async () => {
    const deliveryHash = 'a'.repeat(64)
    const record = goal({ ...delegation(), planNodeId: 'original-ticket', report: { ...report(),
      delivery: { schema: 'agentmux.ticket-delivery.v2', hash: deliveryHash, authorRuntimeId: 'worker-runtime' } },
      collection: { operationId: 'original-collection', replyMessageId: 'original-reply', collector: { kind: 'user', id: 'original-user' },
        collectedAt: _reshape_fixtureEpoch(0, 0, 21), workflowReview: { operationId: 'independent-review', deliveryHash,
          reviewer: { hostId: 'original-host', runtimeId: 'reviewer-runtime', agentSessionId: 'original-reviewer' } } } })
    const reason = 'The original reviewer input is unconfirmed.'
    record.delegationObservations = [{ ...observation(), workflowReview: { state: 'unknown', reason } }]
    vi.spyOn(api.demands, 'delegation').mockResolvedValue(result(record))
    await mount(record)
    expect(container.textContent).toContain('Collected · Reviewer input unconfirmed')
    expect(button('Review results')).toBeTruthy()
  })
  it('keeps actual report responsibility before repeated relationship configuration with visible summary and a primary collection action', async () => {
    const record = goal({ ...delegation(), report: report(), attention: { operationId: 'notice', intentId: 'notice-intent', hostId: 'original-host',
      supervisorAgentSessionId: 'original-owner', supervisorRunId: 'owner-run', occurrenceAt: _reshape_fixtureEpoch(0, 0, 20), agentMuxNote: 'Original reminder', preparedAt: _reshape_fixtureEpoch(0, 0, 21) } })
    record.delegationObservations = [{ ...observation(), attention: { state: 'confirmed', reason: 'The original reminder was received.' } }]
    vi.spyOn(api.demands, 'delegation').mockResolvedValue(result(record))
    // Work records read in the main column; people and their configuration live in the facts sidebar.
    await mount(record, createElement(GoalDelegationWork, { demand: record }))
    const work = container.querySelector('.goal-delegation')!
    expect(container.querySelector('.goal-collaboration')).toBeNull()
    const summary = work.querySelector('.goal-delegation__summary')!
    expect(summary.textContent).toBe('Original worker result'); expect(summary.closest('details')).toBeNull()
    expect(button('Collect report').classList.contains('primary-button')).toBe(true)
    const notice = work.querySelector<HTMLDetailsElement>('.goal-delegation__notice')!
    expect(notice.open).toBe(false); expect(notice.querySelector('summary')!.textContent).toBe('Supervisor reminder received')
    expect(work.querySelector('.goals-service')).toBeNull()
  })
  it('finite-only work records read original Start responsibility and preserves its native navigation and unknown report association', async () => {
    const observed = { ...startObservation(), originalRun: { runId: 'original-run', state: 'exited' as const }, responsibility: 'original-worker-continuation' as const }
    const record = { ...goal(), delegations: [], dispatches: [finiteStart()], startObservations: [observed] }
    const read = vi.spyOn(api.demands, 'delegation').mockResolvedValue(result(record))
    await mount(record, createElement(GoalDelegationWork, { demand: record }))
    expect(read).toHaveBeenCalledWith('goal.delegations', { goalId: record.id })
    expect(container.textContent).toContain('Agent ended · Check Goal results or continue')
    await act(async () => container.querySelector<HTMLElement>('.goal-request-reader > summary')!.click())
    await vi.waitFor(() => expect(container.querySelector('[data-option="execution"]')).not.toBeNull())
    await click('Execution details')
    expect(container.textContent).toContain('prompt:original-start')
    expect(container.textContent).not.toContain('Collect report')
    await click('Open original Agent')
    expect(useAppStore.getState().executeControl).toHaveBeenCalledWith(expect.objectContaining({ operation: 'focus', target: { kind: 'focus-agent', hostId: 'original-host', agentSessionId: 'original-worker' }, inputPolicy: 'preserve' }))
    const grounding = { ...report().grounding, submissionId: 'goal-result', submittedAt: _reshape_fixtureEpoch(0, 0, 30), acceptedAt: null }
    const latest = { ...record, updatedAt: _reshape_fixtureEpoch(0, 0, 2), startObservations: [{ ...observed, goalResult: { grounding, association: 'unknown' as const, basis: 'unknown' as const, changedSinceStart: null } }] }
    read.mockResolvedValue(result(latest)); await click('Refresh reports')
    expect(container.textContent).toContain('Goal-level results are available. Their association with this Start is unknown.')
    expect(container.textContent).toContain('Review results')
    expect(container.textContent).not.toContain('Result accepted')
  })
  it('keeps retained creation uncertainty and its recovery action visible outside optional relationships', async () => {
    const record = goal()
    const originalKey = JSON.stringify([record.id, 'assignees'])
    useAppStore.setState({ goalAgentCreationDrafts: { [originalKey]: { goalId: record.id, role: 'assignees', operationId: 'original-creation', phase: 'may-have-dispatched',
      request: { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId: 'original-creation', operation: 'agent.open',
        content: { kind: 'new-agent', executorId: 'fixture' }, destination: { spaceId: 'original-space', zoneId: 'original-zone', newTab: true }, focus: false } } } })
    await mount(record, createElement(GoalExecution, { demand: { ...record, sessions: [], workspacePath: null }, onUpdate: vi.fn().mockResolvedValue(true) }))
    const recovery = button('Check creation and relationship')
    expect(recovery.closest('details')).toBeNull(); expect(recovery.parentElement!.getAttribute('role')).toBe('status')
    expect(useAppStore.getState().goalAgentCreationDrafts[originalKey]).toHaveProperty('operationId', 'original-creation')
  })
  it('shows a finite Start reminder reason once while preserving a different unknown and original recovery', async () => {
    const reason = 'The original reminder is prepared. Manual input remains available.'
    const observed = { ...startObservation(), unknown: reason, attention: { state: 'prepared' as const, reason } }
    const record = { ...goal(), delegations: [], dispatches: [finiteStart()], startObservations: [observed] }
    vi.spyOn(api.demands, 'delegation').mockResolvedValue(result(record))
    await mount(record)
    expect(container.textContent!.split(reason)).toHaveLength(2)
    expect(button('Open original Agent').disabled).toBe(false)
    await act(async () => useAppStore.setState({ demands: { [record.id]: { ...record, startObservations: [{ ...observed, unknown: 'Original history is unavailable.' }] } } }))
    expect(container.textContent).toContain('Original history is unavailable.')
    expect(container.textContent!.split(reason)).toHaveLength(2)
    await click('Open original Agent'); expect(useAppStore.getState().executeControl).toHaveBeenCalledWith(expect.objectContaining({ operation: 'focus', target: { kind: 'focus-agent', hostId: 'original-host', agentSessionId: 'original-worker' }, inputPolicy: 'preserve' }))
  })
  it('distinguishes two same-state workers and current follow-up responsibility beside the visible report', async () => {
    const original = delegation(), second = { ...original, operationId: 'second-operation', sourceMessageId: 'second-message', workerAgentSessionId: 'second-worker' }
    const record = { ...goal(), supervisorSessionId: 'current-supervisor', delegations: [original, second] }
    await mount(record)
    const captions = [...container.querySelectorAll('.goal-delegation__identity')].map(element => element.textContent)
    expect(captions).toEqual(['Agent Session original-worker · Host original-host · Follow-up Supervisor reference · Host unconfirmed', 'Agent Session second-worker · Host original-host · Follow-up Supervisor reference · Host unconfirmed'])
    await act(async () => { useAppStore.setState({ demands: { [record.id]: { ...record, supervisorSessionId: null } } }) })
    expect(container.querySelector('.goal-delegation__identity')!.textContent).toContain('needs an assigned Supervisor')
  })
  it('uses confirmed names only for the original presentation target and keeps canonical navigation after a rename', async () => {
    const worker = { ...moteAgent('worker-view', null), hostId: 'original-host',
      control: { kind: 'agent' as const, hostId: 'original-host', agentSessionId: 'original-worker', run: { runId: 'original-run' } } }
    useAppStore.setState({ sessions: [worker], agentNames: { 'worker-view': 'Reviewer' } })
    await mount(goal())
    const name = container.querySelector('.goal-delegation__identity strong')!
    expect(name.textContent).toBe('Reviewer'); expect(name.getAttribute('title')).toContain('original-worker')
    await act(async () => useAppStore.setState({ agentNames: { 'worker-view': 'Renamed reviewer' } }))
    expect(name.textContent).toBe('Renamed reviewer')
    await click('Open original Agent'); expect(useAppStore.getState().executeControl).toHaveBeenCalledWith(expect.objectContaining({ operation: 'focus', target: { kind: 'focus-agent', hostId: 'original-host', agentSessionId: 'original-worker' }, inputPolicy: 'preserve' }))
    await act(async () => useAppStore.setState({ sessions: [{ ...worker, hostId: 'wrong-host', control: { ...worker.control, hostId: 'wrong-host' } }] }))
    expect(name.textContent).toContain('original-worker'); expect(name.textContent).not.toContain('Renamed reviewer')
  })
  it('the actual full Goal list adapter preserves a newer original owner cut against a delayed older filesystem snapshot', async () => {
    // Only Electron IPC is substituted: demand.list reaches the original Host Goal owner through its public codec.
    const host = await openHostGoalTransport({ config: useAppStore.getState().config ?? { version: 9, hosts: [], workspaces: [], executors: {}, appearance: { terminalTheme: 'graphite' } } as never })
    try {
      const owner = host.demands, older = openDemandStore({ root: await mkdtemp(join(tmpdir(), 'amux-goal-read-cut-')) })
      try {
        // The delayed snapshot is the same Goal before its newer original write. The Host owner returns that older version.
        const old = (await seedStoredDemand(older, { id: 'original-goal', title: 'Original Goal', status: 'backlog' })).demand
        await seedStoredDemand(owner, { id: old.id, title: old.title, status: 'backlog' })
        const latest = { ...old, status: 'in_progress' as const, updatedAt: old.updatedAt + 60_000 }
        const record = { ...goal(), updatedAt: latest.updatedAt }
        useAppStore.setState({ demands: { [record.id]: record } })
        applyGoalDelegationResult({ goalId: latest.id, goalUpdatedAt: latest.updatedAt, diskDurability: 'confirmed', delegations: [], observations: [] })
        const retained = useAppStore.getState().demands[record.id]!
        const listed = await useAppStore.getState().executeControl({ schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION,
          requestId: 'original-list-request', operation: 'demand.list' })
        expect(host.executed('demand.list')).toHaveLength(1)
        expect(listed.operation === 'demand.list' && listed.demands.map(item => [item.id, item.status])).toEqual([['original-goal', 'backlog']])
        expect(useAppStore.getState().demands[record.id]).toBe(retained)
        expect(useAppStore.getState().demands[record.id]!.status).toBe('in_progress')
      } finally { await rm(older.root, { recursive: true, force: true }) }
    } finally { await host.dispose() }
  })
  it('rejects late older Goal versions and earlier reads without guessing a merge of report responsibility', () => {
    const original = goal(), reportReady = { ...original, updatedAt: _reshape_fixtureEpoch(0, 0, 2), delegations: [{ ...delegation(), report: report() }] }
    useAppStore.setState({ demands: { [original.id]: original } })
    const earlier = beginGoalDelegationRead(), later = beginGoalDelegationRead()
    applyGoalDelegationResult(result({ ...reportReady, delegationObservations: [observation('exited')] }), later)
    const acceptedCut = useAppStore.getState().demands[original.id]!
    applyGoalDelegationResult(result(original), beginGoalDelegationRead())
    expect(useAppStore.getState().demands[original.id]).toBe(acceptedCut)
    applyGoalDelegationResult(result({ ...reportReady, delegationObservations: [observation('running')] }), earlier)
    expect(useAppStore.getState().demands[original.id]).toBe(acceptedCut)
    const fullGoal = { ...acceptedCut, updatedAt: _reshape_fixtureEpoch(0, 0, 3) }
    useAppStore.setState({ demands: { [original.id]: fullGoal } })
    applyGoalDelegationResult(result(reportReady), beginGoalDelegationRead())
    expect(useAppStore.getState().demands[original.id]).toBe(fullGoal)
  })
  it('keeps an original Supervisor reminder receipt separate from Goal completion and never resends it', async () => {
    const record = { ...goal({ ...delegation(), attention: { operationId: 'original-reminder-operation', intentId: 'original-reminder-intent',
      hostId: 'original-host', supervisorAgentSessionId: 'original-supervisor', supervisorRunId: 'original-supervisor-run',
      occurrenceAt: _reshape_fixtureEpoch(0, 0, 30), agentMuxNote: 'Original platform reminder', preparedAt: _reshape_fixtureEpoch(0, 0, 31), attemptedAt: _reshape_fixtureEpoch(0, 0, 32) } }),
      delegationObservations: [{ ...observation('exited'), attention: { state: 'unknown' as const, reason: 'Original reminder receipt is unavailable' } }] }
    const calls = vi.spyOn(api.demands, 'delegation').mockResolvedValue(result(record))
    const submit = vi.spyOn(api.sessions, 'submitPrompt')
    await mount(record)
    expect(container.textContent).toContain('Supervisor reminder unknown')
    expect(container.textContent).toContain('Original reminder receipt is unavailable')
    await click('Open original Supervisor')
    expect(useAppStore.getState().executeControl).toHaveBeenCalledWith(expect.objectContaining({ operation: 'focus', target: { kind: 'focus-agent', hostId: 'original-host', agentSessionId: 'original-supervisor' }, inputPolicy: 'preserve' }))
    await click('Refresh reports')
    expect(calls.mock.calls.map(([method]) => method)).toEqual(['goal.delegations', 'goal.delegations'])
    expect(submit).not.toHaveBeenCalled()
    expect(useAppStore.getState().demands[record.id]!.status).toBe('in_progress')
  })
  it('collects an owner-verified recoverable original report after the worker exits without asking it to resend', async () => {
    let record = { ...goal(), delegationObservations: [{ ...observation('exited'), recoverableReport: report() }] }
    const calls = vi.spyOn(api.demands, 'delegation').mockImplementation(async (method, input) => {
      if (method === 'goal.collect') {
        const request = input as Parameters<typeof api.demands.delegation<'goal.collect'>>[1]
        record = { ...record, updatedAt: record.updatedAt + 1, delegations: [{ ...delegation(), report: report(), collection: { ...request.collection,
          collector: { kind: 'user', id: 'trusted-user' }, collectedAt: _reshape_fixtureEpoch(0, 0, 30) } }] }
      }
      return result(record)
    })
    const send = vi.spyOn(api.sessions, 'submitPrompt')
    await mount(record)
    expect(container.textContent).toContain('Report ready to collect')
    await click('Collect report')
    expect(calls.mock.calls.find(([method]) => method === 'goal.collect')).toEqual(['goal.collect', {
      goalId: 'original-goal', operationId: 'original-operation', collection: {
        operationId: 'goal-collect:original-goal:original-operation:original-reply', replyMessageId: 'original-reply' } }])
    expect(container.textContent).toContain('Collected · Awaiting your review')
    expect(send).not.toHaveBeenCalled()
  })
  it('collects the exact original report, updates the same Goal and leaves human acceptance to review', async () => {
    let record = goal({ ...delegation(), report: report() })
    const collect = vi.spyOn(api.demands, 'delegation').mockImplementation(async (method, input) => {
      if (method === 'goal.collect') {
        const request = input as Parameters<typeof api.demands.delegation<'goal.collect'>>[1]
        record = { ...record, updatedAt: record.updatedAt + 1, delegations: [{ ...record.delegations![0]!, collection: { ...request.collection,
          collectedAt: _reshape_fixtureEpoch(0, 0, 30), collector: { kind: 'user', id: 'trusted-user' } } }] }
      }
      return result(record)
    })
    // Only Electron IPC is substituted for Goal writes; collection itself stays on its delegation transport.
    const host = await openHostGoalTransport({ config: useAppStore.getState().config ?? { version: 9, hosts: [], workspaces: [], executors: {}, appearance: { terminalTheme: 'graphite' } } as never })
    try {
    await mount(record); await click('Collect report')
    expect(collect.mock.calls.find(([method]) => method === 'goal.collect')).toEqual(['goal.collect', {
      goalId: 'original-goal', operationId: 'original-operation', collection: {
        operationId: 'goal-collect:original-goal:original-operation:original-reply', replyMessageId: 'original-reply' } }])
    expect(container.textContent).toContain('Collected · Awaiting your review')
    expect(button('Review results').disabled).toBe(false); expect(host.executed('demand.accept')).toEqual([])
    expect(useAppStore.getState().demands['original-goal']!.status).toBe('in_progress')
    } finally { await host.dispose() }
  })
  it('keeps known report collection and original Agent navigation available through observation failure', async () => {
    const record = goal({ ...delegation(), report: report() })
    vi.spyOn(api.demands, 'delegation').mockRejectedValue(new Error('Original observer disconnected'))
    await mount(record)
    expect(container.textContent).toContain('Original observer disconnected')
    expect(button('Collect report').disabled).toBe(false)
    expect(button('Open original Agent').disabled).toBe(false)
    await click('Open original Agent')
    expect(useAppStore.getState().executeControl).toHaveBeenCalledWith(expect.objectContaining({ operation: 'focus', target: { kind: 'focus-agent', hostId: 'original-host', agentSessionId: 'original-worker' }, inputPolicy: 'preserve' }))
    expect(useAppStore.getState().demands['original-goal']!.delegations).toEqual(record.delegations)
  })
  it('explicit retries keep the collection ID and body while unknown reads never resubmit it', async () => {
    const record = goal({ ...delegation(), report: report() })
    const calls = vi.spyOn(api.demands, 'delegation').mockImplementation(async method => {
      if (method === 'goal.collect') throw new Error('Original collection receipt unavailable')
      throw new Error('Original observation unavailable')
    })
    await mount(record); await click('Collect report')
    expect(calls.mock.calls.filter(([method]) => method === 'goal.collect')).toHaveLength(1)
    await click('Refresh reports')
    expect(calls.mock.calls.filter(([method]) => method === 'goal.collect')).toHaveLength(1)
    await click('Collect report')
    const collections = calls.mock.calls.filter(([method]) => method === 'goal.collect')
    expect(collections).toHaveLength(2); expect(collections[1]).toEqual(collections[0])
  })
  it('changes actual work records from original Run exit to reported work after the original Domain notification', async () => {
    let record = { ...goal(), delegationObservations: [observation('exited')] }
    const read = vi.spyOn(api.demands, 'delegation').mockImplementation(async () => result(record))
    await mount(record, createElement(GoalDelegationWork, { demand: record }))
    expect(container.textContent).toContain('No report · Continue the original Agent')
    record = { ...record, updatedAt: record.updatedAt + 1, delegations: [{ ...delegation(), report: report() }] }
    await act(async () => notifyDomain(['original-goal'])); await settle()
    expect(button('Collect report').disabled).toBe(false)
    const before = read.mock.calls.length
    await act(async () => notifyDomain(['another-goal'])); await settle()
    expect(read.mock.calls).toHaveLength(before)
  })
  it('updates the collapsed original Mote short hint, and drops its event observer when hidden', async () => {
    seedMoteWorkface()
    const scope = { workspace: scratchWorkspace, topic: moteTopics.find(item => item.id === PMO_TEAMS_TOPIC_ID)!, rootPath: scratchTopicDirectoryName(PMO_TEAMS_TOPIC_ID) }
    const context = moteGoalContext(useAppStore.getState(), scope)
    expect(context.contentRef).not.toBeNull()
    let record = { ...goal(), contentRefs: [context.contentRef!], delegationObservations: [observation('exited')] }
    vi.spyOn(api.demands, 'delegation').mockImplementation(async () => result(record))
    useAppStore.setState({ executeControl: vi.fn(async () => ({ operation: 'demand.list', demands: [] })) as never })
    await mount(record, createElement(MoteCurrentWork, { scope }))
    expect(container.querySelector('.mote-current-work__copy')?.textContent).toContain('No report · Continue the original Agent')
    record = { ...record, updatedAt: record.updatedAt + 1, delegations: [{ ...delegation(), report: report() }] }
    await act(async () => notifyDomain(['original-goal'])); await settle()
    expect(container.querySelector('.mote-current-work__copy')?.textContent).toContain('Report ready to collect')
    const calls = vi.mocked(api.demands.delegation).mock.calls.length
    await act(async () => root.render(createElement(MoteCurrentWork, { scope, active: false })))
    await act(async () => notifyDomain(['original-goal'])); await settle()
    expect(api.demands.delegation).toHaveBeenCalledTimes(calls)
  })
})

it('keeps a scope observation through a partial read only for the original, still unaccepted report', () => {
  const original = goal(), previous = useAppStore.getState().demands
  const grounding = { ...report().grounding, submissionId: 'worker-summary', acceptedAt: null }
  const resultScope = { submissionId: grounding.submissionId, ticketOnly: ['AC'] }
  const read = { goalId: original.id, goalUpdatedAt: original.updatedAt, delegations: original.delegations!, diskDurability: 'confirmed' as const }
  const scope = () => useAppStore.getState().demands[original.id]!.resultScope
  useAppStore.setState({ demands: { [original.id]: original } })
  try {
    applyGoalDelegationResult({ ...read, grounding, resultScope })
    applyGoalDelegationResult({ ...read, grounding })
    expect(scope()).toEqual(resultScope)
    applyGoalDelegationResult({ ...read, grounding: { ...grounding, submissionId: 'full-inspection' } })
    expect(scope()).toBeUndefined()
    applyGoalDelegationResult({ ...read, grounding, resultScope })
    applyGoalDelegationResult({ ...read, grounding: { ...grounding, acceptedAt: original.updatedAt } })
    expect(scope()).toBeUndefined()
  } finally { useAppStore.setState({ demands: previous }) }
})

import { afterEach, expect, it, vi } from 'vitest'
import { demandExecutionReferences, type Demand, type DemandDelegation } from '@agentmux/demand'
import { observeAgent, type AgentObservation } from '../src/agent-status-freshness.js'
import type { AgentMuxAgentRuntimeStatus } from '../src/client-contract.js'
import { observeGoalExecution, parseGoalResponsibility } from '../src/goal-responsibility.js'
import { parseGoalDelegationResult } from '../src/goal-delegation.js'
import { normalizeAgentContinuityPolicy, type AgentMuxContinuityOperation } from '../src/agent-session-recovery/continuity-contract.js'
import { supervisedRunReplacement } from '../src/agent-session-recovery/supervisor.js'
import { parseRpcNativeResult } from '../src/rpc-native-codec.js'
import { activityCertaintyClient } from './fixtures/activity-certainty-client.js'

const now = 1_800_000_000_000
const runId = 'original-worker-run'
const delegation: DemandDelegation = { operationId: 'original-delegation', sourceMessageId: 'original-source', hostId: 'local',
  ownerAgentSessionId: 'manager', workerAgentSessionId: 'worker', ownerRunId: 'manager-run', workerRunId: runId, threadId: 'original-thread',
  text: 'Keep the original work', alignmentRevision: 1, criterionIds: ['AC'], preparedAt: now - 1000, linkedAt: now - 500, capturedCriteria: [{ id: 'AC', text: 'Original criterion' }] }
const goal: Demand = { id: 'original-goal', title: 'Original Goal', description: '', status: 'in_progress', priority: 'normal', projectId: null, projectName: null,
  executorId: null, tags: [], plannedStartAt: null, targetAt: null, parentDemandId: null, sessionIds: [], assigneeSessionIds: [], supervisorSessionId: 'manager', participations: [],
  activities: [], decisions: [], delegations: [delegation], createdAt: now - 1000, updatedAt: now }
const references = demandExecutionReferences(goal)
const observation = (children = false): AgentObservation => observeAgent({ process: 'running', status: { state: children ? 'done' : 'working', source: 'native-hook', observedAt: now - 10, nativeTurnId: 'original-main-turn' },
  timelineCapability: 'complete-events', awaitingRequest: false, terminalCapabilityUnverified: false,
  ...(children ? { subagentSessions: { run: { runId }, providerId: 'codex', nativeSessionId: 'original-native-session', sourceId: 'original-source', unconfirmed: false,
    sessions: [{ nativeAgentId: 'original-child', hookReceiptId: 'original-child-hook', nativeTurnId: 'original-child-turn', sourceId: 'original-source', sequence: 1, state: 'working', phase: 'running', observedAt: now }] } } : {}) }, now)
function result(observed: AgentObservation, runtime?: AgentMuxAgentRuntimeStatus) {
  // Only the status fields consumed by responsibility are supplied in the pure producer cases.
  const status = runtime ?? { session: { agentSessionId: 'worker', run: { runId } }, run: { runId, state: 'running' }, observation: observed } as AgentMuxAgentRuntimeStatus
  const row = observeGoalExecution(goal, { execution: references[0]!, inputConfirmed: true, status, originalRun: { runId, state: 'running' } }, now)
  return { goalId: goal.id, goalUpdatedAt: now, diskDurability: 'confirmed' as const, delegations: [delegation], responsibility: {
    scope: 'original-owner', observedAt: now, supervisor: { agentSessionId: 'manager', state: 'available' as const, reason: 'Original manager observed' }, executions: [row] } }
}
const parse = (value: unknown) => parseGoalDelegationResult(value, { goalId: goal.id })
afterEach(() => vi.restoreAllMocks())

it.each([false, true])('preserves actual observeAgent main/child output through original responsibility and the public Goal consumer (children=%s)', children => {
  const observed = observation(children), value = result(observed)
  expect(observed.mainSession).toMatchObject({ semantic: children ? 'idle' : 'active', nativeTurnId: 'original-main-turn' })
  expect(observed.semantic).toBe('active')
  expect(parseGoalResponsibility(value.responsibility, references).executions[0]!.observation).toEqual(observed)
  const read = parse(value)
  expect(read.responsibility!.executions[0]).toMatchObject({ execution: references[0], phase: 'executing', observation: observed })
  expect(read.delegations).toEqual([delegation]); expect(read.grounding).toBeUndefined()
  expect(read.responsibility!.executions[0]!.observation?.subagentSessions).toEqual(observed.subagentSessions)
})

it('the actual durable Core Client status reaches the Goal decoder with its mainSession observation intact', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(now)
  const h = await activityCertaintyClient('worker', 'codex', { semanticStatus: { state: 'working', source: 'native-hook', observedAt: now } })
  try {
    const status = await h.client.statusAgent('worker')
    const original = { ...delegation, workerRunId: status.run.runId }, execution = demandExecutionReferences({ delegations: [original] })[0]!
    const row = observeGoalExecution({ ...goal, delegations: [original] }, { execution, inputConfirmed: true, status, originalRun: { runId: status.run.runId, state: 'running' } }, now)
    const value = { ...result(status.observation), delegations: [original] }
    value.responsibility.executions = [row]
    expect(status.observation.mainSession).toBeDefined()
    expect(parse(value).responsibility!.executions[0]!.observation).toEqual(status.observation)
    expect(h.requests).toEqual([status.run.runId])
  } finally { await h.close() }
})

it('keeps unknown and historical activity as original facts without inventing current work', () => {
  const observed = observeAgent({ process: 'running', status: { state: 'working', source: 'acp', observedAt: now - 30 * 60_000 },
    timelineCapability: 'complete-events', awaitingRequest: false, terminalCapabilityUnverified: false }, now)
  expect(observed).toMatchObject({ semantic: 'unknown', readiness: 'ready', reason: 'activity-stale', lastKnownActivity: { state: 'working', source: 'acp' } })
  expect(parse(result(observed)).responsibility!.executions[0]).toMatchObject({ phase: 'unknown', observation: observed })
})

function resumedWorker() {
  const run = { runId: 'resumed-worker-run' }, observed = observation(true)
  observed.subagentSessions!.run = run
  const nativeHandle = { kind: 'provider', providerId: 'codex', sessionId: 'original-native-session' }
  return { session: { kind: 'agent', hostId: 'local', agentSessionId: 'worker', run, providerId: 'codex',
    nativeHandle, nativeBinding: { run, source: 'semantic-resume-target', observedAt: now },
    continuity: { agentSessionId: 'worker', operationId: 'resume', kind: 'resumed', previousRun: { runId },
      newRun: run, nativeTarget: { ...nativeHandle } } },
    run: { ...run, state: 'running', agentSessionId: 'worker' }, observation: observed } as AgentMuxAgentRuntimeStatus
}
const interrupted = { execution: references[0]!, inputConfirmed: true, originalRun: { runId, state: 'interrupted' as const } }

it('reads only the ended worker reservation and keeps missing or failed evidence distinct from a free binding', async () => {
  const worker = await activityCertaintyClient('worker')
  try {
    const reservation = vi.spyOn(worker.store, 'readRunBinding')
    const inventory = vi.spyOn(worker.store, 'loadMetadata')
    const current = await worker.client.statusAgent('worker')
    const inspect = (status: AgentMuxAgentRuntimeStatus) => parseRpcNativeResult('agent.inspect', {
      status, session: status.session, routeHostId: 'local', unavailable: [],
      displayName: { override: null, source: null, nameRevision: null, availability: 'unavailable' }
    }, { target: { kind: 'agent-session', agentSessionId: 'worker' } })
    expect(current.runReplacement).toBeUndefined()
    expect(reservation).not.toHaveBeenCalled()
    expect(() => inspect({ ...current, runReplacement: 'none' })).toThrow()
    const execution = { ...references[0]!, runId: current.run.runId }
    const phase = (status: AgentMuxAgentRuntimeStatus) => observeGoalExecution(goal,
      { execution, inputConfirmed: true, status, originalRun: { runId: execution.runId, state: 'exited' } }, now).phase
    worker.run.state = { type: 'exited', code: 0, signal: null }
    reservation.mockRejectedValueOnce(new Error('Unavailable lifecycle observation'))
    const unknown = await worker.client.statusAgent('worker')
    expect(unknown).toMatchObject({ run: { state: 'exited' }, runReplacement: 'unknown' })
    expect(phase(unknown)).toBe('unknown')
    const ended = await worker.client.statusAgent('worker')
    expect(inspect(ended)).toMatchObject({ status: { runReplacement: 'none' } })
    expect(phase(ended)).toBe('ended')
    const { runReplacement: _missing, ...legacy } = ended
    expect(phase(legacy)).toBe('unknown')
    expect(reservation.mock.calls).toEqual([['worker'], ['worker']])
    const original = (await worker.store.readMetadata('worker'))!
    reservation.mockImplementationOnce(async () => {
      await worker.store.compareAndSwapMetadata(original, { ...original, retiredRuns: [original.run],
        run: { runId: 'next-run' }, updatedAt: original.updatedAt + 1 })
      return { session: await worker.store.readMetadata('worker'), reservation: null, retirement: null }
    })
    expect(phase(await worker.client.statusAgent('worker'))).toBe('unknown')
    expect((await worker.store.readMetadata('worker'))?.run.runId).toBe('next-run')
    expect(inventory).not.toHaveBeenCalled()
  } finally { await worker.close() }
})

it('checks the supervised backend retry against the current child Run and native target, independently of the latest receipt', () => {
  const { session } = resumedWorker()
  const first = { runId: 'first-exit' }
  const root: AgentMuxContinuityOperation = {
    ...session.continuity!, operationId: 'root', newRun: first, trigger: 'startup', reason: 'resumed',
    policy: normalizeAgentContinuityPolicy(), rechecks: 0, observedAt: now, admittedAt: now,
    evidence: { kind: 'run-ended', state: 'exited', observedAt: now },
    supervision: { phase: 'retry-wait', activeAttemptOperationId: 'child', reason: 'confirmed-nonzero-exit',
      attemptCount: 2, attemptLimit: 3, observedAt: now, nextAttemptAt: now + 1000 }
  }
  const { supervision, ...resumed } = root
  const child = { ...resumed, operationId: 'child', intentOperationId: 'root', previousRun: first, newRun: session.run }
  const replacement = (owner = root, attempt = child) => {
    const current = { ...session, continuity: attempt, continuityOperations: { root: owner, child: attempt } }
    return supervisedRunReplacement(current)
  }
  expect(replacement()).toBe('pending')
  expect(replacement({ ...root, supervision: { ...supervision!, phase: 'observing' } })).toBe('unknown')
  expect(replacement({ ...root, supervision: { ...supervision!, reason: 'lifecycle-unverified' } })).toBe('unknown')
  expect(replacement({ ...root, supervision: { ...supervision!, phase: 'settled' } })).toBe('none')
  expect(replacement(root, { ...child, newRun: first })).toBe('none')
  expect(replacement(root, { ...child, nativeTarget: { ...child.nativeTarget!, sessionId: 'prior-native' } })).toBe('none')
  const { newRun: _, ...frontend } = root
  expect(replacement({ ...frontend, previousRun: session.run, kind: 'reattachable' })).toBe('none')
})

it('distinguishes unattempted startup policy from a deferred, attempted or unconfirmed recovery', () => {
  const status = resumedWorker()
  const pause: AgentMuxContinuityOperation = {
    operationId: 'startup', agentSessionId: 'worker', trigger: 'startup', previousRun: status.session.run,
    policy: normalizeAgentContinuityPolicy(), kind: 'pending', reason: 'idle-window-expired', rechecks: 0, observedAt: now, admittedAt: now,
    evidence: { kind: 'run-ended', state: 'exited', observedAt: now },
    supervision: { phase: 'paused', activeAttemptOperationId: 'startup', reason: 'idle-window-expired', attemptCount: 0, attemptLimit: 1, observedAt: now }
  }
  const phase = (operation: AgentMuxContinuityOperation) => observeGoalExecution(goal, { ...interrupted, status: {
    ...status, session: { ...status.session, continuity: operation, continuityOperations: { resume: status.session.continuity!, startup: operation } },
    run: { ...status.run, state: 'exited' }, observation: { ...status.observation, process: 'exited', semantic: 'unknown' }, runReplacement: 'none'
  } }, now).phase
  expect(phase(pause)).toBe('ended')
  expect(phase({ ...pause, supervision: { ...pause.supervision!, attemptCount: 1 } })).toBe('unknown')
  expect(phase({ ...pause, kind: 'starting' })).toBe('unknown')
  expect(phase({ ...pause, reason: 'operation-unconfirmed' })).toBe('unknown')
  expect(phase({ ...pause, nextActionAt: now + 1000 })).toBe('unknown')
  expect(phase({ ...pause, agentSessionId: 'other' })).toBe('unknown')
})

it('keeps the original binding and validates resumed child activity against the actual successor Run', () => {
  const status = resumedWorker()
  const row = observeGoalExecution(goal, { ...interrupted, status }, now)
  expect(row).toMatchObject({ execution: references[0], phase: 'executing', resumedRunId: status.run.runId, observation: status.observation })
  const response = result(status.observation)
  response.responsibility.executions = [row]
  expect(parse(response).responsibility!.executions[0]).toEqual(row)
  for (const resumedRunId of [runId, 'unrelated-run', '']) {
    response.responsibility.executions = [{ ...row, resumedRunId }]
    expect(() => parse(response)).toThrow(expect.objectContaining({ code: 'CONTROL_PROTOCOL_ERROR' }))
  }
  const { observation: _observation, ...missing } = row
  response.responsibility.executions = [missing]
  expect(() => parse(response)).toThrow(expect.objectContaining({ code: 'CONTROL_PROTOCOL_ERROR' }))
  response.responsibility.executions = [{ ...row, phase: 'ended', alert: 'ended' }]
  expect(() => parse(response)).toThrow(expect.objectContaining({ code: 'CONTROL_PROTOCOL_ERROR' }))
  expect(observeGoalExecution(goal, { ...interrupted, status }, now, true)).toMatchObject({ binding: 'ambiguous', phase: 'unknown' })
})

it('keeps unknown recovery distinct from a confirmed interruption without suppressing original reports', () => {
  expect(observeGoalExecution(goal, interrupted, now)).toMatchObject({ phase: 'ended', alert: 'ended' })
  expect(observeGoalExecution(goal, { ...interrupted, unknown: 'Session observation failed' }, now)).toMatchObject({ phase: 'unknown' })
  for (const change of [
    (status: AgentMuxAgentRuntimeStatus) => { delete status.session.nativeBinding },
    (status: AgentMuxAgentRuntimeStatus) => { status.session.agentSessionId = 'namesake' },
    (status: AgentMuxAgentRuntimeStatus) => { status.session.hostId = 'another-host' },
    (status: AgentMuxAgentRuntimeStatus) => { status.run.runId = 'unrelated-run' },
    (status: AgentMuxAgentRuntimeStatus) => { status.session.continuity!.nativeTarget!.sessionId = 'another-native' },
    (status: AgentMuxAgentRuntimeStatus) => { status.session.continuityOperations = {
      conflict: { ...status.session.continuity!, operationId: 'conflict', previousRun: { runId: 'other-origin' } } } }
  ]) {
    const status = resumedWorker()
    change(status)
    const row = observeGoalExecution(goal, { ...interrupted, status }, now)
    expect(row).toMatchObject({ execution: references[0], phase: 'unknown', alert: 'unknown' })
    expect(row.observation).toBeUndefined()
    expect(observeGoalExecution(goal, { ...interrupted, status, report: true }, now).phase).toBe('report-review')
  }
})

it('preserves the producer output for every original evidence source and main semantic declaration', () => {
  for (const source of ['terminal-output', 'run-process', 'native-hook', 'native-transcript', 'acp', 'user', 'agentmux'] as const)
    for (const state of ['working', 'waiting', 'done', 'error'] as const) {
      const observed = observeAgent({ process: 'running', status: { state, source, observedAt: now }, timelineCapability: 'complete-events', awaitingRequest: false, terminalCapabilityUnverified: false }, now)
      expect(parse(result(observed)).responsibility!.executions[0]!.observation).toEqual(observed)
    }
})

const invalid: Array<[string, (observation: AgentObservation) => void]> = [
  ['unknown observation field', value => Object.assign(value, { inputAllowed: true })],
  ['main arbitrary field', value => Object.assign(value.mainSession!, { inputAllowed: true })],
  ['main unsupported semantic', value => Object.assign(value.mainSession!, { semantic: 'running' })],
  ['main invalid source', value => Object.assign(value.mainSession!, { source: 'title' })],
  ['main invalid time', value => { value.mainSession!.observedAt = -1 }],
  ['main invalid turn identity', value => { value.mainSession!.nativeTurnId = 'other\nturn' }],
  ['invalid observation time', value => { value.observedAt = 1.5 }],
  ['invalid source', value => Object.assign(value, { source: 'title' })],
  ['contradictory current reason', value => { value.reason = 'activity-stale' }],
  ['unbacked historical activity', value => { value.lastKnownActivity = { state: 'working', source: 'native-hook', observedAt: now } }],
  ['child arbitrary field', value => Object.assign(value.subagentSessions!.sessions[0]!, { inputAllowed: true })],
  ['child wrong original Run', value => { value.subagentSessions!.run.runId = 'another-run' }],
  ['child invalid phase', value => Object.assign(value.subagentSessions!.sessions[0]!, { phase: 'paused' })],
  ['child contradictory outcome', value => { value.subagentSessions!.sessions[0]!.outcome = 'completed' }],
  ['child contradictory pending input', value => { value.subagentSessions!.sessions[0]!.waitingFor = 'permission' }],
  ['duplicate child identity', value => { value.subagentSessions!.sessions.push({ ...value.subagentSessions!.sessions[0]! }) }]
]
it.each(invalid)('rejects malformed original observation: %s without altering the Goal or Agent identity', (_name, change) => {
  const value = result(observation(true)), original = structuredClone(value.delegations)
  change(value.responsibility.executions[0]!.observation!)
  expect(() => parse(value)).toThrow(expect.objectContaining({ code: 'CONTROL_PROTOCOL_ERROR' }))
  expect(value.delegations).toEqual(original)
})

// @vitest-environment happy-dom
import { seedStoredDemand } from '../../../test/fixtures/stored-demand.mjs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { act } from 'react'
import { expect, it, onTestFinished, vi } from 'vitest'
import { AgentMuxError, type AgentMuxHeadlessRuntime } from '@agentmux/core'
import { AGENTMUX_CONTROL_SCHEMA_VERSION } from '@agentmux/core/control'
import { AGENTMUX_RUNTIME_OWNER_PROTOCOL_VERSION } from '../../../packages/core/src/runtime-owner-protocol'
import { goalExecutionRows } from '../src/renderer/src/components/GoalExecutionTimeline'
import { useAppStore } from '../src/renderer/src/store'
import { composerConfig, composerDOM } from './helpers/composer-dom-fixture'
import { openHostGoalTransport } from './helpers/host-goal-transport'
import { injectedContextCore } from './helpers/injected-context-core'

/**
 * A Goal read that started before a confirmation must not roll the Renderer back after the
 * confirmation's receipt was published. The Host owner already holds the newer record.
 */
composerDOM()
const proposal = { summary: 'Agreed direction', criteria: [{ id: 'a', text: 'First outcome' }], openQuestions: [] }
async function openHost(runtime?: AgentMuxHeadlessRuntime) {
  const host = await openHostGoalTransport({ config: composerConfig, ...(runtime && { runtime: () => runtime }) })
  onTestFinished(() => host.dispose())
  return host
}

it('keeps a published confirmation when an older public Goal read returns later', async () => {
  const host = await openHost()
  await seedStoredDemand(host.demands, { id: 'goal', title: 'Keep my confirmation', status: 'in_progress', sessionIds: [] })
  await host.demands.proposeAlignment('goal', proposal)
  await act(async () => { await useAppStore.getState().refreshDemand('goal') })
  expect(useAppStore.getState().demands.goal?.alignment?.confirmedAt).toBeNull()

  const read = host.once('demand.show', { kind: 'hold-receipt' })
  const lateRead = useAppStore.getState().executeControl({ schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, operation: 'demand.show', requestId: 'late-read', demandId: 'goal' })
  await read.committed
  // The held read was admitted before the confirmation and will return the pre-confirmation record.
  await act(async () => { await useAppStore.getState().confirmDemandGoal('goal', 1) })
  const confirmed = useAppStore.getState().demands.goal!
  expect(confirmed.alignment?.confirmedAt).toBeGreaterThan(0)

  await act(async () => { read.release(); await lateRead })
  expect(useAppStore.getState().demands.goal?.alignment?.confirmedAt).toBe(confirmed.alignment!.confirmedAt)
  expect(useAppStore.getState().demands.goal?.updatedAt).toBe(confirmed.updatedAt)
})

it('a late Goal write receipt never republishes an older Goal over a newer owner read', async () => {
  const host = await openHost()
  await seedStoredDemand(host.demands, { id: 'goal', title: 'Original title', status: 'in_progress', sessionIds: [] })
  await act(async () => useAppStore.getState().refreshDemand('goal'))
  const held = host.once('demand.update', { kind: 'hold-receipt' })
  const write = useAppStore.getState().updateDemand('goal', { title: 'First committed title' })
  await held.committed
  const newer = await host.demands.update('goal', { title: 'Newer authoritative title' })
  await act(async () => useAppStore.getState().refreshDemand('goal'))
  const current = useAppStore.getState().demands.goal!
  expect(current.title).toBe('Newer authoritative title')
  expect(current.delegationReadCut).toBeUndefined()
  const published: Array<{ title: string; at: number }> = []
  const release = useAppStore.subscribe(state => { const goal = state.demands.goal; if (goal) published.push({ title: goal.title, at: goal.updatedAt }) })
  try {
    await act(async () => { held.release(); await write; await host.settle() })
    expect(published.length).toBeGreaterThan(0)
    expect(published.every(goal => goal.at >= newer.demand.updatedAt && goal.title === 'Newer authoritative title')).toBe(true)
    expect(useAppStore.getState().demands.goal?.updatedAt).toBe(newer.demand.updatedAt)
    expect(host.executed('demand.update')).toHaveLength(1)
    expect((await host.demands.get('goal'))!.title).toBe('Newer authoritative title')
  } finally { release() }
})

it.each([
  { delivery: 'acp-acknowledged', evidence: { source: 'acp', acpAdapterId: 'adapter', acpSessionId: 'private' } },
  { delivery: 'native-rpc-written', evidence: { source: 'native-rpc', nativeProtocolId: 'protocol', nativeActorId: 'private-actor', nativeSessionId: 'private-session' } }
] as const)('reads $delivery approvals only for confirmed original inputs and retains the last approval through an unavailable source', async ({ delivery, evidence }) => {
  const root = await mkdtemp(join(tmpdir(), 'approval-'))
  onTestFinished(async () => { vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true }) })
  const goalId = 'goal', runtimeId = 'original', agentSessionId = 'worker', run = { runId: 'original-run' }
  const inputKey = { kind: 'prompt' as const, agentSessionId, expectedRun: run, submissionId: 'start' }
  const selection = { goalId, dispatchOperationId: inputKey.submissionId }
  const attribution = { ...selection, kind: 'explicit-goal-selection' as const, inputKey, actor: { kind: 'user' as const, id: 'author' }, at: 3 }
  const expectedRequest = { kind: 'permission' as const, id: 'request', agentSessionId, title: 'Read result',
    options: [{ id: 'accept', kind: 'allow-once' as const, label: 'Allow once' }], evidence: { ...evidence, run, observedAt: 2 } }
  const response = { kind: 'permission' as const, requestId: expectedRequest.id, decision: { outcome: 'selected' as const, optionId: 'accept' } }
  const core = await injectedContextCore(root, {
    kind: 'agent', agentSessionId, hostId: 'local', providerId: 'codex', executorId: 'codex', workspacePath: root,
    capabilityHash: 'private', hookBindingId: 'private', hookToken: 'private', run, retiredRuns: [], createdAt: 1, updatedAt: 3,
    interactionOperations: { answer: { operationId: 'answer', agentSessionId, run, expectedRequest, response,
      goalApproval: attribution, authorHuman: true, delivery, nativeAdoption: 'unknown' } }
  })
  onTestFinished(() => core.dispose())
  const read = vi.spyOn(core.core, 'listAgentGoalApprovals')
  const respond = vi.spyOn(core.core, 'respondAgentInteraction')
  const owner: ReturnType<AgentMuxHeadlessRuntime['ownerIdentity']> = { runtimeId, ownerInstanceId: 'instance',
    protocolVersion: AGENTMUX_RUNTIME_OWNER_PROTOCOL_VERSION, processId: process.pid, ctxmux: null, availability: 'connected' }
  const ownerIdentity = vi.fn(() => owner)
  const host = await openHost({ client: core.core, ownerIdentity: () => ownerIdentity() } as AgentMuxHeadlessRuntime)
  const target = { kind: 'space-member', source: { runtimeId, spaceId: 'space', regionId: 'region', admission: { kind: 'creation', operationId: 'open' } },
    execution: { runtimeId, agentSessionId } } as const
  await seedStoredDemand(host.demands, { id: goalId, title: 'Original', sessionIds: [target], assigneeSessionIds: [target] })
  await host.demands.prepareDispatch(goalId, { target, operationId: inputKey.submissionId, runId: run.runId, execution: 'finite', prompt: 'Work', agentMuxNote: '' })
  await host.demands.recordDispatchPhase(goalId, inputKey.submissionId, { stage: 'submitted' })
  ownerIdentity.mockClear()
  const unconfirmed = (await host.rpc.call('goal.inspect', { goalId })).goal!
  expect(unconfirmed.address?.runtimeId).toBe(runtimeId)
  expect(unconfirmed.approvalObservationIssue).toBeUndefined()
  expect(ownerIdentity).toHaveBeenCalledTimes(1) // Goal link only.
  expect(read).not.toHaveBeenCalled()

  await host.demands.recordDispatchPhase(goalId, inputKey.submissionId, { stage: 'confirmed',
    receipt: { kind: 'core-input', inputKey, outcome: 'admitted', observedAt: 2 } })
  const refresh = async () => {
    await act(async () => useAppStore.getState().refreshDemand(goalId))
    return useAppStore.getState().demands[goalId]!
  }
  const confirmed = await refresh()
  expect(read.mock.calls).toEqual([[agentSessionId, goalId]])
  expect(confirmed.approvalObservations).toEqual([{ operationId: 'answer', attribution, requestId: expectedRequest.id,
    decision: 'approved', delivery, nativeCompleted: false }])
  expect(confirmed.approvalObservationIssue).toBeUndefined()
  const linked = goalExecutionRows(confirmed).flatMap(row => row.events.filter(event => event.approval)
    .map(event => ({ start: row.original, approval: event.approval })))
  expect(linked).toEqual([{ start: { kind: 'start', operationId: inputKey.submissionId }, approval: confirmed.approvalObservations![0] }])
  expect(respond).not.toHaveBeenCalled()

  ownerIdentity.mockImplementation(() => { throw new AgentMuxError('Original identity unavailable', 'CONTROL_UNAVAILABLE') })
  await host.demands.update(goalId, { title: 'New title' })
  const unavailable = await refresh()
  expect(unavailable.title).toBe('New title')
  expect(unavailable.approvalObservations).toEqual(confirmed.approvalObservations)
  expect(unavailable.approvalObservationIssue).toMatch(/refresh/i)
  expect(read).toHaveBeenCalledTimes(1)
  const answer = { agentSessionId, expectedRun: run, expectedRequest, response, operationId: 'answer', goalApproval: selection }
  await expect(host.hostGoals.approval(answer, attribution.actor, {})).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
  ownerIdentity.mockReturnValue({ ...owner, runtimeId: 'another' })
  await expect(host.hostGoals.approval(answer, attribution.actor, {})).rejects.toMatchObject({ code: 'GOAL_APPROVAL_SOURCE_UNCONFIRMED' })
  expect((await host.rpc.call('goal.inspect', { goalId })).goal?.approvalObservations).toBeUndefined()
  expect(read).toHaveBeenCalledTimes(1)

  ownerIdentity.mockReturnValue(owner)
  read.mockRejectedValueOnce(new Error('Session source unavailable'))
  const missing = await refresh()
  expect(missing.approvalObservationIssue).toMatch(/refresh/i)
  expect(missing.approvalObservations).toEqual(confirmed.approvalObservations)
  const recovered = await refresh()
  expect(recovered.approvalObservations).toEqual(confirmed.approvalObservations)
  expect(recovered.approvalObservationIssue).toBeUndefined()
  expect(read).toHaveBeenCalledTimes(3)
  await expect(host.hostGoals.approval({ ...answer, expectedRun: { runId: 'another-run' } }, attribution.actor, {}))
    .rejects.toMatchObject({ code: 'GOAL_APPROVAL_SOURCE_UNCONFIRMED' })
  expect(respond).not.toHaveBeenCalled()
  await expect(host.hostGoals.approval(answer, attribution.actor, {})).resolves.toMatchObject({
    operationId: 'answer', delivery, goalApproval: attribution })
  expect(respond).toHaveBeenCalledTimes(1)
  expect(core.writes).toEqual([])
})

import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentMuxError, AgentMuxRpcService, AgentMuxSpatialStateStore, agentPromptCondition, nativeInputObservationUnavailable,
  type AgentMuxHeadlessRuntime, type AgentProvider } from '@agentmux/core'
import { createWorkspaceLayout, createWorkbenchViewLayout } from '@agentmux/core/spatial-layout'
import { openDemandStore } from '@agentmux/demand'
import { parseAgentMuxCliInvocation } from '../../../packages/core/src/agentmux-cli-commands.js'
import { injectedContextCore } from '../../desktop/test/helpers/injected-context-core.js'
import { contributeGoalDiscussionBinding } from '../src/goal-discussion-bindings.js'
import { createHostGoals } from '../src/goals.js'
import { fixtureHostExecutorOptions } from './helpers/configured-executor-owner.js'

const cleanup: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

const person = { principal: { kind: 'user' as const, id: 'original-person' } }
const device = { principal: { kind: 'device' as const, id: 'original-device' } }

async function finishTurn(io: Pick<Awaited<ReturnType<typeof injectedContextCore>>, 'store' | 'core'>, agentSessionId: string) {
  const previous = (await io.store.readMetadata(agentSessionId))!, observedAt = Date.now()
  await io.store.compareAndSwapMetadata(previous, { ...previous, updatedAt: observedAt, semanticStatus: {
    state: 'done', source: 'native-hook', observedAt, stateEnteredAt: observedAt, nativeTurnId: 'completed'
  } })
  await (io.core as unknown as { registry: { load(host: string): Promise<void> } }).registry.load('local')
}

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'goal-verification-'))
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  const configurationPath = join(root, 'configuration.json')
  await writeFile(configurationPath, JSON.stringify({ executors: { claude: { label: 'Test', providerId: 'claude', command: 'claude', args: [], env: {}, injectAgentMuxGuide: false } } }))
  const io = await injectedContextCore(root, undefined, fixtureHostExecutorOptions(() => configurationPath))
  cleanup.push(io.dispose)
  const initial = await io.core.createAgent({ agentSessionId: 'recipient', providerId: 'claude', executorId: 'claude',
    workspacePath: root, createOperationId: 'original-agent', injectAgentMuxGuide: false })
  const { agentSessionId, run } = initial
  const target = { kind: 'agent' as const, hostId: 'local', agentSessionId, tabId: 'tab', regionId: 'region' }
  const spatialPath = join(root, 'spatial.json')
  const spatial = new AgentMuxSpatialStateStore(spatialPath)
  await spatial.commit({ expectedRevision: 0, graph: {
    spaces: [{ spaceId: 'space', kind: 'mote', topicId: 'topic', hostId: 'local', name: 'Original', directoryPath: root, projectId: null }],
    zones: [{ zoneId: 'zone', kind: 'home', hostId: 'local', workspaceId: 'workspace', directoryPath: root, branch: null }],
    bindings: [{ spaceId: 'space', zoneId: 'zone' }],
    tabs: [{ tabId: target.tabId, zoneId: 'zone', workspaceId: 'workspace', name: 'Original', regionIds: [target.regionId] }],
    regions: [{ tabId: target.tabId, regionId: target.regionId, kind: 'agent', agentSessionId, runId: run.runId, execution: { hostId: target.hostId, cwd: root } }],
    layouts: { workspace: createWorkspaceLayout('group', [target.tabId]) }, tabLayouts: { tab: createWorkbenchViewLayout(target.regionId) }, resources: {}
  } })
  const open = async (client: typeof io.core) => {
    vi.spyOn((client as unknown as { screenEvidence: { wait(): Promise<number> } }).screenEvidence, 'wait').mockResolvedValue(0)
    const { runtimeId } = await client.agentCreationAuthority()
    const runtime = () => ({ client, ownerIdentity: () => ({ runtimeId }) }) as AgentMuxHeadlessRuntime
    const goals = createHostGoals({ configurationPath, runtime, spatial: new AgentMuxSpatialStateStore(spatialPath),
      projects: async () => [], coreCall: async () => { throw Error('Unexpected replacement Agent or message') } })
    const dispose = () => goals.dispose()
    cleanup.push(dispose)
    const rpc = new AgentMuxRpcService({ coreClients: () => [{ hostId: 'local', client }], goalControl: goals.execute, goalParticipation: goals.participation })
    return { goals, rpc, client, dispose }
  }
  const original = await open(io.core)
  const create = async (operationId: string) => (await original.rpc.call('goal.create', {
    operationId, title: 'Check this result', risk: 'low', confirmation: 'user', assigneeSessionIds: [agentSessionId], supervisorSessionId: agentSessionId
  }, person)).goal.id
  const goalId = await create('create-a'), otherId = await create('create-b')
  await contributeGoalDiscussionBinding({ spatial, goalId, binding: { schema: 'agentmux.goal-discussion-binding.v1',
    tabId: target.tabId, regionId: target.regionId, recipient: { kind: 'agent', hostId: target.hostId, agentSessionId } } })
  const request = { goalId, operationId: 'original-check', mode: 'grounding' as const }
  const input = { goalId, operationId: request.operationId, hostId: target.hostId, agentSessionId, expectedRun: run, evidence: 'prompt-input' as const }
  const read = () => openDemandStore({ root: original.goals.demands.root }).snapshot()
  const closeView = async () => {
    const state = (await spatial.read())!
    await spatial.commit({ expectedRevision: state.revision, allowEntityRemoval: true, graph: { ...state.graph, tabs: [], regions: [], layouts: {}, tabLayouts: {} } })
  }
  const restart = async () => {
    await original.dispose()
    cleanup.splice(cleanup.indexOf(original.dispose), 1)
    const next = await io.make()
    return { ...await open(next.core), ...next }
  }
  return { ...original, io, root, request, input, otherId, target, read, closeView, restart }
}

it('confirms a real discussion input only on its own Goal, even with the same Agent, role and operation elsewhere', async () => {
  const { rpc, io, root, request, input, otherId, target, read } = await fixture()
  const check = await parseAgentMuxCliInvocation(['goal', 'discuss', '--goal', request.goalId, '--mode', request.mode, '--operation-id', request.operationId])
  expect(check.command.method).toBe('goal.discuss')
  expect(check.params).toEqual(request)
  const accepted = await rpc.call('goal.discuss', check.params as typeof request, person)
  const saved = await read(), writes = [...io.writes]
  expect(accepted.goal.participations).toMatchObject([{ operationId: input.operationId, agentSessionId: input.agentSessionId }])
  await expect(rpc.call('goal.participation.confirm', { ...input, goalId: otherId }, person)).rejects.toMatchObject({ code: 'CONTROL_REQUEST_CONFLICT' })
  expect(await read()).toEqual(saved)
  const proof = join(root, 'participation.json')
  await writeFile(proof, JSON.stringify(input))
  const confirmation = await parseAgentMuxCliInvocation(['goal', 'participation', 'confirm', '--data', proof])
  expect(confirmation.command.method).toBe('goal.participation.confirm')
  expect(confirmation.params).toEqual(input)
  expect((await rpc.call('goal.participation.confirm', confirmation.params as typeof input, person)).goal.participations).toEqual(accepted.goal.participations)
  expect(await read()).toEqual(saved)
  await expect(rpc.call('goal.discuss', { ...request, goalId: otherId, verificationTarget: target }, person)).rejects.toMatchObject({ code: 'CONTROL_REQUEST_CONFLICT' })
  const collision = await read()
  await expect(rpc.call('goal.participation.confirm', { ...input, goalId: otherId }, person)).rejects.toMatchObject({ code: 'CONTROL_REQUEST_CONFLICT' })
  expect(await read()).toEqual(collision)
  expect(io.writes).toEqual(writes)
})

it.each(['finite', 'continue'] as const)('keeps the original %s Goal Start input available to participation confirmation', async execution => {
  const { rpc, input, otherId, read, io } = await fixture()
  const { goalId, operationId, agentSessionId } = input
  let continuation
  if (execution === 'continue') {
    const aligned = await rpc.call('goal.update', { goalId, operationId: 'alignment', patch: { alignment: {
      summary: 'Check this result', criteria: [{ id: 'criterion', text: 'All original operations are retained.' }], openQuestions: []
    } } }, person)
    const alignmentRevision = aligned.goal.alignment!.revision
    await rpc.call('goal.confirm', { goalId, expectedRevision: alignmentRevision, operationId: 'confirm' }, person)
    continuation = { alignmentRevision, intervalMs: 60_000 }
    await finishTurn(io, agentSessionId)
  }
  const start = await rpc.call('goal.start', { goalId, operationId, sessionId: agentSessionId, ...(continuation ? { continuation } : {}) }, person)
  expect(start.goal.dispatches).toMatchObject([{ operationId, execution, stage: 'confirmed' }])
  const inspect = io.core.inspectAgentPromptSubmission.bind(io.core)
  vi.spyOn(io.core, 'inspectAgentPromptSubmission').mockImplementation(async key => {
    const receipt = await inspect(key)
    if (receipt?.admission?.intent?.message) receipt.admission.intent.message.systemContext = 'An earlier version of the original platform context'
    return receipt
  })
  const before = await read(), writes = [...io.writes]
  await expect(rpc.call('goal.participation.confirm', { ...input, goalId: otherId }, person)).rejects.toMatchObject({ code: 'CONTROL_REQUEST_CONFLICT' })
  expect(await read()).toEqual(before)
  const confirmed = await rpc.call('goal.participation.confirm', input, person)
  expect(confirmed.goal.participations).toMatchObject([{ operationId: input.operationId, agentSessionId: input.agentSessionId }])
  const saved = await read()
  expect(await rpc.call('goal.participation.confirm', input, person)).toEqual(confirmed)
  expect(await read()).toEqual(saved)
  expect(io.writes).toEqual(writes)
})

it.each(['discussion', 'selected'] as const)('recovers an acknowledged %s check after view closure and owner restart without input', async route => {
  const { rpc, io, request, target, read, closeView, restart } = await fixture()
  const check = route === 'selected' ? { ...request, verificationTarget: target } : request
  const accepted = await rpc.call('goal.discuss', check, device)
  const saved = await read(), writes = [...io.writes]
  expect(accepted.receipt).toMatchObject({ route: 'discussion', agentSessionId: target.agentSessionId, tabId: target.tabId, regionId: target.regionId })
  await closeView()
  const fresh = await restart()
  const submit = vi.spyOn(fresh.client, 'submitAgentPrompt')
  expect((await fresh.rpc.call('goal.discuss', check, device)).receipt).toEqual(accepted.receipt)
  expect(submit).not.toHaveBeenCalled()
  expect(await read()).toEqual(saved)
  expect(io.writes).toEqual(writes)
  expect(io.start).toHaveBeenCalledTimes(1)
  expect(io.stop).not.toHaveBeenCalled()
})

it('registers a late acknowledgement on its original Run after permission is restored, without sending to the newer Run', async () => {
  const { rpc, io, request, input, read, closeView, restart } = await fixture()
  let revoked = false
  const submit = io.core.submitAgentPrompt.bind(io.core)
  vi.spyOn(io.core, 'submitAgentPrompt').mockImplementationOnce(async (...args) => {
    const accepted = await submit(...args)
    revoked = true
    return accepted
  })
  await expect(rpc.call('goal.discuss', request, { ...person, assertCurrent() {
    if (revoked) throw new AgentMuxError('Verification permission withdrawn', 'CONTROL_PERMISSION_DENIED')
  } })).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  const before = await read(), writes = [...io.writes]
  expect(before.demands.find(goal => goal.id === request.goalId)!.participations).toEqual([])
  await closeView()
  const fresh = await restart()
  const creation = await fresh.client.inspectAgentCreation(input.agentSessionId)
  if (creation.kind !== 'agent') throw Error('Expected a retained Agent')
  vi.spyOn(fresh.client, 'inspectAgentCreation').mockResolvedValue({ ...creation, run: { runId: 'new-run' }, retiredRuns: [creation.run] })
  const inspected = vi.spyOn(fresh.client, 'inspectAgentPromptSubmission')
  const repeated = vi.spyOn(fresh.client, 'submitAgentPrompt')
  const confirmed = await fresh.rpc.call('goal.discuss', request, person).then(result => result.goal, error => ({ error }))
  expect(inspected.mock.calls[0]![0]).toEqual({ kind: 'prompt', agentSessionId: input.agentSessionId, expectedRun: input.expectedRun, submissionId: input.operationId })
  expect(inspected.mock.calls.every(([key]) => key.expectedRun.runId === input.expectedRun.runId)).toBe(true)
  expect(confirmed).toMatchObject({ participations: [{ operationId: input.operationId, agentSessionId: input.agentSessionId }] })
  expect(repeated).not.toHaveBeenCalled()
  expect(io.writes).toEqual(writes)
  expect(io.stop).not.toHaveBeenCalled()
})

it('requires the exact predecessor, epoch, original author and current permission for an acknowledged input', async () => {
  const { rpc, io, request, input, target, read } = await fixture()
  const check = { ...request, verificationTarget: target }
  await expect(rpc.call('goal.discuss', check, {})).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  const accepted = await rpc.call('goal.discuss', check, person)
  const before = await read(), writes = [...io.writes]
  await expect(rpc.call('goal.participation.confirm', input, device)).rejects.toMatchObject({ code: 'CONTROL_REQUEST_CONFLICT' })
  const inspect = io.core.inspectAgentPromptSubmission.bind(io.core)
  for (const change of [{ afterSubmissionId: 'other-predecessor' }, { inputEpoch: 'another-epoch' }]) {
    const receipt = await inspect({ kind: 'prompt', agentSessionId: input.agentSessionId, expectedRun: input.expectedRun, submissionId: input.operationId })
    const intent = receipt?.admission?.intent?.admissionIntent
    if (!receipt || intent?.kind !== 'exact-condition') throw Error('Expected an exact original prompt')
    Object.assign(intent.condition, change)
    vi.spyOn(io.core, 'inspectAgentPromptSubmission').mockResolvedValueOnce(receipt)
    await expect(rpc.call('goal.participation.confirm', input, person)).rejects.toMatchObject({ code: 'CONTROL_REQUEST_CONFLICT' })
  }
  expect((await rpc.call('goal.discuss', check, person)).receipt).toEqual(accepted.receipt)
  expect(await read()).toEqual(before)
  expect(io.writes).toEqual(writes)
})

it('does not repeat a concurrent verification while Core has no visible admission', async () => {
  const { rpc, io, request, target } = await fixture()
  const check = { ...request, verificationTarget: target }
  const submit = io.core.submitAgentPrompt.bind(io.core)
  const attempts = vi.spyOn(io.core, 'submitAgentPrompt').mockImplementationOnce(async (...args) => {
    await expect(rpc.call('goal.discuss', check, person)).rejects.toMatchObject({ code: 'GOAL_DISCUSSION_UNCONFIRMED' })
    return submit(...args)
  })
  const accepted = await rpc.call('goal.discuss', check, person)
  expect((await rpc.call('goal.discuss', check, person)).receipt).toEqual(accepted.receipt)
  expect(attempts).toHaveBeenCalledTimes(1)
})

it.each(['prepared', 'attempted'] as const)('recovers a crash at the durable %s boundary without guessing from an empty read', async stage => {
  const { rpc, goals, io, request, read, restart, input } = await fixture()
  const transition = goals.demands.transitionGroundingInput.bind(goals.demands)
  vi.spyOn(goals.demands, 'transitionGroundingInput').mockImplementationOnce(async (...args) => {
    if (stage === 'attempted') await transition(...args)
    throw Error('Lost Host before Core input')
  })
  const initial = vi.spyOn(io.core, 'submitAgentPrompt')
  await expect(rpc.call('goal.discuss', request, person)).rejects.toThrow('Lost Host')
  expect(initial).not.toHaveBeenCalled()
  const before = await read()
  expect(before.demands.find(goal => goal.id === request.goalId)!.discussionInputs).toMatchObject([{ grounding: { state: stage } }])
  const fresh = await restart()
  const submit = vi.spyOn(fresh.client, 'submitAgentPrompt')
  const next = fresh.rpc.call('goal.discuss', request, person)
  if (stage === 'attempted') {
    await expect(next).rejects.toMatchObject({ code: 'GOAL_DISCUSSION_UNCONFIRMED' })
    expect(submit).not.toHaveBeenCalled()
    expect(await read()).toEqual(before)
  } else {
    const accepted = await next
    expect((await fresh.rpc.call('goal.discuss', request, person)).receipt).toEqual(accepted.receipt)
    expect(submit).toHaveBeenCalledTimes(1)
    expect(submit.mock.calls[0]![0]).toMatchObject({ operationId: input.operationId, expectedRun: input.expectedRun })
  }
})

it('leaves a legacy verification with no durable attempt evidence read-only after restart', async () => {
  const { goals, request, read, restart, input } = await fixture()
  await goals.demands.prepareDiscussionInput(request.goalId, { operationId: request.operationId, mode: 'grounding',
    hostId: input.hostId, agentSessionId: input.agentSessionId, runId: input.expectedRun.runId, afterSubmissionId: null,
    prompt: 'Original verification', agentMuxNote: 'Original context' })
  const before = await read(), fresh = await restart()
  const submit = vi.spyOn(fresh.client, 'submitAgentPrompt')
  await expect(fresh.rpc.call('goal.discuss', request, person)).rejects.toMatchObject({ code: 'GOAL_DISCUSSION_UNCONFIRMED' })
  expect(await read()).toEqual(before)
  expect(submit).not.toHaveBeenCalled()
})

async function nativeVerification() {
  const original = await fixture(), { io, input } = original
  const row = (await io.store.readMetadata(input.agentSessionId))!
  await io.store.compareAndSwapMetadata(row, { ...row,
    nativeBinding: { source: 'user-selected', run: row.run, observedAt: row.updatedAt },
    nativeHandle: { kind: 'provider', providerId: row.providerId, sessionId: 'original-thread' } })
  await (io.core as unknown as { registry: { load(host: string): Promise<void> } }).registry.load('local')
  const send = vi.fn(async () => ({ outcome: 'admitted' as const, turnId: 'verification-turn' }))
  const assertCurrent = vi.fn(async () => {})
  const prepare = vi.fn<NonNullable<AgentProvider['prepareNativeInput']>>(async (_context, source) => ({
    plan: { kind: 'native-rpc', protocolId: 'verification-protocol', actorId: 'verification-actor',
      sourceId: JSON.stringify([source.providerId, source.nativeSessionId]), threadId: source.nativeSessionId, operation: 'start-or-steer' },
    assertCurrent, send, dispose: async () => {}
  }))
  const connect = (client: typeof io.core) => {
    const provider = client.providers.get(row.providerId), previous = provider.prepareNativeInput
    provider.prepareNativeInput = prepare
    cleanup.push(async () => { if (previous) provider.prepareNativeInput = previous; else delete provider.prepareNativeInput })
  }
  connect(io.core)
  const key = { kind: 'prompt' as const, agentSessionId: input.agentSessionId, expectedRun: input.expectedRun, submissionId: input.operationId }
  return { ...original, prepare, assertCurrent, send, key, connect }
}

it('preserves the original resource ordinal on a native preparation refusal', async () => {
  const { rpc, request, assertCurrent, send } = await nativeVerification()
  const failure = new AgentMuxError('Unavailable', 'AGENT_PROMPT_IMAGE_UNAVAILABLE', '1',
    { disposition: 'not_applied', confirmedInputBytes: 0 })
  assertCurrent.mockRejectedValueOnce(failure)
  await expect(rpc.call('goal.discuss', request, device)).rejects.toMatchObject({
    code: failure.code, detail: failure.detail, controlFailure: failure.controlFailure
  })
  expect(send).not.toHaveBeenCalled()
})

it.each([['before', true], ['before', false], ['after', true]] as const)('keeps a native busy refusal %s the claim on its exact verification (explicit=%s)', async (phase, explicit) => {
  const { io, rpc, request, assertCurrent, send, key, connect, restart, read } = await nativeVerification()
  const notApplied = { disposition: 'not_applied' as const, confirmedInputBytes: 0 }
  const busy = new AgentMuxError('Busy', 'NATIVE_COMPOSER_BUSY', undefined, explicit ? notApplied : undefined)
  if (phase === 'after') assertCurrent.mockResolvedValueOnce(undefined)
  assertCurrent.mockRejectedValueOnce(busy)
  await expect(rpc.call('goal.discuss', request, device)).rejects.toMatchObject({
    code: phase === 'before' ? busy.code : 'AGENT_PROMPT_INPUT_NOT_APPLIED', controlFailure: notApplied
  })
  const first = await io.core.inspectAgentPromptSubmission(key)
  if (phase === 'before') expect(first).toBeNull()
  else expect(first?.admission).toMatchObject({ inputKey: key, notApplied: true, acknowledged: false })
  expect(send).not.toHaveBeenCalled()
  const saved = await read(), fresh = await restart()
  connect(fresh.client)
  const submit = vi.spyOn(fresh.client, 'submitAgentPrompt')
  await expect(fresh.rpc.call('goal.discuss', request, person)).rejects.toMatchObject({ code: 'CONTROL_REQUEST_CONFLICT' })
  expect(submit).not.toHaveBeenCalled()
  expect(saved.demands.find(goal => goal.id === request.goalId)!.discussionInputs).toMatchObject([
    { operationId: request.operationId, grounding: { state: phase === 'before' ? 'not-applied' : 'attempted' } }
  ])
  if (phase === 'before') {
    const accepted = await fresh.rpc.call('goal.discuss', request, device)
    expect(accepted.goal.participations).toMatchObject([{ operationId: request.operationId, agentSessionId: key.agentSessionId }])
    expect((await fresh.rpc.call('goal.discuss', request, device)).receipt).toEqual(accepted.receipt)
    expect((await fresh.client.inspectAgentPromptSubmission(key))?.admission).toMatchObject({ inputKey: key, acknowledged: true })
    expect(submit).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledTimes(1)
  } else {
    await expect(fresh.rpc.call('goal.discuss', request, device)).rejects.toMatchObject({ code: 'GOAL_DISCUSSION_UNCONFIRMED' })
    expect(await read()).toEqual(saved)
    expect(submit).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
  }
  expect(io.writes).toEqual([])
})

it.each(['listener', 'queue-source', 'executable'] as const)('continues the original check after an unclaimed native %s observation recovers', async phase => {
  const { io, rpc, request, target, prepare, send, key, connect, restart, read } = await nativeVerification()
  const check = phase === 'listener' ? { ...request, verificationTarget: target } : request
  const code = phase === 'executable' ? 'AGENT_SESSION_HISTORY_IDENTITY_UNAVAILABLE' : 'AGENT_NATIVE_INPUT_UNAVAILABLE'
  const gap = nativeInputObservationUnavailable('Original source not observed', code, phase)
  prepare.mockRejectedValueOnce(gap)
  await expect(rpc.call('goal.discuss', check, device)).rejects.toMatchObject({
    code, detail: gap.detail, controlFailure: { disposition: 'not_applied', confirmedInputBytes: 0 }
  })
  expect(await io.core.inspectAgentPromptSubmission(key)).toBeNull()
  expect(send).not.toHaveBeenCalled()
  const saved = await read(), fresh = await restart()
  connect(fresh.client)
  await expect(fresh.rpc.call('goal.discuss', check, person)).rejects.toMatchObject({ code: 'CONTROL_REQUEST_CONFLICT' })
  const status = await fresh.client.statusAgent(key.agentSessionId)
  vi.spyOn(fresh.client, 'statusAgent').mockResolvedValueOnce({ ...status, session: { ...status.session, run: { runId: 'replacement' } } })
  await expect(fresh.rpc.call('goal.discuss', check, device)).rejects.toMatchObject({ code: 'GOAL_DISCUSSION_UNCONFIRMED' })
  expect(await read()).toEqual(saved)
  expect(prepare).toHaveBeenCalledTimes(1)
  const accepted = await fresh.rpc.call('goal.discuss', check, device)
  expect(saved.demands.find(goal => goal.id === request.goalId)!.discussionInputs).toMatchObject([{ grounding: { state: 'not-applied' } }])
  expect((await fresh.client.inspectAgentPromptSubmission(key))?.admission).toMatchObject({ inputKey: key, acknowledged: true })
  expect((await fresh.rpc.call('goal.discuss', check, device)).receipt).toEqual(accepted.receipt)
  expect(prepare).toHaveBeenCalledTimes(2)
  expect(send).toHaveBeenCalledTimes(1)
  expect(io.writes).toEqual([])
})

it.each(['unknown', 'partial', 'unqualified', 'foreign', 'unmarked-busy'] as const)('does not replay a native observation with %s evidence after an empty read', async evidence => {
  const { io, rpc, request, read, restart, input } = await fixture()
  const gap = nativeInputObservationUnavailable('Original source not observed', 'AGENT_NATIVE_INPUT_UNAVAILABLE', 'listener')
  const foreign = { kind: 'prompt', agentSessionId: input.agentSessionId, expectedRun: input.expectedRun, submissionId: 'different-check' }
  const detail = evidence === 'foreign' ? JSON.stringify({ unclaimedPromptInput: foreign })
    : evidence === 'unqualified' || evidence === 'unmarked-busy' ? undefined : gap.detail
  const failure = new AgentMuxError(gap.message, evidence === 'unmarked-busy' ? 'NATIVE_COMPOSER_BUSY' : gap.code, detail,
    { disposition: evidence === 'unknown' ? 'unknown' : 'not_applied', confirmedInputBytes: evidence === 'partial' ? 1 : 0 })
  vi.spyOn(io.core, 'submitAgentPrompt').mockRejectedValueOnce(failure)
  await expect(rpc.call('goal.discuss', request, device)).rejects.toMatchObject({ code: failure.code })
  const saved = await read(), fresh = await restart()
  const submit = vi.spyOn(fresh.client, 'submitAgentPrompt')
  await expect(fresh.rpc.call('goal.discuss', request, device)).rejects.toMatchObject({ code: 'GOAL_DISCUSSION_UNCONFIRMED' })
  expect(submit).not.toHaveBeenCalled()
  expect(await read()).toEqual(saved)
})

it('keeps a native listener failure after the input claim on the original receipt', async () => {
  const { io, rpc, request, prepare, send, key, read, restart, connect } = await nativeVerification()
  send.mockRejectedValueOnce(nativeInputObservationUnavailable('Original source not observed', 'AGENT_NATIVE_INPUT_UNAVAILABLE', 'listener'))
  await expect(rpc.call('goal.discuss', request, device)).rejects.toMatchObject({
    code: 'AGENT_PROMPT_INPUT_UNCONFIRMED', controlFailure: { disposition: 'unknown', confirmedInputBytes: null }
  })
  expect((await io.core.inspectAgentPromptSubmission(key))?.admission).toMatchObject({ inputKey: key, acknowledged: false })
  const saved = await read(), fresh = await restart()
  connect(fresh.client)
  await expect(fresh.rpc.call('goal.discuss', request, device)).rejects.toMatchObject({ code: 'GOAL_DISCUSSION_UNCONFIRMED' })
  expect(saved.demands.find(goal => goal.id === request.goalId)!.discussionInputs).toMatchObject([{ grounding: { state: 'attempted' } }])
  expect(await read()).toEqual(saved)
  expect(prepare).toHaveBeenCalledTimes(1)
  expect(send).toHaveBeenCalledTimes(1)
})

it('keeps an explicitly unsubmitted input until the exact selected view and authorization return', async () => {
  const { io, rpc, request, read, target, restart, root } = await fixture()
  const check = { ...request, verificationTarget: target }
  const refusal = new AgentMuxError('Read-only preparation failed', 'AGENT_PROMPT_PREPARATION_FAILED', undefined,
    { disposition: 'not_applied', confirmedInputBytes: 0 })
  vi.spyOn(io.core, 'submitAgentPrompt').mockRejectedValueOnce(refusal)
  await expect(rpc.call('goal.discuss', check, device)).rejects.toMatchObject({ code: refusal.code })
  const before = await read(), fresh = await restart()
  const submit = vi.spyOn(fresh.client, 'submitAgentPrompt')
  const spatial = new AgentMuxSpatialStateStore(join(root, 'spatial.json'))
  const { graph, revision } = (await spatial.read())!
  const changed = structuredClone(graph)
  changed.regions[0]!.agentSessionId = 'replacement'
  const moved = await spatial.commit({ expectedRevision: revision, graph: changed })
  await expect(fresh.rpc.call('goal.discuss', check, device)).rejects.toMatchObject({ code: 'GOAL_DISCUSSION_UNCONFIRMED' })
  expect(await read()).toEqual(before)
  expect(submit).not.toHaveBeenCalled()
  await spatial.commit({ expectedRevision: moved.revision, graph })
  const confirmed = await fresh.rpc.call('goal.discuss', check, device)
  expect(confirmed.receipt).toMatchObject({ agentSessionId: target.agentSessionId })
  expect(submit).toHaveBeenCalledTimes(1)
})

it('preserves the original unacknowledged claim after losing the input reply', async () => {
  const { io, rpc, request, input, restart } = await fixture()
  io.loseNextAck()
  await expect(rpc.call('goal.discuss', request, person)).rejects.toThrow()
  const original = await io.core.inspectAgentPromptSubmission({ kind: 'prompt', agentSessionId: input.agentSessionId,
    expectedRun: input.expectedRun, submissionId: input.operationId })
  expect(original?.admission).toBeDefined()
  expect(original?.admission?.acknowledged).not.toBe(true)
  const writes = [...io.writes], requests = [...io.requests]
  expect(writes.length).toBeGreaterThan(0)
  const fresh = await restart()
  const submit = vi.spyOn(fresh.client, 'submitAgentPrompt')
  await expect(fresh.rpc.call('goal.discuss', request, person)).rejects.toMatchObject({ code: 'GOAL_DISCUSSION_UNCONFIRMED' })
  expect(submit).not.toHaveBeenCalled()
  expect(io.writes).toEqual(writes)
  expect(io.requests).toEqual(requests)
})

it.each(['discussion', 'selected'] as const)('continues a %s check only after Core reports the manual predecessor won before admission', async route => {
  const { rpc, io, request, input, target, restart } = await fixture()
  const check = route === 'selected' ? { ...request, verificationTarget: target } : request
  const submit = io.core.submitAgentPrompt.bind(io.core)
  const previous = agentPromptCondition(io.core.agentSession(input.agentSessionId))
  const first = vi.spyOn(io.core, 'submitAgentPrompt').mockImplementationOnce(async (prompt, authority) => {
    await submit({ agentSessionId: input.agentSessionId, prompt: 'Manual first', operationId: 'manual-first', ...previous, authorHuman: true })
    return submit(prompt, authority)
  })
  await expect(rpc.call('goal.discuss', check, device)).rejects.toMatchObject({
    code: 'AGENT_PROMPT_CONDITION_CHANGED', controlFailure: { disposition: 'not_applied', confirmedInputBytes: 0 }
  })
  expect(first.mock.calls[0]![0]).toMatchObject(previous)
  const fresh = await restart()
  const continued = vi.spyOn(fresh.client, 'submitAgentPrompt')
  await expect(fresh.rpc.call('goal.discuss', check, person)).rejects.toMatchObject({ code: 'CONTROL_REQUEST_CONFLICT' })
  const originalStatus = await fresh.client.statusAgent(input.agentSessionId)
  vi.spyOn(fresh.client, 'statusAgent').mockResolvedValueOnce({ ...originalStatus, session: { ...originalStatus.session, run: { runId: 'new-run' } } })
  await expect(fresh.rpc.call('goal.discuss', check, device)).rejects.toMatchObject({ code: 'GOAL_DISCUSSION_UNCONFIRMED' })
  vi.spyOn(fresh.client, 'readAgentInputEpoch').mockResolvedValueOnce('another-epoch')
  await expect(fresh.rpc.call('goal.discuss', check, device)).rejects.toMatchObject({ code: 'GOAL_DISCUSSION_UNCONFIRMED' })
  expect(continued).not.toHaveBeenCalled()
  const writes = [...io.writes]
  await expect(fresh.rpc.call('goal.discuss', check, device)).rejects.toMatchObject({
    code: 'AGENT_TURN_END_UNCONFIRMED', controlFailure: { disposition: 'not_applied', confirmedInputBytes: 0 }
  })
  expect(io.writes).toEqual(writes)
  await finishTurn(fresh, input.agentSessionId)
  const result = await fresh.rpc.call('goal.discuss', check, device)
  const expected = { ...first.mock.calls[0]![0], afterSubmissionId: 'manual-first' }
  expect(continued.mock.calls.map(([prompt]) => prompt)).toEqual([expected, expected])
  expect((await fresh.rpc.call('goal.discuss', check, device)).receipt).toEqual(result.receipt)
  expect(continued).toHaveBeenCalledTimes(2)
  expect((await fresh.goals.demands.get(input.goalId))!.discussionInputs).toMatchObject([{ afterSubmissionId: 'manual-first',
    unsubmittedBindings: [{ runId: previous.expectedRun.runId, afterSubmissionId: previous.afterSubmissionId }] }])
  const messages = (await fresh.client.sessionTimeline(input.agentSessionId)).items.filter(item => item.kind === 'user_message')
  expect(messages.map(item => item.content)).toEqual(['Manual first', first.mock.calls[0]![0].prompt])
  expect(io.start).toHaveBeenCalledTimes(1)
  expect(io.stop).not.toHaveBeenCalled()
})

it.each(['unknown', 'missing-proof'] as const)('keeps the %s attempt for observation after an empty read and restart', async outcome => {
  const { rpc, io, request, read, target, restart } = await fixture()
  const check = { ...request, verificationTarget: target }
  const error = new AgentMuxError('Original outcome unavailable', 'AGENT_PROMPT_CONDITION_CHANGED', undefined,
    outcome === 'unknown' ? { disposition: 'unknown', confirmedInputBytes: 0 } : { disposition: 'not_applied', confirmedInputBytes: null })
  vi.spyOn(io.core, 'submitAgentPrompt').mockRejectedValueOnce(error)
  await expect(rpc.call('goal.discuss', check, device)).rejects.toMatchObject({ code: error.code })
  const saved = await read(), writes = [...io.writes]
  const fresh = await restart()
  const submit = vi.spyOn(fresh.client, 'submitAgentPrompt')
  await expect(fresh.rpc.call('goal.discuss', check, device)).rejects.toMatchObject({ code: 'GOAL_DISCUSSION_UNCONFIRMED' })
  expect(submit).not.toHaveBeenCalled()
  expect(io.writes).toEqual(writes)
  expect(await read()).toEqual(saved)
  const independent = await fresh.rpc.call('goal.discuss', { ...check, operationId: 'independent' }, device)
  expect(independent.receipt).toMatchObject({ agentSessionId: target.agentSessionId })
  expect(submit).toHaveBeenCalledTimes(1)
})

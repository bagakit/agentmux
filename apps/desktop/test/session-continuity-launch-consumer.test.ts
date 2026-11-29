// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
vi.hoisted(() => { vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', true) })
import { DEFAULT_AGENT_CONTINUITY_POLICY } from '@agentmux/core/agent-session-recovery'
import type { AgentMuxAgentSession } from '@agentmux/core'
import type { AgentMuxContinuityOperation } from '@agentmux/core/agent-session-recovery'
import { composeAgentPrompt } from '../../../packages/core/src/agent-outbound-message'
import { api } from '../src/renderer/src/lib/api'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { pendingSteerInput } from '../src/renderer/src/lib/steer-queue-delivery'
import { useAppStore } from '../src/renderer/src/store'
import { composerConfig, composerSession } from './helpers/composer-dom-fixture'
import { fixtureEpoch as _historyFixtureEpoch } from '../../../test/fixture-values.mjs'


const initial = useAppStore.getState()
const body = 'Original fresh recovery input'
const old = { ...composerSession('launch-consumer'), processState: 'exited' as const }
const fresh = { ...old, processState: 'running' as const, control: { ...old.control, run: { runId: 'launch-consumer-resumed' } } }
function launched(operationId: string, input: NonNullable<Parameters<typeof api.sessions.recover>[3]>['input']) {
  if (!input) throw new Error('The original frozen input is required')
  const op: AgentMuxContinuityOperation = { operationId, agentSessionId: old.id, trigger: 'input', policy: { ...DEFAULT_AGENT_CONTINUITY_POLICY },
    previousRun: old.control.run, newRun: fresh.control.run, admittedAt: _historyFixtureEpoch(0, 0, 1), observedAt: _historyFixtureEpoch(0, 0, 2), rechecks: 0, kind: 'resumed', reason: 'explicit-request',
    evidence: { kind: 'run-ended', state: 'exited', observedAt: _historyFixtureEpoch(0, 0, 1) },
    launchInput: { input: structuredClone(input), prompt: composeAgentPrompt(input.prompt, input.agentMuxNote).text, digest: 'fixture-source-digest',
      message: { userContent: input.prompt, authorHuman: true, sourceChannel: 'message-tool' },
      delivery: 'launch', lifecycleOperationId: 'original-runtime-launch', state: 'launch-carried',
      key: { kind: 'prompt', agentSessionId: old.id, expectedRun: fresh.control.run, submissionId: input.submissionId },
      receipt: { kind: 'runtime-launch', operationId: 'original-runtime-launch', run: fresh.control.run, observedAt: _historyFixtureEpoch(0, 0, 2) } } }
  return { ...fresh, continuity: op, continuityOperations: { [operationId]: op } }
}
beforeEach(async () => {
  const dispose = await useAppStore.getState().initialize(); dispose()
  useAppStore.setState(initial, true)
  const tab = createWorkbenchTab('original-tab', { kind: 'agent', phase: 'attached', workspaceId: 'workspace', regionId: 'original-region', sessionId: old.id })
  useAppStore.setState({ sessions: [old], config: composerConfig, loading: false, tabs: { [tab.id]: tab }, layouts: {},
    agentComposerDrafts: { [old.id]: 'Independent unsent draft' }, agentSteerQueues: {}, error: null })
})
afterEach(() => { useAppStore.setState(initial, true); vi.restoreAllMocks() })

it('carries the first fresh recovery input once through actual Store recovery without a second PTY submission', async () => {
  const recover = vi.spyOn(api.sessions, 'recover').mockImplementation(async (_control, _cwd, operationId, request) => ({ kind: 'resumed', session: launched(operationId!, request?.input) }))
  const submit = vi.spyOn(api.sessions, 'submitPrompt')
  expect(useAppStore.getState().send(old.id, body, undefined, 'manual', undefined, { execution: 'immediate' })).toBe(true)
  await vi.waitFor(() => expect(useAppStore.getState().agentSteerQueues[old.id]?.[0]?.resumeInputReceipt?.state).toBe('launch-carried'))
  const entry = useAppStore.getState().agentSteerQueues[old.id]![0]!
  expect(recover).toHaveBeenCalledOnce()
  expect(recover.mock.calls[0]![3]?.input).toEqual({ submissionId: entry.operationId, prompt: body, authorHuman: true, sourceChannel: 'message-tool' })
  expect(entry.archived).toBe(true)
  expect(entry.inputReceipt).toBeUndefined()
  expect(pendingSteerInput(entry)).toBe(false)
  expect(submit).not.toHaveBeenCalled()
  expect(useAppStore.getState().agentComposerDrafts[old.id]).toBe('Independent unsent draft')
})

it('settles a new input on the original Run only from the matching managed initialization admission', async () => {
  const recover = vi.spyOn(api.sessions, 'recover').mockImplementation(async (_control, _cwd, operationId, request) => {
    const session = launched(operationId!, request?.input), operation = session.continuity, input = operation.launchInput!
    delete operation.newRun
    operation.kind = 'reattachable'
    operation.reason = 'initialization-ready'
    operation.evidence = { kind: 'run-running', observedAt: 2 }
    operation.initializationRecovery = { actorId: 'original-actor', run: old.control.run, lifecycleOperationId: input.lifecycleOperationId,
      previousFrontendId: 'original-frontend', outputAfterByte: 0,
      observation: { frontendId: 'original-frontend', state: 'attached', source: 'managed-process', backendState: 'running', observedAt: 2,
        initialization: { lifecycleOperationId: input.lifecycleOperationId, phase: 'ready', native: { state: 'confirmed', sessionId: 'original-thread' } } } }
    input.state = 'native-admitted'
    input.delivery = 'post-launch'
    input.key!.expectedRun = old.control.run
    delete input.receipt
    return { kind: 'reattachable', session: { ...session, control: old.control } }
  })
  const submit = vi.spyOn(api.sessions, 'submitPrompt')
  expect(useAppStore.getState().send(old.id, body, undefined, 'manual', undefined, { execution: 'immediate' })).toBe(true)
  await vi.waitFor(() => expect(useAppStore.getState().agentSteerQueues[old.id]?.[0]?.resumeInputReceipt?.state).toBe('native-admitted'))
  const entry = useAppStore.getState().agentSteerQueues[old.id]![0]!
  expect(entry.archived).toBe(true)
  expect(pendingSteerInput(entry)).toBe(false)
  expect(recover).toHaveBeenCalledOnce()
  expect(submit).not.toHaveBeenCalled()
})

it('keeps the original launch input unknown instead of reissuing PTY after a lost recovery reply', async () => {
  const recover = vi.spyOn(api.sessions, 'recover').mockRejectedValue(new Error('Lost original recovery reply'))
  vi.spyOn(api.sessions, 'refresh').mockRejectedValue(new Error('Original lookup unavailable'))
  const submit = vi.spyOn(api.sessions, 'submitPrompt')
  expect(useAppStore.getState().send(old.id, body, undefined, 'manual', undefined, { execution: 'immediate' })).toBe(true)
  await vi.waitFor(() => expect(useAppStore.getState().agentSteerQueues[old.id]?.[0]?.awaitingExplicitSend).toBe(true))
  const entry = useAppStore.getState().agentSteerQueues[old.id]![0]!
  expect(entry.resumeInputIntent?.control).toEqual(old.control)
  expect(entry.resumeInputIntent?.input.submissionId).toBe(entry.operationId)
  expect(entry.inputIntakeStarted).toBe(true)
  expect(entry.archived).not.toBe(true)
  expect(recover).toHaveBeenCalledOnce()
  expect(submit).not.toHaveBeenCalled()
})

it.each(['launch-carried', 'native-admitted', 'historical native-admitted', 'cached historical native-admitted', 'different delivery Run'] as const)(
  'projects %s from the original Core event without creating a new input', async delivery => {
  vi.spyOn(api.sessions, 'recover').mockRejectedValue(new Error('Lost original recovery reply'))
  vi.spyOn(api.sessions, 'refresh').mockRejectedValue(new Error('Lookup unavailable'))
  const submit = vi.spyOn(api.sessions, 'submitPrompt')
  useAppStore.getState().send(old.id, body, undefined, 'manual', undefined, { execution: 'immediate' })
  await vi.waitFor(() => expect(useAppStore.getState().agentSteerQueues[old.id]?.[0]?.resumeInputIntent).toBeDefined())
  await vi.waitFor(() => expect(useAppStore.getState().agentSteerQueues[old.id]?.[0]?.awaitingExplicitSend).toBe(true))
  const entry = useAppStore.getState().agentSteerQueues[old.id]![0]!, restored = launched(entry.operationId, entry.resumeInputIntent!.input)
  const operation = restored.continuity!, receipt = operation.launchInput!
  if (delivery !== 'launch-carried') {
    receipt.state = 'native-admitted'
    receipt.delivery = 'post-launch'
    delete receipt.receipt
  }
  const historical = delivery.includes('historical')
  const currentRun = historical ? { runId: 'after-later-restart' } : fresh.control.run
  if (historical) {
    operation.kind = 'conflict'
    operation.reason = 'session-run-changed'
  }
  if (delivery === 'different delivery Run') receipt.key!.expectedRun = { runId: 'different-delivery-run' }
  const core: AgentMuxAgentSession = { kind: 'agent', agentSessionId: old.id, providerId: old.providerId, executorId: old.executorId,
    hostId: 'local', workspacePath: old.workspacePath, run: currentRun, retiredRuns: [old.control.run], createdAt: _historyFixtureEpoch(0, 0, 1), updatedAt: _historyFixtureEpoch(0, 0, 2),
    continuity: restored.continuity, continuityOperations: restored.continuityOperations }
  if (delivery === 'cached historical native-admitted') {
    useAppStore.setState({ sessions: [{ ...restored, control: { ...restored.control, run: currentRun } }] })
    await expect(useAppStore.getState().sendQueuedAgentSteer(old.id, entry.operationId)).resolves.toBe('submitted')
    expect(api.sessions.recover).toHaveBeenCalledOnce()
  } else useAppStore.getState().applyEvent({ type: 'core', hostId: 'local', event: { type: 'agent-session', session: core } })
  const projected = useAppStore.getState().agentSteerQueues[old.id]![0]!
  if (delivery === 'different delivery Run') {
    expect(projected.resumeInputReceipt).toBeUndefined()
    expect(projected.archived).not.toBe(true)
  } else {
    expect(projected.resumeInputReceipt?.key).toEqual(receipt.key)
    expect(projected.runId).toBe(fresh.control.run.runId)
    expect(projected.archived).toBe(true)
    expect(pendingSteerInput(projected)).toBe(false)
    await expect(useAppStore.getState().executeControl({ schemaVersion: 5, requestId: 'read-original-recovery-input',
      operation: 'message.pending.ls', agentSessionId: old.id })).resolves.toMatchObject({ messages: [{
      pendingId: entry.operationId, runId: fresh.control.run.runId, delivery: 'confirmed', archived: true }] })
  }
  expect(submit).not.toHaveBeenCalled()
})

it('rechecks the exact original recovery and frozen input after a lost reply without changing its identity', async () => {
  const recover = vi.spyOn(api.sessions, 'recover').mockRejectedValueOnce(new Error('Lost original reply'))
    .mockImplementation(async (_control, _cwd, operationId, request) => ({ kind: 'resumed', session: launched(operationId!, request?.input) }))
  vi.spyOn(api.sessions, 'refresh').mockRejectedValue(new Error('Original lookup unavailable'))
  const submit = vi.spyOn(api.sessions, 'submitPrompt')
  useAppStore.getState().send(old.id, body, undefined, 'manual', undefined, { execution: 'immediate' })
  await vi.waitFor(() => expect(useAppStore.getState().agentSteerQueues[old.id]?.[0]?.awaitingExplicitSend).toBe(true))
  const original = useAppStore.getState().agentSteerQueues[old.id]![0]!
  await expect(useAppStore.getState().sendQueuedAgentSteer(old.id, original.operationId)).resolves.toBe('submitted')
  expect(recover).toHaveBeenCalledTimes(2)
  expect(recover.mock.calls[1]).toEqual(recover.mock.calls[0])
  expect(useAppStore.getState().agentSteerQueues[old.id]![0]!.resumeInputReceipt?.input).toEqual(original.resumeInputIntent!.input)
  expect(submit).not.toHaveBeenCalled()
})

it('does not settle a different authored body even when its metadata repeats the original input key', async () => {
  vi.spyOn(api.sessions, 'recover').mockImplementation(async (_control, _cwd, operationId, request) => {
    const session = launched(operationId!, request?.input)
    const other = session.continuity!.launchInput!
    other.input.prompt = other.message.userContent = other.prompt = 'Different authored body'
    return { kind: 'resumed', session }
  })
  const submit = vi.spyOn(api.sessions, 'submitPrompt')
  useAppStore.getState().send(old.id, body, undefined, 'manual', undefined, { execution: 'immediate' })
  await vi.waitFor(() => expect(useAppStore.getState().agentSteerQueues[old.id]?.[0]?.awaitingExplicitSend).toBe(true))
  const entry = useAppStore.getState().agentSteerQueues[old.id]![0]!
  expect(entry.resumeInputReceipt).toBeUndefined()
  expect(entry.archived).not.toBe(true)
  expect(submit).not.toHaveBeenCalled()
  expect(useAppStore.getState().agentComposerDrafts[old.id]).toBe('Independent unsent draft')
})

it('keeps confirmed unapplied recovery input distinct and lets the user move its original body to the draft', async () => {
  vi.spyOn(api.sessions, 'recover').mockImplementation(async (_control, _cwd, operationId, request) => {
    const session = launched(operationId!, request?.input), operation = session.continuity!
    operation.kind = 'conflict'; operation.reason = 'session-run-changed'; delete operation.newRun
    operation.launchInput!.state = 'not-applied'; delete operation.launchInput!.key; delete operation.launchInput!.receipt
    return { kind: 'reattachable', session }
  })
  const submit = vi.spyOn(api.sessions, 'submitPrompt')
  useAppStore.getState().send(old.id, body, undefined, 'manual', undefined, { execution: 'immediate' })
  await vi.waitFor(() => expect(useAppStore.getState().agentSteerQueues[old.id]?.[0]?.resumeInputReceipt?.state).toBe('not-applied'))
  await vi.waitFor(() => expect(useAppStore.getState().agentSteerInFlight[old.id]).toBeUndefined())
  const entry = useAppStore.getState().agentSteerQueues[old.id]![0]!
  expect(entry.errorCode).toBe('AGENT_PROMPT_CONDITION_CHANGED')
  expect(entry.error).toContain('not applied')
  expect(submit).not.toHaveBeenCalled()
  await useAppStore.getState().moveQueuedAgentSteerToDraft(old.id, entry.operationId, body, fresh.control.run.runId)
  expect(useAppStore.getState().agentComposerDrafts[old.id]).toBe('Independent unsent draft\n\n' + body)
  expect(useAppStore.getState().agentSteerQueues[old.id]![0]!.movedToDraft).toBe(true)
  expect(pendingSteerInput(useAppStore.getState().agentSteerQueues[old.id]![0]!)).toBe(false)
})

function admittedRecovery() {
  const entry = useAppStore.getState().agentSteerQueues[old.id]![0]!
  const restored = launched(entry.operationId, entry.resumeInputIntent!.input)
  restored.continuity.launchInput!.state = 'native-admitted'
  restored.continuity.launchInput!.delivery = 'post-launch'
  delete restored.continuity.launchInput!.receipt
  const run = { runId: 'after-another-restart' }
  const session: AgentMuxAgentSession = { kind: 'agent', agentSessionId: old.id, providerId: old.providerId, executorId: old.executorId,
    hostId: 'local', workspacePath: old.workspacePath, run, retiredRuns: [old.control.run, fresh.control.run], createdAt: 1, updatedAt: 2,
    continuity: restored.continuity, continuityOperations: restored.continuityOperations }
  return { entry, session, snapshot: { ...restored, control: { ...restored.control, run } } }
}

type Recovery = Awaited<ReturnType<typeof api.sessions.recover>>

it('reports the existing attempt when another Send selects the same pending message', async () => {
  let finish!: (value: Recovery) => void
  const recover = vi.spyOn(api.sessions, 'recover').mockImplementation(() => new Promise(resolve => { finish = resolve }))
  const submit = vi.spyOn(api.sessions, 'submitPrompt')
  useAppStore.getState().send(old.id, body, undefined, 'manual', undefined, { execution: 'immediate' })
  await vi.waitFor(() => expect(recover).toHaveBeenCalledOnce())
  const entry = useAppStore.getState().agentSteerQueues[old.id]![0]!
  try {
    await expect(useAppStore.getState().executeControl({ schemaVersion: 5, requestId: 'repeat-original-send',
      operation: 'message.pending.send', agentSessionId: old.id, pendingId: entry.operationId })).resolves.toMatchObject({
      disposition: 'unconfirmed', message: { pendingId: entry.operationId, phase: 'preparing', errorCode: null } })
    expect(recover).toHaveBeenCalledOnce()
    expect(submit).not.toHaveBeenCalled()
  } finally {
    finish({ kind: 'resumed', session: launched(entry.operationId, entry.resumeInputIntent!.input) })
    await vi.waitFor(() => expect(useAppStore.getState().agentSteerQueues[old.id]?.[0]?.resumeInputReceipt?.state).toBe('launch-carried'))
  }
})

it.each(['snapshot', 'buffered event'] as const)('settles the receipt from a reconnect %s without a later event or Send', async source => {
  vi.spyOn(api.sessions, 'recover').mockRejectedValue(new Error('Lost original recovery reply'))
  const submit = vi.spyOn(api.sessions, 'submitPrompt')
  useAppStore.getState().send(old.id, body, undefined, 'manual', undefined, { execution: 'immediate' })
  await vi.waitFor(() => expect(useAppStore.getState().agentSteerQueues[old.id]?.[0]?.awaitingExplicitSend).toBe(true))
  const { entry, session, snapshot } = admittedRecovery()
  const contents = { sessions: source === 'snapshot' ? [snapshot] : [], timelines: {}, recoveryCandidates: [] }
  let finish!: () => void
  const read = vi.spyOn(api.sessions, 'snapshot').mockImplementation(() => new Promise(resolve => { finish = () => resolve(contents) }))
  vi.spyOn(api.sessions, 'historySources').mockResolvedValue([])
  useAppStore.setState({ tabs: {}, layouts: {} })
  useAppStore.getState().applyEvent({ type: 'core', hostId: 'local', event: { type: 'connection-state', state: 'restored',
    observationOrigin: { kind: 'runtime-connection', boundary: 'consumer-core' }, evidence: { source: 'run-process', observedAt: 2 } } })
  await vi.waitFor(() => expect(read).toHaveBeenCalledOnce())
  if (source === 'buffered event') useAppStore.getState().applyEvent({ type: 'core', hostId: 'local', event: { type: 'agent-session', session } })
  finish()
  await vi.waitFor(() => expect(useAppStore.getState().sessions.find(s => s.id === old.id)?.control.run).toEqual(session.run))
  await expect(useAppStore.getState().executeControl({ schemaVersion: 5, requestId: 'read-after-reconnect', operation: 'message.pending.ls',
    agentSessionId: old.id })).resolves.toMatchObject({ messages: [{ pendingId: entry.operationId, runId: fresh.control.run.runId,
    delivery: 'confirmed', archived: true }] })
  expect(submit).not.toHaveBeenCalled()
})

it('returns the accepted input when the in-flight recovery reply later reports a Run conflict', async () => {
  const recover = vi.spyOn(api.sessions, 'recover').mockRejectedValueOnce(new Error('Lost original recovery reply'))
  const submit = vi.spyOn(api.sessions, 'submitPrompt')
  useAppStore.getState().send(old.id, body, undefined, 'manual', undefined, { execution: 'immediate' })
  await vi.waitFor(() => expect(useAppStore.getState().agentSteerQueues[old.id]?.[0]?.awaitingExplicitSend).toBe(true))
  const { entry, session } = admittedRecovery()
  let finish!: (value: Recovery) => void
  recover.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  const outcome = useAppStore.getState().executeControl({ schemaVersion: 5, requestId: 'retry-original-send', operation: 'message.pending.send',
    agentSessionId: old.id, pendingId: entry.operationId }).then(value => ({ value }), error => ({ error }))
  await vi.waitFor(() => expect(recover).toHaveBeenCalledTimes(2))
  useAppStore.getState().applyEvent({ type: 'core', hostId: 'local', event: { type: 'agent-session', session } })
  expect(useAppStore.getState().agentSteerQueues[old.id]?.[0]?.resumeInputReceipt?.state).toBe('native-admitted')
  finish({ kind: 'conflict', agentSessionId: old.id, previousRun: old.control.run, currentRun: session.run,
    reason: 'session-run-changed', evidence: { kind: 'agent-session-store' } })
  expect(await outcome).toMatchObject({ value: { disposition: 'submitted', message: { delivery: 'confirmed', archived: true } } })
  expect(submit).not.toHaveBeenCalled()
})

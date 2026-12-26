// @vitest-environment happy-dom
import { fixturePath as _hygiene_fixturePath } from '../scripts/lib/fixture-values.mjs'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import type { SessionSnapshot } from '../src/shared/contracts'
import { act, createElement } from 'react'
import { createClientUiRoot } from './helpers/client-ui-render'
import { promptCarrierUnknown } from './helpers/prompt-carrier-receipt'
import { AgentSessionComposer } from '../src/renderer/src/components/AgentSessionComposer'

// Only explicit Send can select an independent conversation queue. A capability refresh
// or opening a second card never changes the delivery authority of parked messages.
const initial = useAppStore.getState(), sid = 'pending-send-session', runId = 'pending-send-run'
const idle: Extract<SessionSnapshot, { kind: 'agent' }> = { id: sid, kind: 'agent', providerId: 'codex', executorId: 'codex', hostId: 'local',
  workspacePath: _hygiene_fixturePath('private'), label: 'Original', createdAt: 1, updatedAt: 1, agentSessionUpdatedAt: 1, promptSubmissionPredecessor: null,
  processState: 'running', status: { state: 'done', source: 'native-hook', observedAt: 1 }, latestOutputBytes: 0,
  capabilities: { terminal: true, timeline: 'complete-events', permission: 'respond', providerResume: true, replyCorrelation: 'none', promptExecution: { immediate: 'terminal-submit' } },
  control: { kind: 'agent', hostId: 'local', agentSessionId: sid, run: { runId } } }
const pending = (id = 'first-request'): typeof idle => ({ ...idle, status: { state: 'waiting', source: 'native-hook', observedAt: 2 },
  pendingInteraction: { kind: 'permission', id, agentSessionId: sid, title: 'Allow command?', options: [{ id: 'allow', label: 'Allow', kind: 'allow-once' }],
    evidence: { source: 'native-hook', observedAt: 2, run: { runId }, hookReceiptId: id } } } as typeof idle)
const queue = () => useAppStore.getState().agentSteerQueues[sid] ?? []

/**
 * Core's own session event for this Session, with no pending request: the exact-request-ended wake.
 * The Agent reports `working`, not a fresh `done`, so a turn-completion wake cannot stand in for it.
 */
function clearInteraction() {
  useAppStore.getState().applyEvent({ type: 'core', hostId: 'local', event: { type: 'agent-session', session: { kind: 'agent', agentSessionId: sid,
    providerId: idle.providerId, executorId: idle.executorId, hostId: 'local', workspacePath: idle.workspacePath, run: { runId }, retiredRuns: [],
    createdAt: 1, updatedAt: Date.now(), semanticStatus: { state: 'working', source: 'native-hook', observedAt: Date.now() } } } })
}

beforeEach(async () => {
  const dispose = await useAppStore.getState().initialize(); dispose(); useAppStore.setState(initial, true)
  useAppStore.setState({ config: { version: 9, hosts: [{ id: 'local', kind: 'local', label: 'Local' }], executors: {}, workspaces: [{ id: 'w', name: 'Private', hostId: 'local', path: _hygiene_fixturePath('private'), kind: 'folder' }], appearance: { terminalTheme: 'graphite' }, browser: { toolbar: { selectElement: true, screenshot: true, devTools: true, viewport: true, saveBookmark: true, more: true } } },
    sessions: [pending()], agentSteerQueues: {}, agentSteerInFlight: {}, agentSteerInFlightPhase: {}, timelines: {} })
  vi.spyOn(api.sessions, 'refresh').mockResolvedValue(idle)
  vi.spyOn(api.sessions, 'submitPrompt').mockResolvedValue()
  vi.spyOn(api.sessions, 'inspectInput').mockResolvedValue(null as never)
  vi.spyOn(api.ui, 'requestStorageFlush').mockResolvedValue()
})
afterEach(async () => { await useAppStore.getState().flushAgentSteerQueue(sid); useAppStore.setState(initial, true); vi.restoreAllMocks() })

it('Send while a request is pending keeps the message unbound in the queue and writes nothing', async () => {
  // Guard against a vacuous pass: the request really is pending in the store this send reads.
  const original = useAppStore.getState().sessions[0]
  expect(original?.kind === 'agent' && original.pendingInteraction?.id).toBe('first-request')
  const failures: unknown[] = []
  expect(useAppStore.getState().send(sid, 'use the second option', error => failures.push(error), 'manual')).toBe(true)
  await useAppStore.getState().flushAgentSteerQueue(sid)
  expect(queue()).toHaveLength(1)
  const [entry] = queue()
  expect(entry).toMatchObject({ text: 'use the second option', runId, origin: 'manual', freshComposerIntent: true, status: 'queued' })
  expect(entry!.directInputBinding).toBeUndefined()
  expect(entry!.execution).toBeDefined()
  expect(entry!.errorCode).toBeUndefined()
  expect(entry!.awaitingExplicitSend).toBeUndefined()
  expect(api.sessions.submitPrompt).not.toHaveBeenCalled()
  expect(api.sessions.inspectInput).not.toHaveBeenCalled()
  expect(failures).toEqual([])
})

it('delivers that message once, in order, after Core reports the exact request ended', async () => {
  useAppStore.getState().send(sid, 'first thought', undefined, 'manual')
  useAppStore.getState().send(sid, 'second thought', undefined, 'manual')
  await useAppStore.getState().flushAgentSteerQueue(sid)
  expect(api.sessions.submitPrompt).not.toHaveBeenCalled()
  // No manual flush: Core's request-ended event alone must wake the parked messages.
  clearInteraction()
  await vi.waitFor(() => expect(queue()).toEqual([]))
  expect(vi.mocked(api.sessions.submitPrompt).mock.calls.map(call => call[1])).toEqual(['first thought', 'second thought'])
})

it('keeps the message waiting when the next card is already open after the first one ends', async () => {
  useAppStore.getState().send(sid, 'after the requests', undefined, 'manual')
  await useAppStore.getState().flushAgentSteerQueue(sid)
  // The first request ends, but Core's fresh read shows a second request already open.
  vi.mocked(api.sessions.refresh).mockResolvedValue(pending('second-request'))
  clearInteraction()
  await useAppStore.getState().flushAgentSteerQueue(sid)
  expect(api.sessions.submitPrompt).not.toHaveBeenCalled()
  expect(queue()).toHaveLength(1)
  expect(queue()[0]!.errorCode).toBeUndefined()
  expect(queue()[0]!.awaitingExplicitSend).toBeUndefined()
  // The second request ends as well; now the message goes out exactly once.
  vi.mocked(api.sessions.refresh).mockResolvedValue(idle)
  useAppStore.setState({ sessions: [pending('second-request')] })
  clearInteraction()
  await useAppStore.getState().flushAgentSteerQueue(sid)
  expect(vi.mocked(api.sessions.submitPrompt).mock.calls.map(call => call[1])).toEqual(['after the requests'])
  expect(queue()).toEqual([])
})

it('a request that opens after the client check leaves the direct message in Core\'s explicit-rejoin wait, never resent', async () => {
  // The store sees no request, so this Send binds the direct manual input. Core saves it and, finding a
  // request that opened meanwhile, holds it as a wait that only an explicit rejoin continues.
  useAppStore.setState({ sessions: [idle] })
  vi.mocked(api.sessions.submitPrompt).mockImplementationOnce(async (_control, _text, submissionId, binding) => {
    const key = { kind: 'prompt' as const, agentSessionId: sid, expectedRun: { ...binding!.expectedRun }, submissionId: submissionId! }
    const ref = { key, waitGeneration: 1 }
    return { key, ref, persistence: 'confirmed', status: 'waiting', observation: 'rejoin-needed', admission: null,
      control: { ref, state: 'enabled', at: 3, waiting: { phase: 'input-environment', reason: 'original-input-unconfirmed', wake: 'explicit-rejoin',
        failure: { name: 'AgentMuxError', message: 'Answer the pending Agent interaction before submitting another prompt.', code: 'AGENT_INTERACTION_PENDING' } } } } as never
  })
  const rejoin = vi.spyOn(api.sessions, 'rejoinInputWaiting')
  useAppStore.getState().send(sid, 'raced a new card', () => {}, 'manual')
  await vi.waitFor(() => expect(queue()[0]?.inputReceipt?.status).toBe('waiting'))
  expect(queue()[0]).toMatchObject({ text: 'raced a new card', inputIntakeStarted: true })
  // That request ends. Neither the queue nor the receipt wakes the message; the person continues it.
  useAppStore.setState({ sessions: [pending('late-request')] })
  clearInteraction()
  await useAppStore.getState().flushAgentSteerQueue(sid)
  expect(api.sessions.submitPrompt).toHaveBeenCalledTimes(1)
  expect(rejoin).not.toHaveBeenCalled()
  expect(queue()).toHaveLength(1)
  expect(queue()[0]!.inputReceipt?.control.waiting?.wake).toBe('explicit-rejoin')
})

it('a queued message refused by a request Core saw first is paused, not retried when that request ends', async () => {
  // Bare Enter queues without a direct binding. The drain's fresh read shows no request, then Core
  // refuses because one opened. The queue pauses that message; the request ending does not resend it.
  useAppStore.setState({ sessions: [idle] })
  const late = Object.assign(new Error('Answer the pending Agent interaction before submitting another prompt.'), { code: 'AGENT_INTERACTION_PENDING' })
  vi.mocked(api.sessions.submitPrompt).mockRejectedValueOnce(late)
  expect(useAppStore.getState().enqueueAgentSteer(sid, 'queued before the card', () => {}, undefined, 'manual')).toBeTruthy()
  await useAppStore.getState().flushAgentSteerQueue(sid)
  expect(queue()[0]).toMatchObject({ text: 'queued before the card', status: 'deferred', awaitingExplicitSend: true, errorCode: 'AGENT_INTERACTION_PENDING' })
  const attempts = vi.mocked(api.sessions.submitPrompt).mock.calls.length
  useAppStore.setState({ sessions: [pending('late-request')] })
  clearInteraction()
  await useAppStore.getState().flushAgentSteerQueue(sid)
  expect(vi.mocked(api.sessions.submitPrompt).mock.calls.length).toBe(attempts)
  expect(queue()[0]!.awaitingExplicitSend).toBe(true)
})

it('the public message.pending.send of a never-sent composer message waits for the request instead of writing', async () => {
  // A composer message queued with bare Enter, then sent by a trusted CLI or device while a card is open.
  expect(useAppStore.getState().enqueueAgentSteer(sid, 'from the outbox', () => {}, undefined, 'manual')).toBeTruthy()
  const pendingId = queue()[0]!.operationId
  const receipt = await useAppStore.getState().executeControl({ schemaVersion: 5, requestId: 'pending-send', operation: 'message.pending.send', agentSessionId: sid, pendingId })
  expect(receipt).toMatchObject({ operation: 'message.pending.send', pendingId, disposition: 'unconfirmed', message: { delivery: 'not-submitted' } })
  expect(queue()[0]!.directInputBinding).toBeUndefined()
  expect(api.sessions.submitPrompt).not.toHaveBeenCalled()
  expect(api.sessions.inspectInput).not.toHaveBeenCalled()
  clearInteraction()
  await vi.waitFor(() => expect(queue()).toEqual([]))
  expect(vi.mocked(api.sessions.submitPrompt).mock.calls.map(call => call[1])).toEqual(['from the outbox'])
})

it('a message already bound to direct input before the request opened goes to Core, not into the queue wait', async () => {
  // Bound with no request in sight, then a card opens before the drain reaches it. Only Core can now say
  // what happened to that input, so the queue must not park it as if it would wake by itself.
  useAppStore.setState({ sessions: [idle] })
  vi.mocked(api.sessions.submitPrompt).mockImplementationOnce(async (_target, _text, submissionId, binding) => {
    const original = useAppStore.getState().sessions[0]
    expect(original).toMatchObject({ pendingInteraction: { id: 'opened-after-bind' }, control: idle.control })
    const key = { kind: 'prompt' as const, agentSessionId: sid, expectedRun: binding!.expectedRun, submissionId: submissionId! }
    const ref = { key, waitGeneration: 1 }
    return { key, ref, persistence: 'confirmed', status: 'waiting', observation: 'rejoin-needed', admission: null,
      control: { ref, state: 'enabled', at: 3, waiting: { phase: 'input-environment', reason: 'original-input-unconfirmed',
        wake: 'explicit-rejoin' } } } as never
  })
  useAppStore.getState().send(sid, 'bound before the card', () => {}, 'manual')
  useAppStore.setState({ sessions: [pending('opened-after-bind')] })
  await useAppStore.getState().flushAgentSteerQueue(sid)
  expect(api.sessions.submitPrompt).toHaveBeenCalledTimes(1)
  expect(queue()[0]).toMatchObject({ directInputBinding: { expectedRun: { runId } },
    inputReceipt: { status: 'waiting', control: { waiting: { wake: 'explicit-rejoin' } } } })
})

it('without a pending request fresh Send gives Core its exact direct input in one call', async () => {
  useAppStore.setState({ sessions: [idle] })
  const unavailable = vi.mocked(api.sessions.inspectInput).mockRejectedValueOnce(new Error('Independent receipt reader unavailable'))
  useAppStore.getState().send(sid, 'plain send', undefined, 'manual')
  await useAppStore.getState().flushAgentSteerQueue(sid)
  expect(api.sessions.submitPrompt).toHaveBeenCalledTimes(1)
  expect(vi.mocked(api.sessions.submitPrompt).mock.calls[0]!.slice(0, 4)).toEqual([
    idle.control, 'plain send', expect.any(String), expect.objectContaining({ expectedRun: { runId } })
  ])
  expect(unavailable).not.toHaveBeenCalled()
})

const queuedNative = (): typeof idle => ({ ...pending(), nativeHandle: { kind: 'provider', providerId: idle.providerId, sessionId: 'original-native' },
  capabilities: { ...idle.capabilities, nativeConversationInput: { managedRuns: true, interactionQueue: true, idleQueue: false } } })

function managedQueue(): typeof idle {
  return { ...queuedNative(), nativeBinding: { source: 'process-witness', run: idle.control.run, observedAt: 1 },
    capabilities: { ...idle.capabilities, nativeConversationInput: { managedRuns: true, interactionQueue: 'managed' } },
    terminalFrontend: { frontendId: 'original', run: idle.control.run, state: 'attached',
      backendState: 'running', source: 'managed-process', observedAt: 1 } }
}

const queues = [{ name: 'native', build: queuedNative }, { name: 'managed', build: managedQueue }]

it.each(queues)('the mounted $name queue composer keeps its empty input prompt consistent with fresh Send', async ({ build }) => {
  useAppStore.setState({ sessions: [build()], agentComposerDrafts: {} })
  const container = document.createElement('div'); document.body.append(container)
  const root = createClientUiRoot(container)
  try {
    await act(async () => root.render(createElement(AgentSessionComposer, { sessionId: sid, visible: true })))
    expect(container.querySelector('[data-placeholder]')?.getAttribute('data-placeholder')).toBe('Message the Agent; the request stays open…')
  } finally { await act(async () => root.unmount()); container.remove() }
})

it.each(queues)('fresh Send uses the exact $name queue without settling the request and unknown input releases the next Send', async ({ build }) => {
  useAppStore.setState({ sessions: [build()] })
  vi.mocked(api.sessions.submitPrompt).mockImplementation(async (_control, _text, submissionId, binding) => {
    return promptCarrierUnknown(sid, binding.expectedRun.runId, submissionId)
  })
  useAppStore.getState().send(sid, 'first native message', undefined, 'manual')
  await useAppStore.getState().flushAgentSteerQueue(sid)
  expect(queue()[0]).toMatchObject({ text: 'first native message', inputIntakeStarted: true, inputReceipt: { status: 'unknown' },
    directInputBinding: { expectedRun: { runId }, admissionIntent: { kind: 'session-conversation' } } })
  expect(useAppStore.getState().agentSteerInFlight[sid]).toBeUndefined()
  const original = queue()[0]!
  useAppStore.getState().send(sid, 'independent next message', undefined, 'manual')
  await useAppStore.getState().flushAgentSteerQueue(sid)
  expect(vi.mocked(api.sessions.submitPrompt).mock.calls.map(call => call[1])).toEqual(['first native message', 'independent next message'])
  expect(queue()[0]).toEqual(original)
  expect(useAppStore.getState().sessions[0]).toMatchObject({ pendingInteraction: { id: 'first-request' }, control: idle.control })
})

it('new native queue capability never drains old after-request messages in the background', async () => {
  useAppStore.getState().send(sid, 'old parked message', undefined, 'manual')
  await useAppStore.getState().flushAgentSteerQueue(sid)
  useAppStore.setState({ sessions: [queuedNative()] })
  vi.mocked(api.sessions.refresh).mockResolvedValue(queuedNative())
  await useAppStore.getState().flushAgentSteerQueue(sid)
  expect(api.sessions.submitPrompt).not.toHaveBeenCalled()
  const original = queue()[0]!
  expect(original.directInputBinding).toBeUndefined()
  expect(queue()).toEqual([original])
  expect(useAppStore.getState().sessions[0]).toMatchObject({ pendingInteraction: { id: 'first-request' }, control: idle.control })

  vi.mocked(api.sessions.refresh).mockResolvedValue(idle)
  clearInteraction()
  await vi.waitFor(() => expect(queue()).toEqual([]))
  expect(api.sessions.submitPrompt).toHaveBeenCalledTimes(1)
  expect(vi.mocked(api.sessions.submitPrompt).mock.calls[0]!.slice(0, 3)).toEqual([idle.control, original.text, original.operationId])
})

it('a parked send cannot block fresh managed input and keeps its own wake', async () => {
  useAppStore.getState().send(sid, 'original', undefined, 'manual')
  await useAppStore.getState().flushAgentSteerQueue(sid)
  const [original] = queue()
  useAppStore.setState({ sessions: [managedQueue()] })
  vi.mocked(api.sessions.submitPrompt).mockImplementationOnce(async (_control, _body, id, binding) =>
    promptCarrierUnknown(sid, binding.expectedRun.runId, id))
  useAppStore.getState().send(sid, 'independent', undefined, 'manual')
  await useAppStore.getState().flushAgentSteerQueue(sid)
  expect(vi.mocked(api.sessions.submitPrompt).mock.calls.map(call => call[1])).toEqual(['independent'])
  expect(queue()[0]).toEqual(original)
  clearInteraction()
  await vi.waitFor(() => expect(vi.mocked(api.sessions.submitPrompt).mock.calls.map(call => call[1])).toEqual(['independent', 'original']))
  expect(vi.mocked(api.sessions.submitPrompt).mock.calls[1]![2]).toBe(original!.operationId)
})

it.each(queues)('only explicit Send can move a parked message into the $name queue, keeping the original identity', async ({ build }) => {
  useAppStore.setState({ sessions: [{ ...pending(), inputEpoch: 'original-epoch' }] })
  for (const text of ['first parked', 'second parked']) {
    useAppStore.getState().send(sid, text, undefined, 'manual')
    await useAppStore.getState().flushAgentSteerQueue(sid)
  }
  const [first, second] = queue()
  expect(second).toMatchObject({ text: 'second parked', promptCondition: null, inputEpoch: 'original-epoch' })
  const session = { ...build(), inputEpoch: 'later-epoch' }
  useAppStore.setState({ sessions: [session] })
  await useAppStore.getState().flushAgentSteerQueue(sid)
  expect(api.sessions.submitPrompt).not.toHaveBeenCalled()
  vi.mocked(api.sessions.submitPrompt).mockImplementation(async (_control, _text, submissionId, binding) =>
    promptCarrierUnknown(sid, binding.expectedRun.runId, submissionId))
  await useAppStore.getState().sendQueuedAgentSteer(sid, second!.operationId)
  expect(api.sessions.submitPrompt).toHaveBeenCalledTimes(1)
  expect(vi.mocked(api.sessions.submitPrompt).mock.calls[0]!.slice(0, 4)).toEqual([idle.control, second!.text, second!.operationId,
    { expectedRun: idle.control.run, inputEpoch: 'original-epoch', admissionIntent: { kind: 'session-conversation' } }])
  expect(queue()[0]).toEqual(first)
  expect(queue()[1]?.inputReceipt?.status).toBe('unknown')
  await useAppStore.getState().flushAgentSteerQueue(sid)
  expect(api.sessions.submitPrompt).toHaveBeenCalledTimes(1)
  expect(useAppStore.getState().sessions[0]).toMatchObject({ pendingInteraction: session.pendingInteraction })
})

it('public Send can select a restored unsent message without renewing its epoch or replaying the queue', async () => {
  const pendingId = 'original-restored'
  const session = { ...managedQueue(), inputEpoch: 'after-restore' }
  useAppStore.setState({ sessions: [session], agentSteerQueues: { [sid]: [{
    operationId: pendingId, inputEpoch: 'original', text: 'preserved', status: 'queued', promptCondition: null,
    runId, origin: 'manual', execution: 'immediate', awaitingExplicitSend: true,
  }] } })
  await useAppStore.getState().flushAgentSteerQueue(sid)
  expect(api.sessions.submitPrompt).not.toHaveBeenCalled()
  vi.mocked(api.sessions.submitPrompt).mockImplementationOnce(async (_control, _text, id, binding) =>
    promptCarrierUnknown(sid, binding.expectedRun.runId, id))
  const result = await useAppStore.getState().executeControl({ schemaVersion: 5, requestId: 'selected-restored',
    operation: 'message.pending.send', agentSessionId: sid, pendingId })
  expect(result).toMatchObject({ operation: 'message.pending.send', pendingId, disposition: 'unconfirmed' })
  expect(vi.mocked(api.sessions.submitPrompt).mock.calls[0]?.slice(0, 4)).toEqual([session.control, 'preserved', pendingId,
    { expectedRun: session.control.run, inputEpoch: 'original', admissionIntent: { kind: 'session-conversation' } }])
  await useAppStore.getState().flushAgentSteerQueue(sid)
  expect(api.sessions.submitPrompt).toHaveBeenCalledTimes(1)
  expect(queue()[0]?.inputReceipt?.status).toBe('unknown')
})

it.each(queues)('keeps terminal commands on their original route when selecting a parked message in the $name queue', async ({ build }) => {
  for (const text of ['/compact', '!pwd']) {
    useAppStore.getState().send(sid, text, undefined, 'manual')
    await useAppStore.getState().flushAgentSteerQueue(sid)
  }
  useAppStore.setState({ sessions: [build()] })
  const parked = queue()
  expect(parked.map(item => item.text)).toEqual(['/compact', '!pwd'])
  for (const item of parked) await useAppStore.getState().sendQueuedAgentSteer(sid, item.operationId)
  expect(api.sessions.submitPrompt).not.toHaveBeenCalled()
  expect(queue().map(item => item.directInputBinding)).toEqual([undefined, undefined])
})

it('keeps commands, other Runs and unmanaged input out of a managed interaction queue', () => {
  const { terminalFrontend, ...session } = managedQueue()
  const enqueue = (body: string, id: string) => useAppStore.getState().enqueueAgentSteer(sid, body, undefined, id, 'manual', undefined, { execution: 'immediate' })
  useAppStore.setState({ sessions: [{ ...session, terminalFrontend }] })
  enqueue('/compact', 'command')
  enqueue('!pwd', 'shell')
  useAppStore.setState({ sessions: [{ ...session, terminalFrontend: { ...terminalFrontend!, run: { runId: 'stale' } } }] })
  enqueue('Wait for original', 'changed')
  useAppStore.setState({ sessions: [session] })
  enqueue('No managed backend', 'unmanaged')
  expect(queue().map(entry => entry.directInputBinding)).toEqual([undefined, undefined, undefined, undefined])
})

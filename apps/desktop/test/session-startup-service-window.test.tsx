// @vitest-environment happy-dom
import { act } from 'react'
import { parseAgentMuxMessageFrame } from '../../../packages/core/src/agent-message-render'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentTerminalInitialization } from '@agentmux/core'
import { fileUploadRevision } from '@agentmux/core/files'
import { DEFAULT_AGENT_CONTINUITY_POLICY } from '@agentmux/core/agent-session-recovery'
import type { AgentProviderRegistry } from '../../../packages/core/src/agent-provider'
import { nativeInputCorrelationKey } from '../../../packages/core/src/native-input-correlation'
import { rpcOwnerFixture } from '../../../packages/core/test/helpers/public-rpc-owner'
import { TerminalServiceNotices } from '../src/renderer/src/components/TerminalServiceNotices'
import type { AgentLifecycleFeedbackProps } from '../src/renderer/src/components/AgentLifecycleFeedback'
// Substitute only the terminal engine. The active terminal owns the Session disclosure.
vi.mock('../src/renderer/src/components/TerminalView', () => ({
  TerminalView: ({ resumeFeedback }: { resumeFeedback?: AgentLifecycleFeedbackProps }) => <div data-live-terminal>
    Original terminal
    <TerminalServiceNotices scope="startup-terminal" reveal={null} replayGeometry={null} viewportSync={null}
      continuation={null} {...(resumeFeedback ? { resumeFeedback } : {})} />
  </div>
}))
vi.mock('electron', () => ({ app: { isPackaged: false }, nativeImage: {} }))
import { RuntimeController } from '../src/main/runtime-controller'
import { sessionInputWriteResult, unwrapSessionInputWriteResult } from '../src/shared/session-input-result'
import { SessionPane } from '../src/renderer/src/components/SessionPane'
import { AgentSessionComposer } from '../src/renderer/src/components/AgentSessionComposer'
import { api } from '../src/renderer/src/lib/api'
import { sessionFrontendPresentation } from '../src/renderer/src/lib/session-recovery-banner'
import { managedComposerConversationBinding } from '../src/renderer/src/lib/managed-composer-conversation-binding'
import { useAppStore } from '../src/renderer/src/store'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { workbenchSessionStageHostId, type WorkbenchViewTarget } from '../src/renderer/src/lib/workbench-presentation'
import { composerDOM, composerSession } from './helpers/composer-dom-fixture'

const dom = composerDOM(), original = composerSession('startup-original')
const observationCode = 'AGENT_NATIVE_INITIALIZATION_OBSERVATION_UNCONFIRMED'
function startup(phase: AgentTerminalInitialization['phase'] = 'failed', step: NonNullable<AgentTerminalInitialization['failure']>['step'] = 'preflight') {
  return { ...original, terminalFrontend: { run: original.control.run, frontendId: 'original-frontend',
    state: 'starting' as const, backendState: 'running' as const, source: 'managed-process' as const, observedAt: 10,
    initialization: { phase, lifecycleOperationId: 'original-initialization', native: { state: 'not-created' as const },
      ...(['failed', 'unknown'].includes(phase) ? { failure: { step, code: phase === 'unknown' ? observationCode : 0,
        message: 'Exact original diagnostic: Request timeout.\nOriginal setup trace is retained.' } } : {}) } } }
}
beforeEach(() => {
  vi.spyOn(api.sessions, 'historyPage').mockResolvedValue({ items: [], source: 'unavailable' } as never)
  vi.spyOn(api.sessions, 'historySources').mockResolvedValue([])
  vi.spyOn(api.sessions, 'recover').mockRejectedValue(new Error('Unexpected fixture lifecycle call'))
  vi.spyOn(api.sessions, 'write').mockRejectedValue(new Error('Unexpected fixture input'))
  vi.spyOn(api.sessions, 'launchAgent').mockRejectedValue(new Error('Unexpected fixture create'))
})
afterEach(() => vi.useRealTimers())
async function mount(session = startup(), visible = true) {
  const tab = createWorkbenchTab('original-tab', { regionId: 'original-region', workspaceId: 'workspace', kind: 'agent', phase: 'attached', sessionId: session.id })
  useAppStore.setState({ sessions: [session], tabs: { [tab.id]: tab }, pendingAgentLaunches: {}, recoveryCandidates: [],
    activeWorkspaceId: 'workspace', viewModes: { [session.id]: 'terminal' }, timelines: {},
    agentComposerDrafts: { [session.id]: 'Original unsent thought' }, agentSteerQueues: {} })
  await dom.render(<SessionPane sessionId={session.id} surfaceKind="agent" visible={visible} interactiveResize={false}
    linkOrigin={{ workspaceId: 'workspace', tabGroupId: 'original-group', tabId: tab.id, regionId: 'original-region' }} />)
  return tab
}
function button(label: string) {
  const found = [...dom.container.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent?.trim() === label)
  expect(found, `Original ${label} action`).toBeDefined()
  return found!
}
function noSideEffects() {
  expect(api.sessions.recover).not.toHaveBeenCalled(); expect(api.sessions.write).not.toHaveBeenCalled(); expect(api.sessions.launchAgent).not.toHaveBeenCalled()
}

it.each([
  ['connection', 'The connection to the agent service did not complete.'],
  ['preflight', 'A required setup check did not complete.'],
  ['native-session', 'The conversation could not finish opening.'],
  ['frontend', 'The terminal could not connect to the conversation.']
] as const)('explains typed %s before the original action and keeps the exact diagnostic visible before identity details', async (step, reason) => {
  const session = startup('failed', step), tab = await mount(session)
  const surface = dom.container.querySelector('.full-page-loading')!, heading = surface.querySelector('.surface-state__heading')!
  expect(heading.textContent).toContain(reason)
  expect(heading.compareDocumentPosition(button('Retry setup')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(surface.getAttribute('data-loading-phase')).toBe('failed')
  expect(surface.querySelector('[data-icon-animation="wait"]')).toBeNull()
  expect(surface.textContent).toContain('The backend is still running. The conversation has not been created yet.')
  expect(surface.textContent).toContain('Checks and continues the original setup')
  const diagnostic = surface.querySelector('.session-frontend-diagnostic')!
  expect(diagnostic, 'Original diagnostic remains reachable').not.toBeNull()
  expect(diagnostic.closest('details')).toBeNull()
  const details = surface.querySelector('details')!
  expect(details).not.toBeNull(); expect(details.open).toBe(false)
  expect(diagnostic.textContent).toContain(session.terminalFrontend.initialization.failure!.message)
  await act(async () => details.querySelector('summary')!.click())
  expect(details.open).toBe(true)
  expect(details.textContent).toContain('original-initialization'); expect(details.textContent).toContain('Startup step' + step); expect(details.textContent).toContain('Diagnostic code0')
  expect(button('Read original output')).toBeDefined()
  expect(useAppStore.getState().tabs[tab.id]).toBe(tab); expect(dom.draft(session.id)).toBe('Original unsent thought')
  noSideEffects()
})

it('keeps typed unknown static and explains the original observer without parsing diagnostic words', async () => {
  const session = startup('unknown')
  await mount(session)
  const surface = dom.container.querySelector('.full-page-loading')!
  expect(surface.getAttribute('data-loading-phase')).toBe('parked'); expect(surface.getAttribute('aria-busy')).toBe('false')
  expect(surface.textContent).toContain('The original request is still being observed.')
  expect(surface.textContent).not.toContain('Agent couldn’t finish starting')
  expect(surface.querySelector('[data-icon-animation="wait"]')).toBeNull()
  expect(surface.querySelector('details')?.textContent).toContain('Startup steppreflight')
  expect(surface.querySelector('details')?.textContent).not.toContain('Failed step')
  expect(button('Check startup')).toBeDefined()
  const unknown = startup('unknown'); unknown.terminalFrontend.initialization.failure!.code = 'different-code' as never
  expect(sessionFrontendPresentation(unknown)?.description).toBe('Startup has not returned a confirmed result. Its outcome is still unknown.')
  const failed = startup('failed'); failed.terminalFrontend.initialization.failure!.message = 'still starting successfully, unknown observation timeout'
  expect(sessionFrontendPresentation(failed)?.phase).toBe('failed')
  noSideEffects()
})

it.each(['preparing', 'creating'] as const)('only %s carries the original visible waiting signal', async phase => {
  await mount(startup(phase))
  expect(dom.container.querySelector('.full-page-loading')?.getAttribute('aria-busy')).toBe('true')
  expect(dom.container.querySelectorAll('[data-icon-animation="wait"]')).toHaveLength(1)
  expect(dom.container.textContent).toContain(phase === 'creating' ? 'Waiting for the original conversation request' : 'Connecting to the agent service')
  noSideEffects()
})

it('explains automatic account recovery and keeps the last original diagnostic and draft', async () => {
  const session = startup('preparing')
  session.terminalFrontend.initialization.failure = { step: 'preflight', code: -32603, message: 'Private original diagnostic' }
  await mount(session)
  const surface = dom.container.querySelector('.full-page-loading')!
  expect(surface.textContent).toContain('Retrying setup')
  expect(surface.textContent).toContain('The original backend will check its account again automatically.')
  expect(surface.querySelector('.session-frontend-diagnostic')?.textContent).toContain('Private original diagnostic')
  expect(button('Check progress')).toBeDefined()
  expect(dom.draft(session.id)).toBe('Original unsent thought')
  noSideEffects()
})

it('retains the same original recovery operation across repeated checks with no input or creation', async () => {
  const recover = vi.spyOn(useAppStore.getState(), 'recoverSession').mockResolvedValue(undefined)
  await mount(startup('unknown'))
  await act(async () => button('Check startup').click())
  await act(async () => button('Check startup').click())
  expect(recover).toHaveBeenCalledTimes(2)
  expect(recover.mock.calls[0]).toEqual([original.id, expect.any(String)])
  expect(recover.mock.calls[1]).toEqual(recover.mock.calls[0])
  expect(dom.container.textContent).toContain('Checks or continues the original setup')
  expect(dom.draft(original.id)).toBe('Original unsent thought')
  expect(api.sessions.write).not.toHaveBeenCalled(); expect(api.sessions.launchAgent).not.toHaveBeenCalled()
})

it('does not cover a usable terminal with a stale or attached initialization failure', async () => {
  const stale = startup(); stale.terminalFrontend.run = { runId: 'old-run' }
  await mount(stale)
  expect(dom.container.querySelector('.full-page-loading')).toBeNull()
  expect(dom.container.querySelector('[data-live-terminal]')).not.toBeNull()
  const attached = { ...startup(), terminalFrontend: { ...startup().terminalFrontend, state: 'attached' as const } }
  await mount(attached as ReturnType<typeof startup>)
  expect(dom.container.querySelector('.full-page-loading')).toBeNull()
  expect(dom.container.querySelector('[data-live-terminal]')).not.toBeNull()
  expect(dom.draft(original.id)).toBe('Original unsent thought')
  noSideEffects()
})

it('keeps pending original frontend join visible without covering the terminal or granting recovery', async () => {
  const session = startup('ready')
  session.terminalFrontend.initialization.native = { state: 'confirmed', sessionId: 'original-native' } as never
  session.terminalFrontend.initialization.failure = { step: 'frontend', message: 'The original native join has not returned.' }
  const refresh = vi.spyOn(useAppStore.getState(), 'refreshSession').mockResolvedValue(undefined)
  const recover = vi.spyOn(useAppStore.getState(), 'recoverSession').mockResolvedValue(undefined)
  const tab = await mount(session)
  expect(sessionFrontendPresentation(session)).toMatchObject({ kind: 'connecting', fullPage: false,
    diagnostic: session.terminalFrontend.initialization.failure.message })
  expect(dom.container.querySelector('.full-page-loading')).toBeNull()
  expect(dom.container.querySelector('.terminal-recovery')).toBeNull()
  expect(dom.container.querySelector('[data-live-terminal]')).not.toBeNull()
  const notices = dom.container.querySelectorAll('.session-status-float > .service-disclosure__trigger')
  expect(notices).toHaveLength(1)
  expect(notices[0]?.textContent).toContain('Terminal connection pending')
  expect(dom.draft(session.id)).toBe('Original unsent thought')
  await act(async () => button('Refresh observation').click())
  expect(refresh).toHaveBeenCalledOnce()
  expect(recover).not.toHaveBeenCalled()
  expect(useAppStore.getState().tabs[tab.id]).toBe(tab)
  noSideEffects()
  await act(async () => useAppStore.setState({ sessions: [{ ...session,
    terminalFrontend: { ...session.terminalFrontend, state: 'attached' } }] }))
  expect(dom.container.textContent).not.toContain('Terminal connection pending')
  expect(dom.draft(session.id)).toBe('Original unsent thought')
  const stale = { ...session, terminalFrontend: { ...session.terminalFrontend, run: { runId: 'old-run' } } }
  expect(sessionFrontendPresentation(stale)).toBeNull()
})

it('keeps the same managed conversation intent before and after terminal attachment', async () => {
  vi.spyOn(api.continuousProgress, 'pauseForInput').mockResolvedValue(undefined)
  const session = startup('ready')
  session.terminalFrontend.initialization.native = { state: 'confirmed', sessionId: 'original-native' } as never
  session.nativeHandle = { kind: 'provider', providerId: session.providerId, sessionId: 'original-native' }
  session.capabilities = { ...session.capabilities, nativeConversationInput: { managedRuns: true } }
  await mount(session)
  await act(async () => { expect(useAppStore.getState().enqueueAgentSteer(session.id, 'Actual first draft', undefined, 'first-empty-draft', 'manual', undefined,
    { execution: 'immediate' })).toBe(true) })
  const captured = useAppStore.getState().agentSteerQueues[session.id]![0]!
  expect(captured.directInputBinding).toEqual({ expectedRun: session.control.run,
    admissionIntent: { kind: 'session-conversation' } })
  expect(managedComposerConversationBinding(session, '  /compact')).toBeUndefined()
  expect(managedComposerConversationBinding(session, '  !pwd')).toBeUndefined()
  await act(async () => useAppStore.setState({ sessions: [{ ...session, terminalFrontend: { ...session.terminalFrontend, state: 'attached' } }] }))
  expect(useAppStore.getState().agentSteerQueues[session.id]![0]!.directInputBinding).toEqual(captured.directInputBinding)
  await act(async () => { expect(useAppStore.getState().enqueueAgentSteer(session.id, 'Later native draft', undefined, 'later-draft', 'manual', undefined,
    { execution: 'immediate' })).toBe(true) })
  expect(useAppStore.getState().agentSteerQueues[session.id]![1]!.directInputBinding).toEqual(captured.directInputBinding)
  await act(async () => { expect(useAppStore.getState().enqueueAgentSteer(session.id, '/compact', undefined, 'native-command', 'manual', undefined,
    { execution: 'immediate' })).toBe(true) })
  expect(useAppStore.getState().agentSteerQueues[session.id]![2]!.directInputBinding?.admissionIntent).toEqual({ kind: 'manual-actor' })
  for (const changed of [
    { ...session, terminalFrontend: { ...session.terminalFrontend, run: { runId: 'old-run' } } },
    { ...session, nativeHandle: { ...session.nativeHandle, sessionId: 'different-native' } },
    { ...session, capabilities: { ...session.capabilities, nativeConversationInput: undefined } }
  ]) expect(managedComposerConversationBinding(changed)).toBeUndefined()
  await act(async () => { expect(useAppStore.getState().enqueueAgentSteer(session.id, 'Not a fresh manual producer', undefined, 'background-message')).toBe(true) })
  expect(useAppStore.getState().agentSteerQueues[session.id]![3]!.directInputBinding).toBeUndefined()
  noSideEffects()
})

it('routes a selected image only through a managed conversation that supports the attachment', async () => {
  vi.spyOn(api.continuousProgress, 'pauseForInput').mockResolvedValue(undefined)
  const session = startup('ready')
  session.terminalFrontend.initialization.native = { state: 'confirmed', sessionId: 'original-native' } as never
  session.nativeHandle = { kind: 'provider', providerId: session.providerId, sessionId: 'original-native' }
  session.capabilities = { ...session.capabilities, nativeConversationInput: { managedRuns: true, images: true } }
  await mount({ ...session, terminalFrontend: { ...session.terminalFrontend, state: 'attached' } })
  const prompt = 'Read the selected image'
  const revision = fileUploadRevision(new Uint8Array([12]))
  const inputImages = [{ start: 0, end: prompt.length, bodyRevision: fileUploadRevision(new TextEncoder().encode(prompt)),
    upload: { hostId: session.control.hostId, agentSessionId: session.control.agentSessionId, expectedRun: session.control.run,
      operationId: 'selected-image', name: 'selected.png', mimeType: 'image/png', byteLength: 1, revision } }]
  const enqueue = (body: string, id: string) =>
    useAppStore.getState().enqueueAgentSteer(session.id, body, undefined, id, 'manual', undefined, { execution: 'immediate', inputImages })
  await act(async () => { expect(enqueue(prompt, 'supported-image')).toBe(true) })
  const native = useAppStore.getState().agentSteerQueues[session.id]![0]!
  expect(native.directInputBinding?.admissionIntent).toEqual({ kind: 'session-conversation' })
  expect(native.inputImages).toEqual(inputImages)
  await act(async () => { expect(enqueue('/compact', 'terminal-command')).toBe(true) })
  expect(useAppStore.getState().agentSteerQueues[session.id]![1]!.directInputBinding?.admissionIntent).toEqual({ kind: 'manual-actor' })
  await act(async () => useAppStore.setState({ sessions: [{ ...session,
    capabilities: { ...session.capabilities, nativeConversationInput: { managedRuns: true } } }] }))
  await act(async () => { expect(enqueue(prompt, 'terminal-image')).toBe(true) })
  const terminal = useAppStore.getState().agentSteerQueues[session.id]![2]!
  expect(terminal.directInputBinding?.admissionIntent).toEqual({ kind: 'manual-actor' })
  expect(terminal.inputImages).toEqual(inputImages)
  noSideEffects()
})

it('requires an exact live managed source when the frontend does not carry initialization', () => {
  const { initialization: _bootstrap, ...frontend } = startup('ready').terminalFrontend
  const session = { ...original, terminalFrontend: { ...frontend, state: 'detached' as const },
    capabilities: { ...original.capabilities, nativeConversationInput: { managedRuns: true as const } },
    nativeHandle: { kind: 'provider' as const, providerId: original.providerId, sessionId: 'original-native' },
    nativeBinding: { source: 'process-witness' as const, run: original.control.run, observedAt: 1 } }
  const bind = (value: Parameters<typeof managedComposerConversationBinding>[0], text = 'A regular message') =>
    managedComposerConversationBinding(value, text)
  expect(bind(session)?.admissionIntent.kind).toBe('session-conversation')
  expect(bind(session, ' /compact')).toBeUndefined()
  expect(bind(session, ' !pwd')).toBeUndefined()
  const { terminalFrontend: _frontend, ...withoutFrontend } = session
  const { nativeBinding: _binding, ...withoutBinding } = session
  expect(bind(withoutFrontend)).toBeUndefined()
  expect(bind(withoutBinding)).toBeUndefined()
  expect(bind({ ...session, nativeBinding: { ...session.nativeBinding, source: 'semantic-resume-target' } })).toBeUndefined()
  expect(bind({ ...session, nativeBinding: { ...session.nativeBinding, run: { runId: 'old' } } })).toBeUndefined()
  expect(bind({ ...session, terminalFrontend: { ...frontend, backendState: 'unknown' } })).toBeUndefined()
  expect(bind({ ...session, nativeSourceObservation: { state: 'changed', run: original.control.run, observedAt: 2, reason: 'another source' } })).toBeUndefined()
  expect(bind({ ...session, observedNativeHandle: { ...session.nativeHandle, sessionId: 'another-native' } })).toBeUndefined()
  expect(bind({ ...session, terminalFrontend: startup('creating').terminalFrontend })).toBeUndefined()
  expect(managedComposerConversationBinding(session, 'image', true)).toBeUndefined()
})

it.each(['detached', 'bootstrap omitted'] as const)('sends ordinary Composer prose on its original managed Run with %s', async mode => {
  const nativeHandle = { kind: 'provider' as const, providerId: original.providerId, sessionId: 'original-native' }
  const nativeBinding = { source: 'process-witness' as const, run: original.control.run, observedAt: 1 }
  const owner = await rpcOwnerFixture([original.id], undefined, () => ({ nativeHandle, nativeBinding }))
  try {
    owner.inner.kernel.status = vi.fn(async (id: string) => ({ ...owner.run(id), pid: 1234 }))
    const provider = (Reflect.get(owner.client, 'providers') as AgentProviderRegistry).get(original.providerId)
    const nativeSend = vi.fn(async (_prompt: string, _plan: { clientCorrelation?: string }) =>
      ({ outcome: 'admitted' as const, turnId: 'original-turn' }))
    vi.spyOn(provider, 'prepareNativeInput').mockImplementation(async (_context, target) => ({
      plan: { kind: 'native-rpc', protocolId: 'test-native-port', actorId: 'original-actor',
        sourceId: JSON.stringify([target.providerId, target.nativeSessionId]), threadId: target.nativeSessionId, operation: 'start-or-steer' },
      assertCurrent: async () => {}, dispose: () => {}, send: nativeSend
    }))
    const controller = Object.create(RuntimeController.prototype) as RuntimeController
    Object.assign(controller, { trackHostOperation: (_host: string, call: () => unknown) => call(), configuredClient: () => owner.client })
    vi.spyOn(api.continuousProgress, 'pauseForInput').mockResolvedValue(undefined)
    vi.spyOn(api.sessions, 'inspectInput').mockImplementation(async (control, key) => (await controller.inspectInput(control, key)) ?? null)
    const submit = vi.spyOn(api.sessions, 'submitPrompt').mockImplementation(async (control, prompt, operationId, binding, choice, authorHuman, note, channel) =>
      unwrapSessionInputWriteResult(await sessionInputWriteResult(() => controller.submitPrompt(control, prompt, operationId, binding, undefined, choice, authorHuman, note, channel))))
    const { initialization, ...frontend } = startup('ready').terminalFrontend
    const session = { ...original, nativeHandle, nativeBinding,
      capabilities: { ...original.capabilities, nativeConversationInput: { managedRuns: true as const } },
      terminalFrontend: { ...frontend, state: mode === 'detached' ? 'detached' as const : 'attached' as const,
        ...(mode === 'detached' ? { initialization: { ...initialization, native: { state: 'confirmed' as const, sessionId: nativeHandle.sessionId } } } : {}) } }
    const prompt = 'Send to the original conversation with ' + mode
    useAppStore.setState({ sessions: [session], agentComposerDrafts: { [session.id]: prompt }, agentSteerQueues: {} })
    await dom.render(<AgentSessionComposer sessionId={session.id}/>)
    await dom.click('button[aria-label="Send"]')
    await act(async () => {
      await vi.waitFor(() => expect(nativeSend).toHaveBeenCalledOnce())
      const operationId = submit.mock.calls[0]![2]
      expect(submit.mock.calls[0]![3]).toMatchObject({ expectedRun: original.control.run, admissionIntent: { kind: 'session-conversation' } })
      const key = { kind: 'prompt' as const, agentSessionId: session.id, expectedRun: original.control.run, submissionId: operationId }
      await vi.waitFor(async () => expect(await owner.client.inspectAgentInput({ key })).toMatchObject({
        key, status: 'admitted', admission: { run: original.control.run, admission: { transport: 'native' } }
      }))
      const plan = nativeSend.mock.calls[0]![1]
      expect(plan).toMatchObject({ threadId: nativeHandle.sessionId })
      expect(nativeInputCorrelationKey(plan.clientCorrelation!)).toEqual(key)
    })
    expect(parseAgentMuxMessageFrame(nativeSend.mock.calls[0]![0])).toMatchObject({ body: prompt, declaredHumanMessageId: expect.any(String) })
    expect(submit).toHaveBeenCalledOnce()
    expect(owner.inner.kernel.input).not.toHaveBeenCalled()
  } finally { await owner.close() }
})

it('sends a managed composer message once to the same conversation after the Core Run changes', async () => {
  const nativeHandle = { kind: 'provider' as const, providerId: 'codex', sessionId: 'original-native' }
  const owner = await rpcOwnerFixture([original.id], undefined, () => ({ nativeHandle }))
  try {
    const old = (await owner.store.readMetadata(original.id))!
    const run = { runId: 'recovered-run' }, resumeId = 'resume-original-conversation'
    const continuity = { kind: 'resumed' as const, operationId: resumeId, agentSessionId: original.id,
      trigger: 'startup' as const, policy: DEFAULT_AGENT_CONTINUITY_POLICY, previousRun: old.run, newRun: run,
      evidence: { kind: 'run-ended' as const, state: 'exited' as const, observedAt: old.updatedAt }, nativeTarget: nativeHandle,
      reason: 'run-ended' as const, admittedAt: old.updatedAt, observedAt: old.updatedAt, rechecks: 0 }
    await owner.store.compareAndSwap(old, { ...old, run, retiredRuns: [old.run], continuity,
      continuityOperations: { [resumeId]: continuity },
      continuityExecutors: { [resumeId]: { source: 'provider', providerId: old.providerId, executorId: old.executorId } },
      nativeBinding: { run, source: 'process-witness', observedAt: old.updatedAt } })
    await owner.inner.registry.load('local')
    owner.inner.kernel.status = vi.fn(async (id: string) => id === old.run.runId
      ? { ...owner.run(id), state: { type: 'exited' as const, exitCode: 0, signal: null } }
      : { ...owner.run(id), pid: 1234 })
    const provider = (Reflect.get(owner.client, 'providers') as AgentProviderRegistry).get('codex')
    const nativeSend = vi.fn(async (_prompt: string) => ({ outcome: 'admitted' as const, turnId: 'original-native-turn' }))
    vi.spyOn(provider, 'prepareNativeInput').mockImplementation(async (_context, target) => ({
      plan: { kind: 'native-rpc', protocolId: 'test-native-port', actorId: 'original-actor',
        sourceId: JSON.stringify([target.providerId, target.nativeSessionId]), threadId: target.nativeSessionId, operation: 'start-or-steer' },
      assertCurrent: async () => {}, dispose: () => {}, send: nativeSend
    }))
    const session = startup('ready')
    session.nativeHandle = nativeHandle
    session.terminalFrontend.initialization.native = { state: 'confirmed', sessionId: nativeHandle.sessionId } as never
    session.capabilities = { ...session.capabilities, nativeConversationInput: { managedRuns: true } }
    vi.spyOn(api.continuousProgress, 'pauseForInput').mockResolvedValue(undefined)
    const controller = Object.create(RuntimeController.prototype) as RuntimeController
    Object.assign(controller, { trackHostOperation: (_host: string, call: () => unknown) => call(),
      configuredClient: () => owner.client })
    vi.spyOn(api.sessions, 'inspectInput').mockImplementation(async (control, key) => (await controller.inspectInput(control, key)) ?? null)
    const submit = vi.spyOn(api.sessions, 'submitPrompt').mockImplementation(async (control, prompt, operationId, binding, choice, authorHuman, note, channel) =>
      unwrapSessionInputWriteResult(await sessionInputWriteResult(() => controller.submitPrompt(control, prompt, operationId, binding, undefined, choice, authorHuman, note, channel))))
    await mount(session)
    const operationId = 'original-composer-send', prompt = 'Send the original draft to this conversation'
    const key = { kind: 'prompt' as const, agentSessionId: original.id, expectedRun: old.run, submissionId: operationId }
    await act(async () => {
      expect(useAppStore.getState().enqueueAgentSteer(session.id, prompt, undefined, operationId, 'manual', undefined, { execution: 'immediate' })).toBe(true)
      await useAppStore.getState().sendQueuedAgentSteer(session.id, operationId)
      await vi.waitFor(async () => expect(await owner.client.inspectAgentInput({ key })).toMatchObject({
        key, status: 'admitted', admission: { run, admission: { transport: 'native' } }
      }))
    })
    expect(submit).toHaveBeenCalledOnce()
    expect(nativeSend).toHaveBeenCalledOnce()
    expect(parseAgentMuxMessageFrame(nativeSend.mock.calls[0]![0])).toMatchObject({ body: prompt, declaredHumanMessageId: expect.any(String) })
    expect(owner.inner.kernel.input).not.toHaveBeenCalled()
  } finally { await owner.close() }
})

it('forwards hidden visibility from the actual SessionPane without a waiting timer or animation', async () => {
  vi.useFakeTimers()
  const style = vi.spyOn(window, 'getComputedStyle')
  await mount(startup('preparing'), false)
  expect(dom.container.querySelector('.full-page-loading')).not.toBeNull()
  expect(dom.container.querySelector('[data-icon-animation="wait"]')).toBeNull()
  expect(style.mock.calls.filter(([node]) => node.matches('.full-page-loading, .full-page-loading__activity'))).toHaveLength(0)
  await act(async () => vi.advanceTimersByTime(10_000))
  expect(dom.container.querySelector('.full-page-loading__elapsed')?.textContent).toBe('0s')
  noSideEffects()
})

it('keeps a visible recovery presentation waiting while the original location is hidden', async () => {
  await mount(startup('preparing'), false)
  await act(async () => useAppStore.setState({ sessions: [{ ...original, processState: 'interrupted',
    continuity: { operationId: 'original-restore', agentSessionId: original.id, trigger: 'manual',
      policy: DEFAULT_AGENT_CONTINUITY_POLICY, previousRun: original.control.run, admittedAt: 1, observedAt: 2,
      kind: 'starting', reason: 'manual-resume', rechecks: 0, evidence: { kind: 'agent-session-store' } } }] }))
  const target: WorkbenchViewTarget = { hostId: 'visible-secondary', active: true, visible: true,
    reference: { displayWorkspaceId: 'workspace', groupId: 'secondary-group', tabId: 'original-tab', regionId: 'original-region' } }
  const slot = document.createElement('div'); slot.id = workbenchSessionStageHostId(target, 'original-region'); document.body.append(slot)
  try {
    await dom.render(<SessionPane sessionId={original.id} surfaceKind="agent" visible={false} interactiveResize={false}
      presentations={[target]} renderPresentationFrame={content => content}
      linkOrigin={{ workspaceId: 'workspace', tabGroupId: 'original-group', tabId: 'original-tab', regionId: 'original-region' }} />)
    expect(dom.container.querySelector('.full-page-loading [data-icon-animation="wait"]')).toBeNull()
    expect(slot.querySelector('.full-page-loading [data-icon-animation="wait"]')).not.toBeNull()
    expect(slot.textContent).toContain('Restoring your session')
    noSideEffects()
  } finally { await dom.render(null); slot.remove() }
})

it('retains a conflicting observed native handle through the actual Composer send', async () => {
  const { initialization: _, ...frontend } = startup('ready').terminalFrontend
  const nativeHandle = { kind: 'provider' as const, providerId: original.providerId, sessionId: 'original-native' }
  const session = { ...original, nativeHandle, observedNativeHandle: { ...nativeHandle, sessionId: 'different-native' },
    nativeBinding: { source: 'process-witness' as const, run: original.control.run, observedAt: 1 },
    capabilities: { ...original.capabilities, nativeConversationInput: { managedRuns: true as const } },
    terminalFrontend: { ...frontend, state: 'attached' as const } }
  const submit = vi.spyOn(api.sessions, 'submitPrompt').mockRejectedValue(new Error('fixture stop'))
  vi.spyOn(api.continuousProgress, 'pauseForInput').mockResolvedValue(undefined)
  useAppStore.setState({ sessions: [session], agentComposerDrafts: { [session.id]: 'Keep my original input' }, agentSteerQueues: {} })
  await dom.render(<AgentSessionComposer sessionId={session.id}/>)
  await dom.click('button[aria-label="Send"]')
  await act(async () => vi.waitFor(() => expect(submit).toHaveBeenCalledOnce()))
  expect(submit.mock.calls[0]![3]).toMatchObject({ expectedRun: original.control.run, admissionIntent: { kind: 'manual-actor' } })
})

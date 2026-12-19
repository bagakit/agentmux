// @vitest-environment happy-dom
import { threadRecoveryFixture } from '../../../packages/core/test/helpers/mote-thread-recovery'
import { act, type ReactNode } from 'react'
import { conversationRevision } from '@agentmux/core/conversation'
import { createRoot } from 'react-dom/client'
import { dirname } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createMoteHumanInputFixture } from './helpers/mote-human-input-fixture'
import { RuntimeController } from '../src/main/runtime-controller'
import { sessionInputWriteResult, unwrapSessionInputWriteResult } from '../src/shared/session-input-result'
import { useAppStore, type AgentSteerQueueEntry } from '../src/renderer/src/store'
import { useLauncherState } from '../src/renderer/src/lib/launcher-state'
import { api } from '../src/renderer/src/lib/api'
import { WORKBENCH_USER_STATE_KEY } from '../src/renderer/src/lib/workbench-user-storage'
import { desktopWorkbenchFromSpatial } from '../src/renderer/src/lib/desktop-spatial-state'
import { scratchTopicsScope } from '../src/renderer/src/lib/scratch-topic-snapshots'
import { AgentSessionComposer } from '../src/renderer/src/components/AgentSessionComposer'
import { useMoteDialogueView } from '../src/renderer/src/lib/mote-dialogue-view'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { MoteWorkface } from '../src/renderer/src/components/MoteWorkface'
import { DesktopClientUiProvider } from '../src/renderer/src/components/DesktopClientUiProvider'
import { installNativePopover, moteAgent, moteTopics, seedMoteWorkface } from './fixtures/mote-workface'

vi.mock('electron', () => ({ app: { isPackaged: false, getPath: () => '/tmp/private-mote-human-input' }, nativeImage: {} }))
const closes: Array<() => Promise<unknown>> = []
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const original = useAppStore.getState(), launcher = useLauncherState.getState()
  const stop = await original.initialize(); stop?.()
  closes.push(async () => { useAppStore.setState(original, true); useLauncherState.setState(launcher, true) })
  localStorage.clear(); seedMoteWorkface(); useLauncherState.setState({ drafts: {}, persistenceIssue: null })
})
afterEach(async () => {
  const errors: unknown[] = []
  for (const close of closes.splice(0).reverse()) try { await close() } catch (error) { errors.push(error) }
  vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs()
  if (errors.length) throw new AggregateError(errors, 'Private Mote human input cleanup failed')
})
async function wait(check: () => unknown) { await vi.waitFor(async () => {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) }); await check()
}, { timeout: 6000 }) }
async function mount() {
  const container = document.createElement('div'); document.body.append(container)
  const root = createRoot(container)
  closes.push(async () => { await act(async () => root.unmount()); container.remove() })
  return { container, render: (node: ReactNode) => act(async () => root.render(<DesktopClientUiProvider>{node}</DesktopClientUiProvider>)) }
}
function DialogueObservation() {
  const dialogue = useMoteDialogueView()
  return <button data-observed-main={dialogue?.page?.main.current?.sessionId} onClick={dialogue?.refresh}>Refresh this role</button>
}
async function originalMain(state: 'idle' | 'working', thread = false, observeNavigation = false) {
  const f = await createMoteHumanInputFixture(closes, state)
  const workspace = { id: '__scratch__', hostId: 'local', path: f.target.expectedResource.workspacePath, name: 'Private original Mote', kind: 'folder' as const }
  const topic = { ...moteTopics[0]!, identityDirectoryPath: dirname(f.motePath), directoryPath: dirname(f.motePath), topicPath: dirname(f.motePath) + '/topic.md',
    quickMode: { status: 'saved' as const, version: f.snapshot.documentRevision!, defaults: { conversation: f.snapshot.current! } } }
  const projected = desktopWorkbenchFromSpatial((await f.spatial.read())!.graph)
  const { nativeHandle } = (await f.client.readAgentSession('primary'))!
  const session = { ...moteAgent('primary', topic.id), providerId: 'codex', executorId: 'codex', workspacePath: f.root,
    ...(nativeHandle && { nativeHandle }), status: { state: state === 'working' ? 'working' as const : 'running' as const,
      source: 'native-hook' as const, observedAt: Date.now() }, control: { kind: 'agent' as const, hostId: 'local', agentSessionId: 'primary', run: { runId: f.run.runId } } }
  useAppStore.setState({ config: { ...useAppStore.getState().config!, workspaces: [workspace], executors: { codex: {
    label: 'Original Codex', providerId: 'codex', command: 'codex', args: [], env: {}, injectAgentMuxGuide: true } } },
    sessions: [session], tabs: projected.tabs as never, layouts: projected.layouts, agentComposerDrafts: { primary: '' },
    spaceZoneBindings: { [f.target.zoneId]: { spaceId: f.target.spaceId, workspaceId: workspace.id, topicId: topic.id, contentKind: 'mote' } },
    scratchTopicSnapshots: { [workspace.id]: { scope: scratchTopicsScope(workspace), topics: [topic], revision: 0, error: null, reading: false } } })
  vi.spyOn(api.scratch, 'listTopics').mockResolvedValue([topic]); vi.spyOn(api.scratch, 'readTopic').mockResolvedValue(topic)
  vi.spyOn(api.files, 'readDirectory').mockResolvedValue([])
  vi.spyOn(api.continuousProgress, 'pauseForInput').mockResolvedValue(undefined)
  vi.spyOn(api.moteDialogue, 'read').mockImplementation(input => f.mainRpc.call('space.mote.dialogue.read', input))
  vi.spyOn(api.motePreferences, 'read').mockImplementation(input => f.mainRpc.call('space.mote.preferences.read', input))
  vi.spyOn(api.moteDialogue, 'inspectRecovery').mockResolvedValue({ operation: null } as never)
  const recover = vi.spyOn(api.moteDialogue, 'ensureRecovery').mockRejectedValue(Error('A healthy original TUI must not recover'))
  const routes: Array<{ method: string; input: any }> = []
  const controller = Object.assign(Object.create(RuntimeController.prototype), {
    trackHostOperation: (_host: unknown, call: () => unknown) => call(),
    configuredClient: (host: string) => { expect(host).toBe('local'); return f.client },
    callOriginalCore: (host: string, ...[method, input]: Parameters<typeof f.mainRpc.call>) => {
      expect(host).toBe('local'); routes.push({ method, input: structuredClone(input) }); return f.mainRpc.call(method, input)
    } }) as RuntimeController
  vi.spyOn(api.sessions, 'inspectInput').mockImplementation(async (_control, key) => (await f.mainRpc.call('agent.input.inspect', { key })).input ?? null)
  const submit = vi.spyOn(api.sessions, 'submitPrompt').mockImplementation(async (control, text, id, condition, choice, human, note, channel) =>
    unwrapSessionInputWriteResult(await sessionInputWriteResult(() => controller.submitPrompt(control, text, id, condition, undefined, choice, human, note, channel))))
  const threadSubmit = vi.spyOn(api.moteDialogue, 'submitInput').mockImplementation(input =>
    f.mainRpc.call('space.mote.dialogue.input.submit', input))
  const occurrence = f.snapshot.current!
  const { container: view, render } = await mount()
  const navigate = vi.fn(() => true)
  const renderVisit = (visible: boolean) => render(<MoteWorkface workspaceId={workspace.id} topicId={topic.id} floating visible={visible} recoverOnOpen={false} reference={f.snapshot.current!}
    {...(observeNavigation ? { onReferenceSelect: navigate } : {})}>
    {observeNavigation && <DialogueObservation />}
    <div data-original-agent=""><AgentSessionComposer sessionId="primary" visible {...(thread ? { mailboxOrigin: { workspaceId: occurrence.displayWorkspaceId,
      tabGroupId: occurrence.groupId, tabId: occurrence.tabId, regionId: occurrence.regionId } } : {})} /></div>
  </MoteWorkface>)
  await renderVisit(true)
  // The direct Agent editor and the logical Thread composer can coexist.
  const surface = () => view.querySelector(thread ? '.mote-composer-surface' : '[data-original-agent]')!
  await wait(() => expect(surface().querySelector('[data-placeholder]')?.getAttribute('data-placeholder')).toBe('Ask, steer, or paste a command…'))
  const type = async (text: string) => {
    const editor = surface().querySelector<HTMLElement>('.tiptap')!
    await act(async () => { editor.focus(); editor.replaceChildren(Object.assign(document.createElement('p'), { textContent: text }));
      editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text })) })
    // On a cold mount the editor's DOM event can precede the rendered Send action.
    await wait(() => {
      expect(editor.textContent).toBe(text)
      if (state === 'idle') expect(surface().querySelector<HTMLButtonElement>('button[aria-label=Send]')?.disabled).toBe(false)
    })
  }
  const pressSend = () => {
    // A working turn keeps Stop as its button; Cmd+Enter is the product's immediate human Send.
    if (state === 'idle') surface().querySelector<HTMLButtonElement>('button[aria-label=Send]')!.click()
    else surface().querySelector<HTMLElement>('.tiptap')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true }))
  }
  const send = async (text: string) => {
    await type(text)
    await act(async () => pressSend())
    if (thread) {
      await wait(() => expect(threadSubmit).toHaveBeenCalledOnce())
      return threadSubmit.mock.calls[0]![0].thread.operationId
    }
    await wait(() => expect(submit).toHaveBeenCalledOnce())
    return submit.mock.calls[0]![2]
  }
  return { ...f, view, send, type, pressSend, submit, threadSubmit, routes, recover, session, renderVisit, navigate,
    controller, closeVisit: () => render(null) }
}

it.each(['idle', 'working'] as const)('mounted Mote fresh human Send reaches its original ordinary %s TUI without a native actor', async state => {
  const f = await originalMain(state), prompt = 'Original explicit Mote question ' + state
  const operation = await f.send(prompt)
  await wait(() => expect(f.byteWrites.length + f.nativePreparation.mock.calls.length).toBeGreaterThan(0))
  expect(f.nativePreparation, 'Fresh manual Main input must not require an optional native actor').not.toHaveBeenCalled()
  await wait(async () => expect((await f.client.inspectAgentInput({ key: f.inputKey(operation) }))?.status).toBe('terminal-confirmed'))
  const original = await f.mainRpc.call('space.mote.dialogue.input.inspect', { target: f.target, operationId: operation })
  expect(f.submit.mock.calls[0]![3]).toEqual({ expectedRun: f.session.control.run, admissionIntent: { kind: 'manual-actor' } })
  expect(original.route).toMatchObject({ roleRevision: f.snapshot.roleRevision, reference: f.snapshot.current, key: f.inputKey(operation) })
  expect(original.record?.admission?.intent?.admissionIntent).toMatchObject({ kind: 'manual-actor' })
  expect(original.input?.status).toBe('terminal-confirmed')
  expect((await f.store.readMetadata('primary'))?.nativeActor).toBeUndefined()
  await wait(async () => expect(await f.replay()).toContain('BYTES:'))
  expect(f.byteWrites.join('')).toContain(prompt)
  expect((await f.native.status(f.run.runId)).pid).toBe(f.run.pid)
  expect(f.recover).not.toHaveBeenCalled(); expect(f.inner.kernel.stop).not.toHaveBeenCalled()
}, 30_000)

it.each(['role', 'Run'] as const)('mounted Mote refuses a changed original %s before writing any terminal bytes', async change => {
  const f = await originalMain('working')
  if (change === 'role') await f.switchRole('member')
  else {
    const original = (await f.store.readMetadata('primary'))!
    await f.store.compareAndSwapMetadata(original, { ...original, run: { runId: 'a-later-original-run' } })
    await f.inner.registry.load('local')
  }
  // These are independent human scenarios on a reused fixture SID, not a rapid double Send.
  const prompt = 'Keep the original Main target after ' + change + ' changes'
  const operation = await f.send(prompt)
  await wait(() => expect(useAppStore.getState().agentSteerQueues.primary?.find(item => item.operationId === operation)?.errorCode).toBeDefined())
  expect(f.byteWrites).toEqual([]); expect(f.nativePreparation).not.toHaveBeenCalled()
  const record = useAppStore.getState().agentSteerQueues.primary!.find(item => item.operationId === operation)!
  expect(record.directInputBinding).toEqual({ expectedRun: f.session.control.run, admissionIntent: { kind: 'manual-actor' } })
  expect(record.moteMain?.expectedRoleRevision).toBe(f.snapshot.roleRevision)
  expect(record.text).toBe(prompt)
  expect(f.recover).not.toHaveBeenCalled(); expect(f.inner.kernel.stop).not.toHaveBeenCalled()
}, 30_000)

it.each(['waiting', 'unknown'] as const)('a new mounted manual Send cannot retype or replay an original %s directed input', async outcome => {
  const f = await originalMain('working')
  // This private original input models a previously frozen directed request. Its native service
  // is an injected protocol leaf, never a capability or actor added to the ordinary live TUI.
  const directedPreparation = outcome === 'unknown' ? vi.fn(f.originalNativePreparation) : f.nativePreparation
  if (outcome === 'unknown') {
    f.loseNotice()
    f.client.providers.replace({ ...f.client.providers.get('codex'), prepareNativeInput: directedPreparation })
  }
  const request = { target: f.target, expectedRoleRevision: f.snapshot.roleRevision!, input: {
    agentSessionId: 'primary', expectedRun: { runId: f.run.runId }, operationId: 'previous-original-directed-' + outcome,
    prompt: 'Previously frozen original question', admissionIntent: { kind: 'session-conversation' as const },
    execution: 'immediate' as const, sourceChannel: 'message-tool' as const } }
  await f.mainRpc.call('space.mote.dialogue.input.submit', request)
  const read = () => f.mainRpc.call('space.mote.dialogue.input.inspect', { target: f.target, operationId: request.input.operationId })
  // Intake can report waiting before the failed preparation has released its observer.
  await wait(async () => expect((await read()).input).toMatchObject({
    status: outcome, observation: outcome === 'waiting' ? 'rejoin-needed' : 'closed'
  }))
  const original = await read(), calls = directedPreparation.mock.calls.length, nativeWrites = f.writes.length
  if (outcome === 'unknown') expect(original.record?.admission?.intent?.admissionIntent).toMatchObject({ kind: 'session-conversation' })
  await expect(f.mainRpc.call('space.mote.dialogue.input.submit', { ...request, input: { ...request.input,
    admissionIntent: { kind: 'manual-actor' } } })).rejects.toMatchObject({ code: 'AGENT_PROMPT_OPERATION_CONFLICT' })
  expect(await f.mainRpc.call('space.mote.dialogue.input.submit', request)).toEqual(original)
  expect(f.byteWrites).toEqual([])
  const prompt = 'A separate new human question after original ' + outcome
  const operation = await f.send(prompt)
  await wait(async () => expect((await f.client.inspectAgentInput({ key: f.inputKey(operation) }))?.status).toBe('terminal-confirmed'))
  // The observer sequence belongs to this Core, so observing the new input
  // may advance it. All original data and its observer owner must be identical.
  const latest = await read(), position = original.input?.observationPosition
  if (position) {
    expect(latest.input?.observationPosition?.sequence).toBeGreaterThanOrEqual(position.sequence)
    expect(latest).toEqual({ ...original, input: { ...original.input, observationPosition: { ...position, sequence: expect.any(Number) } } })
  } else expect(latest).toEqual(original)
  expect(directedPreparation).toHaveBeenCalledTimes(calls); expect(f.writes).toHaveLength(nativeWrites)
  expect(f.byteWrites.join('')).toContain(prompt)
  expect(f.recover).not.toHaveBeenCalled(); expect(f.inner.kernel.stop).not.toHaveBeenCalled()
}, 30_000)

it('sends an ordinary Main Thread through the mounted Desktop composer and preserves healthy current-terminal input', async () => {
  const f = await originalMain('idle', true), prompt = 'A fresh Main question from the mounted Desktop'
  const operationId = await f.send(prompt)
  expect(f.threadSubmit).toHaveBeenCalledWith(expect.objectContaining({ target: f.target, thread: { operationId, prompt },
    originalTerminal: expect.objectContaining({ hostId: 'local', agentSessionId: 'primary', expectedRun: { runId: f.run.runId } }) }))
  await wait(async () => expect((await f.client.inspectAgentInput({ key: f.inputKey(operationId) }))?.status).toBe('terminal-confirmed'))
  expect(f.submit).not.toHaveBeenCalled()
  expect(f.nativePreparation).not.toHaveBeenCalled()
  expect(f.byteWrites.join('')).toContain(prompt)
  expect((await f.native.status(f.run.runId)).pid).toBe(f.run.pid)
}, 30_000)

it.each([false, true])('Thread recovery in the desktop queue sends only an explicitly selected rejected question and consumes carriage (other body %s)', async wrongBody => {
  const f = await originalMain('idle', true)
  const text = 'Saved original Thread question', operationId = 'held-thread-recovery'
  const moteMain = { target: f.target, expectedRoleRevision: f.snapshot.roleRevision! }
  const { rejected, carried } = threadRecoveryFixture({ operationId, identity: f.snapshot.identity!,
    reference: f.snapshot.current!, roleRevision: f.snapshot.roleRevision! }, { runId: f.run.runId }, wrongBody ? 'Changed' : text)
  const inspect = vi.spyOn(api.moteDialogue, 'inspectInput').mockResolvedValue(rejected)
  f.threadSubmit.mockResolvedValue(carried)
  await act(async () => {
    useAppStore.setState({ agentSteerQueues: { primary: [{ operationId, mainThread: true, text, promptCondition: null,
      status: 'deferred', awaitingExplicitSend: true, inputIntakeStarted: true, moteMain }] } })
    await useAppStore.getState().flushAgentSteerQueue('primary')
  })
  expect(f.threadSubmit).not.toHaveBeenCalled()
  await act(async () => { await useAppStore.getState().sendQueuedAgentSteer('primary', operationId) })
  expect(inspect).toHaveBeenCalledWith({ target: f.target, operationId, thread: true })
  expect(f.threadSubmit).toHaveBeenCalledExactlyOnceWith({ target: f.target, thread: { operationId, prompt: text }, retryRecovery: true })
  const row = useAppStore.getState().agentSteerQueues.primary?.find(entry => entry.operationId === operationId)
  if (wrongBody) {
    expect(row?.archived).not.toBe(true)
    expect(row?.text).toBe(text)
  } else {
    expect(row).toMatchObject({ archived: true, resumeInputReceipt: { state: 'launch-carried' } })
    expect(await useAppStore.getState().sendQueuedAgentSteer('primary', operationId)).toBe('submitted')
    expect(f.threadSubmit).toHaveBeenCalledTimes(1)
  }
  expect(f.byteWrites).toEqual([])
})

it('Thread recovery in the desktop queue follows the original input after a competing Main resume', async () => {
  const sample = await originalMain('idle', true)
  const text = 'Retain the original question', operationId = 'competing-main'
  const moteMain = { target: sample.target, expectedRoleRevision: sample.snapshot.roleRevision! }
  const { rejected, carried } = threadRecoveryFixture({ operationId, identity: sample.snapshot.identity!,
    reference: sample.snapshot.current!, roleRevision: sample.snapshot.roleRevision! }, { runId: 'original-ended' }, text)
  const { key: _launchKey, receipt: _launchReceipt, ...launch } = carried.recovery!.launchInput!
  const { newRun: _run, ...original } = carried.recovery!
  const recovery = { ...original, kind: 'conflict' as const, reason: 'session-run-changed' as const,
    launchInput: { ...launch, state: 'not-applied' as const } }
  const held = { route: rejected.route, recovery, input: null, record: null }
  const key = rejected.route!.key, ref = { key, waitGeneration: 1 }
  const waiting = { ...held, input: { key, ref, status: 'waiting' as const, persistence: 'confirmed' as const,
    observation: 'owned' as const, control: { ref, state: 'enabled' as const, at: 1 }, admission: null } }
  const inspect = vi.spyOn(api.moteDialogue, 'inspectInput').mockResolvedValue(held)
  sample.threadSubmit.mockResolvedValue(waiting)
  const entry = () => useAppStore.getState().agentSteerQueues.primary?.find(item => item.operationId === operationId)
  const select = () => act(async () => { await useAppStore.getState().sendQueuedAgentSteer('primary', operationId) })
  await act(async () => {
    useAppStore.setState({ agentSteerQueues: { primary: [{ operationId, mainThread: true, text, promptCondition: null,
      status: 'deferred', awaitingExplicitSend: true, inputIntakeStarted: true, moteMain }] } })
  })
  await select()
  expect(entry()?.error).toContain('这次启动没有携带原消息')
  expect(sample.threadSubmit).not.toHaveBeenCalled()
  inspect.mockResolvedValue({ ...held, retryRecovery: true })
  await select()
  expect(sample.threadSubmit).toHaveBeenCalledExactlyOnceWith({ target: sample.target, thread: { operationId, prompt: text }, retryRecovery: true })
  expect(entry()?.inputReceipt?.ref).toEqual(ref)
  expect(entry()?.archived).not.toBe(true)
  inspect.mockResolvedValue({ ...waiting, input: { ...waiting.input, status: 'admitted', observation: 'closed' } })
  await select()
  expect(entry()).toMatchObject({ archived: true, text, inputReceipt: { key, status: 'admitted' } })
  expect(sample.threadSubmit).toHaveBeenCalledOnce()
  expect(sample.byteWrites).toEqual([])
})

it('upgrades proven unsent legacy Main input on explicit Send and keeps an older attempted input exactly where it was', async () => {
  const f = await originalMain('idle', true)
  const { agentInputGuidance } = await import('@agentmux/core/agent-input-submit')
  const { upgradeUnsentMainQuestion } = await import('../src/renderer/src/store')
  const base = { origin: 'manual' as const, promptCondition: null, status: 'queued' as const, freshComposerIntent: true as const,
    awaitingExplicitSend: true as const, moteMain: { target: f.target, expectedRoleRevision: f.snapshot.roleRevision! },
    moteSource: { spaceId: f.target.spaceId, zoneId: f.target.zoneId, tabId: f.snapshot.current!.tabId, regionId: f.snapshot.current!.regionId },
    agentMuxNote: agentInputGuidance({ moteGuidance: true })!, runId: f.run.runId }
  const attempted = { ...base, operationId: 'older-unknown-input', text: 'Original attempted body', inputIntakeStarted: true as const }
  const physical = { ...base, operationId: 'older-terminal-input', text: 'Exact terminal input',
    directInputBinding: { expectedRun: { runId: f.run.runId }, admissionIntent: { kind: 'manual-actor' as const } } }
  const unsent = { ...base, operationId: 'older-unowned-input', text: 'Original unowned Main body' }
  const { promptCondition: _unknown, ...ambiguous } = unsent
  for (const item of [attempted, physical, ambiguous]) expect(upgradeUnsentMainQuestion(item)).toBe(item)
  useAppStore.setState({ agentSteerQueues: { primary: [attempted, physical, unsent] } })
  await act(async () => { await useAppStore.getState().sendQueuedAgentSteer('primary', unsent.operationId) })
  expect(f.threadSubmit).toHaveBeenCalledExactlyOnceWith({ target: f.target, thread: { operationId: unsent.operationId, prompt: unsent.text } })
  expect(useAppStore.getState().agentSteerQueues.primary!.find(item => item.operationId === attempted.operationId)).toEqual(attempted)
  expect(useAppStore.getState().agentSteerQueues.primary!.find(item => item.operationId === physical.operationId)).toEqual(physical)
})

it.each([1, 1000])('the mounted Main Thread preserves separate operations with the same text and reads zero of %i foreign queue rows', async count => {
  const f = await originalMain('idle', true), text = 'A new copy of these same words ' + count
  const moteMain = { target: f.target, expectedRoleRevision: f.snapshot.roleRevision! }
  const original = { mainThread: true as const, text, promptCondition: null, operationId: 'original-held-A',
    status: 'deferred' as const, awaitingExplicitSend: true as const, inputIntakeStarted: true as const, moteMain }
  let foreignReads = 0
  const foreign = Array.from({ length: count }, (_, n) => {
    const row = { ...original, moteMain: { ...moteMain, target: { ...f.target, spaceId: 'foreign-' + n } } }
    // Preview writes entire JSON snapshots. Count actual live row reads by the
    // routing/renderer consumers separately from encoding the same saved value.
    return ['elsewhere-' + n, [{ ...row, get mainThread() { foreignReads++; return true as const }, toJSON: () => row }]]
  })
  let archivedReads = 0
  const archived = Array.from({ length: count }, (_, index) => {
    const row = { ...original, operationId: 'completed-' + index, archived: true as const }
    return { ...row, get text() { archivedReads++; return text }, toJSON: () => row }
  })
  const queues = { 'before-rollover': [original], 'older-same-thread': archived, ...Object.fromEntries(foreign) }
  // Restore the original rows via Zustand's actual persisted workbench merger.
  const restored = useAppStore.persist.getOptions().merge!({ agentSteerQueues: queues }, useAppStore.getState())
  await act(async () => { useAppStore.setState(restored) })
  foreignReads = 0; archivedReads = 0
  const inspect = vi.spyOn(api.moteDialogue, 'inspectInput').mockImplementation(query => f.mainRpc.call('space.mote.dialogue.input.inspect', query))
  const newOperation = await f.send(text)
  expect(newOperation).not.toBe(original.operationId)
  await wait(async () => expect((await f.client.inspectAgentInput({ key: f.inputKey(newOperation) }))?.status).toBe('terminal-confirmed'))
  expect(inspect).not.toHaveBeenCalled()
  await wait(() => expect(useAppStore.getState().agentSteerInFlight.primary).toBeUndefined())
  const newRow = useAppStore.getState().agentSteerQueues.primary?.find(row => row.operationId === newOperation)
  if (newRow && !newRow.archived) await act(async () => { await useAppStore.getState().sendQueuedAgentSteer('primary', newOperation) })
  inspect.mockClear()
  expect(foreignReads).toBe(0)
  const admitted = vi.fn()
  await act(async () => {
    expect(useAppStore.getState().send('primary', text, undefined, 'manual', undefined,
      { operationId: original.operationId, mainThread: true, moteMain, onAdmitted: admitted })).toBe(true)
  })
  await wait(() => expect(inspect).toHaveBeenCalledExactlyOnceWith({ target: f.target, operationId: original.operationId, thread: true }))
  expect(admitted).toHaveBeenCalledExactlyOnceWith(original.operationId, 'before-rollover')
  await wait(() => expect(useAppStore.getState().agentSteerInFlight['before-rollover']).toBeUndefined())
  inspect.mockClear()
  // An older restored text without an ID may only check the sole still-pending
  // original, even with a completed operation and many archives of identical text.
  await act(async () => {
    expect(useAppStore.getState().send('primary', text, undefined, 'manual', undefined, { mainThread: true, moteMain })).toBe(false)
  })
  await wait(() => expect(inspect).toHaveBeenCalledExactlyOnceWith({ target: f.target, operationId: original.operationId, thread: true }))
  expect(f.threadSubmit).toHaveBeenCalledOnce()
  expect(foreignReads).toBe(0)
  expect(archivedReads).toBe(0)
  let completedReads = 0
  const completed = useAppStore.getState().agentSteerQueues.primary?.find(row => row.operationId === newOperation) ?? { ...original, operationId: newOperation, archived: true as const }
  const watched = Object.defineProperty({ ...completed, toJSON: () => completed }, 'mainThreadSetup', {
    enumerable: true, get() { completedReads++; return undefined }
  })
  await act(async () => { useAppStore.setState(state => ({ agentSteerQueues: { ...state.agentSteerQueues, primary: [watched] } })) })
  expect(completedReads).toBe(0)
}, 40_000)

it.each(['same', 'left and returned', 'moved occurrence'])('late Main Thread binding follows only the same mounted visit (%s)', async visit => {
  const f = await originalMain('idle', true, true)
  const member = moteAgent('member', moteTopics[0]!.id)
  // This Core fixture publishes the original spatial references. Supply the
  // corresponding Desktop Tab resources that the normal desktop projector owns.
  const tabs = Object.fromEntries(['primary', 'member'].map(id => {
    const tab = createWorkbenchTab('tab-' + id, { kind: 'agent', phase: 'attached', workspaceId: '__scratch__',
      regionId: 'region-' + id, sessionId: id }, 'Main participant')
    return [tab.id, { ...tab, topicId: moteTopics[0]!.id }]
  }))
  await act(async () => { useAppStore.setState({ tabs, sessions: [f.session, member] }) })
  let release!: () => void
  const paused = new Promise<void>(resolve => { release = resolve })
  f.threadSubmit.mockImplementationOnce(async input => {
    if (!('thread' in input)) throw Error('Expected the logical Thread producer')
    await paused
    const main = await f.main.readCurrentMoteMain(f.target)
    return { route: null, input: null, record: null, setup: { target: f.target, identity: main.identity!,
      operationId: 'successor-creation', queryOperationId: input.thread.operationId,
      creation: 'confirmed', binding: 'confirmed', reference: visit === 'moved occurrence' ? { ...main.current!, regionId: 'earlier-occurrence' } : main.current, issue: null } }
  })
  const operation = await f.send('Start a separate round, navigation ' + visit)
  if (visit === 'left and returned') { await f.renderVisit(false); await f.renderVisit(true) }
  await f.switchRole('member')
  await act(async () => release())
  await wait(() => expect(useAppStore.getState().agentSteerQueues.primary?.find(row => row.operationId === operation)?.mainThreadSetup?.binding).toBe('confirmed'))
  // Wait for the real workface to consume the successor role. An assertion
  // against the instant before its asynchronous observation returns is vacuous.
  await act(async () => f.view.querySelector<HTMLButtonElement>('[data-observed-main]')!.click())
  await wait(() => expect(f.view.querySelector('[data-observed-main]')?.getAttribute('data-observed-main')).toBe('member'))
  if (visit !== 'same') expect(f.navigate).not.toHaveBeenCalled()
  else await wait(() => expect(f.navigate).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'member' }), 'main'))
}, 40_000)

it.each(['waiting', 'lost reply'])('a complete captured prompt preserves the mounted Main Thread and its original receipt (%s)', async outcome => {
  const f = await originalMain('working', true)
  // A directed submission to this Core fixture has no native actor and remains
  // durably waiting. Its timeline can nevertheless echo the complete human text.
  f.threadSubmit.mockImplementationOnce(async input => {
    if (!('thread' in input)) throw Error('Expected a Main Thread question')
    const result = await f.mainRpc.call('space.mote.dialogue.input.submit', { target: input.target, thread: input.thread })
    if (outcome === 'lost reply') throw Error('Lost original Thread acknowledgement')
    return result
  })
  const inspect = vi.spyOn(api.moteDialogue, 'inspectInput').mockImplementation(input => f.mainRpc.call('space.mote.dialogue.input.inspect', input))
  const rejoin = vi.spyOn(api.sessions, 'rejoinInputWaiting').mockImplementation((_control, ref, scope) =>
    f.mainRpc.call('agent.input.rejoin', { ref, ...(scope ? { scope } : {}) }))
  const text = 'Original Thread question before a history echo: ' + outcome
  const operationId = await f.send(text)
  const original = () => useAppStore.getState().agentSteerQueues.primary?.find(row => row.operationId === operationId)
  if (outcome === 'waiting') await wait(() => expect(original()?.inputReceipt).toMatchObject({ status: 'waiting', persistence: 'confirmed' }))
  else await wait(() => expect(original()?.error).toContain('Lost original Thread acknowledgement'))
  const receipt = original()!.inputReceipt
  const item = { id: 'prompt:' + operationId, agentSessionId: 'primary', kind: 'user_message' as const, status: 'complete' as const,
    source: 'user' as const, title: 'Prompt', content: text, createdAt: 1, updatedAt: 1 }
  const legacy = { operationId: 'neighboring-legacy', text: 'Previous legacy input', promptCondition: null,
    status: 'deferred' as const, awaitingExplicitSend: true as const }
  await act(async () => {
    useAppStore.setState(state => ({ agentSteerQueues: { ...state.agentSteerQueues, primary: [...state.agentSteerQueues.primary!, legacy] } }))
    useAppStore.getState().applyEvent({ type: 'core', hostId: 'local', event: {
      type: 'agent-timeline', sourceHostId: 'local', agentSessionId: 'primary', revision: 1,
      stream: { epoch: 'thread-history', sequence: 1, revision: 1, origin: 'beginning', gaps: [] },
      position: { id: item.id, firstSequence: 1, sequence: 1, revision: conversationRevision(item) },
      mutation: { type: 'append', agentSessionId: 'primary', item }, evidence: { source: 'user', observedAt: 2, run: f.session.control.run }
    } })
  })
  expect(useAppStore.getState().timelines.primary?.items.some(row => row.id === item.id && row.status === 'complete')).toBe(true)
  // An event may only carry a header for a cold reader. Load complete history,
  // and prove that reconciliation actually ran by settling a real legacy row.
  const snapshot = { agentSessionId: 'primary', revision: 2, items: [item, { ...item, id: 'prompt:' + legacy.operationId, content: legacy.text }] }
  vi.spyOn(api.sessions, 'timeline').mockResolvedValue(snapshot)
  await act(async () => { await useAppStore.getState().resyncTimeline('primary') })
  expect(useAppStore.getState().agentSteerQueues.primary?.some(entry => entry.operationId === legacy.operationId) ?? false).toBe(false)
  expect(original()).toMatchObject({ operationId, text })
  expect(original()?.inputReceipt).toEqual(receipt)
  expect(original()?.archived).not.toBe(true)
  expect(rejoin).not.toHaveBeenCalled()
  await act(async () => { await useAppStore.getState().sendQueuedAgentSteer('primary', operationId) })
  if (outcome === 'waiting') expect(rejoin).toHaveBeenCalledExactlyOnceWith(f.session.control, receipt!.ref, 'wake-only')
  else expect(rejoin).not.toHaveBeenCalled()
  expect(inspect).toHaveBeenCalledExactlyOnceWith({ target: f.target, thread: true, operationId })
  expect(original()?.inputReceipt).toMatchObject({ status: 'waiting', persistence: 'confirmed' })
  expect(f.threadSubmit).toHaveBeenCalledOnce()
}, 40_000)

it('the mounted Main Thread accepts a rapid identical edit while a double click on one draft submits once', async () => {
  const f = await originalMain('idle', true), text = 'Repeat these same words as two independent questions'
  // Keep both explicit edits inside the guard window even on a slow test host.
  const realNow = performance.now.bind(performance), began = realNow()
  vi.spyOn(performance, 'now').mockImplementation(() => began + (realNow() - began) / 100)
  await f.type(text)
  await act(async () => { f.pressSend(); f.pressSend() })
  await f.type(text)
  await act(async () => f.pressSend())
  await wait(() => expect(f.threadSubmit).toHaveBeenCalledTimes(2))
  const questions = f.threadSubmit.mock.calls.map(([input]) => 'thread' in input ? input.thread : null)
  expect(questions.map(q => q?.prompt)).toEqual([text, text])
  expect(new Set(questions.map(q => q?.operationId)).size).toBe(2)
}, 40_000)

it.each(['late receipt', 'reopening', 'receipt before the submit failure'])('Main Thread reconciles an already delivered input after %s', async wake => {
  const f = await originalMain('idle', true)
  const { client } = f
  const receipts: import('@agentmux/core').AgentInputSubmissionReceipt[] = []
  const detach = client.onEvent(event => {
    if (event.type === 'agent-input' && event.receipt.status === 'terminal-confirmed' &&
        event.receipt.key.expectedRun.runId === f.run.runId) receipts.push(event.receipt)
  }, { observeMessages: false })
  closes.push(async () => detach())
  const inspect = vi.spyOn(api.moteDialogue, 'inspectInput').mockImplementation(input =>
    f.mainRpc.call('space.mote.dialogue.input.inspect', input))
  const prompt = 'An already delivered original Main question'
  let rejectReply!: () => void
  const pendingReply = new Promise<void>(resolve => { rejectReply = resolve })
  closes.push(async () => rejectReply())
  f.threadSubmit.mockImplementationOnce(async input => {
    await f.mainRpc.call('space.mote.dialogue.input.submit', input)
    if (wake === 'receipt before the submit failure') await pendingReply
    throw Error('Lost the reply after the original Main Input')
  })
  const operationId = await f.send(prompt)
  const original = () => useAppStore.getState().agentSteerQueues.primary?.find(row => row.operationId === operationId)
  if (wake !== 'receipt before the submit failure') await wait(() => expect(original()?.error).toContain('Lost the reply'))
  await wait(() => expect(receipts).toHaveLength(1))
  expect(receipts[0]!.key).toEqual(f.inputKey(operationId))
  const writes = [...f.byteWrites]
  expect(writes.join('')).toContain(prompt)
  expect(document.querySelector(`.composer-pending [data-operation-id="${operationId}"]`)).not.toBeNull()
  if (wake !== 'reopening') await act(async () => {
    useAppStore.getState().applyEvent({ type: 'core', hostId: 'local', event: { type: 'agent-input', receipt: receipts[0]! } })
  })
  else {
    await f.renderVisit(false)
    await f.renderVisit(true)
  }
  await wait(() => expect(original()).toMatchObject({
    archived: true, text: prompt, inputReceipt: { key: f.inputKey(operationId), status: 'terminal-confirmed' }
  }))
  if (wake === 'receipt before the submit failure') {
    await act(async () => rejectReply())
    await wait(() => expect(useAppStore.getState().agentSteerInFlight.primary).toBeUndefined())
  }
  expect(original()?.error).toBeUndefined()
  expect(document.querySelector(`.composer-pending [data-operation-id="${operationId}"]`)).toBeNull()
  expect(inspect).toHaveBeenCalledExactlyOnceWith({ target: f.target, thread: true, operationId })
  expect(f.threadSubmit).toHaveBeenCalledOnce()
  expect(f.byteWrites).toEqual(writes)
  expect((await f.native.status(f.run.runId)).pid).toBe(f.run.pid)
}, 40_000)

async function mountedThreadWait() {
  const restorePopover = installNativePopover()
  closes.push(async () => restorePopover())
  const sendQueued = vi.spyOn(useAppStore.getState(), 'sendQueuedAgentSteer')
  const fixture = await originalMain('working', true, true)
  await act(async () => { useAppStore.setState({ sessions: [{ ...fixture.session, structuredPromptInput: true }] }) })
  const inspect = vi.spyOn(api.moteDialogue, 'inspectInput').mockImplementation(input =>
    fixture.mainRpc.call('space.mote.dialogue.input.inspect', input))
  const stop = vi.spyOn(api.sessions, 'stopInputWaiting').mockImplementation((control, ref, id) =>
    fixture.controller.stopInputWaiting(control, ref, id))
  const rejoin = vi.spyOn(api.sessions, 'rejoinInputWaiting').mockImplementation((control, ref, scope) =>
    fixture.controller.rejoinInputWaiting(control, ref, scope))
  vi.spyOn(api.sessions, 'inputMailbox').mockImplementation((target, options) => fixture.controller.inputMailbox(target, options))
  const text = 'Keep this original Main question'
  const operationId = await fixture.send(text)
  expect(fixture.threadSubmit).toHaveBeenCalledExactlyOnceWith({ target: fixture.target, thread: { operationId, prompt: text } })
  const key = fixture.inputKey(operationId)
  const current = () => fixture.client.inspectAgentInput({ key })
  const row = () => useAppStore.getState().agentSteerQueues.primary!.find(item => item.operationId === operationId)!
  await wait(async () => {
    expect((await current())?.observation).toBe('rejoin-needed')
    expect(row()).toMatchObject({ mainThread: true, text, inputReceipt: { key, status: 'waiting', persistence: 'confirmed' } })
    expect(useAppStore.getState().agentSteerInFlight.primary).toBeUndefined()
  })
  const ref = row().inputReceipt!.ref
  const saved = (): AgentSteerQueueEntry | undefined => {
    const workbench = JSON.parse(localStorage.getItem(WORKBENCH_USER_STATE_KEY) ?? 'null')
    return workbench?.state.agentSteerQueues.primary?.find((entry: AgentSteerQueueEntry) => entry.operationId === operationId)
  }
  const reopen = async () => {
    await wait(() => {
      expect(saved()).toMatchObject({ operationId, text, inputReceipt: { status: row().inputReceipt!.status } })
      expect(saved()?.inputStopIntent).toEqual(row().inputStopIntent)
      expect(saved()?.inputStopReceipt).toEqual(row().inputStopReceipt)
    })
    const original = saved()!
    await fixture.closeVisit()
    const restored = useAppStore.persist.getOptions().merge!({ agentSteerQueues: { primary: [original] } }, useAppStore.getState())
    await act(async () => { useAppStore.setState(restored) })
    await fixture.renderVisit(true)
  }
  const card = () => document.querySelector<HTMLElement>(`.composer-pending[data-state="open"] .composer-pending__card[data-operation-id="${operationId}"]`)!
  const click = async (button: HTMLButtonElement) => {
    expect(button.disabled).toBe(false)
    await act(async () => button.click())
  }
  const action = async (surface: 'card' | 'mail', label: '停止等待' | '接回原等待' | '重新启用原等待') => {
    const mail = () => document.querySelector<HTMLElement>(`.composer-outbox__inline[data-record-key="queue:${operationId}"]`)
    if (surface === 'mail') {
      if (!mail()) await click(card().querySelector<HTMLButtonElement>('.composer-pending__more')!)
      await wait(() => expect(mail()).not.toBeNull())
      const disclosure = mail()!.querySelector<HTMLDetailsElement>('.message-delivery-disclosure')!
      if (!disclosure.open) await act(async () => {
        disclosure.open = true
        disclosure.dispatchEvent(new Event('toggle'))
      })
    } else if (!card().dataset.detailsOpen) await click(card().querySelector<HTMLButtonElement>('.composer-pending__disclosure')!)
    const buttons = [...(surface === 'mail' ? mail()! : card()).querySelectorAll('button')]
    const button = buttons.find(candidate => candidate.textContent === label || candidate.getAttribute('aria-label') === label)
    expect(button, buttons.map(candidate => candidate.getAttribute('aria-label') ?? candidate.textContent).join(', ')).toBeDefined()
    const calls = sendQueued.mock.calls.length
    await click(button!)
    if (label !== '停止等待') {
      expect(sendQueued.mock.calls[calls]).toEqual(['primary', operationId])
      await act(async () => { await sendQueued.mock.results[calls]!.value })
    }
  }
  const restoreService = () => fixture.client.providers.replace({ ...fixture.client.providers.get('codex'), prepareNativeInput: fixture.originalNativePreparation })
  const expectDeliveredOnce = async (generation = ref.waitGeneration + 1) => {
    await wait(async () => expect(await current()).toMatchObject({ key, status: 'admitted', ref: { waitGeneration: generation } }))
    expect(fixture.writes.map(write => write.key)).toEqual([key])
    expect(fixture.writes[0]!.wire).toContain(text)
    expect(fixture.byteWrites).toEqual([])
    expect(fixture.threadSubmit).toHaveBeenCalledOnce()
    expect(fixture.submit).not.toHaveBeenCalled()
    expect(fixture.recover).not.toHaveBeenCalled()
    expect(fixture.inner.kernel.stop).not.toHaveBeenCalled()
  }
  return { ...fixture, stop, rejoin, inspect, operationId, ref, row, saved, reopen, current, action, restoreService, expectDeliveredOnce }
}

it.each(['same', 'changed'] as const)('mounted Thread wait controls — rejoins only the explicitly selected original Thread wait through Core after input service returns (%s generation)', async generation => {
  const fixture = await mountedThreadWait()
  const selected = structuredClone((await fixture.current())!)
  if (generation === 'changed') {
    selected.ref = { ...selected.ref, waitGeneration: selected.ref.waitGeneration + 1 }
    selected.control.ref = selected.ref
  }
  await act(async () => {
    useAppStore.setState({ agentSteerQueues: { primary: [{ ...fixture.row(), inputReceipt: selected }] } })
    await useAppStore.getState().flushAgentSteerQueue('primary')
  })
  expect(fixture.rejoin).not.toHaveBeenCalled()
  fixture.restoreService()
  await fixture.action('card', '接回原等待')
  await wait(() => {
    expect(fixture.inspect).toHaveBeenCalledOnce()
    expect(useAppStore.getState().agentSteerInFlight.primary).toBeUndefined()
  })
  if (generation === 'changed') {
    expect(fixture.rejoin).not.toHaveBeenCalled()
    expect(fixture.row().inputReceipt?.ref).toEqual(selected.ref)
    expect((await fixture.current())?.ref).toEqual(fixture.ref)
    expect(fixture.writes).toHaveLength(0)
    return
  }
  expect(fixture.rejoin).toHaveBeenCalledExactlyOnceWith(fixture.session.control, fixture.ref, 'wake-only')
  await fixture.expectDeliveredOnce(fixture.ref.waitGeneration)
}, 40_000)

it.each(['card', 'mail'] as const)('mounted Thread wait controls stop and explicitly re-enable the original after a Main change via %s', async surface => {
  const fixture = await mountedThreadWait()
  await fixture.switchRole('member')
  await act(async () => fixture.view.querySelector<HTMLButtonElement>('[data-observed-main]')!.click())
  await wait(() => expect(fixture.view.querySelector('[data-observed-main]')?.getAttribute('data-observed-main')).toBe('member'))
  await fixture.action(surface, '停止等待')
  await wait(() => expect(fixture.stop).toHaveBeenCalledOnce())
  const cancelOperationId = fixture.stop.mock.calls[0]![2]
  expect(fixture.stop).toHaveBeenCalledWith(fixture.session.control, fixture.ref, cancelOperationId)
  expect(fixture.inspect).toHaveBeenCalledWith({ target: fixture.target, operationId: fixture.operationId, thread: true })
  expect(fixture.inspect.mock.invocationCallOrder[0]).toBeLessThan(fixture.stop.mock.invocationCallOrder[0]!)
  await wait(() => expect(fixture.row()).toMatchObject({
    inputStopIntent: { ref: fixture.ref, cancelOperationId },
    inputStopReceipt: { ref: fixture.ref, cancelOperationId, outcome: 'stopped-before-dispatch' },
    inputReceipt: { ref: fixture.ref, status: 'stopped' }
  }))
  expect(fixture.writes).toHaveLength(0)
  expect(fixture.rejoin).not.toHaveBeenCalled()
  fixture.restoreService()
  fixture.inspect.mockClear()
  await fixture.action(surface, '重新启用原等待')
  await wait(() => expect(fixture.rejoin).toHaveBeenCalledExactlyOnceWith(fixture.session.control, fixture.ref))
  expect(fixture.inspect.mock.invocationCallOrder[0]).toBeLessThan(fixture.rejoin.mock.invocationCallOrder[0]!)
  await fixture.expectDeliveredOnce()
})

it.each(['wake', 'reopen'] as const)('mounted Thread wait controls only observe another device stopping first on %s', async entry => {
  const fixture = await mountedThreadWait()
  const stopped = await fixture.client.stopAgentInputWaiting({ ref: fixture.ref, cancelOperationId: 'other-device-stop' })
  expect(stopped.outcome).toBe('stopped-before-dispatch')
  fixture.restoreService()
  if (entry === 'wake') await fixture.action('card', '接回原等待')
  else await fixture.reopen()
  await wait(() => {
    expect(fixture.row().inputReceipt).toMatchObject({ status: 'stopped', ref: fixture.ref })
    expect(useAppStore.getState().agentSteerInFlight.primary).toBeUndefined()
  })
  expect(fixture.row().inputStopIntent).toBeUndefined()
  expect(fixture.row().inputStopReceipt).toBeUndefined()
  expect(fixture.inspect).toHaveBeenCalledExactlyOnceWith({ target: fixture.target, thread: true, operationId: fixture.operationId })
  expect(fixture.stop).not.toHaveBeenCalled()
  expect(fixture.rejoin).not.toHaveBeenCalled()
  expect(fixture.writes).toHaveLength(0)
  await fixture.action('card', '重新启用原等待')
  await wait(() => expect(fixture.rejoin).toHaveBeenCalledExactlyOnceWith(fixture.session.control, fixture.ref))
  await fixture.expectDeliveredOnce()
})

it.each(['stop', 'resume'] as const)('mounted Thread wait controls refuse a newer generation at %s', async action => {
  const fixture = await mountedThreadWait()
  await fixture.client.stopAgentInputWaiting({ ref: fixture.ref, cancelOperationId: 'stop-first-generation' })
  if (action === 'resume') {
    await fixture.reopen()
    await wait(() => expect(fixture.row().inputReceipt?.status).toBe('stopped'))
  }
  const next = await fixture.client.rejoinAgentInputWaiting({ ref: fixture.ref })
  expect(next.ref.waitGeneration).toBe(fixture.ref.waitGeneration + 1)
  await wait(async () => expect(await fixture.current()).toMatchObject({ ref: next.ref, observation: 'rejoin-needed' }))
  fixture.restoreService()
  await fixture.action('card', action === 'resume' ? '重新启用原等待' : '停止等待')
  await wait(() => {
    expect(fixture.row().inputReceipt).toMatchObject({ status: 'waiting', ref: next.ref })
    expect(useAppStore.getState().agentSteerInFlight.primary).toBeUndefined()
  })
  expect(fixture.stop).not.toHaveBeenCalled()
  expect(fixture.rejoin).not.toHaveBeenCalled()
  expect(fixture.writes).toHaveLength(0)
  expect(fixture.row().inputStopIntent).toBeUndefined()
  await fixture.action('card', '接回原等待')
  await wait(() => expect(fixture.rejoin).toHaveBeenCalledExactlyOnceWith(fixture.session.control, next.ref, 'wake-only'))
  await fixture.expectDeliveredOnce()
})

it('mounted Thread wait controls reuse the saved cancellation and keep its ACK when the refresh fails', async () => {
  const fixture = await mountedThreadWait()
  fixture.stop.mockRejectedValueOnce(Error('Original stop transport unavailable'))
  await fixture.action('card', '停止等待')
  await wait(() => expect(fixture.stop).toHaveBeenCalledOnce())
  const cancelOperationId = fixture.stop.mock.calls[0]![2]
  expect(fixture.saved()?.inputStopIntent).toEqual({ ref: fixture.ref, cancelOperationId })
  await fixture.reopen()
  await wait(() => expect(fixture.inspect).toHaveBeenCalledTimes(2))
  expect(fixture.stop).toHaveBeenCalledOnce()
  fixture.stop.mockImplementationOnce(async (control, ref, id) => {
    const stopped = await fixture.controller.stopInputWaiting(control, ref, id)
    fixture.inspect.mockRejectedValueOnce(Error('Stopped receipt refresh unavailable'))
    return stopped
  })
  await fixture.action('mail', '停止等待')
  await wait(() => expect(fixture.row().inputStopReceipt).toMatchObject({ ref: fixture.ref, cancelOperationId, outcome: 'stopped-before-dispatch' }))
  expect(fixture.stop).toHaveBeenCalledTimes(2)
  expect(fixture.stop).toHaveBeenLastCalledWith(fixture.session.control, fixture.ref, cancelOperationId)
  expect(fixture.row().inputReceipt?.status).toBe('waiting')
  expect(fixture.rejoin).not.toHaveBeenCalled()
  fixture.restoreService()
  await fixture.action('mail', '重新启用原等待')
  await wait(() => expect(fixture.rejoin).toHaveBeenCalledExactlyOnceWith(fixture.session.control, fixture.ref))
  await fixture.expectDeliveredOnce()
  await wait(() => expect(fixture.saved()?.inputStopReceipt).toMatchObject({ ref: fixture.ref, cancelOperationId, outcome: 'stopped-before-dispatch' }))
})

it('mounted Thread wait controls cold-read a lost stop ACK without replay or an implicit restart', async () => {
  const fixture = await mountedThreadWait()
  fixture.stop.mockImplementationOnce(async (control, ref, id) => {
    await fixture.controller.stopInputWaiting(control, ref, id)
    throw Error('Lost stop acknowledgement')
  })
  await fixture.action('card', '停止等待')
  await wait(async () => expect(await fixture.current()).toMatchObject({ status: 'stopped', ref: fixture.ref }))
  const intent = { ref: fixture.ref, cancelOperationId: fixture.stop.mock.calls[0]![2] }
  expect(fixture.row().inputReceipt?.status).toBe('waiting')
  await fixture.reopen()
  await wait(() => expect(fixture.row().inputReceipt?.status).toBe('stopped'))
  expect(fixture.row().inputStopIntent).toEqual(intent)
  expect(fixture.row().inputStopReceipt).toBeUndefined()
  await fixture.reopen()
  await wait(() => expect(fixture.inspect).toHaveBeenCalledTimes(3))
  expect(fixture.stop).toHaveBeenCalledOnce()
  expect(fixture.writes).toHaveLength(0)
  expect(fixture.rejoin).not.toHaveBeenCalled()
  fixture.restoreService()
  await fixture.action('mail', '重新启用原等待')
  await wait(() => expect(fixture.rejoin).toHaveBeenCalledExactlyOnceWith(fixture.session.control, fixture.ref))
  await fixture.expectDeliveredOnce()
})

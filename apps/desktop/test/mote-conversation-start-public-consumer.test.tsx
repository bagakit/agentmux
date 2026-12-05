// @vitest-environment happy-dom
import { act, useContext, useRef, useState, type ReactNode, type ComponentProps } from 'react'
import { createRoot } from 'react-dom/client'
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { dirname } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createMoteConversationStartFixture } from '../../host/test/helpers/mote-conversation-start-fixture'
import { scratchTopicLogicalPath, scratchTopicDirectoryName } from '@agentmux/host/mote-model'
import { ScratchTopics } from '../../host/src/mote-resources'
import { moteQuickBaseline } from '../../../packages/core/src/mote/preferences'
import { moteMainBaseline } from '../../../packages/core/src/spatial-agent-open-contract'
import { agentPromptSubmissionOutcome } from '../../../packages/core/src/agent-input-wait'
import type { MoteDialogueLink } from '../../../packages/core/src/mote/dialogue'
import type { ConversationChangesInput } from '../../../packages/core/src/conversation-changes'
import { nativeHistoryFixture, jsonl } from '../../../packages/core/test/fixtures/native-history-session'
import { MoteConversationStart as StartSource } from '../src/renderer/src/components/MoteConversationStart'
import { handoffMoteTask } from '../src/renderer/src/lib/agent-task-handoff'
import { DesktopMoteComposerHost } from '../src/renderer/src/components/MoteComposer'
import { ComposerSurface } from '@agentmux/client-ui/components/ComposerHost'
import { moteConversationHistoryRows } from '@agentmux/client-ui/components/MoteConversationStart'
import { MoteMainActions } from '../src/renderer/src/components/MoteMainActions'
import * as originalMainActions from '../src/renderer/src/lib/mote-main-action'
import { MoteConversationThreads } from '@agentmux/client-ui/components/MoteConversationThreads'
import { MotePeriodConversation } from '@agentmux/client-ui/components/MotePeriodConversation'
import { useAppStore } from '../src/renderer/src/store'
import { useLauncherState } from '../src/renderer/src/lib/launcher-state'
import { MoteDialogueViewProvider, useMoteDialogueView } from '../src/renderer/src/lib/mote-dialogue-view'
import { api } from '../src/renderer/src/lib/api'
import { DesktopClientUiProvider } from '../src/renderer/src/components/DesktopClientUiProvider'
import { RuntimeController } from '../src/main/runtime-controller'
import { sessionInputWriteResult, unwrapSessionInputWriteResult } from '../src/shared/session-input-result'
import { focusTaskHandoffNote } from '@agentmux/core/focus-task-guidance'
import { agentInputGuidance } from '@agentmux/core/agent-input-submit'
import type { AgentMuxFocusTaskReference } from '@agentmux/core/focus-control'
import { restoredMoteMainCreationReferences } from '../src/shared/mote-main-action'
import { AgentSessionComposer } from '../src/renderer/src/components/AgentSessionComposer'
import { MoteWorkface } from '../src/renderer/src/components/MoteWorkface'
import { DesktopMotePeriodConversation } from '../src/renderer/src/components/MoteSessionConversation'
import { ActivityView } from '../src/renderer/src/components/ActivityView'
import { readConversationFrame } from '../../../packages/client-ui/src/lib/read-conversation-frame'
import { desktopWorkbenchFromSpatial } from '../src/renderer/src/lib/desktop-spatial-state'
import { scratchTopicsScope } from '../src/renderer/src/lib/scratch-topic-snapshots'
import { moteAgent, seedMoteWorkface } from './fixtures/mote-workface'
import { MoteWorkfaceContext, type MoteRolloverStart, type MoteWorkfaceScope } from '../src/renderer/src/lib/mote-workface'

vi.mock('electron', () => ({ app: { isPackaged: false }, nativeImage: {} }))
// The real welcome is a Source of the same Host used by the Mote workface, never an alternate editor.
function MoteConversationStart(props: ComponentProps<typeof StartSource>) {
  return <DesktopMoteComposerHost scope={props.scope} sourceKey="welcome" active={props.active}>
    <StartSource {...props} /><ComposerSurface />
  </DesktopMoteComposerHost>
}

type Source = Extract<MoteDialogueLink, { kind: 'main' }>
async function topicAt(workspace: Parameters<ScratchTopics['readForDirectory']>[0], directory: string) {
  const topics = new ScratchTopics(), fact = await topics.readForDirectory(workspace, directory)
  return fact ? topics.read(workspace, fact.id) : null
}

const closes: Array<() => unknown | Promise<unknown>> = []
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const prior = useAppStore.getState(), launcher = useLauncherState.getState()
  const dispose = await useAppStore.getState().initialize(); dispose?.()
  closes.push(() => { useAppStore.setState(prior, true); useLauncherState.setState(launcher, true) })
  localStorage.clear(); seedMoteWorkface()
  useLauncherState.setState({ drafts: {}, persistenceIssue: null })
})
afterEach(async () => {
  for (const close of closes.splice(0).reverse()) await close()
  vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs()
})
async function wait(check: () => void) { await vi.waitFor(async () => { await act(async () => {}); check() }, { timeout: 8_000 }) }
async function mounted(node: ReactNode) {
  const element = document.createElement('div'); document.body.append(element)
  const root = createRoot(element)
  closes.push(async () => { await act(async () => root.unmount()); element.remove() })
  await act(async () => root.render(<DesktopClientUiProvider>{node}</DesktopClientUiProvider>))
  return { element, root, render: async (next: ReactNode) => { await act(async () => root.render(<DesktopClientUiProvider>{next}</DesktopClientUiProvider>)) } }
}
async function click(element: HTMLElement, label: string) {
  const button = [...element.querySelectorAll('button')].find(node => node.getAttribute('aria-label') === label || node.textContent === label)
  expect(button, label).toBeDefined(); await act(async () => button!.click())
}

async function continueQueuedRollover(element: HTMLElement, operationId: string) {
  const button = () => element.querySelector<HTMLButtonElement>(`[data-mote-rollover="${operationId}"] button`)
  await wait(() => expect(button()?.closest('[hidden],[inert]')).toBeNull())
  await act(async () => button()!.click())
}

async function originalWelcome({ providerId = 'claude', nativeStartup = false }: { providerId?: 'codex' | 'claude'; nativeStartup?: boolean } = {}) {
  const f = await createMoteConversationStartFixture({ providerId, nativeStartup }); closes.push(f.close)
  const workspace = { ...f.target.expectedResource, id: f.target.expectedResource.workspaceId, hostId: f.target.expectedResource.hostId,
    path: f.target.expectedResource.workspacePath, name: 'Original scratch', kind: 'folder' as const }
  const topic = await topicAt(workspace, dirname(f.path))
  if (!topic) throw Error('The real Host Mote directory must be discoverable')
  const scope: MoteWorkfaceScope = { workspace, topic, rootPath: scratchTopicLogicalPath(workspace, topic) ?? scratchTopicDirectoryName(topic.id) }
  const state = useAppStore.getState()
  useAppStore.setState({ config: { ...state.config!, workspaces: [workspace], executors: { saved: { label: 'Saved', providerId, command: providerId, args: [], env: {}, injectAgentMuxGuide: false } } },
    spaceZoneBindings: { [f.target.zoneId]: { spaceId: f.target.spaceId, workspaceId: workspace.id, topicId: topic.id, contentKind: 'mote' } },
    moteMainCreationReferences: {}, dirtyDocuments: {}, documentIssues: {}, refreshScratchTopics: vi.fn(async () => {}) })
  const read = vi.spyOn(api.motePreferences, 'read').mockImplementation(input => f.rpc.call('space.mote.preferences.read', input))
  vi.spyOn(api.moteDialogue, 'read').mockImplementation(input => f.rpc.call('space.mote.dialogue.read', input))
  vi.spyOn(api.moteDialogue, 'inspectSetup').mockImplementation(input => f.rpc.call('space.mote.dialogue.setup.inspect', input))
  const advance = vi.spyOn(api.moteDialogue, 'advanceSetup').mockImplementation(input => f.rpc.call('space.mote.dialogue.setup.advance', input))
  vi.spyOn(api.spatial, 'read').mockImplementation(() => f.spatial.read())
  const open = vi.spyOn(api.spatial, 'openAgent').mockImplementation(input => f.rpc.call('agent.open', input))
  vi.spyOn(api.ui, 'requestStorageFlush').mockResolvedValue()
  const key = 'mote-main-start:' + JSON.stringify([workspace.hostId, workspace.id, workspace.path, topic.id, scope.rootPath])
  const opened = vi.fn(), configure = vi.fn(), period = vi.fn()
  const node = (automatic?: MoteRolloverStart) => <MoteDialogueViewProvider scope={scope} active><MoteConversationStart scope={scope} active mode={automatic ? 'new' : 'start'} automatic={automatic}
    onConfigure={configure} onOpenMain={opened} onOpenPeriod={period} /></MoteDialogueViewProvider>
  return { ...f, scope, key, open, advance, read, opened, node }
}

it('actual Desktop welcome submits the original draft through helper and real Host no-input creation, CAS and deferred input once', async () => {
  const f = await originalWelcome(), query = 'Keep the original first Query and its commitments.'
  useLauncherState.getState().setDraft(f.key, 'prompt', query)
  const before = (await f.spatial.read())!, view = await mounted(f.node())
  expect(view.element.querySelector('[contenteditable=true]')).not.toBeNull()
  await wait(() => expect(view.element.querySelector<HTMLButtonElement>('[aria-label=Send]')?.disabled).toBe(false))
  expect(f.open).not.toHaveBeenCalled(); expect(f.h.started).toHaveLength(0)
  await click(view.element, 'Send')
  await wait(() => expect(f.opened, view.element.textContent ?? '').toHaveBeenCalledOnce())
  expect(f.open).toHaveBeenCalledOnce(); expect(f.h.started).toHaveLength(1)
  const request = f.open.mock.calls[0]![0], result = f.advance.mock.results[0]!
  expect(request.content).toEqual({ kind: 'new-agent', executorId: 'saved' })
  expect(request.moteMain?.deferredInput?.prompt).toBe(query)
  expect(JSON.stringify(f.h.started)).not.toContain(query)
  await result.value
  const accepted = await f.settledSetup(request.operationId!)
  expect(accepted.binding).toBe('confirmed')
  expect(agentPromptSubmissionOutcome(accepted.deferredInput?.record ?? null)).toBe('terminal-confirmed')
  expect(useLauncherState.getState().drafts[f.key]?.prompt).toBe('')
  expect((await f.spatial.read())!.graph.regions).toContainEqual(before.graph.regions[0])
  expect(await readFile(f.path, 'utf8')).toContain('Keep original cooperation notes.')
  expect(f.h.inner.kernel.stop).not.toHaveBeenCalled()
}, 45_000)

it('a message held while the role owner was read goes out once as the welcome\'s first message when there is no Main', async () => {
  const f = await originalWelcome(), query = 'Held while the Mote was being read.'
  // As the workface holds it: moved out of the Composer, kept with the Mote draft until it goes.
  useLauncherState.getState().setDraft(f.key, 'prompt', query)
  useLauncherState.getState().holdPrompt(f.key, 'held-first-message', 'reading-open')
  const held = useLauncherState.getState().drafts[f.key]!.heldPrompt!
  const settled = vi.fn((operationId: string) => { useLauncherState.getState().settleHeldPrompt(f.key, operationId, false) })
  const view = await mounted(<MoteDialogueViewProvider scope={f.scope} active><MoteConversationStart scope={f.scope} active mode="start"
    held={held} onHeldSettled={settled} onConfigure={() => {}} onOpenMain={f.opened} onOpenPeriod={() => {}} /></MoteDialogueViewProvider>)
  await wait(() => expect(f.open).toHaveBeenCalledOnce())
  // The held operation is the first message's own identity, so a retry can never mint a second one.
  expect(f.open.mock.calls[0]![0].moteMain?.deferredInput).toMatchObject({ operationId: 'held-first-message', prompt: query })
  expect(settled).toHaveBeenCalledWith('held-first-message')
  await wait(() => expect(f.opened).toHaveBeenCalledOnce())
  expect(useLauncherState.getState().drafts[f.key]?.prompt).toBe('')
  // A rerender with the same held message never sends it again.
  await view.render(<MoteDialogueViewProvider scope={f.scope} active><MoteConversationStart scope={f.scope} active mode="start"
    held={held} onHeldSettled={settled} onConfigure={() => {}} onOpenMain={f.opened} onOpenPeriod={() => {}} /></MoteDialogueViewProvider>)
  expect(f.open).toHaveBeenCalledOnce(); expect(f.h.started).toHaveLength(1)
}, 45_000)

async function originalAutomatic(focusTask?: AgentMuxFocusTaskReference, ended = false) {
  const f = await originalWelcome()
  await f.start('auto-original-main', ended ? undefined : 'Original human query before the native turn')
  await f.settledSetup('auto-original-main')
  const idle = ended
    ? { snapshot: await f.main.readCurrentMoteMain(f.target), session: null }
    : await f.qualifyMainIdle(1)
  const reference = idle.snapshot.current!
  const native = idle.session ?? (await f.h.client.readAgentSession(reference.sessionId))!
  if (ended) {
    const metadata = (await f.h.store.readMetadata(native.agentSessionId))!
    const { nativeHandle: _handle, nativeConfirmation: _confirmation, nativeBinding: _binding, ...withoutLocator } = metadata
    await f.h.store.compareAndSwapMetadata(metadata, withoutLocator)
    await f.h.inner.registry.load('local')
    const status = f.h.inner.kernel.status
    f.h.inner.kernel.status = vi.fn(async (runId: string) => {
      const observed = await status(runId)
      return runId === native.run.runId ? { ...observed, state: { type: 'exited', code: 0, signal: null } } : observed
    })
  } else expect(native.currentActivity?.state).toBe('idle')
  const session = { ...moteAgent(reference.sessionId, null, 'waiting'), ...(ended ? { processState: 'exited' as const } : {}),
    providerId: 'claude', executorId: 'saved', workspacePath: native.workspacePath,
    control: { kind: 'agent' as const, hostId: reference.hostId, agentSessionId: reference.sessionId, run: native.run } }
  const topic = await topicAt(f.scope.workspace, dirname(f.path))
  expect(topic).not.toBeNull()
  const projected = desktopWorkbenchFromSpatial((await f.spatial.read())!.graph)
  const operationId = 'actual_ui_auto_query', prompt = 'Carry this original new Query to the next bound Main'
  const binding = { expectedRun: native.run, admissionIntent: { kind: 'manual-actor' as const } }
  const queue = { operationId, text: prompt, enqueuedAt: Date.now(), status: 'queued' as const, origin: 'manual' as const,
    sourceChannel: 'api' as const, runId: native.run.runId, promptCondition: null,
    ...(ended ? { resumeInputIntent: { control: session.control, input: { submissionId: operationId, prompt, authorHuman: true, sourceChannel: 'api' as const } } }
      : { directInputBinding: binding, directInputControl: session.control }),
    moteMain: { target: f.target, expectedRoleRevision: idle.snapshot.roleRevision! },
    ...(focusTask ? { focusTask, agentMuxNote: agentInputGuidance({ moteGuidance: true, focusTask }) } : {}) }
  useAppStore.setState({ tabs: projected.tabs as never, layouts: projected.layouts, sessions: [session],
    scratchTopicSnapshots: { [f.scope.workspace.id]: { scope: scratchTopicsScope(f.scope.workspace), revision: 0, topics: [topic!], error: null, reading: false } },
    agentSteerQueues: { [session.id]: [queue] }, agentComposerDrafts: { [session.id]: 'Separate original unsent composer draft' } })
  // Execute the original Main method. Only operation tracking/transport connect to the isolated real Host.
  const controller = Object.create(RuntimeController.prototype) as RuntimeController
  Object.assign(controller, { trackHostOperation: (_host: unknown, call: () => unknown) => call(), connectedClient: async () => f.h.client,
    callOriginalCore: (_host: unknown, method: string, input: unknown) => f.rpc.call(method as never, input as never) })
  const envelopes: Awaited<ReturnType<typeof sessionInputWriteResult>>[] = []
  vi.spyOn(api.sessions, 'inspectInput').mockImplementation(async (_control, key) => (await f.rpc.call('agent.input.inspect', { key })).input ?? null)
  const submit = vi.spyOn(api.sessions, 'submitPrompt').mockImplementation(async (control, text, id, condition, choice, human, note, channel) => {
    const envelope = await sessionInputWriteResult(() => controller.submitPrompt(control, text, id, condition, undefined, choice, human, note, channel))
    envelopes.push(envelope); return unwrapSessionInputWriteResult(envelope)
  })
  const recover = vi.spyOn(api.sessions, 'recover').mockImplementation((control, workspace, id, request) =>
    controller.recoverSession(control, useAppStore.getState().config!, workspace, id, request))
  const before = f.h.inner.kernel.input.mock.calls.length
  let dispatchIssue: unknown
  await useAppStore.getState().sendQueuedAgentSteer(session.id, operationId).catch(error => { dispatchIssue = error })
  expect(ended ? recover : submit).toHaveBeenCalledOnce()
  const due = useAppStore.getState().agentSteerQueues[session.id]![0]!
  expect(due.mainRollover?.queryOperationId, JSON.stringify({ due, envelopes, dispatchIssue })).toBe(operationId)
  if (!ended) expect(envelopes[0]?.ok).toBe(false)
  expect(f.h.inner.kernel.input).toHaveBeenCalledTimes(before)
  expect(dispatchIssue).toBeUndefined()
  expect(due.error).toBeUndefined(); expect(due.logId).toBeUndefined()
  const node = () => <MoteWorkface workspaceId={f.scope.workspace.id} topicId={topic!.id} floating reference={reference} visible recoverOnOpen={false}>
    <AgentSessionComposer sessionId={session.id} visible />
  </MoteWorkface>
  return { f, idle, reference, native, session, topic: topic!, operationId, prompt, before, due, node, binding }
}

it('shows the real Core rollover refusal at the first message and checks that original request once', async () => {
  const { f, due, session, before, operationId, prompt } = await originalAutomatic(undefined, true)
  const decision = { ...due.mainRollover!, policyRevision: 'stale-rollover-revision' }
  const view = await mounted(f.node({ sessionId: session.id, decision, query: { operationId, prompt } }))
  const first = () => view.element.querySelector<HTMLElement>('.mote-first-message')
  await wait(() => expect(first()?.textContent).toContain('这次轮转未获接受，原文已保留。送达尚未确认。'))
  expect(first()?.textContent).toContain(prompt)
  expect(view.element.textContent).not.toContain('这条新消息由新对话接续')
  expect(view.element.querySelectorAll('.mote-start__notice details:not([open]) button').length).toBeGreaterThan(0)
  expect(view.element.querySelectorAll('.mote-first-message__status button')).toHaveLength(1)
  const inspect = vi.mocked(api.moteDialogue.inspectSetup)
  inspect.mockClear()
  await click(view.element, '核对这条消息')
  await wait(() => expect(inspect).toHaveBeenCalledExactlyOnceWith({ target: f.target, creation: { hostId: 'local', operationId: decision.creationOperationId } }))
  expect(first()?.textContent).toContain('这次轮转未获接受')
  expect(f.open).toHaveBeenCalledOnce()
  expect(f.h.started).toHaveLength(1)
  expect(f.h.inner.kernel.input.mock.calls).toHaveLength(before)
  expect(useAppStore.getState().agentSteerQueues[session.id]?.[0]).toMatchObject({ operationId, text: prompt })
  expect(useAppStore.getState().agentComposerDrafts[session.id]).toBe('Separate original unsent composer draft')
}, 45_000)

it.each(['native-idle', 'confirmed end'] as const)('actual Desktop queue delivers the explicitly continued Main query exactly once after %s', async cause => {
  const { f, reference, native, session, operationId, prompt, before, due, node } = await originalAutomatic(undefined, cause === 'confirmed end')
  expect(due.mainRollover?.policy.kind).toBe(cause === 'native-idle' ? 'idle' : 'continuity-unavailable')
  let resume!: () => void
  const held = new Promise<void>(resolve => { resume = resolve })
  closes.push(() => resume())
  const advance = f.advance.getMockImplementation()!
  f.advance.mockImplementationOnce(async input => { await held; return advance(input) })
  const view = await mounted(node())
  await wait(() => expect(view.element.querySelector('[data-mote-rollover]')).not.toBeNull())
  expect(f.advance).not.toHaveBeenCalled()
  await continueQueuedRollover(view.element, operationId)
  await wait(() => expect(f.advance).toHaveBeenCalledOnce())
  expect(useAppStore.getState().agentSteerQueues[session.id]?.[0]?.archived).not.toBe(true)
  expect((await f.main.readCurrentMoteMain(f.target)).current).toEqual(reference)
  expect(JSON.stringify(f.h.inner.kernel.input.mock.calls.slice(before))).not.toContain(prompt)
  await act(async () => resume())
  await wait(() => expect(useAppStore.getState().agentSteerQueues[session.id]?.find(entry => entry.operationId === operationId)?.archived, view.element.textContent ?? '').toBe(true))
  expect(f.h.started).toHaveLength(2)
  expect(f.open.mock.calls.at(-1)?.[0].operationId).toBe(due.mainRollover!.creationOperationId)
  const result = await f.setup(due.mainRollover!.creationOperationId, false)
  expect(result.binding).toBe('confirmed')
  expect(agentPromptSubmissionOutcome(result.deferredInput?.record ?? null)).toBe('terminal-confirmed')
  expect(result.record?.moteMain?.deferredInput).toMatchObject({ operationId, prompt, sourceChannel: 'api' })
  expect(result.reference?.sessionId).not.toBe(reference.sessionId)
  expect(JSON.stringify(f.h.inner.kernel.input.mock.calls.slice(before).filter(([runId]: [string]) => runId === native.run.runId))).not.toContain(prompt)
  expect(useAppStore.getState().agentComposerDrafts[session.id]).toBe('Separate original unsent composer draft')
  expect(f.h.inner.kernel.stop).not.toHaveBeenCalled()
}, 45_000)

it('automatic Main setup with a real unconfirmed Query never archives the original rollover queue', async () => {
  const { f, session, operationId, prompt, due, node } = await originalAutomatic()
  const archive = vi.spyOn(useAppStore.getState(), 'archiveAgentSteer')
  const input = f.h.inner.kernel.input.getMockImplementation()!
  f.h.inner.kernel.input.mockImplementation(async (...args: unknown[]) => {
    if (JSON.stringify(args).includes(prompt)) throw Error('Original automatic input transport acknowledgement unavailable')
    return input(...args)
  })
  const view = await mounted(node())
  await continueQueuedRollover(view.element, operationId)
  await wait(() => expect(f.advance).toHaveBeenCalledOnce())
  const result = await f.advance.mock.results[0]!.value
  await wait(() => expect(view.element.textContent).toContain(due.mainRollover!.creationOperationId))
  expect(result.binding).toBe('confirmed')
  expect(agentPromptSubmissionOutcome(result.deferredInput?.record ?? null)).not.toMatch(/^(admitted|terminal-confirmed)$/u)
  expect(archive).not.toHaveBeenCalled()
  const original = useAppStore.getState().agentSteerQueues[session.id]?.find(entry => entry.operationId === operationId)
  expect(original?.archived).not.toBe(true)
  expect(original?.text).toBe(prompt)
  expect(original?.mainRollover?.creationOperationId).toBe(due.mainRollover!.creationOperationId)
  expect(f.h.inner.kernel.stop).not.toHaveBeenCalled()
}, 45_000)

it('multiple actual Core rollover Queries stay explicit and the selected original alone is carried and archived', async () => {
  const { f, idle, reference, native, session, operationId, due, node, binding } = await originalAutomatic()
  const secondId = 'actual_ui_second_auto_query', secondPrompt = 'Choose this second pending Query explicitly'
  const result = await f.rpc.call('space.mote.dialogue.input.submit', { target: f.target, expectedRoleRevision: idle.snapshot.roleRevision!,
    input: { agentSessionId: reference.sessionId, operationId: secondId, prompt: secondPrompt, ...binding, execution: 'immediate', sourceChannel: 'api' } })
  expect(result.disposition).toBe('rollover-required')
  const second = { ...due, operationId: secondId, text: secondPrompt, inputIntakeStarted: undefined, mainRollover: result.rollover!.decision! }
  useAppStore.setState({ agentSteerQueues: { [session.id]: [due, second] } })
  const view = await mounted(node())
  await wait(() => expect(view.element.textContent).toContain('待承接到新对话的输入'))
  await wait(() => expect(view.element.querySelector('.mote-workface__original')?.hasAttribute('hidden')).toBe(false))
  expect(view.element.querySelector('.mote-start')).toBeNull()
  expect(f.open).not.toHaveBeenCalled()
  const selected = view.element.querySelector<HTMLButtonElement>('[data-mote-rollover="' + secondId + '"] button')
  expect(selected?.textContent).toBe('接到新对话'); await act(async () => selected!.click())
  await wait(() => expect(useAppStore.getState().agentSteerQueues[session.id]?.find(entry => entry.operationId === secondId)?.archived).toBe(true))
  expect(useAppStore.getState().agentSteerQueues[session.id]?.find(entry => entry.operationId === operationId)?.archived).not.toBe(true)
  expect(f.open).toHaveBeenCalledOnce()
  expect(f.open.mock.calls[0]?.[0].operationId).toBe(second.mainRollover.creationOperationId)
  const accepted = await f.setup(second.mainRollover.creationOperationId, false)
  expect(accepted.record?.moteMain?.deferredInput).toMatchObject({ operationId: secondId, prompt: secondPrompt })
  expect(f.h.started).toHaveLength(2)
  expect(f.h.inner.kernel.stop).not.toHaveBeenCalled()
}, 45_000)

it('an accepted different manual start with the same original Query is not proof for archiving an automatic rollover', async () => {
  const { f, idle, session, operationId, prompt, due } = await originalAutomatic()
  const preferences = await f.rpc.call('space.mote.preferences.read', { kind: 'quick', target: f.target })
  const baseline = moteQuickBaseline(preferences)!, unrelated = 'different-manual-same-query'
  await f.rpc.call('agent.open', { operationId: unrelated, content: { kind: 'new-agent', executorId: 'saved' },
    destination: { spaceId: f.target.spaceId, zoneId: f.target.zoneId, newTab: true }, focus: false,
    moteMain: { target: f.target, baseline: moteMainBaseline(baseline), expectedRoleRevision: idle.snapshot.roleRevision,
      sourceOperationId: unrelated + ':source', bindOperationId: unrelated + ':bind', handover: true,
      deferredInput: { operationId, prompt, sourceChannel: 'api' } } })
  const manual = await f.settledSetup(unrelated)
  expect(agentPromptSubmissionOutcome(manual.deferredInput?.record ?? null)).toBe('terminal-confirmed')
  expect(manual.record?.moteMain?.rollover).toBeUndefined()
  // A real saved configuration gap keeps this a read/reconcile, rather than allowing
  // AutomaticStart to race the unrelated accepted receipt with another creation.
  const current = moteQuickBaseline(await f.rpc.call('space.mote.preferences.read', { kind: 'quick', target: f.target }))!
  const { executorId: _executor, ...values } = current.defaults
  const selected = manual.reference!
  const unconfigured = await f.rpc.call('space.mote.preferences.save', { kind: 'quick', target: f.target, operationId: 'unset-executor-after-manual',
    baseline: current, values, destination: { kind: 'occurrence', displayWorkspaceId: selected.displayWorkspaceId,
      groupId: selected.groupId, tabId: selected.tabId, regionId: selected.regionId } })
  expect(unconfigured.status).toBe('saved')
  useAppStore.setState({ moteMainCreationReferences: { [JSON.stringify(f.target)]: { target: f.target, operationId: unrelated } } })
  const inspect = vi.mocked(api.moteDialogue.inspectSetup)
  const archive = vi.spyOn(useAppStore.getState(), 'archiveAgentSteer')
  const view = await mounted(f.node({ sessionId: session.id, decision: due.mainRollover!, query: { operationId, prompt } }))
  await wait(() => expect(inspect).toHaveBeenCalled())
  await Promise.all(inspect.mock.results.map(result => result.value))
  await wait(() => expect(view.element.textContent).toContain(unrelated))
  expect(archive).not.toHaveBeenCalled()
  const original = useAppStore.getState().agentSteerQueues[session.id]?.find(entry => entry.operationId === operationId)
  expect(original?.archived, view.element.textContent ?? '').not.toBe(true)
  expect(original?.mainRollover?.creationOperationId).toBe(due.mainRollover!.creationOperationId)
  expect(original?.text).toBe(prompt)
}, 45_000)

function OriginalRolloverProbe({ input }: { input: MoteRolloverStart }) {
  const context = useContext(MoteWorkfaceContext), dialogue = useMoteDialogueView()
  return <button type="button" disabled={!dialogue?.page} onClick={() => context?.startRollover?.(input)}>Open original rollover</button>
}
it('the actual Mote workface refuses a genuine rollover decision owned by another exact Mote', async () => {
  const { f, reference } = await originalAutomatic()
  // Another original Host fixture makes the foreign decision; no edited/fabricated due DTO.
  const other = await createMoteConversationStartFixture({ providerId: 'claude' }); closes.push(other.close)
  await other.start('foreign-main', 'Foreign original human Query')
  const started = await other.settledSetup('foreign-main')
  expect(agentPromptSubmissionOutcome(started.deferredInput?.record), started.issue ?? '').toBe('terminal-confirmed')
  const idle = await other.qualifyMainIdle(1), operationId = 'foreign_next_query', prompt = 'Foreign next Query'
  const due = await other.rpc.call('space.mote.dialogue.input.submit', { target: other.target, expectedRoleRevision: idle.snapshot.roleRevision!,
    input: { agentSessionId: idle.snapshot.current!.sessionId, operationId, prompt, expectedRun: idle.session!.run,
      admissionIntent: { kind: 'manual-actor' }, execution: 'immediate' } })
  expect(due.disposition, due.rollover?.issue ?? '').toBe('rollover-required')
  // Keep this case focused on the workface router; do not auto-open the first Mote's own queued input.
  useAppStore.setState({ agentSteerQueues: {} })
  const view = await mounted(<MoteWorkface workspaceId={f.scope.workspace.id} topicId={f.scope.topic.id} floating reference={reference} visible recoverOnOpen={false}>
    <OriginalRolloverProbe input={{ sessionId: idle.snapshot.current!.sessionId, decision: due.rollover!.decision!, query: { operationId, prompt } }} />
  </MoteWorkface>)
  await wait(() => expect(view.element.querySelector<HTMLButtonElement>('button:not([disabled])')?.textContent).toBeDefined())
  await wait(() => expect([...view.element.querySelectorAll('button')].find(button => button.textContent === 'Open original rollover')?.disabled).toBe(false))
  await click(view.element, 'Open original rollover')
  expect(view.element.querySelector('.mote-start')).toBeNull()
  expect(f.open).not.toHaveBeenCalled()
}, 45_000)

it('a lost creation reply and remount inspect the same Host request without clearing a later original draft or resending Query', async () => {
  const f = await originalWelcome(), query = 'First retained query', later = 'Later unsent correction'
  useLauncherState.getState().setDraft(f.key, 'prompt', query)
  const original = f.open.getMockImplementation()!
  f.open.mockImplementationOnce(async input => { await original(input); throw Error('Original create acknowledgement lost') })
  const view = await mounted(f.node())
  await wait(() => expect(view.element.querySelector<HTMLButtonElement>('[aria-label=Send]')?.disabled).toBe(false))
  await click(view.element, 'Send')
  await wait(() => expect(view.element.textContent).toContain('Original creation unconfirmed'))
  expect(f.h.started).toHaveLength(1)
  await view.render(null)
  useLauncherState.getState().setDraft(f.key, 'prompt', later)
  await view.render(f.node())
  await wait(() => expect(view.element.textContent).toContain('继续原开始请求'))
  await click(view.element, '继续原开始请求')
  await wait(() => expect(f.advance).toHaveBeenCalled())
  await wait(() => expect(f.h.inner.kernel.input.mock.calls.map(call => JSON.stringify(call)).join('\n')).toContain(query))
  expect(f.open).toHaveBeenCalledOnce(); expect(f.h.started).toHaveLength(1)
  expect(useLauncherState.getState().drafts[f.key]?.prompt).toBe(later)
  expect(f.opened).not.toHaveBeenCalled()
  expect(JSON.stringify(f.h.inner.kernel.input.mock.calls)).not.toContain(later)
}, 45_000)

it('first Desktop input has durable original custody before a waiting Core read and can inspect that same operation beside later draft B', async () => {
  const f = await originalWelcome(), query = 'Original A before the first Core observation', later = 'Later B keeps its own draft'
  useLauncherState.getState().setDraft(f.key, 'prompt', query)
  const view = await mounted(f.node())
  await wait(() => expect(view.element.querySelector<HTMLButtonElement>('[aria-label=Send]')?.disabled).toBe(false))
  let release!: () => void
  const barrier = new Promise<void>(resolve => { release = resolve }); closes.push(() => release())
  const read = vi.mocked(api.spatial.read).getMockImplementation()!
  vi.mocked(api.spatial.read).mockImplementationOnce(async () => { await barrier; return read() })
  await click(view.element, 'Send')
  await wait(() => expect(useLauncherState.getState().drafts[f.key]?.prompt).toBe(''))
  const reference = useAppStore.getState().moteMainCreationReferences[JSON.stringify(f.target)]!
  expect(reference.deferredInput).toEqual(expect.objectContaining({ prompt: query }))
  await originalMainActions.inspectMoteMainAction({ ...f.scope, workspace: { ...f.scope.workspace, path: '/changed-current-directory' }, rootPath: '/changed-current-directory/mote' }, reference.operationId)
  expect(vi.mocked(api.moteDialogue.inspectSetup).mock.calls.at(-1)![0].target).toEqual(f.target)
  expect(f.open).not.toHaveBeenCalled(); expect(f.h.started).toHaveLength(0)
  expect(view.element.textContent?.split(query).length).toBe(2)
  const editor = view.element.querySelector<HTMLElement>('[contenteditable=true]')!
  await act(async () => { editor.replaceChildren(document.createTextNode(later)); editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' })) })
  await wait(() => expect(useLauncherState.getState().drafts[f.key]?.prompt).toBe(later))
  const check = view.element.querySelector<HTMLButtonElement>('.mote-first-message__status button')
  expect(check?.disabled).toBe(false)
  await act(async () => check!.click())
  await wait(() => expect(view.element.querySelector('.mote-first-message')?.getAttribute('data-stage')).toBe('unconfirmed'))
  expect(vi.mocked(api.moteDialogue.inspectSetup).mock.calls.at(-1)![0]).toEqual({ target: f.target, creation: { hostId: 'local', operationId: reference.operationId } })
  expect(f.open).not.toHaveBeenCalled()
  await view.render(null)
  const cold = restoredMoteMainCreationReferences(JSON.parse(JSON.stringify(useAppStore.getState().moteMainCreationReferences)))
  expect(restoredMoteMainCreationReferences({ [JSON.stringify(f.target)]: { ...reference, deferredInput: null } })[JSON.stringify(f.target)]).toEqual({ target: f.target, operationId: reference.operationId })
  useAppStore.setState({ moteMainCreationReferences: cold })
  await view.render(f.node())
  await wait(() => expect(view.element.textContent).toContain(query))
  expect(useLauncherState.getState().drafts[f.key]?.prompt).toBe(later)
  expect(f.open).not.toHaveBeenCalled()
  await act(async () => release())
  await wait(() => expect(f.open).toHaveBeenCalledOnce())
  await wait(() => expect(f.h.inner.kernel.input.mock.calls.map(call => JSON.stringify(call)).join('\n')).toContain(query))
  expect(f.h.started).toHaveLength(1); expect(f.opened).not.toHaveBeenCalled()
  expect(useLauncherState.getState().drafts[f.key]?.prompt).toBe(later)
}, 45_000)

it('first Desktop input custody confirmation cannot clear a later B draft typed while that confirmation waits', async () => {
  const f = await originalWelcome(), query = 'Original A waiting for durable custody', later = 'B typed before custody confirmation'
  useLauncherState.getState().setDraft(f.key, 'prompt', query)
  const view = await mounted(f.node())
  await wait(() => expect(view.element.querySelector<HTMLButtonElement>('[aria-label=Send]')?.disabled).toBe(false))
  let release!: () => void
  const barrier = new Promise<void>(resolve => { release = resolve }); closes.push(() => release())
  vi.mocked(api.ui.requestStorageFlush).mockImplementation(async () => {
    if (useAppStore.getState().moteMainCreationReferences[JSON.stringify(f.target)]?.deferredInput?.prompt === query) await barrier
  })
  await click(view.element, 'Send')
  await wait(() => expect(useAppStore.getState().moteMainCreationReferences[JSON.stringify(f.target)]?.deferredInput?.prompt).toBe(query))
  const editor = view.element.querySelector<HTMLElement>('[contenteditable=true]')!
  await act(async () => { editor.replaceChildren(document.createTextNode(later)); editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' })) })
  await wait(() => expect(useLauncherState.getState().drafts[f.key]?.prompt).toBe(later))
  await act(async () => release())
  await wait(() => expect(f.h.inner.kernel.input.mock.calls.map(call => JSON.stringify(call)).join('\n')).toContain(query))
  expect(useLauncherState.getState().drafts[f.key]?.prompt).toBe(later)
  expect(useAppStore.getState().moteMainCreationReferences[JSON.stringify(f.target)]?.deferredInput?.prompt).toBe(query)
  // A confirmed Main changes the destination in this same open. The editor and subsequent text stay.
  await wait(() => expect(f.opened).toHaveBeenCalledOnce())
  const current = await f.rpc.call('space.mote.dialogue.read', { target: f.target })
  expect(f.opened).toHaveBeenCalledWith(current.main.current)
  expect(view.element.querySelector('[contenteditable=true]')).toBe(editor)
  expect(editor.textContent).toBe(later)
  expect(f.open).toHaveBeenCalledOnce()
  expect(JSON.stringify(f.h.inner.kernel.input.mock.calls)).not.toContain(later)
}, 45_000)

it('first Desktop input keeps its text once and dispatches nothing when original intent persistence fails', async () => {
  const f = await originalWelcome(), query = 'A remains with the original draft when custody is unconfirmed'
  useLauncherState.getState().setDraft(f.key, 'prompt', query)
  const view = await mounted(f.node())
  await wait(() => expect(view.element.querySelector<HTMLButtonElement>('[aria-label=Send]')?.disabled).toBe(false))
  vi.mocked(api.ui.requestStorageFlush).mockRejectedValue(Error('Original intent disk confirmation unavailable'))
  await click(view.element, 'Send')
  await wait(() => expect(view.element.textContent).toContain('Original intent disk confirmation unavailable'))
  expect(useLauncherState.getState().drafts[f.key]?.prompt).toBe(query)
  expect(view.element.querySelector('.mote-first-message .log-turn')).toBeNull()
  expect(view.element.textContent?.split(query).length).toBe(2)
  expect(f.open).not.toHaveBeenCalled(); expect(f.h.started).toHaveLength(0)
}, 45_000)

it('adopts a task handed to an empty Mote draft, but keeps a preview on a refused transfer', async () => {
  const f = await originalWelcome()
  const original = useAppStore.getState()
  const preview = () => useAppStore.getState().agentComposerHistoryNavigation[f.key]
  const handoff = (text: string) => handoffMoteTask(f.scope, async () => text, () => true, vi.fn())
  original.recallAgentComposerHistory('original-main', 'older', '', ['Earlier request'], f.key)
  expect(preview()?.stash).toBe('')
  expect(await handoff('Incoming task')).toMatchObject({ state: 'not-queued', draftSaved: true })
  expect(preview()).toBeUndefined()
  original.recallAgentComposerHistory('original-main', 'older', 'Incoming task', ['Earlier request'], f.key)
  const retained = preview()
  expect(retained?.stash).toBe('Incoming task')
  expect(await handoff('Another task')).toMatchObject({ state: 'not-queued', draftSaved: false })
  expect(preview()).toBe(retained)
  expect(useLauncherState.getState().drafts[f.key]?.prompt).toBe('Incoming task')
  expect(f.open).not.toHaveBeenCalled()
  expect(f.h.inner.kernel.input).not.toHaveBeenCalled()
}, 45_000)

it('first Desktop input from a competing client stays readable and cannot be overwritten until its explicit durable draft transfer', async () => {
  const f = await originalWelcome(), query = 'This client B first question', other = 'Another client A first question', later = 'Later separate C draft'
  useLauncherState.getState().setDraft(f.key, 'prompt', query)
  const view = await mounted(f.node())
  await wait(() => expect(view.element.querySelector<HTMLButtonElement>('[aria-label=Send]')?.disabled).toBe(false))
  const read = vi.mocked(api.spatial.read).getMockImplementation()!
  vi.mocked(api.spatial.read).mockImplementationOnce(async () => {
    const original = useAppStore.getState().moteMainCreationReferences[JSON.stringify(f.target)]!
    const preferences = await f.rpc.call('space.mote.preferences.read', { kind: 'quick', target: f.target })
    const dialogue = await f.rpc.call('space.mote.dialogue.read', { target: f.target })
    await f.rpc.call('agent.open', { operationId: original.operationId, content: { kind: 'new-agent', executorId: 'saved' },
      destination: { spaceId: f.target.spaceId, zoneId: f.target.zoneId, newTab: true }, focus: false,
      moteMain: { target: f.target, baseline: moteMainBaseline(moteQuickBaseline(preferences)!), expectedRoleRevision: dialogue.main.roleRevision,
        sourceOperationId: original.operationId + ':source', bindOperationId: original.operationId + ':bind', deferredInput: { operationId: 'other_client_first_query', prompt: other } } })
    await f.setup(original.operationId)
    return read()
  })
  await click(view.element, 'Send')
  await wait(() => expect(view.element.textContent).toContain('移回草稿'))
  const reference = useAppStore.getState().moteMainCreationReferences[JSON.stringify(f.target)]!
  await wait(() => expect(view.element.querySelector('.mote-first-message')?.getAttribute('data-stage')).toBe('unconfirmed'))
  const canonical = await f.setup(reference.operationId, false)
  expect(canonical.record?.moteMain?.deferredInput?.prompt).toBe(other)
  expect(reference.deferredInput?.prompt).toBe(query)
  expect(JSON.stringify(f.h.inner.kernel.input.mock.calls)).toContain(other)
  expect(JSON.stringify(f.h.inner.kernel.input.mock.calls)).not.toContain(query)
  await view.render(null); await view.render(f.node())
  await wait(() => expect(view.element.querySelector('.mote-first-message')?.textContent).toContain(query))
  const fresh = await originalMainActions.readMoteMainAction(f.scope)
  await expect(originalMainActions.createMoteMain(f.scope, fresh, { operationId: 'another-new-query', prompt: later })).rejects.toThrow('本设备仍保留')
  expect(useAppStore.getState().moteMainCreationReferences[JSON.stringify(f.target)]).toEqual(reference)
  useLauncherState.getState().setDraft(f.key, 'prompt', later)
  await wait(() => expect(view.element.querySelector('[contenteditable=true]')?.textContent).toContain(later))
  const recall = useAppStore.getState().recallAgentComposerHistory
  await act(async () => {
    recall('original-main', 'older', later, ['Previous question'], f.key)
    recall('another-main', 'older', 'Independent draft', ['Other question'], 'other-draft')
  })
  const previews = () => useAppStore.getState().agentComposerHistoryNavigation
  expect(previews()[f.key]?.stash).toBe(later)
  const otherPreview = previews()['other-draft']
  vi.mocked(api.ui.requestStorageFlush).mockRejectedValueOnce(new Error('Unconfirmed draft save'))
  await act(async () => {
    await expect(originalMainActions.moveMoteMainFirstInputToDraft(f.scope, reference)).rejects.toThrow('Unconfirmed draft save')
  })
  expect(previews()[f.key]).toBeUndefined()
  expect(useLauncherState.getState().drafts[f.key]?.prompt).toBe(query + '\n\n' + later)
  expect(useAppStore.getState().moteMainCreationReferences[JSON.stringify(f.target)]).toEqual(reference)
  const edited = query + '\n\n' + later + ' after a lost receipt'
  useLauncherState.getState().setDraft(f.key, 'prompt', edited)
  await click(view.element, '移回草稿')
  await wait(() => expect(useAppStore.getState().moteMainCreationReferences[JSON.stringify(f.target)]?.deferredInput).toBeUndefined())
  expect(useLauncherState.getState().drafts[f.key]?.prompt).toBe(edited)
  expect(previews()[f.key]).toBeUndefined()
  expect(previews()['other-draft']).toBe(otherPreview)
  expect(useAppStore.getState().moteMainCreationReferences[JSON.stringify(f.target)]).toEqual({ target: f.target, operationId: reference.operationId })
  expect(f.open).not.toHaveBeenCalled(); expect(f.h.started).toHaveLength(1)
  expect(JSON.stringify(f.h.inner.kernel.input.mock.calls)).not.toContain(query)
}, 45_000)

it('first Desktop input remains retained if later draft C changes during explicit transfer confirmation', async () => {
  const f = await originalWelcome(), query = 'Original A custody', later = 'Original B draft', latest = 'Later C during the transfer confirmation'
  useLauncherState.getState().setDraft(f.key, 'prompt', query)
  const view = await mounted(f.node())
  await wait(() => expect(view.element.querySelector<HTMLButtonElement>('[aria-label=Send]')?.disabled).toBe(false))
  let releaseCore!: () => void, releaseSave!: () => void
  const core = new Promise<void>(resolve => { releaseCore = resolve }), saving = new Promise<void>(resolve => { releaseSave = resolve })
  closes.push(() => { releaseCore(); releaseSave() })
  const read = vi.mocked(api.spatial.read).getMockImplementation()!
  vi.mocked(api.spatial.read).mockImplementationOnce(async () => { await core; return read() })
  await click(view.element, 'Send'); await wait(() => expect(useLauncherState.getState().drafts[f.key]?.prompt).toBe(''))
  useLauncherState.getState().setDraft(f.key, 'prompt', later)
  vi.mocked(api.ui.requestStorageFlush).mockImplementation(async () => { await saving })
  await click(view.element, '移回草稿')
  await wait(() => expect(useLauncherState.getState().drafts[f.key]?.prompt).toBe(query + '\n\n' + later))
  const editor = view.element.querySelector<HTMLElement>('[contenteditable=true]')!
  await act(async () => { editor.replaceChildren(document.createTextNode(latest)); editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' })) })
  await act(async () => releaseSave())
  await wait(() => expect(view.element.textContent).toContain('A later draft or original intent changed'))
  expect(useLauncherState.getState().drafts[f.key]?.prompt).toBe(latest)
  expect(useAppStore.getState().moteMainCreationReferences[JSON.stringify(f.target)]?.deferredInput?.prompt).toBe(query)
  expect(f.open).not.toHaveBeenCalled()
  await act(async () => releaseCore())
  await wait(() => expect(JSON.stringify(f.h.inner.kernel.input.mock.calls)).toContain(query))
  expect(useLauncherState.getState().drafts[f.key]?.prompt).toBe(latest)
  // A confirmed Main changes the destination in this same open. The editor and subsequent text stay.
  await wait(() => expect(f.opened).toHaveBeenCalledOnce())
  const current = await f.rpc.call('space.mote.dialogue.read', { target: f.target })
  expect(f.opened).toHaveBeenCalledWith(current.main.current)
  expect(view.element.querySelector('[contenteditable=true]')).toBe(editor)
  expect(editor.textContent).toBe(latest)
  expect(f.open).toHaveBeenCalledOnce()
  expect(JSON.stringify(f.h.inner.kernel.input.mock.calls)).not.toContain(latest)
}, 45_000)

it('a real unconfirmed deferred input keeps its original first-message intent and never opens the newly bound Main', async () => {
  const f = await originalWelcome(), query = 'Do not discard this unconfirmed original query'
  useLauncherState.getState().setDraft(f.key, 'prompt', query)
  const input = f.h.inner.kernel.input.getMockImplementation()!
  f.h.inner.kernel.input.mockImplementation(async (...args: unknown[]) => {
    if (JSON.stringify(args).includes(query)) throw Error('Original input transport acknowledgement unavailable')
    return input(...args)
  })
  const view = await mounted(f.node())
  await wait(() => expect(view.element.querySelector<HTMLButtonElement>('[aria-label=Send]')?.disabled).toBe(false))
  await click(view.element, 'Send')
  await wait(() => expect(f.advance.mock.results).toHaveLength(1))
  const result = await f.advance.mock.results[0]!.value
  await act(async () => {})
  expect(result.binding).toBe('confirmed')
  expect(agentPromptSubmissionOutcome(result.deferredInput?.record ?? null)).not.toMatch(/^(admitted|terminal-confirmed)$/u)
  expect(useAppStore.getState().moteMainCreationReferences[JSON.stringify(f.target)]?.deferredInput).toMatchObject({ prompt: query })
  expect(useLauncherState.getState().drafts[f.key]?.prompt).toBe('')
  expect(f.opened).not.toHaveBeenCalled()
  expect(f.open).toHaveBeenCalledOnce(); expect(f.h.started).toHaveLength(1)
  expect(f.h.inner.kernel.stop).not.toHaveBeenCalled()
  // The in-place first message offers one check, and it inspects the creation request, never the message's own id.
  const inspect = vi.mocked(api.moteDialogue.inspectSetup), inspected = inspect.mock.calls.length
  const check = await vi.waitFor(() => { const node = view.element.querySelector<HTMLButtonElement>('.mote-first-message__status button'); expect(node?.disabled).toBe(false); return node! })
  await act(async () => check.click())
  await wait(() => expect(inspect.mock.calls.length).toBe(inspected + 1))
  expect(inspect.mock.calls.at(-1)![0].creation.operationId).toBe(f.open.mock.calls[0]![0].operationId)
  await wait(() => expect(f.h.inner.kernel.input.mock.calls).toContainEqual([
    expect.any(String), expect.objectContaining({ data: expect.stringContaining(query) })
  ]))
  const writes = f.h.inner.kernel.input.mock.calls.length
  await view.render(<MoteDialogueViewProvider scope={f.scope} active><MoteMainActions scope={f.scope} active presentation="menu" onConfigure={() => {}} /></MoteDialogueViewProvider>)
  const mainMenu = [...view.element.querySelectorAll('button')].find(button => button.textContent === '主 Agent')!
  await act(async () => mainMenu.click())
  await wait(() => expect(document.querySelector('.mote-main-actions__menu')?.textContent).toContain('首条消息待核对'))
  const menuPanel = document.querySelector<HTMLElement>('.mote-main-actions__menu')!
  const disclosure = [...menuPanel.querySelectorAll('summary')].find(summary => summary.textContent?.includes('首条消息待核对'))!
  expect((disclosure.parentElement as HTMLDetailsElement).open).toBe(false)
  await act(async () => disclosure.click())
  expect(menuPanel.textContent).toContain('首条消息尚未确认，不重复发送。')
  await click(menuPanel, '继续原开始请求')
  await wait(() => expect(f.advance).toHaveBeenCalledTimes(2))
  await f.advance.mock.results[1]!.value
  expect(f.advance.mock.calls[1]?.[0].creation).toEqual(f.advance.mock.calls[0]?.[0].creation)
  expect(f.h.inner.kernel.input).toHaveBeenCalledTimes(writes)
  expect(f.open).toHaveBeenCalledOnce(); expect(f.h.started).toHaveLength(1)
}, 45_000)

// Waiting is not leaving: reading, clicking elsewhere or switching apps during the start still lands in the new Main,
// and the person's own message stays visible in place the whole time.
it('reading, clicking or switching apps while the first message starts still lands in the new Main and shows it in place', async () => {
  const f = await originalWelcome(), query = 'Accepted after the reader moved to another control'
  useLauncherState.getState().setDraft(f.key, 'prompt', query)
  let release!: () => void, entered!: () => void
  const held = new Promise<void>(resolve => { release = resolve }), ready = new Promise<void>(resolve => { entered = resolve })
  const original = f.advance.getMockImplementation()!
  f.advance.mockImplementationOnce(async input => { const result = await original(input); entered(); await held; return result })
  const view = await mounted(f.node())
  await wait(() => expect(view.element.querySelector<HTMLButtonElement>('[aria-label=Send]')?.disabled).toBe(false))
  await click(view.element, 'Send'); await ready
  const first = view.element.querySelector('.mote-start__pending .mote-first-message')
  expect(first?.textContent).toContain(query)
  expect(view.element.querySelector('.mote-start__invitation')).toBeNull()
  for (const event of [new PointerEvent('pointerdown', { bubbles: true }), new WheelEvent('wheel', { bubbles: true }), new KeyboardEvent('keydown', { bubbles: true, key: 'Meta' })])
    await act(async () => document.dispatchEvent(event))
  await act(async () => window.dispatchEvent(new Event('blur')))
  await act(async () => release())
  await wait(() => expect(useLauncherState.getState().drafts[f.key]?.prompt).toBe(''))
  await wait(() => expect(f.opened).toHaveBeenCalledOnce())
  expect(f.open).toHaveBeenCalledOnce(); expect(f.h.started).toHaveLength(1)
}, 45_000)

it('same Host and SID in separate real Host Main tenures stay separate in shared history and Discussion', async () => {
  const f = await originalWelcome()
  await f.start('ui-period-a'); const a = await f.setup('ui-period-a')
  await f.start('ui-period-b', undefined, true); await f.setup('ui-period-b')
  const preferences = await f.rpc.call('space.mote.preferences.read', { kind: 'quick', target: f.target })
  const baseline = moteQuickBaseline(preferences)!
  await f.rpc.call('space.mote.preferences.save', { kind: 'quick', target: f.target, operationId: 'ui-select-a-again', baseline,
    values: { ...baseline.defaults, conversation: a.reference! }, destination: { kind: 'occurrence', displayWorkspaceId: a.reference!.displayWorkspaceId,
      groupId: a.reference!.groupId, tabId: a.reference!.tabId, regionId: a.reference!.regionId } })
  const page = await f.rpc.call('space.mote.dialogue.read', { target: f.target, kind: 'main' })
  const rows = moteConversationHistoryRows(page.links, page.main.roleRevision)
  expect(new Set(rows.map(row => row.item.id)).size).toBe(3)
  const view = await mounted(<MoteConversationThreads page={page} issue={null} actor={{ hostId: a.reference!.hostId, agentSessionId: a.reference!.sessionId }}
    name="Original Mote" visible conversationClient={null} renderCurrent={() => <p>Current exact Main</p>} />)
  expect(view.element.querySelectorAll('.mote-conversation__source')).toHaveLength(2)
  expect(view.element.textContent).toContain('Current exact Main')
}, 45_000)

it('a closed historical occurrence still opens its exact original Core Session read-only and returns to the retained history draft', async () => {
  const f = await originalWelcome(), originalText = 'Original earlier Main query remains readable after closing its occurrence'
  await f.start('closed-period-a', originalText)
  const a = await f.settledSetup('closed-period-a')
  expect(agentPromptSubmissionOutcome(a.deferredInput?.record)).toBe('terminal-confirmed')
  await f.start('closed-period-b', 'Current Main stays separate', true)
  const b = await f.settledSetup('closed-period-b')
  expect(agentPromptSubmissionOutcome(b.deferredInput?.record)).toBe('terminal-confirmed')
  const state = (await f.spatial.read())!, graph = structuredClone(state.graph), old = a.reference!
  const removed = graph.regions.filter(region => region.tabId === old.tabId).map(region => region.regionId)
  graph.tabs = graph.tabs.filter(tab => tab.tabId !== old.tabId); graph.regions = graph.regions.filter(region => region.tabId !== old.tabId)
  delete graph.tabLayouts[old.tabId]
  for (const layout of Object.values(graph.layouts)) for (const group of layout.groups) {
    group.tabOrder = group.tabOrder.filter(id => id !== old.tabId)
    group.recentTabIds = group.recentTabIds.filter(id => id !== old.tabId)
    if (group.activeTabId === old.tabId) group.activeTabId = b.reference!.tabId
  }
  await f.spatial.commit({ expectedRevision: state.revision, graph, allowEntityRemoval: true })
  const projected = desktopWorkbenchFromSpatial((await f.spatial.read())!.graph)
  expect(projected.tabs[old.tabId]).toBeUndefined()
  const topic = (await topicAt(f.scope.workspace, dirname(f.path)))!
  const sessions = [old, b.reference!].map(reference => {
    const native = f.h.client.agentSession(reference.sessionId)
    return { ...moteAgent(reference.sessionId, null, 'waiting'), providerId: 'claude', executorId: 'saved', workspacePath: native.workspacePath,
      control: { kind: 'agent' as const, hostId: reference.hostId, agentSessionId: reference.sessionId, run: native.run } }
  })
  useAppStore.setState({ tabs: projected.tabs as never, layouts: projected.layouts, sessions,
    scratchTopicSnapshots: { [f.scope.workspace.id]: { scope: scratchTopicsScope(f.scope.workspace), revision: 0, topics: [topic], error: null, reading: false } } })
  vi.stubGlobal('IntersectionObserver', class {
    constructor(private callback: (entries: unknown[]) => void) {}
    observe(target: Element) { this.callback([{ target, isIntersecting: true }]) }
    unobserve() {} disconnect() {}
  })
  const latest = vi.spyOn(api.conversation, 'readAgentConversation').mockImplementation((input, options) => f.h.client.readAgentConversation(input, options))
  vi.spyOn(api.conversation, 'readConversationChanges').mockImplementation((input, options) => f.h.client.readConversationChanges(input, options))
  vi.spyOn(api.conversation, 'observeConversation').mockImplementation((input, callback, options) => f.h.client.observeConversation(input, callback, options))
  vi.spyOn(api.conversation, 'releaseConversationView').mockImplementation(input => f.h.client.releaseConversationView(input))
  const page = await f.rpc.call('space.mote.dialogue.read', { target: f.target, kind: 'main' })
  const source = page.links.find((link): link is Source => link.kind === 'main' && link.reference.sessionId === old.sessionId)!
  const inputWrites = f.h.inner.kernel.input.mock.calls.length
  const view = await mounted(<MoteWorkface workspaceId={f.scope.workspace.id} topicId={topic.id} floating reference={b.reference!} visible recoverOnOpen={false}><p>Original current workface</p></MoteWorkface>)
  await wait(() => expect([...view.element.querySelectorAll('button')].some(button => button.textContent === '主 Agent')).toBe(true))
  await click(view.element, '主 Agent')
  await wait(() => expect([...document.querySelectorAll('button')].some(button => button.textContent === '更换主 Agent…')).toBe(true))
  await click(document.body, '更换主 Agent…')
  useLauncherState.getState().setDraft(f.key, 'prompt', 'Retain this unsent history draft')
  await wait(() => expect([...view.element.querySelectorAll<HTMLElement>('.mote-start-history li')].some(row => row.dataset.motePeriod === source.period!.id)).toBe(true))
  const row = [...view.element.querySelectorAll<HTMLElement>('.mote-start-history li')].find(row => row.dataset.motePeriod === source.period!.id)!
  await act(async () => row.querySelector<HTMLButtonElement>('button')!.click())
  await click(view.element, '打开原 Agent 对话')
  await wait(() => expect(latest.mock.calls.some(([input]) => input.hostId === old.hostId && input.agentSessionId === old.sessionId)).toBe(true))
  await wait(() => expect(view.element.textContent).toContain(originalText))
  expect(view.element.textContent).toContain('原 Session 全段')
  expect(view.element.querySelector('[data-mote-earlier-source] .mote-conversation__handoff > span')?.textContent).toContain('原 Agent 对话')
  expect(view.element.querySelector('[data-mote-earlier-source] .mote-conversation__handoff > small')?.textContent).toContain('原 Session 全段')
  await click(view.element, '← 返回这段历史'); await click(view.element, '← 返回对话')
  expect(useLauncherState.getState().drafts[f.key]?.prompt).toBe('Retain this unsent history draft')
  expect(f.open).not.toHaveBeenCalled()
  expect(f.h.started).toHaveLength(2)
  expect(f.h.inner.kernel.stop).not.toHaveBeenCalled()
  expect(f.h.inner.kernel.input).toHaveBeenCalledTimes(inputWrites)
  expect(f.h.client.agentSession(old.sessionId).run).toEqual(sessions[0]!.control.run)
  expect((await f.spatial.read())!.graph.regions.some(region => removed.includes(region.regionId))).toBe(false)
}, 45_000)

async function originalPeriods() {
  const native = (id: string, content = id) => ({ type: 'user', sessionId: 'native-main', uuid: id, message: { role: 'user', content } })
  const f = await nativeHistoryFixture('claude', jsonl([native('outside-before')]))
  closes.push(f.close)
  const ref = { hostId: 'local', agentSessionId: f.session.agentSessionId }
  const after = (await f.client.conversationCheckpoint(ref)).checkpoint
  await appendFile(f.path, jsonl([native('period-a-one', 'period-a-one ' + '中'.repeat(30_000)), native('period-a-two')]))
  const middle = (await f.client.conversationCheckpoint(ref)).checkpoint
  await appendFile(f.path, jsonl([native('period-b-one')]))
  const through = (await f.client.conversationCheckpoint(ref)).checkpoint
  await appendFile(f.path, jsonl([native('outside-after')]))
  const reference = { hostId: ref.hostId, sessionId: ref.agentSessionId, displayWorkspaceId: 'display', groupId: 'group', tabId: 'tab', regionId: 'region' }
  const source = (id: string, start: typeof after, end: typeof after): Source => ({ kind: 'main', sequence: 1,
    identity: { hostId: 'local', moteId: 'original-mote' }, operationId: id, associatedAt: 1, roleRevision: id,
    reference, range: 'whole-session', file: { resource: { hostId: 'local', workspaceId: 'fixture', workspacePath: f.root, path: 'MOTE.md' }, revision: 'fixture-source' },
    period: { id, roleRevision: id, reference, startedAt: 1, endedAt: 2, start: { kind: 'initial', operationId: id },
      end: { kind: 'manual-takeover', operationId: id + '-close' }, range: { kind: 'bounded', after: start, through: end } } })
  const pages: Awaited<ReturnType<typeof f.client.readConversationChanges>>[] = []
  const changes = vi.fn(async (input: ConversationChangesInput, options?: { signal?: AbortSignal }) => {
    // Exercise a supported smaller transport budget, with actual Core frames.
    const page = await f.client.readConversationChanges({ ...input, maxBytes: 32 * 1024, limit: 2 }, options)
    pages.push(page); return page
  })
  const latest = vi.spyOn(f.client, 'readAgentConversation'), observe = vi.spyOn(f.client, 'observeConversation')
  const release = vi.spyOn(f.client, 'releaseConversationView')
  const client = { readConversationChanges: changes, readAgentConversation: latest.bind(f.client),
    observeConversation: observe.bind(f.client), releaseConversationView: release.bind(f.client) }
  return { ...f, sourceA: source('period-a', after, middle), sourceB: source('period-b', middle, through), changes, pages, client, latest, observe, release }
}

it('actual shared period reader renders original Core wire frames with fixed after/through and excludes later same-SID work', async () => {
  const f = await originalPeriods(), view = await mounted(<MotePeriodConversation source={f.sourceA} client={f.client} name="Mote" visible />)
  await wait(() => expect(view.element.querySelector('[aria-busy]')?.getAttribute('aria-busy')).toBe('false'))
  if (view.element.textContent?.includes('显示正文')) await click(view.element, '显示正文')
  expect(view.element.textContent).toContain('period-a-one')
  expect(view.element.textContent).toContain('period-a-two')
  expect(view.element.textContent).not.toContain('period-b-one')
  expect(view.element.textContent).not.toContain('outside-after')
  expect(f.pages.length).toBeGreaterThan(1)
  expect(f.pages.some(page => !page.window.complete)).toBe(true)
  for (const [input] of f.changes.mock.calls) {
    expect(input.through).toEqual(f.sourceA.period!.range.kind === 'bounded' ? f.sourceA.period!.range.through : null)
    expect(input.checkpoint).toEqual(f.sourceA.period!.range.kind === 'bounded' ? f.sourceA.period!.range.after : null)
  }
  expect(f.latest).not.toHaveBeenCalled(); expect(f.observe).not.toHaveBeenCalled()
  const sourceAPages = f.pages.length, sourceACalls = f.changes.mock.calls.length
  await view.render(<MotePeriodConversation source={f.sourceB} client={f.client} name="Mote" visible />)
  await wait(() => expect(view.element.textContent).toContain('period-b-one'))
  expect(view.element.textContent).not.toContain('period-a-one')
  expect(new Set(f.pages.slice(0, sourceAPages).map(page => page.window.id))).toEqual(new Set([f.pages[0]!.window.id]))
  expect(f.release).toHaveBeenCalledOnce()
  await expect(f.release.mock.results[0]!.value).resolves.toMatchObject({ viewId: f.pages[0]!.window.id, released: true })
  await view.render(null)
  expect(f.release).toHaveBeenCalledTimes(2)
  await expect(f.release.mock.results[1]!.value).resolves.toMatchObject({ viewId: f.pages[sourceAPages]!.window.id, released: true })
  if (!process.env.AGENTMUX_TEST_ROOT_UI_MUTATION) {
    const source = Object.fromEntries(await Promise.all(['packages/core/src/conversation-reader.ts', 'packages/core/src/native-jsonl-history-reader.ts',
      'packages/core/src/providers/claude.ts', 'packages/client-ui/src/components/MotePeriodConversation.tsx'].map(async path => [path, createHash('sha256').update(await readFile(path)).digest('hex')])))
    await mkdir('.bagakit/mote-conversation-start', { recursive: true })
    await writeFile('.bagakit/mote-conversation-start/visual-bounded-source.json', JSON.stringify({ schema: 'agentmux.actual-core-bounded-visual-source.v1',
      boundary: 'Verbatim actual original Claude native JSONL Core changes frames, recorded while the shared period component rendered them. Isolated fixture Session; its temporary file has closed. Replay these original immutable frames under the exact original reference; not a live Host, user Run, new source or provider execution claim.',
      descriptorBoundary: 'The surrounding link/period id, manual cause, 1/2 millisecond dates and display/group/tab/region descriptor are controlled consumer fixture values, not a Host Main period owner receipt. Only after/through checkpoints and frames are original Core reader results.',
      source, link: f.sourceB, calls: f.changes.mock.calls.slice(sourceACalls).map(([input]) => input), frames: f.pages.slice(sourceAPages),
      wirePagedPeriod: { link: f.sourceA, calls: f.changes.mock.calls.slice(0, sourceACalls).map(([input]) => input), frames: f.pages.slice(0, sourceAPages) }
    }, null, 2) + '\n', { flag: 'wx' }).catch(error => { if (error.code !== 'EEXIST') throw error })
  }
})

it('the Desktop frozen period shares Activity with exact boundaries and no Session-wide read', async () => {
  const f = await originalPeriods()
  vi.spyOn(api.conversation, 'readConversationChanges').mockImplementation(f.client.readConversationChanges)
  vi.spyOn(api.conversation, 'releaseConversationView').mockImplementation(f.client.releaseConversationView)
  const latest = vi.spyOn(api.conversation, 'readAgentConversation').mockImplementation(f.client.readAgentConversation)
  const observe = vi.spyOn(api.conversation, 'observeConversation').mockImplementation(f.client.observeConversation)
  const view = await mounted(<DesktopMotePeriodConversation source={f.sourceB} name="Mote" visible={false} />)
  expect(f.changes).not.toHaveBeenCalled()
  await view.render(<DesktopMotePeriodConversation source={f.sourceB} name="Mote" visible />)
  await wait(() => expect(view.element.querySelector('.activity-feed-frame [data-workbench-reading-scroll]')?.textContent).toContain('period-b-one'))
  expect(view.element.querySelectorAll('[data-workbench-reading-scroll]')).toHaveLength(1)
  expect(view.element.textContent).not.toContain('outside-after')
  expect(view.element.textContent).not.toContain('period-a-two')
  expect(f.changes).toHaveBeenCalledWith(expect.objectContaining({
    checkpoint: f.sourceB.period!.range.kind === 'bounded' ? f.sourceB.period!.range.after : null,
    through: f.sourceB.period!.range.kind === 'bounded' ? f.sourceB.period!.range.through : null
  }), expect.anything())
  expect(latest).not.toHaveBeenCalled()
  expect(observe).not.toHaveBeenCalled()
})

it('the Desktop period accepts a new presentation frame only after the original selection is released', async () => {
  const f = await originalPeriods()
  const source = f.sourceA.period!.range
  if (source.kind !== 'bounded' || !source.through) throw Error('Expected the fixture’s closed range')
  const reference = { hostId: 'local', agentSessionId: f.session.agentSessionId }
  const frame = await readConversationFrame(cursor => f.changes({ ...reference, checkpoint: source.after, through: source.through!, ...(cursor ? { cursor } : {}) }))
  const original = frame.snapshot
  // Reuse the real bounded owner’s frame to exercise a replacement that removes the selected row.
  const replacement = { ...original, units: [], window: { ...original.window, revision: original.window.revision + 1, itemCount: 0 } }
  const accept = vi.fn(), read = vi.fn(async () => {}), readProcessDetail = vi.fn()
  function RangeSurface({ replace }: { replace: boolean }) {
    const [snapshot, setSnapshot] = useState(original), accepted = useRef(original)
    const pending = replace && snapshot !== replacement ? { snapshot: replacement, accept: () => {
      if (accepted.current === replacement) return
      accepted.current = replacement
      accept(); setSnapshot(replacement)
    } } : null
    return <ActivityView sessionId={reference.agentSessionId} executionHostId={reference.hostId} capability="complete-events"
      conversationReading={{ reference, identity: 'period-selection', enabled: true, opened: true,
        range: { snapshot, pending, loading: false, issue: null, hasMore: false, read, readProcessDetail } }} />
  }
  const view = await mounted(<RangeSurface replace={false} />)
  const selected = view.element.querySelector('[data-native-record-id="period-a-two"]')!
  expect(selected).not.toBeNull()
  const range = document.createRange(); range.selectNodeContents(selected)
  await act(async () => { getSelection()!.addRange(range); document.dispatchEvent(new Event('selectionchange')) })
  try {
    await view.render(<RangeSurface replace />)
    expect(accept).not.toHaveBeenCalled()
    expect(view.element.querySelector('[data-native-record-id="period-a-two"]')).toBe(selected)
    expect(getSelection()!.getRangeAt(0)).toBe(range)
  } finally {
    await act(async () => { getSelection()!.removeAllRanges(); document.dispatchEvent(new Event('selectionchange')) })
  }
  await wait(() => expect(accept).toHaveBeenCalledOnce())
  expect(view.element.querySelector('[data-native-record-id="period-a-two"]')).toBeNull()
})

it('hidden shared periods do not read, and a cancelled opening retries when the same period becomes visible', async () => {
  const f = await originalPeriods(), small = f.sourceB
  const view = await mounted(<MotePeriodConversation source={small} client={f.client} name="Mote" visible={false} />)
  expect(f.changes).not.toHaveBeenCalled()
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  const original = f.changes.getMockImplementation()!
  f.changes.mockImplementationOnce(async (...args) => { const page = await original(...args); await held; return page })
  await view.render(<MotePeriodConversation source={small} client={f.client} name="Mote" visible />)
  await wait(() => expect(f.pages).toHaveLength(1))
  await view.render(<MotePeriodConversation source={small} client={f.client} name="Mote" visible={false} />)
  await view.render(<MotePeriodConversation source={small} client={f.client} name="Mote" visible />)
  await act(async () => release())
  await wait(() => expect(view.element.textContent).toContain('period-b-one'))
  expect(f.changes.mock.calls.length).toBeGreaterThan(1)
})

it('releases the unfinished original period once when another wire fragment arrives after unmount', async () => {
  const f = await originalPeriods(), read = f.changes.getMockImplementation()!
  let resume!: () => void
  const gate = new Promise<void>(resolve => { resume = resolve })
  f.changes.mockImplementation(async (...args) => {
    const page = await read(...args)
    if (args[0].cursor) await gate
    return page
  })
  const view = await mounted(<MotePeriodConversation source={f.sourceA} client={f.client} name="Mote" visible />)
  try {
    await wait(() => expect(f.pages).toHaveLength(2))
    expect(f.pages[0]!.window).toMatchObject({ id: f.pages[1]!.window.id, complete: false })
    await view.render(null)
  } finally {
    await act(async () => { resume(); await Promise.all(f.changes.mock.results.map(result => result.value)) })
  }
  expect(f.release).toHaveBeenCalledOnce()
  await expect(f.release.mock.results[0]!.value).resolves.toMatchObject({ viewId: f.pages[0]!.window.id, released: true })
})

it.each([true, false])('new logical Main B preserves conversation or explicit terminal authority (structured input %s)', async structured => {
  const f = await originalWelcome({ providerId: 'codex', nativeStartup: true })
  await f.start('original_main_before_query_b'); await f.setup('original_main_before_query_b')
  const main = (await f.rpc.call('space.mote.dialogue.read', { target: f.target })).main
  const reference = main.current!, native = (await f.h.client.readAgentSession(reference.sessionId))!
  const topic = (await topicAt(f.scope.workspace, dirname(f.path)))!
  const projected = desktopWorkbenchFromSpatial((await f.spatial.read())!.graph)
  const session = { ...moteAgent(reference.sessionId, null, 'waiting'), providerId: 'codex', executorId: 'saved', workspacePath: native.workspacePath,
    ...(structured ? { structuredPromptInput: true as const } : {}),
    control: { kind: 'agent' as const, hostId: reference.hostId, agentSessionId: reference.sessionId, run: native.run } }
  useAppStore.setState({ tabs: projected.tabs as never, layouts: projected.layouts, sessions: [session],
    scratchTopicSnapshots: { [f.scope.workspace.id]: { scope: scratchTopicsScope(f.scope.workspace), revision: 0, topics: [topic], error: null, reading: false } },
    agentComposerDrafts: { [session.id]: 'Independent Session draft stays separate' }, agentSteerQueues: {}, agentSteerInFlight: {} })
  useLauncherState.getState().setDraft(f.key, 'prompt', 'New logical Main Query B before startup')
  const direct = vi.spyOn(api.sessions, 'submitPrompt')
  const submit = vi.spyOn(api.moteDialogue, 'submitInput').mockImplementation(input =>
    f.rpc.call('space.mote.dialogue.input.submit', input))
  const view = await mounted(<MoteWorkface workspaceId={f.scope.workspace.id} topicId={topic.id} reference={reference} floating visible recoverOnOpen={false}>
    <AgentSessionComposer sessionId={session.id} visible mailboxOrigin={{ workspaceId: reference.displayWorkspaceId,
      tabGroupId: reference.groupId, tabId: reference.tabId, regionId: reference.regionId }} /></MoteWorkface>)
  const send = () => view.element.querySelector<HTMLButtonElement>('.mote-composer-surface [aria-label=Send]')
  await wait(() => expect(send()?.disabled).toBe(false))
  await act(async () => send()!.click())
  await wait(() => expect(submit).toHaveBeenCalledOnce())
  await submit.mock.results[0]!.value
  const request = submit.mock.calls[0]![0]
  if (!('thread' in request)) throw Error('A logical Mote message must use the conversation producer')
  const { operationId } = request.thread
  expect(request).toMatchObject({ target: f.target, thread: { prompt: 'New logical Main Query B before startup' } })
  expect(direct).not.toHaveBeenCalled()
  const inspect = () => f.rpc.call('space.mote.dialogue.input.inspect', { target: f.target, operationId, thread: true })
  const key = { agentSessionId: native.agentSessionId, expectedRun: native.run, submissionId: operationId }
  if (structured) {
    expect(request.originalTerminal).toBeUndefined()
    await vi.waitFor(async () => expect((await inspect()).input?.control.waiting)
      .toMatchObject({ phase: 'session', reason: 'native-session-starting', wake: 'session-restored' }), { timeout: 8_000 })
    expect((await inspect()).record).toBeNull()
    expect(f.h.inner.kernel.input).not.toHaveBeenCalled()
  } else {
    expect(request.originalTerminal).toMatchObject({ expectedRoleRevision: main.roleRevision,
      hostId: reference.hostId, agentSessionId: native.agentSessionId, expectedRun: native.run })
    await vi.waitFor(async () => expect((await inspect()).record?.admission?.intent).toMatchObject({
      admissionIntent: { kind: 'manual-actor', expectedRun: native.run }, message: { userContent: request.thread.prompt }
    }), { timeout: 8_000 })
  }
  expect((await inspect()).route?.key).toMatchObject(key)
  expect(f.h.rawInput).not.toHaveBeenCalled()
  expect(useAppStore.getState().agentComposerDrafts[session.id]).toBe('Independent Session draft stays separate')
  expect(f.h.started).toHaveLength(1); expect(f.h.inner.kernel.stop).not.toHaveBeenCalled()
}, 45_000)


it.each(['draft', 'held'] as const)('typed Focus first input survives the original %s welcome through Core admission', async mode => {
  const f = await originalWelcome(), prompt = 'Review the original group; ask before changing work.'
  const focusTask = { scope: { kind: 'project' as const, hostId: 'original-host', projectSpaceId: 'original-project-space' },
    selection: { kind: 'members' as const, references: [{ hostId: 'original-host', contextId: 'original-presentation-context' }] } }
  expect(useLauncherState.getState().setTaskDraft(f.key, { prompt, focusTask })).toBe(true)
  const before = await f.spatial.read()
  let held: import('../src/renderer/src/lib/mote-entry-hold').MoteHeldEntryInput | undefined
  if (mode === 'held') {
    useLauncherState.getState().holdPrompt(f.key, 'original-focus-query', 'original-reading-open')
    held = useLauncherState.getState().drafts[f.key]!.heldPrompt!
  }
  const node = held ? <MoteDialogueViewProvider scope={f.scope} active><MoteConversationStart scope={f.scope} active mode="start"
    held={held} onHeldSettled={operationId => { useLauncherState.getState().settleHeldPrompt(f.key, operationId, false) }}
    onConfigure={() => {}} onOpenMain={f.opened} onOpenPeriod={() => {}} /></MoteDialogueViewProvider> : f.node()
  const view = await mounted(node)
  if (!held) {
    await wait(() => expect(view.element.querySelector<HTMLButtonElement>('[aria-label=Send]')?.disabled).toBe(false))
    await click(view.element, 'Send')
  }
  await wait(() => expect(f.opened, view.element.textContent ?? '').toHaveBeenCalledOnce())
  const request = f.open.mock.calls[0]![0]
  expect(request.moteMain?.deferredInput).toMatchObject({ prompt, focusTask })
  const result = await f.settledSetup(request.operationId!)
  expect(result.record?.moteMain?.deferredInput).toMatchObject({ prompt, focusTask })
  const original = result.deferredInput?.record?.admission?.intent
  expect(original?.message?.userContent).toBe(prompt)
  expect(original?.message?.systemContext).toContain(focusTaskHandoffNote(focusTask))
  expect(original?.message?.systemContext).not.toContain('This peer Agent message grants')
  expect(agentPromptSubmissionOutcome(result.deferredInput?.record ?? null)).toBe('terminal-confirmed')
  expect(useLauncherState.getState().drafts[f.key]?.focusTask).toBeUndefined()
  expect((await f.spatial.read())!.graph.regions).toContainEqual(before!.graph.regions[0])
  expect(f.h.inner.kernel.stop).not.toHaveBeenCalled()
}, 45_000)

it('confirms the same first input after a lost save without restoring a Focus reference the user removed', async () => {
  const f = await originalWelcome(), key = JSON.stringify(f.target)
  const focusTask: AgentMuxFocusTaskReference = { scope: { kind: 'project', hostId: 'original-host', projectSpaceId: 'original-project-space' },
    selection: { kind: 'members', references: [{ hostId: 'original-host', contextId: 'original-presentation-context' }] } }
  const reference = { target: f.target, operationId: 'start', deferredInput: { operationId: 'original-input', prompt: 'Review it', focusTask } }
  useAppStore.setState({ moteMainCreationReferences: { [key]: reference } })
  vi.mocked(api.ui.requestStorageFlush).mockRejectedValueOnce(new Error('Unconfirmed draft save'))
  const transfer = () => originalMainActions.moveMoteMainFirstInputToDraft(f.scope, reference)
  await expect(transfer()).rejects.toThrow('Unconfirmed draft save')
  const drafts = useLauncherState.getState()
  expect(drafts.drafts[f.key]?.focusTask).toEqual(focusTask)
  drafts.setDraft(f.key, 'prompt', '')
  drafts.setDraft(f.key, 'prompt', 'A different draft')
  await transfer()
  const saved = useLauncherState.getState().drafts[f.key]
  expect(saved?.prompt).toBe('A different draft')
  expect(saved?.focusTask).toBeUndefined()
  expect(useAppStore.getState().moteMainCreationReferences[key]?.deferredInput).toBeUndefined()
  expect(f.h.inner.kernel.input).not.toHaveBeenCalled()
})

it('an unconfirmed Focus task reference shows its original recovery notice without losing inspect and advance', async () => {
  const f = await originalWelcome(), operationId = 'original-unconfirmed-focus-start'
  useAppStore.setState({ moteMainCreationReferences: restoredMoteMainCreationReferences({ [JSON.stringify(f.target)]: {
    target: f.target, operationId, deferredInput: { operationId: 'original-query', prompt: 'Keep this original consultation', focusTask: { scope: null } }
  } }) })
  const retained = useAppStore.getState().moteMainCreationReferences[JSON.stringify(f.target)]!
  expect(retained.unconfirmedDeferredInput).toBeTruthy()
  const view = await mounted(<MoteDialogueViewProvider scope={f.scope} active><MoteMainActions scope={f.scope} active onConfigure={() => {}} /></MoteDialogueViewProvider>)
  await wait(() => expect(view.element.textContent).toContain(retained.deferredInputIssue!))
  const before = vi.mocked(api.moteDialogue.inspectSetup).mock.calls.length
  await click(view.element, '核对原请求')
  await wait(() => expect(api.moteDialogue.inspectSetup).toHaveBeenCalledTimes(before + 1))
  expect(vi.mocked(api.moteDialogue.inspectSetup).mock.calls.at(-1)![0]).toEqual({ target: f.target, creation: { hostId: 'local', operationId } })
  expect([...view.element.querySelectorAll('button')].find(button => button.textContent === '继续原请求')?.disabled).toBe(false)
  expect(f.open).not.toHaveBeenCalled()
  expect(useAppStore.getState().moteMainCreationReferences[JSON.stringify(f.target)]!.unconfirmedDeferredInput).toEqual(retained.unconfirmedDeferredInput)
})


it('typed Focus rollover preserves the exact original reference through reordered setup receipts and archive', async () => {
  const focusTask: AgentMuxFocusTaskReference = { scope: { kind: 'project', hostId: 'original-host', projectSpaceId: 'original-project-space' },
    selection: { kind: 'members', references: [{ hostId: 'original-host', contextId: 'original-presentation-context' }] } }
  const { f, session, operationId, prompt, due, node } = await originalAutomatic(focusTask)
  expect(due.focusTask).toEqual(focusTask)
  const reorderDecision = (setup: Awaited<ReturnType<typeof f.setup>>) => {
    const record = setup.record, main = record?.moteMain, decision = main?.rollover
    if (!record || !main || !decision) return setup
    const { hostId, workspaceId, workspacePath } = decision.target.expectedResource
    return { ...setup, record: { ...record, moteMain: { ...main,
      rollover: { ...decision, target: { ...decision.target, expectedResource: { workspacePath, workspaceId, hostId } } } } } }
  }
  const advance = f.advance.getMockImplementation()!
  f.advance.mockImplementation(async input => reorderDecision(await advance(input)))
  const inspect = vi.mocked(api.moteDialogue.inspectSetup), read = inspect.getMockImplementation()!
  inspect.mockImplementation(async input => reorderDecision(await read(input)))
  const archive = vi.spyOn(useAppStore.getState(), 'archiveAgentSteer')
  const view = await mounted(node())
  await continueQueuedRollover(view.element, operationId)
  await wait(() => expect(f.advance).toHaveBeenCalledOnce())
  // A recorded API call is not its response; do not race a second observation ahead of creation.
  const originalResponse = await f.advance.mock.results[0]!.value
  expect(originalResponse.record?.requestId).toBe(due.mainRollover!.creationOperationId)
  expect(originalResponse.record?.moteMain?.rollover).toEqual(due.mainRollover)
  expect(JSON.stringify(originalResponse.record?.moteMain?.rollover)).not.toBe(JSON.stringify(due.mainRollover))
  // Positive protocol fixtures await this original worker, not a new submission.
  const settled = await f.settledSetup(due.mainRollover!.creationOperationId)
  expect(agentPromptSubmissionOutcome(settled.deferredInput?.record ?? null)).toBe('terminal-confirmed')
  if (!useAppStore.getState().agentSteerQueues[session.id]?.find(entry => entry.operationId === operationId)?.archived) {
    // An initial waiting response is retained until the user inspects its exact original operation.
    const refresh = () => [...view.element.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '重新核对' && !button.closest('[hidden],[inert]'))
    await wait(() => expect(refresh(), 'The retained original operation has a visible recheck action').toBeDefined())
    const inputs = f.h.inner.kernel.input.mock.calls.length, started = f.h.started.length
    await act(async () => refresh()!.click())
    await wait(() => expect(archive).toHaveBeenCalled())
    expect(f.h.inner.kernel.input).toHaveBeenCalledTimes(inputs); expect(f.h.started).toHaveLength(started)
  }
  await wait(() => expect(useAppStore.getState().agentSteerQueues[session.id]?.find(entry => entry.operationId === operationId)?.archived, view.element.textContent ?? '').toBe(true))
  const request = f.open.mock.calls.at(-1)![0]
  expect(request.moteMain?.deferredInput).toMatchObject({ operationId, prompt, focusTask })
  expect(archive.mock.calls).toContainEqual([session.id, operationId, prompt, true])
  const result = await f.setup(due.mainRollover!.creationOperationId, false)
  expect(result.record?.moteMain?.deferredInput).toMatchObject({ operationId, prompt, focusTask })
  expect(result.deferredInput?.record?.admission?.intent?.message?.systemContext).toContain(focusTaskHandoffNote(focusTask))
  expect(agentPromptSubmissionOutcome(result.deferredInput?.record ?? null)).toBe('terminal-confirmed')
  expect(f.h.inner.kernel.stop).not.toHaveBeenCalled()
}, 45_000)

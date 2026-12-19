// @vitest-environment happy-dom
import { act } from 'react'
import type { Editor } from '@tiptap/core'
import { afterEach, assert, beforeEach, expect, it, vi, type MockInstance } from 'vitest'
import { createMoteApp, moteClick, moteType, settleMoteApp, type MoteAppFixture } from './fixtures/mote-app'
import { defaultAgent, defaultTab, customAgent, customTab, moteTopics, scratchWorkspace } from './fixtures/mote-workface'
import { useAppStore } from '../src/renderer/src/store'
import { useLauncherState } from '../src/renderer/src/lib/launcher-state'
import { desktopUserFragments } from '../src/renderer/src/lib/desktop-user-state'
import { api } from '../src/renderer/src/lib/api'
import { requestPmoTeamsTopicFloatingOpen, requestPmoTeamsTopicFloatingClose, requestAgentConversationFloatingOpen } from '../src/renderer/src/lib/pmo-teams-topic-floating'
import { scratchTopicsScope } from '../src/renderer/src/lib/scratch-topic-snapshots'
import { addWorkbenchRegion } from '../src/renderer/src/lib/workbench-tabs'
import { promptCarrierTerminal, promptCarrierWaiting } from './helpers/prompt-carrier-receipt'
import { originalTopicAddress } from '../src/shared/space-addresses'
import type { MoteDialoguePage } from '@agentmux/core/mote-dialogue'

const actualSend = useAppStore.getState().send
const otherReference = { hostId: 'local', sessionId: customAgent.id, displayWorkspaceId: scratchWorkspace.id,
  groupId: 'mote-group', tabId: customTab.id, regionId: customTab.layout.activeRegionId }
const reference = { hostId: 'local', sessionId: defaultAgent.id, displayWorkspaceId: scratchWorkspace.id,
  groupId: 'mote-group', tabId: defaultTab.id, regionId: defaultTab.layout.activeRegionId }
let app: MoteAppFixture, launcher: ReturnType<typeof useLauncherState.getState>
let release: () => void, submit: MockInstance<typeof api.sessions.submitPrompt>
let thread: MockInstance<typeof api.moteDialogue.submitInput>
const button = (name: string) => [...app.panel().querySelectorAll<HTMLButtonElement>('button')].find(node => node.getAttribute('aria-label') === name || node.textContent?.trim() === name)!
const editor = () => app.panel().querySelector<HTMLElement & { editor: Editor }>('.mote-composer-surface .tiptap')!
const draftKey = () => Object.keys(useLauncherState.getState().drafts).find(key => key.startsWith('mote-main-start:'))!
const composerSend = () => app.panel().querySelector<HTMLButtonElement>('.mote-composer-surface button[aria-label="Send"]')!

beforeEach(async () => {
 const initialized = await useAppStore.getState().initialize(); initialized?.()
 launcher = useLauncherState.getState(); app = createMoteApp()
 useLauncherState.setState({ drafts: {}, persistenceIssue: null })
 const topics = moteTopics.map((topic, index) => index > 1 ? topic : { ...topic, quickMode: { status: 'saved' as const,
  version: index ? 'saved-other-role' : 'saved-role', defaults: { conversation: index ? otherReference : reference } } })
 useAppStore.setState({ send: actualSend, agentComposerDrafts: { [defaultAgent.id]: 'Independent Session draft B' },
  scratchTopicSnapshots: { [scratchWorkspace.id]: { scope: scratchTopicsScope(scratchWorkspace), topics, revision: 0, error: null, reading: false } } })
 vi.mocked(api.scratch.listTopics).mockResolvedValue(topics)
 vi.mocked(api.scratch.readTopic).mockImplementation(async (_workspace, id) => topics.find(topic => topic.id === id) ?? null)
 const gate = new Promise<void>(done => { release = done })
 vi.spyOn(api.moteDialogue, 'read').mockImplementation(async ({ target }) => {
  await gate
  const index = topics.findIndex(topic => originalTopicAddress(scratchWorkspace, topic, {})?.spaceId === target.spaceId)
  if (index < 0 || index > 1) throw Error('This bounded reader only owns the two exact Mote targets.')
  return { main: { target, identity: { hostId: 'local', moteId: topics[index]!.id }, status: 'ready', resource: null,
   documentRevision: 'saved-file', roleRevision: index ? 'saved-other-role' : 'saved-role', current: index ? otherReference : reference, issue: null },
   links: [], incarnation: 'saved-links', throughSequence: 0, next: null, coverage: 'linked-sources-only', sourceStatus: 'read', sourceIssue: null } satisfies MoteDialoguePage
 })
 vi.spyOn(api.motePreferences, 'read').mockResolvedValue({ status: 'unconfirmed', issue: null, source: null, choices: { executors: [], conversations: [], destinations: [] }, defaults: {} } as never)
 vi.spyOn(api.moteDialogue, 'inspectRecovery').mockResolvedValue({ operation: null } as never)
 vi.spyOn(api.moteDialogue, 'ensureRecovery').mockRejectedValue(Error('Controlled original recovery boundary'))
 vi.spyOn(api.files, 'readDirectory').mockResolvedValue([])
 vi.spyOn(api.continuousProgress, 'pauseForInput').mockResolvedValue(undefined)
 vi.spyOn(api.sessions, 'inspectInput').mockResolvedValue(null)
 thread = vi.spyOn(api.moteDialogue, 'submitInput').mockResolvedValue({ input: null, route: null, record: null })
 submit = vi.spyOn(api.sessions, 'submitPrompt').mockImplementation(async (control, _body, id) => {
  assert(control.kind === 'agent')
  return promptCarrierWaiting(control.agentSessionId, control.run.runId, id)
 })
})
afterEach(async () => {
 release()
 await act(async () => requestPmoTeamsTopicFloatingClose({ restoreFocus: false }))
 await app.dispose(); useLauncherState.setState(launcher, true)
})
async function expectMainSubmission(prompt: string, operationId?: string) {
 await vi.waitFor(() => expect(thread).toHaveBeenCalledOnce())
 const request = thread.mock.calls[0]![0]
 if (!('thread' in request)) throw Error('Expected a logical Main question')
 expect(request).toMatchObject({
  target: { ...originalTopicAddress(scratchWorkspace, moteTopics[0]!, {})!,
   expectedResource: { hostId: scratchWorkspace.hostId, workspaceId: scratchWorkspace.id, workspacePath: scratchWorkspace.path } },
  originalTerminal: { hostId: defaultAgent.control.hostId, agentSessionId: defaultAgent.control.agentSessionId, expectedRoleRevision: 'saved-role', expectedRun: defaultAgent.control.run },
  thread: { prompt, operationId: operationId ?? expect.any(String) }
 })
 const retained = useAppStore.getState().agentSteerQueues[defaultAgent.id]?.find(entry => entry.operationId === request.thread.operationId)
 expect(retained).toMatchObject({ mainThread: true, origin: 'manual', text: prompt,
  moteSource: { tabId: reference.tabId, regionId: reference.regionId }, moteMain: { expectedRoleRevision: 'saved-role' } })
 return request.thread
}

async function openReading() {
 await app.mount()
 await act(async () => requestPmoTeamsTopicFloatingOpen({ targetTopicId: moteTopics[0]!.id }))
 await vi.waitFor(() => expect(app.panel().querySelector('.mote-start[data-mode=reading]')).not.toBeNull())
 expect(editor()).not.toBeNull()
 expect(app.panel().querySelector('.mote-composer-surface [aria-label="Reference files for the Agent to read"]')).toBeNull()
}
async function land() {
 await act(async () => release())
 await vi.waitFor(() => expect(app.panel().querySelector('.mote-start[data-mode=reading]')).toBeNull())
 await settleMoteApp()
}

it('actual App keeps one editor, selection, composition and Mote text while its current Main loads, then sends from that owner', async () => {
 await openReading()
 const original = editor(), maintained = original.editor
 await moteType(original, 'Draft during loading')
 await act(async () => { maintained.commands.setTextSelection({ from: 3, to: 8 }); original.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })) })
 const selection = maintained.state.selection.toJSON()
 await land()
 expect(editor()).toBe(original); expect(editor().editor).toBe(maintained)
 expect(app.panel().querySelector('[data-conversation-process-dock-slot]')).not.toBeNull()
 expect(maintained.state.selection.toJSON()).toEqual(selection)
 expect(original.textContent).toBe('Draft during loading')
 expect(useAppStore.getState().agentComposerDrafts[defaultAgent.id]).toBe('Independent Session draft B')
 await act(async () => original.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, isComposing: true, bubbles: true, cancelable: true })))
 expect(thread).not.toHaveBeenCalled(); expect(submit).not.toHaveBeenCalled()
 await act(async () => original.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })))
 await moteType(original, 'Later Mote text after loading')
 await moteClick(button('Send'))
 await expectMainSubmission('Later Mote text after loading')
 expect(submit).not.toHaveBeenCalled()
 expect(useLauncherState.getState().drafts[draftKey()]?.prompt).toBe('')
 expect(useAppStore.getState().agentComposerDrafts[defaultAgent.id]).toBe('Independent Session draft B')
 expect(editor()).toBe(original); expect(app.launch).not.toHaveBeenCalled(); expect(app.stop).not.toHaveBeenCalled()
}, 30_000)

it('keeps the floating Main Message Tool when the original workface changes to Terminal', async () => {
 await openReading(); await land()
 const original = editor()
 await moteType(original, 'Keep this Main question')
 expect(button('Show Terminal')).toBeDefined()
 await act(async () => useAppStore.getState().setViewMode(defaultAgent.id, 'terminal', { focus: false }))
 await settleMoteApp()

 expect(editor()).toBe(original)
 expect(original.textContent).toBe('Keep this Main question')
 expect(button('Show Activity')).toBeDefined()
 expect(app.panel().querySelectorAll('.mote-composer-surface .tiptap')).toHaveLength(1)
 expect(button('Send').disabled).toBe(false)
 await moteClick(button('Send'))
 await expectMainSubmission('Keep this Main question')
 expect(submit).not.toHaveBeenCalled()
 expect(app.launch).not.toHaveBeenCalled()
 expect(app.stop).not.toHaveBeenCalled()
}, 30_000)

it.each(['terminal', 'activity'] as const)('sends a held message once from the selected Region with a second Main view in %s mode', async mode => {
 const twin = addWorkbenchRegion(defaultTab, reference.regionId, 'right', { kind: 'agent', phase: 'attached',
  workspaceId: scratchWorkspace.id, regionId: 'twin-region', sessionId: defaultAgent.id })
 useAppStore.setState(state => ({ tabs: { ...state.tabs, [twin.id]: twin }, viewModes: { [defaultAgent.id]: mode } }))
 await openReading()
 const original = editor()
 await moteType(original, 'One held message in a split')
 await moteClick(composerSend())
 const key = draftKey()
 const held = useLauncherState.getState().drafts[key]!.heldPrompt!
 expect(held.prompt).toBe('One held message in a split')
 expect(thread).not.toHaveBeenCalled(); expect(submit).not.toHaveBeenCalled()
 await moteType(original, 'Later, unsent text')
 await land()
 await expectMainSubmission(held.prompt, held.operationId)
 await settleMoteApp()
 expect(thread).toHaveBeenCalledOnce()
 expect(submit).not.toHaveBeenCalled()
 expect(useLauncherState.getState().drafts[key]).toMatchObject({ prompt: 'Later, unsent text' })
 expect(useLauncherState.getState().drafts[key]?.heldPrompt).toBeUndefined()
 expect(editor()).toBe(original)
 expect(app.launch).not.toHaveBeenCalled(); expect(app.stop).not.toHaveBeenCalled()
}, 30_000)

it('returns a held message to the same draft when its open closes before the role is known', async () => {
 await openReading()
 await moteType(editor(), 'Held before closing')
 await moteClick(composerSend())
 const key = draftKey()
 expect(useLauncherState.getState().drafts[key]?.heldPrompt?.prompt).toBe('Held before closing')
 await act(async () => requestPmoTeamsTopicFloatingClose({ restoreFocus: false }))
 expect(useLauncherState.getState().drafts[key]).toMatchObject({ prompt: 'Held before closing' })
 await act(async () => requestPmoTeamsTopicFloatingOpen({ targetTopicId: moteTopics[0]!.id }))
 await land()
 expect(editor().textContent).toBe('Held before closing')
 expect(thread).not.toHaveBeenCalled(); expect(submit).not.toHaveBeenCalled()
}, 30_000)

it('changing Motes during a held send restores the old draft without sending on return', async () => {
 await openReading()
 await moteType(editor(), 'Keep this on the first Mote')
 await moteClick(composerSend())
 const key = draftKey()
 expect(useLauncherState.getState().drafts[key]?.heldPrompt?.prompt).toBe('Keep this on the first Mote')
 await act(async () => requestPmoTeamsTopicFloatingOpen({ targetTopicId: moteTopics[1]!.id }))
 await vi.waitFor(() => expect(app.panel().querySelector('[data-mote-workface]')?.getAttribute('data-mote-workface')).toBe(moteTopics[1]!.id))
 expect(useLauncherState.getState().drafts[key]).toMatchObject({ prompt: 'Keep this on the first Mote' })
 expect(useLauncherState.getState().drafts[key]?.heldPrompt).toBeUndefined()
 await act(async () => requestPmoTeamsTopicFloatingOpen({ targetTopicId: moteTopics[0]!.id }))
 await land()
 expect(editor().textContent).toBe('Keep this on the first Mote')
 expect(thread).not.toHaveBeenCalled(); expect(submit).not.toHaveBeenCalled()
}, 30_000)

it('returns a held message to the same draft when the selected Source refuses admission', async () => {
 const reject = vi.fn<typeof actualSend>(() => false)
 useAppStore.setState({ send: reject })
 await openReading()
 await moteType(editor(), 'Refused held question')
 await moteClick(composerSend())
 const key = draftKey()
 expect(useLauncherState.getState().drafts[key]?.heldPrompt?.prompt).toBe('Refused held question')
 await moteType(editor(), 'Later edit')
 await land()
 await vi.waitFor(() => expect(reject).toHaveBeenCalledOnce())
 expect(useLauncherState.getState().drafts[key]?.heldPrompt).toBeUndefined()
 expect(useLauncherState.getState().drafts[key]?.prompt).toBe('Refused held question\n\nLater edit')
 expect(thread).not.toHaveBeenCalled(); expect(submit).not.toHaveBeenCalled()
}, 30_000)

it('closing after queue admission cannot restore a held message even if the first settlement failed', async () => {
 const settle = useLauncherState.getState().settleHeldPrompt
 useLauncherState.setState({ settleHeldPrompt: vi.fn(settle).mockReturnValueOnce(false) })
 const send = vi.fn(actualSend)
 useAppStore.setState({ send })
 const dispatch = vi.spyOn(useAppStore.getState(), 'sendQueuedAgentSteer')
 thread.mockImplementationOnce(async request => {
  if (!('thread' in request)) throw Error('Expected an original held question')
  const { operationId, prompt } = request.thread
  const input = promptCarrierTerminal(defaultAgent.id, defaultAgent.control.run.runId, operationId, prompt)
  if (input.key.kind !== 'prompt') throw Error('Expected a prompt receipt')
  return { input, record: null, route: { identity: { hostId: 'local', moteId: moteTopics[0]!.id },
   operationId, key: input.key, roleRevision: 'saved-role', reference, runtimeId: null, intentDigest: 'a'.repeat(64), admittedAt: 1 } }
 })
 await openReading()
 const original = editor()
 await moteType(original, 'Already admitted question')
 await moteClick(composerSend())
 const key = draftKey()
 const operationId = useLauncherState.getState().drafts[key]!.heldPrompt!.operationId
 await moteType(original, 'Later, unsent text')
 await land()
 await expectMainSubmission('Already admitted question', operationId)
 expect(useLauncherState.getState().drafts[key]?.heldPrompt?.operationId).toBe(operationId)
 await act(async () => requestPmoTeamsTopicFloatingClose({ restoreFocus: false }))
 expect(useLauncherState.getState().drafts[key]?.heldPrompt).toBeUndefined()
 expect(useLauncherState.getState().drafts[key]?.prompt).toBe('Later, unsent text')
 expect(send).toHaveBeenCalledOnce()
 await act(async () => { expect(actualSend(...send.mock.calls[0]!)).toBe(true) })
 expect(dispatch).toHaveBeenCalledOnce()
 expect(thread).toHaveBeenCalledOnce()
 expect(submit).not.toHaveBeenCalled()
}, 30_000)

it('actual Main history recall edits and restores only the Mote draft, keeping the independent Session draft', async () => {
 await openReading(); await moteType(editor(), 'Keep Mote stash'); await land()
 const original = editor(), key = draftKey()
 // A previous Main may have left a frozen history page on the same logical Mote draft.
 await act(async () => {
  const state = useAppStore.getState()
  state.recallAgentComposerHistory(customAgent.id, 'older', 'Keep Mote stash', ['Other Main private entry'], key, { native: 'other-page' })
  state.recordAgentComposerHistory(defaultAgent.id, 'Earlier Main query')
 })
 expect(original.editor.getText()).toBe('Keep Mote stash')
 await act(async () => { original.editor.commands.setTextSelection(1); original.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true })) })
 await vi.waitFor(() => expect(original.editor.getText()).toBe('Earlier Main query'))
 expect(useLauncherState.getState().drafts[draftKey()]?.prompt).toBe('Keep Mote stash')
 expect(useAppStore.getState().agentComposerDrafts[defaultAgent.id]).toBe('Independent Session draft B')
 await act(async () => original.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })))
 await vi.waitFor(() => expect(original.editor.getText()).toBe('Keep Mote stash'))
 expect(useLauncherState.getState().drafts[draftKey()]?.prompt).toBe('Keep Mote stash')
 expect(useAppStore.getState().agentComposerDrafts[defaultAgent.id]).toBe('Independent Session draft B')
 expect(Object.keys(useAppStore.getState().agentComposerDrafts)).not.toContain(draftKey())
 expect(editor()).toBe(original)
 await act(async () => { original.editor.commands.setTextSelection(1); original.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true })) })
 await vi.waitFor(() => expect(original.editor.getText()).toBe('Earlier Main query'))
 await moteClick(composerSend())
 await expectMainSubmission('Earlier Main query')
 expect(original.editor.getText()).toBe('Keep Mote stash')
 expect(useLauncherState.getState().drafts[key]?.prompt).toBe('Keep Mote stash')
 expect(submit).not.toHaveBeenCalled()
}, 30_000)


it('actual Pending move keeps its queue and Mote body across a lost draft ACK, then retries the same OP without appending twice', async () => {
 await openReading(); await moteType(editor(), 'Current Mote draft'); await land()
 const original = { operationId: 'original_condition_changed_input', text: 'Queued original body', createdAt: 1,
  runId: defaultAgent.control.run.runId, status: 'failed' as const, errorCode: 'AGENT_PROMPT_CONDITION_CHANGED',
  error: 'Original prompt condition changed', promptCondition: { expectedRun: defaultAgent.control.run, afterSubmissionId: null } }
 await act(async () => useAppStore.setState({ agentSteerQueues: { [defaultAgent.id]: [original] }, agentSteerInFlight: {} }))
 await vi.waitFor(() => expect(button('移至草稿')).toBeDefined())
 await act(async () => {
  useAppStore.getState().recallAgentComposerHistory(defaultAgent.id, 'older', 'Current Mote draft', ['Earlier draft'], draftKey())
 })
 expect(editor().editor.getText()).toBe('Earlier draft')
 const checkpoint = desktopUserFragments.checkpoint.bind(desktopUserFragments)
 let releaseAck!: () => void
 const gate = new Promise<void>(done => { releaseAck = done })
 let failed = false
 vi.spyOn(desktopUserFragments, 'checkpoint').mockImplementation(async name => {
  if (name === 'launcher' && !failed) { failed = true; await gate; throw Error('Original draft ACK unavailable') }
  await checkpoint(name)
 })
 try {
 await moteClick(button('移至草稿'))
 const key = draftKey(), moved = 'Current Mote draft\n\nQueued original body'
 expect(useLauncherState.getState().drafts[key]?.prompt).toBe(moved)
 expect(editor().editor.getText({ blockSeparator: '\n' })).toBe(moved)
 expect(useLauncherState.getState().drafts[key]?.queuedInputMoves?.[original.operationId]).toMatchObject({ text: original.text, sessionId: defaultAgent.id })
 expect(useAppStore.getState().agentSteerQueues[defaultAgent.id]?.[0]?.archived).not.toBe(true)
 await moteType(editor(), moved + '\nLater edit B')
 await act(async () => releaseAck())
 await vi.waitFor(() => expect(app.panel().textContent).toContain('Original draft ACK unavailable'))
 expect(useAppStore.getState().agentSteerQueues[defaultAgent.id]?.[0]?.archived).not.toBe(true)
 await moteClick(button('移至草稿'))
 await vi.waitFor(() => expect(useAppStore.getState().agentSteerQueues[defaultAgent.id]?.[0]).toMatchObject({ archived: true, movedToDraft: true }))
 expect(useLauncherState.getState().drafts[key]?.prompt).toBe(moved + '\nLater edit B')
 expect(useAppStore.getState().agentComposerDrafts[defaultAgent.id]).toBe('Independent Session draft B')
 expect(thread).not.toHaveBeenCalled(); expect(submit).not.toHaveBeenCalled()
 } finally { releaseAck() }
}, 30_000)


it('an attachment chosen before close cannot write into the later reopened Mote draft', async () => {
 await openReading(); await moteType(editor(), 'Before choosing'); await land()
 let finish!: (paths: string[]) => void
 const choose = vi.spyOn(api.ui, 'chooseFiles').mockImplementation(() => new Promise(resolve => { finish = resolve }))
 await moteClick(button('Show the message tool row'))
 const attach = app.panel().querySelector<HTMLButtonElement>('[aria-label="Reference files for the Agent to read"]')!
 await moteClick(attach); await vi.waitFor(() => expect(choose).toHaveBeenCalledOnce())
 await act(async () => requestPmoTeamsTopicFloatingClose({ restoreFocus: false }))
 await act(async () => requestPmoTeamsTopicFloatingOpen({ targetTopicId: moteTopics[0]!.id }))
 await vi.waitFor(() => expect(editor()).not.toBeNull())
 await moteType(editor(), 'Later reopened draft B')
 await act(async () => finish([scratchWorkspace.path + '/selected.md']))
 await settleMoteApp()
 expect(useLauncherState.getState().drafts[draftKey()]?.prompt).toBe('Later reopened draft B')
 expect(editor().textContent).toBe('Later reopened draft B')
 expect(useAppStore.getState().agentComposerDrafts[defaultAgent.id]).toBe('Independent Session draft B')
 expect(thread).not.toHaveBeenCalled(); expect(submit).not.toHaveBeenCalled()
}, 30_000)


it('explicit member and Main sends are independent operations on the same Session', async () => {
 submit.mockImplementation(async (control, body, id) => {
  assert(control.kind === 'agent')
  return promptCarrierTerminal(control.agentSessionId, control.run.runId, id, body)
 })
 await openReading(); await moteType(editor(), 'Keep the logical Mote draft'); await land()
 const key = draftKey()
 await act(async () => requestAgentConversationFloatingOpen(defaultAgent.id, 'local'))
 await settleMoteApp()
 const direct = [...app.panel().querySelectorAll<HTMLElement>('[aria-label="Message Agent"]')].find(node => !node.closest('[hidden], [inert]'))!
 expect(direct).toBeDefined(); expect(direct.textContent).toBe('Independent Session draft B')
 await moteType(direct, 'Explicit member question')
 const send = [...app.panel().querySelectorAll<HTMLButtonElement>('[aria-label=Send]')].find(node => !node.closest('[hidden], [inert]'))!
 await moteClick(send)
 await vi.waitFor(() => expect(submit).toHaveBeenCalledOnce())
 expect(submit.mock.calls[0]![1]).toBe('Explicit member question')
 expect(submit.mock.calls[0]![3]).toEqual({ expectedRun: defaultAgent.control.run, admissionIntent: { kind: 'manual-actor' } })
 expect(submit.mock.calls[0]![4]?.moteMain).toBeUndefined()
 expect(useLauncherState.getState().drafts[key]?.prompt).toBe('Keep the logical Mote draft')
 await act(async () => requestPmoTeamsTopicFloatingOpen({ targetTopicId: moteTopics[0]!.id }))
 await vi.waitFor(() => expect(composerSend()?.disabled).toBe(false))
 expect(editor().textContent).toBe('Keep the logical Mote draft')
 await moteClick(composerSend())
 const sent = await expectMainSubmission('Keep the logical Mote draft')
 expect(sent.operationId).not.toBe(submit.mock.calls[0]![2])
 expect(submit).toHaveBeenCalledOnce()
}, 30_000)


it('actual App isolates composition and undo when the exact Mote owner changes, preserving both original drafts', async () => {
 await openReading(); await moteType(editor(), 'Original Mote A draft'); await land()
 const keyA = draftKey(), surface = editor().closest('.mote-composer-surface')
 const select = async (index: 0 | 1) => {
  await act(async () => requestPmoTeamsTopicFloatingOpen({ targetTopicId: moteTopics[index]!.id }))
  await vi.waitFor(() => expect(app.panel().querySelector('[data-mote-workface]')?.getAttribute('data-mote-workface')).toBe(moteTopics[index]!.id))
  await settleMoteApp()
 }
 await select(1); await moteType(editor(), 'Original Mote B draft')
 const keyB = Object.keys(useLauncherState.getState().drafts).find(key => useLauncherState.getState().drafts[key]?.prompt === 'Original Mote B draft')!
 expect(keyB).toBeDefined(); expect(keyB).not.toBe(keyA)
 await select(0)
 const original = editor(), originalEditor = original.editor
 expect(original.textContent).toBe('Original Mote A draft')
 await act(async () => { originalEditor.commands.setTextSelection(originalEditor.state.doc.content.size - 1); originalEditor.commands.insertContent(' with A undo history') })
 expect(originalEditor.can().undo()).toBe(true)
 const textA = useLauncherState.getState().drafts[keyA]?.prompt
 await act(async () => original.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })))
 expect(originalEditor.view.composing).toBe(true)
 await select(1)
 const next = editor(), nextEditor = next.editor
 // This is the same surface in the actual App; only the editor's exact draft owner lifetime ends.
 expect(next.closest('.mote-composer-surface')).toBe(surface)
 expect(next.textContent).toBe('Original Mote B draft')
 expect(nextEditor.view.composing).toBe(false)
 expect(nextEditor.can().undo()).toBe(false)
 expect(next).not.toBe(original); expect(nextEditor).not.toBe(originalEditor); expect(originalEditor.isDestroyed).toBe(true)
 await act(async () => {
  original.textContent = 'Late A composition commit'
  original.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
  original.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertCompositionText', data: 'Late A composition commit' }))
 })
 expect(useLauncherState.getState().drafts[keyA]?.prompt).toBe(textA)
 expect(useLauncherState.getState().drafts[keyB]?.prompt).toBe('Original Mote B draft')
 await act(async () => { nextEditor.commands.setTextSelection(nextEditor.state.doc.content.size - 1); nextEditor.commands.insertContent(' later B edit') })
 await act(async () => { expect(nextEditor.commands.undo()).toBe(true) })
 expect(next.textContent).toBe('Original Mote B draft')
 expect(useLauncherState.getState().drafts[keyA]?.prompt).toBe(textA)
 expect(useLauncherState.getState().drafts[keyB]?.prompt).toBe('Original Mote B draft')
 expect(thread).not.toHaveBeenCalled(); expect(submit).not.toHaveBeenCalled(); expect(app.launch).not.toHaveBeenCalled(); expect(app.stop).not.toHaveBeenCalled()
}, 30_000)

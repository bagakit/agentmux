const { fixturePath: _hygiene_fixturePath } = await vi.hoisted(async () => await import("../scripts/lib/fixture-values.mjs"))
// @vitest-environment happy-dom
import { act } from 'react'
import type { Editor } from '@tiptap/core'
import { expect, it, vi } from 'vitest'
import { encodeSelectedImageReference, expandComposerInput, parseComposerDraft } from '@agentmux/client-ui/composer-semantic-reference'
import { fileUploadRevision } from '@agentmux/core/files'
import { createWorkspaceLayout } from '@agentmux/layout'
vi.hoisted(() => { vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', true) })
vi.mock('../src/renderer/src/components/TerminalView', () => ({ TerminalView: () => null }))
import { AgentSessionComposer } from '../src/renderer/src/components/AgentSessionComposer'
import { renderScheduleCopy } from '../src/renderer/src/components/automation/AutomationEntry'
import { NewTabSurface } from '../src/renderer/src/components/NewTabSurface'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore, MAX_AGENT_STEER_QUEUE_ENTRIES, executorDetectionKey } from '../src/renderer/src/store'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { isMacPlatform } from '../src/renderer/src/lib/host-platform'
import { deferred } from './helpers/deferred'
import { composerDOM, composerSession } from './helpers/composer-dom-fixture'
import { promptCarrierWaiting } from './helpers/prompt-carrier-receipt'

const dom = composerDOM()
const failure = () => document.querySelector('.composer-mailbox .composer-notice, .composer-feedback')
const retry = () => [...document.querySelectorAll<HTMLButtonElement>('.composer-feedback button')]
  .find(button => button.textContent?.trim() === '重试此操作')
const selectedFileReferences = (draft: string) => parseComposerDraft(draft).flatMap(part =>
  'reference' in part && part.reference.kind === 'file' ? [part.reference.reference] : [])
async function retryFeedback() {
  const button = retry()
  expect(button?.disabled).toBe(false)
  await act(async () => button!.click())
}

async function pasteImage(bytes: Uint8Array<ArrayBuffer>) {
  const file = new File([bytes], 'paste.png', { type: 'image/png' })
  const event = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', { value: { items: [{ kind: 'file', type: 'image/png', getAsFile: () => file }], getData: () => '' } })
  await act(async () => dom.container.querySelector('.tiptap')!.dispatchEvent(event))
}

async function pasteText(text: string) {
  const event = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', { value: { items: [], getData: () => text } })
  await act(async () => dom.container.querySelector('.tiptap')!.dispatchEvent(event))
}

async function appendToDraft(text: string) {
  const editor = dom.container.querySelector<HTMLElement & { editor: Editor }>('.tiptap')!.editor
  expect(editor.isEditable).toBe(true)
  await act(async () => {
    editor.commands.setTextSelection(editor.state.doc.content.size - 1)
    editor.commands.insertContent(text)
  })
}

it('keeps file errors next to the Session draft, retries, and appends every chosen file to the latest draft', async () => {
  const choose = vi.spyOn(api.ui, 'chooseFiles').mockRejectedValueOnce(new Error('Picker unavailable')).mockResolvedValueOnce([_hygiene_fixturePath("repo/a.ts"), _hygiene_fixturePath("repo/b.ts")])
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await dom.click('.composer-tool--mode')
  await dom.click('[aria-label="Reference files for the Agent to read"]')
  expect(failure()?.textContent).toContain('Picker unavailable')
  expect(dom.draft()).toBe('Keep my draft')
  expect(useAppStore.getState().error).toBeNull()
  await act(async () => useAppStore.getState().setAgentComposerDraft('agent-1', 'Edited after failure'))
  await retryFeedback()
  expect(choose).toHaveBeenCalledTimes(2)
  expect(dom.draft()).toContain('Edited after failure')
  expect(selectedFileReferences(dom.draft()!)).toEqual(['@a.ts', '@b.ts'])
  expect(failure()).toBeNull()
})

async function clipboardEvent(type: 'copy' | 'cut' | 'paste', clipboardData: DataTransfer) {
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', { value: clipboardData })
  await act(async () => dom.editor().dispatchEvent(event))
  expect(event.defaultPrevented).toBe(true)
}

it.each(['original', 'other', 'plain', 'legacy'] as const)('copies a pasted screenshot as a readable reference and submits to the %s destination', async destination => {
  const source = _hygiene_fixturePath('home/.agentmux/pasted/paste-' + destination + '.png')
  const bytes = new Uint8Array([1, 2, 3])
  const upload = { hostId: 'local', agentSessionId: 'agent-1', expectedRun: { runId: 'run-agent-1' },
    operationId: 'original-clipboard-upload', name: 'image', mimeType: 'image/png', byteLength: bytes.length, revision: fileUploadRevision(bytes) }
  const id = destination === 'other' || destination === 'legacy' ? 'agent-2' : 'agent-1'
  useAppStore.setState({ sessions: [composerSession(), composerSession('agent-2')], agentComposerDrafts: { 'agent-1': '看图 😀' } })
  vi.spyOn(api.ui, 'savePastedImage').mockResolvedValue(source)
  const retain = vi.spyOn(api.ui, 'retainInputImage').mockResolvedValue({ upload, observation: 'confirmed' })
  vi.spyOn(api.ui, 'readPastedImage').mockResolvedValue({ dataUrl: 'data:image/png;base64,AQID' })
  vi.spyOn(api.sessions, 'refresh').mockResolvedValue(composerSession(id))
  vi.spyOn(api.sessions, 'inspectInput').mockResolvedValue(null)
  const submit = vi.spyOn(api.sessions, 'submitPrompt').mockImplementation(async (_control, _text, operationId) =>
    promptCarrierWaiting(id, 'run-' + id, operationId))
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await pasteImage(bytes)
  await vi.waitFor(() => expect(dom.draft()).toContain('agentmux-image:'))
  const original = dom.draft()!, text = '看图 😀 @' + source + ' '
  const editor = (dom.editor() as HTMLElement & { editor: Editor }).editor
  await act(async () => editor.commands.selectAll())
  const data = new DataTransfer()
  await clipboardEvent(id === 'agent-1' ? 'cut' : 'copy', data)
  expect(data.getData('text/plain')).toBe(text)
  expect(data.getData('text/html')).toContain(source)
  expect(data.getData('text/html')).not.toContain('agentmux-image:')
  expect(dom.draft() ?? '').toBe(id === 'agent-1' ? '' : original)
  if (id !== 'agent-1') await dom.render(<AgentSessionComposer sessionId={id} />)
  if (destination === 'plain' || destination === 'legacy') await pasteText(destination === 'plain' ? text : original)
  else await clipboardEvent('paste', data)
  expect(dom.draft(id)).toBe(destination === 'original' ? original : text)
  expect(dom.container.querySelector('.composer-image__preview')).not.toBeNull()
  await dom.click('.composer-send')
  await vi.waitFor(() => expect(submit).toHaveBeenCalledOnce())
  const call = submit.mock.calls[0]!
  expect(call[0]).toMatchObject({ agentSessionId: id })
  expect(call[1]).toBe(text)
  expect(call[12] ?? []).toEqual(destination === 'original' ? expandComposerInput(original).inputImages : [])
  expect(retain).toHaveBeenCalledOnce()
})

it('keeps upload-only images and foreign uploads in a mixed selection, without trusting stale clipboard data', async () => {
  const source = '@' + _hygiene_fixturePath('home/.agentmux/pasted/paste-mixed.png')
  const upload = { hostId: 'local', agentSessionId: 'previous', expectedRun: { runId: 'run-previous' },
    operationId: 'private-upload', name: 'image', mimeType: 'image/png', byteLength: 1, revision: fileUploadRevision(new Uint8Array([1])) }
  const remote = { ...upload, hostId: 'original-device', operationId: 'remote-upload' }
  const selected = encodeSelectedImageReference('[Selected image]', upload)
  const foreign = encodeSelectedImageReference(source, remote)
  const rest = '\n[File](agentmux-file:%40source.ts) [Image](agentmux-image:broken)'
  const original = selected + '\n' + foreign + rest
  useAppStore.setState({ agentComposerDrafts: { 'agent-1': original } })
  vi.spyOn(api.ui, 'readPastedImage').mockResolvedValue(null)
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  const editor = (dom.editor() as HTMLElement & { editor: Editor }).editor
  await act(async () => editor.commands.selectAll())
  const data = new DataTransfer()
  await clipboardEvent('cut', data)
  expect(data.getData('text/plain')).toBe('[Selected image]\n' + source + rest)
  await clipboardEvent('paste', data)
  expect(dom.draft()).toBe(original)
  expect(expandComposerInput(dom.draft()!).inputImages.map(item => item.upload)).toEqual([upload, remote])
  await act(async () => editor.commands.undo())
  expect(dom.draft() ?? '').toBe('')
  data.setData('text/plain', 'new text')
  await clipboardEvent('paste', data)
  expect(dom.draft()).toBe('new text')
})

it('pasted-image failures are visible locally and retry the same image without losing the draft', async () => {
  const source = _hygiene_fixturePath('repo/pasted.png')
  const bytes = new Uint8Array([1, 2, 3])
  const upload = { hostId: 'local', agentSessionId: 'agent-1', expectedRun: { runId: 'run-agent-1' },
    operationId: 'pasted-image', name: 'image', mimeType: 'image/png', byteLength: bytes.length, revision: fileUploadRevision(bytes) }
  const save = vi.spyOn(api.ui, 'savePastedImage').mockRejectedValueOnce(new Error('Disk full')).mockResolvedValueOnce(source)
  const retain = vi.spyOn(api.ui, 'retainInputImage').mockResolvedValue({ upload, observation: 'confirmed' })
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await pasteImage(bytes)
  await vi.waitFor(() => expect(failure()?.textContent).toContain('Disk full'))
  expect(dom.draft()).toBe('Keep my draft')
  expect(useAppStore.getState().error).toBeNull()
  expect(retain).not.toHaveBeenCalled()
  await appendToDraft(' after failure')
  await retryFeedback()
  expect(save).toHaveBeenCalledTimes(2)
  expect(save.mock.calls[1]).toEqual(save.mock.calls[0])
  expect(retain).toHaveBeenCalledExactlyOnceWith({ session: composerSession().control, bytes, mimeType: 'image/png' })
  const input = expandComposerInput(dom.draft()!)
  expect(input.text).toContain('Keep my draft after failure')
  expect(input.text).toContain('@' + source)
  expect(input.inputImages).toMatchObject([{ upload }])
  expect(failure()).toBeNull()
})

it.each(['send', 'queue'] as const)('keeps the current draft and its preparing image together on %s', async action => {
  const sid = `preparing-image-${action}`
  const runId = `run-${sid}`
  const bytes = new Uint8Array([1, 2, 3])
  const path = _hygiene_fixturePath('repo/preparing.png')
  const save = deferred<string>()
  const upload = { hostId: 'local', agentSessionId: sid, expectedRun: { runId },
    operationId: 'preparing-image', name: 'image', mimeType: 'image/png', byteLength: bytes.length, revision: fileUploadRevision(bytes) }
  const retain = deferred<{ upload: typeof upload; observation: 'confirmed' }>()
  const original = composerSession(sid)
  const session = action === 'send' ? original : { ...original, status: { ...original.status, state: 'working' as const } }
  useAppStore.setState({ sessions: [session], agentComposerDrafts: { [sid]: 'Keep my draft' } })
  const saved = vi.spyOn(api.ui, 'savePastedImage').mockReturnValue(save.promise)
  const uploaded = vi.spyOn(api.ui, 'retainInputImage').mockReturnValue(retain.promise)
  vi.spyOn(api.sessions, 'refresh').mockResolvedValue(session)
  vi.spyOn(api.sessions, 'inspectInput').mockResolvedValue(null)
  const reply = deferred<ReturnType<typeof promptCarrierWaiting>>()
  const submit = vi.spyOn(api.sessions, 'submitPrompt').mockReturnValue(reply.promise)
  const flush = vi.spyOn(useAppStore.getState(), 'flushAgentSteerQueue')
  await dom.render(<AgentSessionComposer sessionId={sid} renderDraftAction={renderScheduleCopy} />)
  const send = () => action === 'send' ? dom.click('.composer-send') : dom.press('Enter', {}, dom.container.querySelector<HTMLElement>('.tiptap')!)
  await pasteImage(bytes)
  await vi.waitFor(() => expect(saved).toHaveBeenCalledExactlyOnceWith({ bytes, extension: 'png' }))
  expect(uploaded).not.toHaveBeenCalled()
  expect(dom.container.querySelector('.composer-paste-progress')?.textContent).toContain('Preparing image attachment')
  await send()
  expect(dom.draft(sid)).toBe('Keep my draft')
  expect(submit).not.toHaveBeenCalled()
  expect(useAppStore.getState().agentSteerQueues[sid]).toBeUndefined()

  await appendToDraft(' while saving')
  await act(async () => save.resolve(path))
  await vi.waitFor(() => expect(uploaded).toHaveBeenCalledExactlyOnceWith({ session: session.control, bytes, mimeType: 'image/png' }))
  await send()
  expect(dom.draft(sid)).toBe('Keep my draft while saving')
  expect(submit).not.toHaveBeenCalled()
  expect(useAppStore.getState().agentSteerQueues[sid]).toBeUndefined()

  await appendToDraft(' and uploading')
  await act(async () => retain.resolve({ upload, observation: 'confirmed' }))
  const { text, inputImages } = expandComposerInput(dom.draft(sid)!)
  expect(text).toBe(`Keep my draft @${path} while saving and uploading`)
  expect(inputImages).toHaveLength(1)
  const image = inputImages[0]!
  expect(image.upload).toEqual(upload)
  expect(image.bodyRevision).toBe(fileUploadRevision(new TextEncoder().encode(text)))
  expect(text.slice(image.start, image.end)).toBe('@' + path)
  expect(submit).not.toHaveBeenCalled()
  expect(useAppStore.getState().agentSteerQueues[sid]).toBeUndefined()
  await send()
  if (action === 'send') {
    await vi.waitFor(() => expect(submit).toHaveBeenCalledOnce())
    // The Store owns the original intent. Echoing the API argument would also accept a misrouted submission.
    const inFlight = useAppStore.getState()
    const operationId = inFlight.agentSteerInFlight[sid]!
    expect(operationId).toBeTruthy()
    expect(operationId).not.toBe(upload.operationId)
    expect(inFlight.agentSteerQueues[sid]).toMatchObject([{ operationId, runId, text, inputImages }])
    const call = submit.mock.calls[0]!
    expect(call[0]).toMatchObject(session.control)
    expect(call[1]).toBe(text)
    expect(call[2]).toBe(operationId)
    expect(call[12]).toEqual(inputImages)
    const receipt = promptCarrierWaiting(sid, runId, operationId)
    await act(async () => reply.resolve(receipt))
    const settled = useAppStore.getState()
    expect(settled.agentSteerInFlight[sid]).toBeUndefined()
    expect(settled.agentSteerQueues[sid]).toMatchObject([
      { operationId, runId, text, inputImages, status: 'deferred', inputReceipt: receipt }
    ])
    expect(submit).toHaveBeenCalledOnce()
  } else {
    expect(flush).toHaveBeenCalledWith(sid)
    await flush.mock.results.at(-1)!.value
    const queue = useAppStore.getState().agentSteerQueues[sid]!
    expect(queue).toMatchObject([{ runId, text, inputImages, status: 'queued' }])
    expect(queue[0]!.operationId).toBeTruthy()
    expect(queue[0]!.operationId).not.toBe(upload.operationId)
    expect(submit).not.toHaveBeenCalled()
  }
  expect(saved).toHaveBeenCalledOnce()
  expect(uploaded).toHaveBeenCalledOnce()
  expect(dom.draft(sid)).toBeUndefined()
  await dom.press('ArrowUp')
  const recalled = useAppStore.getState().agentComposerHistoryNavigation[sid]!
  expect(expandComposerInput(recalled.entries![recalled.cursor]!)).toEqual({ text, inputImages })
  await dom.click('.composer-delivery-action')
  expect(dom.container.textContent).toContain('Scheduled messages support text only')
  await dom.press('ArrowDown')
  expect(dom.container.textContent).not.toContain('Scheduled messages support text only')
  expect(dom.draft(sid)).toBeUndefined()
})

it('shares screenshot preparation only with editors of the same draft and releases it on close', async () => {
  const session = composerSession(), other = composerSession('other-agent')
  useAppStore.setState({ sessions: [{ ...session, status: { ...session.status, state: 'working' } }, other],
    agentComposerDrafts: { [session.id]: 'Pending screenshot', [other.id]: 'Independent work' } })
  const capture = deferred<string | null>()
  const take = vi.spyOn(api.ui, 'captureScreenshot').mockReturnValue(capture.promise)
  const queue = vi.spyOn(useAppStore.getState(), 'enqueueAgentSteer').mockReturnValue(false)
  const send = vi.spyOn(useAppStore.getState(), 'send').mockReturnValue(false)
  const list = vi.spyOn(api.schedule, 'list')
  const render = (open: boolean) => dom.render(<>
    {open && <AgentSessionComposer sessionId={session.id} renderDraftAction={renderScheduleCopy} />}
    <section aria-label="Peer"><AgentSessionComposer sessionId={session.id} renderDraftAction={renderScheduleCopy} /></section>
    <section aria-label="Other"><AgentSessionComposer sessionId={other.id} renderDraftAction={renderScheduleCopy} /></section>
  </>)
  await render(true)
  await dom.click('.composer-tool--mode')
  await dom.click('[aria-label="Capture a screen region"]')
  expect(take).toHaveBeenCalledOnce()
  const peer = dom.container.querySelector('[aria-label="Peer"]')!
  const editor = peer.querySelector<HTMLElement>('[role="textbox"]')!
  const clock = peer.querySelector<HTMLButtonElement>('.composer-delivery-action')!
  await dom.press('Enter', {}, editor)
  await dom.press('Enter', { metaKey: true }, editor)
  await act(async () => clock.click())
  expect(queue).not.toHaveBeenCalled()
  expect(send).not.toHaveBeenCalled()
  expect(list).not.toHaveBeenCalled()
  expect(clock.disabled).toBe(true)
  expect(dom.draft()).toBe('Pending screenshot')
  await dom.click('[aria-label="Other"] .composer-send')
  expect(send).toHaveBeenCalledOnce()
  expect(send.mock.calls[0]![0]).toBe(other.id)
  await render(false)
  expect(clock.disabled).toBe(false)
  await act(async () => capture.resolve(null))
  expect(queue).not.toHaveBeenCalled()
  await dom.press('Enter', {}, editor)
  expect(queue).toHaveBeenCalledOnce()
})

it('holds Send, Queue and Schedule until the screenshot is inserted or cancelled', async () => {
  const session = composerSession()
  useAppStore.setState({ sessions: [{ ...session, status: { ...session.status, state: 'working' } }] })
  const saved = deferred<string | null>(), retained = deferred<Awaited<ReturnType<typeof api.ui.retainInputImage>>>()
  const capture = vi.spyOn(api.ui, 'captureScreenshot').mockResolvedValueOnce(null).mockReturnValueOnce(saved.promise)
  vi.spyOn(api.ui, 'readPastedImage').mockResolvedValue({ dataUrl: 'data:image/png;base64,AQID' })
  const retain = vi.spyOn(api.ui, 'retainInputImage').mockReturnValue(retained.promise)
  const queue = vi.spyOn(useAppStore.getState(), 'enqueueAgentSteer').mockReturnValue(false)
  const send = vi.spyOn(useAppStore.getState(), 'send').mockReturnValue(false)
  const list = vi.spyOn(api.schedule, 'list').mockResolvedValue({ schedules: [], executionScope: 'connected-host' })
  await dom.render(<AgentSessionComposer sessionId={session.id} renderDraftAction={renderScheduleCopy} />)
  await dom.click('.composer-tool--mode')
  const schedule = () => dom.container.querySelector<HTMLButtonElement>('.composer-delivery-action')!
  await dom.click('[aria-label="Capture a screen region"]')
  expect(schedule().disabled).toBe(false)
  await dom.click('[aria-label="Capture a screen region"]')
  expect(capture).toHaveBeenCalledTimes(2)
  expect(schedule().disabled).toBe(true)
  const path = _hygiene_fixturePath('.agentmux/pasted/shot.png')
  await act(async () => saved.resolve(path))
  await vi.waitFor(() => expect(retain).toHaveBeenCalledOnce())
  await appendToDraft(' during upload')
  await dom.press('Enter')
  await dom.press('Enter', { metaKey: true })
  await dom.click('.composer-delivery-action')
  expect(queue).not.toHaveBeenCalled()
  expect(send).not.toHaveBeenCalled()
  expect(list).not.toHaveBeenCalled()
  const upload = { hostId: session.hostId, agentSessionId: session.id, expectedRun: session.control.run,
    operationId: 'screenshot-upload', name: 'shot.png', mimeType: 'image/png', byteLength: 3, revision: fileUploadRevision(Uint8Array.of(1, 2, 3)) }
  await act(async () => retained.resolve({ upload, observation: 'confirmed' }))
  expect(schedule().disabled).toBe(false)
  expect(send).not.toHaveBeenCalled()
  const input = expandComposerInput(dom.draft()!)
  expect(input.text).toContain('during upload')
  expect(input.inputImages).toMatchObject([{ upload }])
  await dom.press('Enter', { ctrlKey: true })
  expect(send).toHaveBeenCalledOnce()
  expect(send.mock.calls[0]![1]).toBe(input.text)
  expect(send.mock.calls[0]![5]?.inputImages).toEqual(input.inputImages)
})

it('explains the image limit without replacing a retry or adding a mailbox notice', async () => {
  const session = composerSession()
  const draft = 'Read ' + encodeSelectedImageReference('[Selected image]', {
    hostId: session.hostId, agentSessionId: session.id, expectedRun: session.control.run, operationId: 'selected-upload',
    name: 'shot.png', mimeType: 'image/png', byteLength: 3, revision: fileUploadRevision(Uint8Array.of(1, 2, 3))
  })
  useAppStore.setState({ agentComposerDrafts: { [session.id]: draft } })
  const choose = vi.spyOn(api.ui, 'chooseFiles').mockRejectedValueOnce(new Error('Picker unavailable')).mockResolvedValueOnce([])
  const list = vi.spyOn(api.schedule, 'list')
  await dom.render(<AgentSessionComposer sessionId={session.id} renderDraftAction={renderScheduleCopy} />)
  const mailbox = () => dom.container.querySelector('.composer__mailbox')!.getAttribute('aria-label')
  const initial = mailbox()
  await dom.click('.composer-tool--mode')
  await dom.click('[aria-label="Reference files for the Agent to read"]')
  const failed = mailbox()
  expect(failed).not.toBe(initial)
  const originalRetry = retry()
  expect(originalRetry).toBeDefined()
  await dom.click('.composer-delivery-action')
  expect(retry()).toBe(originalRetry)
  expect(mailbox()).toBe(failed)
  expect(dom.container.textContent).toContain('Scheduled messages support text only')
  await retryFeedback()
  expect(choose).toHaveBeenCalledTimes(2)
  expect(mailbox()).toBe(initial)
  await dom.click('.composer-delivery-action')
  expect(mailbox()).toBe(initial)
  expect(list).not.toHaveBeenCalled()
  expect(dom.draft()).toBe(draft)
  await dom.click('.composer-image__remove')
  expect(dom.container.textContent).not.toContain('Scheduled messages support text only')
})

it('shows and copies the submitted body while keeping the selected image for explicit local draft insertion', async () => {
  const session = composerSession('image-copy')
  const upload = { hostId: session.hostId, agentSessionId: session.id, expectedRun: session.control.run,
    operationId: 'original-upload', name: 'original.png', mimeType: 'image/png', byteLength: 3, revision: fileUploadRevision(Uint8Array.of(1, 2, 3)) }
  const draft = 'Inspect ' + encodeSelectedImageReference('[Selected image]', upload)
  useAppStore.setState({ sessions: [session], agentComposerDrafts: { [session.id]: draft } })
  const copy = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
  const send = vi.spyOn(useAppStore.getState(), 'send').mockReturnValue(true)
  await dom.render(<AgentSessionComposer sessionId={session.id} renderDraftAction={renderScheduleCopy} />)
  await dom.press('Enter', { metaKey: true })
  expect(send).toHaveBeenCalledOnce()
  expect(dom.draft(session.id)).toBeUndefined()
  for (const type of ['beforetoggle', 'toggle']) {
    const event = new Event(type)
    Object.defineProperty(event, 'newState', { value: 'open' })
    await act(async () => dom.container.querySelector('.composer-mailbox')!.dispatchEvent(event))
  }
  await dom.click('[role="tab"][id$="-user-tab"]')
  const row = dom.container.querySelector('.input-history__local-item')!
  expect(row.querySelector('p')?.textContent).toBe('Inspect [Selected image]')
  await act(async () => row.querySelector<HTMLButtonElement>('[aria-label="复制全文"]')!.click())
  expect(copy).toHaveBeenCalledExactlyOnceWith('Inspect [Selected image]')
  await act(async () => row.querySelector<HTMLButtonElement>('[aria-label="填入草稿"]')!.click())
  expect(expandComposerInput(dom.draft(session.id)!)).toEqual(expandComposerInput(draft))
  expect(send).toHaveBeenCalledOnce()
})

it('keeps a late preparing image upload out of the next Session and the reopened draft', async () => {
  const original = composerSession(), neighbor = composerSession('agent-2')
  useAppStore.setState({ sessions: [original, neighbor], agentComposerDrafts: { 'agent-1': 'Original', 'agent-2': 'Other' } })
  const bytes = new Uint8Array([1, 2, 3])
  const upload = deferred<Awaited<ReturnType<typeof api.ui.retainInputImage>>>()
  vi.spyOn(api.ui, 'savePastedImage').mockResolvedValue(_hygiene_fixturePath('repo/late.png'))
  const retain = vi.spyOn(api.ui, 'retainInputImage').mockReturnValue(upload.promise)
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await pasteImage(bytes)
  await vi.waitFor(() => expect(retain).toHaveBeenCalledExactlyOnceWith({ session: original.control, bytes, mimeType: 'image/png' }))
  await dom.render(<AgentSessionComposer sessionId="agent-2" />)
  await appendToDraft(' edit')
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await appendToDraft(' later edit')
  await act(async () => upload.resolve({ observation: 'confirmed', upload: {
    hostId: 'local', agentSessionId: 'agent-1', expectedRun: { runId: 'run-agent-1' },
    operationId: 'late-image', name: 'image', mimeType: 'image/png', byteLength: bytes.length, revision: fileUploadRevision(bytes)
  } }))
  expect(dom.draft()).toBe('Original later edit')
  expect(dom.draft('agent-2')).toBe('Other edit')
  expect(retain).toHaveBeenCalledOnce()
  expect(failure()).toBeNull()
})

it('capture failure stays local, can fail repeatedly, and cancellation preserves the draft', async () => {
  const capture = vi.spyOn(api.ui, 'captureScreenshot').mockRejectedValueOnce(new Error('Capture unavailable')).mockRejectedValueOnce(new Error('Still unavailable')).mockResolvedValueOnce(null)
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await dom.click('.composer-tool--mode')
  await dom.click('[aria-label="Capture a screen region"]')
  expect(failure()?.textContent).toContain('Capture unavailable')
  await retryFeedback()
  expect(failure()?.textContent).toContain('Still unavailable')
  await retryFeedback()
  expect(capture).toHaveBeenCalledTimes(3)
  expect(dom.draft()).toBe('Keep my draft')
  expect(failure()).toBeNull()
  expect(useAppStore.getState().error).toBeNull()
})

it('skill discovery failure remains visible after the menu closes and retry discovers real choices', async () => {
  const discover = vi.spyOn(api.ui, 'listAgentSkills').mockRejectedValueOnce(new Error('Skill folders unavailable')).mockResolvedValueOnce([{ name: 'Review', path: _hygiene_fixturePath("skills/review/SKILL.md"), source: 'project', description: 'Review changes' }])
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await dom.click('.composer-tool--mode')
  await act(async () => dom.container.querySelector<HTMLButtonElement>('[aria-label="Choose a skill"]')!.click())
  expect(failure()?.textContent).toContain('Skill folders unavailable')
  await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  expect(failure()?.textContent).toContain('Skill folders unavailable')
  await retryFeedback()
  expect(discover).toHaveBeenCalledTimes(2)
  expect(failure()).toBeNull()
  expect(useAppStore.getState().error).toBeNull()
  expect(dom.draft()).toBe('Keep my draft')
})

it('reports full queue admission locally and preserves the exact draft', async () => {
  const draft = 'Refused queue draft'
  useAppStore.setState({ agentComposerDrafts: { 'agent-1': draft }, agentSteerQueues: {
    'agent-1': Array.from({ length: MAX_AGENT_STEER_QUEUE_ENTRIES }, (_, index) => ({ operationId: `op-${index}`, text: 'queued', runId: 'run-agent-1', status: 'queued' as const }))
  } })
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await dom.click('.composer-send')
  expect(failure()?.textContent).toMatch(/queue is full/)
  expect(dom.draft()).toBe(draft)
  expect(useAppStore.getState().error).toBeNull()
  expect(useAppStore.getState().agentSteerQueues['agent-1']?.map(input => input.operationId))
    .toEqual(Array.from({ length: MAX_AGENT_STEER_QUEUE_ENTRIES }, (_, index) => `op-${index}`))
  await dom.click('.composer__mailbox')
  expect(dom.container.querySelector('.composer__mailbox')?.getAttribute('data-unread')).toBe('false')
  expect(failure()?.textContent).toMatch(/queue is full/)
  expect(dom.draft()).toBe(draft)
})

it('the mounted composer sends a complete multibyte draft above the old cap', async () => {
  const draft = '原消息 \"完整上下文\" \n'.repeat(6000)
  useAppStore.setState({ agentComposerDrafts: { 'agent-1': draft } })
  vi.spyOn(api.sessions, 'refresh').mockResolvedValue(composerSession())
  vi.spyOn(api.sessions, 'inspectInput').mockResolvedValue(null)
  const submit = vi.spyOn(api.sessions, 'submitPrompt').mockImplementation(async (_c, _t, id) => promptCarrierWaiting('agent-1', 'run-agent-1', id))
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await dom.click('.composer-send')
  await vi.waitFor(() => expect(submit).toHaveBeenCalledOnce())
  expect(Buffer.byteLength(draft)).toBeGreaterThan(64 * 1024)
  expect(submit.mock.calls[0]![1]).toBe(draft)
  expect(dom.draft()).toBeUndefined()
  expect(failure()).toBeNull()
})

it.each([false, true])('Session/Launcher long paste keeps the exact mixed body through View full text and Send %s', async launcherMode => {
  const imageReference = '@' + _hygiene_fixturePath('home/.agentmux/pasted/inline.png')
  const long = Array.from({ length: 7 }, (_, index) => `long line ${index}`).join('\n') + `\n${imageReference}\nend`
  const submit = vi.spyOn(api.sessions, 'submitPrompt').mockImplementation(async (_control, _text, operationId) =>
    promptCarrierWaiting('agent-1', 'run-agent-1', operationId))
  const launch = vi.spyOn(api.sessions, 'launchAgent').mockResolvedValue({} as never)
  vi.spyOn(api.sessions, 'refresh').mockResolvedValue(composerSession())
  vi.spyOn(api.sessions, 'inspectInput').mockResolvedValue(null)
  if (launcherMode) {
    useAppStore.setState({ layouts: { workspace: createWorkspaceLayout('group', ['launcher']) }, pendingAgentLaunches: {} })
    await launcher()
  } else {
    useAppStore.setState({ agentComposerDrafts: { 'agent-1': 'Keep my draft' } })
    await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  }
  const editor = dom.container.querySelector<HTMLElement & { editor: Editor }>('.tiptap')!.editor
  await act(async () => editor.commands.setTextSelection(editor.state.doc.content.size - 1))
  await pasteText(long)
  const owner = launcherMode ? 'region' : 'agent-1'
  const expected = dom.draft(owner)!
  expect(expected).toContain(imageReference)
  expect(expected).not.toContain('agentmux-image:')
  const selection = editor.state.selection.toJSON()
  await dom.click('[aria-label="View full text"]')
  expect(dom.container.querySelectorAll('.composer-long-paste-hidden')).toHaveLength(0)
  expect(editor.state.selection.toJSON()).toEqual(selection)
  await dom.click('[aria-label="Collapse full text"]')
  expect(dom.container.querySelectorAll('.composer-long-paste-hidden').length).toBeGreaterThan(0)
  expect(editor.state.selection.toJSON()).toEqual(selection)
  if (launcherMode) {
    await dom.click('.launcher-launch-button')
    await vi.waitFor(() => expect(launch).toHaveBeenCalledOnce())
    expect(launch.mock.calls[0]![0].prompt).toBe(expected)
  } else {
    await dom.click('.composer-send')
    await vi.waitFor(() => expect(submit).toHaveBeenCalledOnce())
    expect(submit.mock.calls[0]![1]).toBe(expected)
  }
})

async function launcher() {
  useAppStore.setState({
    tabs: { launcher: createWorkbenchTab('launcher', { regionId: 'region', kind: 'launcher', workspaceId: 'workspace', executorId: 'codex' }) },
    activeWorkspaceId: 'workspace',
    agentComposerDrafts: { region: 'Launch draft' }
  })
  await dom.render(<NewTabSurface tabGroupId="group" tabId="launcher" regionId="region" />)
  expect(dom.container.querySelector('.tiptap[contenteditable="true"]')).not.toBeNull()
}

it.each(['mouse', 'keyboard'])('keeps the Launcher draft with its preparing image on %s launch', async route => {
  const path = _hygiene_fixturePath('repo/launcher.png')
  const bytes = new Uint8Array([1, 2, 3])
  const save = deferred<string>()
  const saved = vi.spyOn(api.ui, 'savePastedImage').mockReturnValue(save.promise)
  const uploaded = vi.spyOn(api.ui, 'retainInputImage')
  const creation = deferred<Awaited<ReturnType<typeof api.sessions.launchAgent>>>()
  const launch = vi.spyOn(api.sessions, 'launchAgent').mockReturnValue(creation.promise)
  useAppStore.setState({ layouts: { workspace: createWorkspaceLayout('group', ['launcher']) }, pendingAgentLaunches: {} })
  await launcher()
  const attempt = () => route === 'mouse' ? dom.click('.launcher-launch-button') :
    dom.press('Enter', { ctrlKey: !isMacPlatform(), metaKey: isMacPlatform() }, dom.container.querySelector<HTMLElement>('.tiptap')!)
  await pasteImage(bytes)
  await vi.waitFor(() => expect(saved).toHaveBeenCalledExactlyOnceWith({ bytes, extension: 'png' }))
  expect(dom.container.querySelector('.composer-paste-progress')?.textContent).toContain('Preparing image attachment')
  await attempt()
  expect(launch).not.toHaveBeenCalled()
  expect(useAppStore.getState().pendingAgentLaunches).toEqual({})
  expect(dom.draft('region')).toBe('Launch draft')

  await appendToDraft(' edited')
  await act(async () => save.resolve(path))
  const { text: prompt, inputImages } = expandComposerInput(dom.draft('region')!)
  expect(prompt).toBe(`Launch draft @${path} edited`)
  expect(inputImages).toEqual([])
  expect(uploaded).not.toHaveBeenCalled()
  expect(launch).not.toHaveBeenCalled()
  expect(useAppStore.getState().pendingAgentLaunches).toEqual({})
  await attempt()
  await vi.waitFor(() => expect(launch).toHaveBeenCalledOnce())
  const request = structuredClone(launch.mock.calls[0]![0])
  expect(request).toMatchObject({ hostId: 'local', launcher: { tabId: 'launcher', regionId: 'region' }, prompt })
  expect(request.agentSessionId).toBeTruthy()
  expect(request.createOperationId).toBeTruthy()
  const pending = () => useAppStore.getState().pendingAgentLaunches[request.agentSessionId!]!
  expect(pending().request).toEqual(request)
  await act(async () => creation.reject(Object.assign(new Error('Launch reply unavailable'), { code: 'TEST_OFFLINE' })))
  expect(pending().requestIssue?.code).toBe('TEST_OFFLINE')
  expect(pending().request).toEqual(request)
  expect(launch).toHaveBeenCalledOnce()
  expect(saved).toHaveBeenCalledOnce()
  expect(uploaded).not.toHaveBeenCalled()
})
it('Launcher exposes usable tools without a dead layout toggle; multi-selection keeps all files and intervening edits', async () => {
  let resolve!: (paths: string[]) => void
  vi.spyOn(api.ui, 'chooseFiles').mockImplementationOnce(() => new Promise((done) => { resolve = done }))
  await launcher()
  expect(dom.container.querySelector('.composer-tool--mode')).toBeNull()
  expect(dom.container.querySelector('[aria-label="Choose a skill"]')).not.toBeNull()
  await dom.click('[aria-label="Reference files for the Agent"]')
  await appendToDraft(' edited')
  await act(async () => resolve([_hygiene_fixturePath("repo/a.ts"), _hygiene_fixturePath("repo/b.ts")]))
  const draft = dom.draft('region')!
  expect(expandComposerInput(draft).text).toBe('Launch draft @a.ts @b.ts edited')
  expect(selectedFileReferences(draft)).toEqual(['@a.ts', '@b.ts'])
})
it('a late picker cannot attach files to a replacement Launcher draft', async () => {
  const paths = deferred<string[]>()
  vi.spyOn(api.ui, 'chooseFiles').mockReturnValueOnce(paths.promise)
  await launcher()
  await dom.click('[aria-label="Reference files for the Agent"]')
  await act(async () => useAppStore.getState().setAgentComposerDraft('region', 'Newer launch draft'))
  await act(async () => paths.resolve([_hygiene_fixturePath("repo/a.ts")]))
  expect(dom.draft('region')).toBe('Newer launch draft')
  expect(failure()?.textContent).toContain('The original draft was replaced')
})
it('Launcher picker failure is retryable in place; cancellation leaves its prompt intact', async () => {
  const choose = vi.spyOn(api.ui, 'chooseFiles').mockRejectedValueOnce(new Error('Launcher picker failed')).mockResolvedValueOnce(null)
  await launcher()
  await dom.click('[aria-label="Reference files for the Agent"]')
  expect(failure()?.textContent).toContain('Launcher picker failed')
  expect(dom.draft('region')).toBe('Launch draft')
  await retryFeedback()
  expect(choose).toHaveBeenCalledTimes(2)
  expect(failure()).toBeNull()
  expect(dom.draft('region')).toBe('Launch draft')
  expect(useAppStore.getState().error).toBeNull()
})

it('success from the original Capture button clears the previous error', async () => {
  vi.spyOn(api.ui, 'captureScreenshot').mockRejectedValueOnce(new Error('First capture failed')).mockResolvedValueOnce(_hygiene_fixturePath("repo/capture.png"))
  const choose = vi.spyOn(api.ui, 'chooseFiles').mockResolvedValueOnce(null)
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await dom.click('.composer-tool--mode')
  await dom.click('[aria-label="Capture a screen region"]')
  expect(failure()?.textContent).toContain('First capture failed')
  await dom.click('[aria-label="Reference files for the Agent to read"]')
  expect(choose).toHaveBeenCalledOnce()
  expect(failure()?.textContent).toContain('First capture failed')
  expect(retry()?.disabled).toBe(false)
  await dom.click('[aria-label="Capture a screen region"]')
  expect(failure()).toBeNull()
  expect(dom.draft()).toContain(("@" + _hygiene_fixturePath("repo/capture.png")))
})
async function openSkills() {
  await dom.click('[aria-label="Choose a skill"]')
}
async function closeSkills() {
  await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  expect(document.querySelector('.search-choice[role="dialog"]')).toBeNull()
}
it('reopening Skills successfully clears its previous error outside the menu', async () => {
  vi.spyOn(api.ui, 'listAgentSkills').mockRejectedValueOnce(new Error('First discovery failed')).mockResolvedValueOnce([])
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await dom.click('.composer-tool--mode')
  await openSkills()
  expect(failure()?.textContent).toContain('First discovery failed')
  await closeSkills()
  await openSkills()
  expect(failure()).toBeNull()
  expect(document.querySelector('.search-choice[role="dialog"]')?.textContent).toContain('No skills found')
})
it('two tool results in one React batch both append to the Launcher draft', async () => {
  let files!: (paths: string[]) => void
  let capture!: (path: string) => void
  vi.spyOn(api.ui, 'chooseFiles').mockImplementationOnce(() => new Promise((done) => { files = done }))
  vi.spyOn(api.ui, 'captureScreenshot').mockImplementationOnce(() => new Promise((done) => { capture = done }))
  await launcher()
  await dom.click('[aria-label="Reference files for the Agent"]')
  await dom.click('[aria-label="Capture a screen region"]')
  await act(async () => { files([_hygiene_fixturePath("repo/a.ts"), _hygiene_fixturePath("repo/b.ts")]); capture(_hygiene_fixturePath("repo/screen.png")) })
  expect(dom.draft('region')).toContain('Launch draft')
  expect(selectedFileReferences(dom.draft('region')!)).toEqual(['@a.ts', '@b.ts'])
  expect(dom.draft('region')).toContain(("@" + _hygiene_fixturePath("repo/screen.png")))
})
async function twoProviderLauncher() {
  const config = useAppStore.getState().config!
  const detections = await Promise.all(['codex', 'claude'].map(async executorId => {
    const result = await api.executors.detect(executorId, 'local')
    return [executorDetectionKey('local', executorId), { state: 'ready' as const, input: result.input, result }] as const
  }))
  useAppStore.setState({ config: { ...config, executors: { ...config.executors,
    claude: { ...config.executors.codex!, providerId: 'claude', command: 'claude', label: 'Claude' }
  } }, executorDetections: Object.fromEntries(detections) })
  await launcher()
}
async function selectClaude() {
  const button = [...dom.container.querySelectorAll<HTMLButtonElement>('.agent-pick')].find((b) => b.textContent?.includes('Claude'))
  expect(button).toBeDefined()
  await act(async () => button!.click())
}
it('switching Provider removes the old Retry and discovers skills for the new Provider', async () => {
  const discover = vi.spyOn(api.ui, 'listWorkspaceSkills').mockRejectedValueOnce(new Error('Old provider failed')).mockResolvedValueOnce([])
  await twoProviderLauncher()
  await openSkills()
  expect(failure()?.textContent).toContain('Old provider failed')
  await closeSkills()
  await selectClaude()
  expect(failure()).toBeNull()
  await openSkills()
  expect(discover.mock.calls).toEqual([
    ['workspace', expect.objectContaining({ providerId: 'codex', executorId: 'codex' })],
    ['workspace', expect.objectContaining({ providerId: 'claude', executorId: 'claude' })]
  ])
})
it.each(['resolve', 'reject'] as const)('old Provider %s cannot replace new skills or feedback', async (outcome) => {
  let resolve!: (skills: never[]) => void
  let reject!: (error: Error) => void
  const discover = vi.spyOn(api.ui, 'listWorkspaceSkills').mockImplementationOnce(() => new Promise((yes, no) => { resolve = yes; reject = no }))
    .mockResolvedValueOnce([{ name: 'New provider skill', description: '', path: _hygiene_fixturePath("skills/new/SKILL.md"), source: 'project' }])
  await twoProviderLauncher()
  await openSkills()
  await closeSkills()
  await selectClaude()
  await openSkills()
  expect(discover.mock.calls).toEqual([
    ['workspace', expect.objectContaining({ providerId: 'codex', executorId: 'codex' })],
    ['workspace', expect.objectContaining({ providerId: 'claude', executorId: 'claude' })]
  ])
  expect(document.querySelector('.search-choice[role="dialog"]')?.textContent).toContain('New provider skill')
  await act(async () => { if (outcome === 'resolve') resolve([]); else reject(new Error('Old request failed late')) })
  expect(document.querySelector('.search-choice[role="dialog"]')?.textContent).toContain('New provider skill')
  expect(failure()).toBeNull()
})
it('a late old-Provider failure cannot erase the new Provider error', async () => {
  let reject!: (error: Error) => void
  vi.spyOn(api.ui, 'listWorkspaceSkills').mockImplementationOnce(() => new Promise((_yes, no) => { reject = no }))
    .mockRejectedValueOnce(new Error('Current provider failed'))
  await twoProviderLauncher()
  await openSkills()
  await closeSkills()
  await selectClaude()
  await openSkills()
  expect(failure()?.textContent).toContain('Current provider failed')
  await act(async () => reject(new Error('Old request failed late')))
  expect(failure()?.textContent).toContain('Current provider failed')
})

async function selectCodex() {
  const button = [...dom.container.querySelectorAll<HTMLButtonElement>('.agent-pick')].find((b) => b.textContent?.includes('Codex'))
  expect(button).toBeDefined()
  await act(async () => button!.click())
}
it('returning to the original Provider does not resurrect its old error or Retry', async () => {
  vi.spyOn(api.ui, 'listWorkspaceSkills').mockRejectedValueOnce(new Error('Old A failure'))
  await twoProviderLauncher()
  await openSkills()
  expect(failure()?.textContent).toContain('Old A failure')
  await closeSkills()
  await selectClaude()
  await selectCodex()
  expect(failure()).toBeNull()
})
it('an old A request cannot overwrite the new A error after A→B→A', async () => {
  let reject!: (error: Error) => void
  vi.spyOn(api.ui, 'listWorkspaceSkills').mockImplementationOnce(() => new Promise((_yes, no) => { reject = no }))
    .mockRejectedValueOnce(new Error('Current A failure'))
  await twoProviderLauncher()
  await openSkills()
  await closeSkills()
  await selectClaude()
  await selectCodex()
  await openSkills()
  expect(failure()?.textContent).toContain('Current A failure')
  await act(async () => reject(new Error('Old A failure late')))
  expect(failure()?.textContent).toContain('Current A failure')
})

async function switchCaptureTarget(target: 'Provider' | 'Workspace' | 'Region', back = false) {
  if (target === 'Provider') return back ? selectCodex() : selectClaude()
  if (target === 'Workspace') {
    await act(async () => useAppStore.getState().setLauncherExecutionWorkspace(
      { tabId: 'launcher', regionId: 'region' }, back ? 'workspace' : 'workspace-other'
    ))
    expect(dom.container.querySelector('.launcher-environment__path')?.textContent).toBe(_hygiene_fixturePath(back ? 'repo' : 'other'))
    return
  }
  await dom.render(<NewTabSurface tabGroupId="group" tabId="launcher" regionId={back ? 'region' : 'region-other'} />)
}
it.each(['Provider', 'Workspace', 'Region'] as const)('late screenshot after %s changes does not attach to either draft', async (target) => {
  let capture!: (path: string) => void
  const request = vi.spyOn(api.ui, 'captureScreenshot').mockImplementationOnce(() => new Promise((done) => { capture = done }))
  await twoProviderLauncher()
  await act(async () => useAppStore.setState((state) => ({ config: { ...state.config!, workspaces: [...state.config!.workspaces,
    { ...state.config!.workspaces[0]!, id: 'workspace-other', name: 'Other project', path: _hygiene_fixturePath("other") }
  ] }, agentComposerDrafts: { region: ("Launch draft @" + _hygiene_fixturePath("repo/old.png") + " "), 'region-other': ("Other draft @" + _hygiene_fixturePath("repo/other.png") + " ") } })))
  const editor = dom.container.querySelector('.tiptap')
  expect(editor).not.toBeNull()
  await dom.click('[aria-label="Capture a screen region"]')
  expect(request).toHaveBeenCalledTimes(1)
  await switchCaptureTarget(target)
  // These targets keep the same real editor mounted: keyed destruction cannot mask this regression.
  expect(dom.container.querySelector('.tiptap')).toBe(editor)
  await act(async () => capture(_hygiene_fixturePath("repo/late.png")))
  expect(dom.draft('region')).toBe(("Launch draft @" + _hygiene_fixturePath("repo/old.png") + " "))
  expect(dom.draft('region-other')).toBe(("Other draft @" + _hygiene_fixturePath("repo/other.png") + " "))
  expect(failure()).toBeNull()
  expect(useAppStore.getState().error).toBeNull()
})
it.each(['Provider', 'Workspace', 'Region'] as const)('old screenshot cannot attach after %s A→B→A', async (target) => {
  let capture!: (path: string) => void
  vi.spyOn(api.ui, 'captureScreenshot').mockImplementationOnce(() => new Promise((done) => { capture = done }))
  await twoProviderLauncher()
  await act(async () => useAppStore.setState((state) => ({ config: { ...state.config!, workspaces: [...state.config!.workspaces,
    { ...state.config!.workspaces[0]!, id: 'workspace-other', name: 'Other project', path: _hygiene_fixturePath("other") }
  ] }, agentComposerDrafts: { region: ("Current A @" + _hygiene_fixturePath("repo/old.png") + " "), 'region-other': 'Current B' } })))
  await dom.click('[aria-label="Capture a screen region"]')
  await switchCaptureTarget(target)
  await switchCaptureTarget(target, true)
  await act(async () => capture(_hygiene_fixturePath("repo/late-old-a.png")))
  expect(dom.draft('region')).toBe(("Current A @" + _hygiene_fixturePath("repo/old.png") + " "))
  expect(dom.draft('region-other')).toBe('Current B')
  expect(failure()).toBeNull()
})
it('an unmounted Launcher screenshot cannot write into the remounted draft', async () => {
  let capture!: (path: string) => void
  vi.spyOn(api.ui, 'captureScreenshot').mockImplementationOnce(() => new Promise((done) => { capture = done }))
  await launcher()
  await dom.click('[aria-label="Capture a screen region"]')
  await dom.render(null)
  await dom.render(<NewTabSurface tabGroupId="group" tabId="launcher" regionId="region" />)
  expect(dom.container.querySelector('.tiptap')).not.toBeNull()
  await act(async () => capture(_hygiene_fixturePath("repo/unmounted.png")))
  expect(dom.draft('region')).toBe('Launch draft')
  expect(failure()).toBeNull()
})
it('keyed Session editor destruction keeps a late screenshot out of both Sessions', async () => {
  let capture!: (path: string) => void
  vi.spyOn(api.ui, 'captureScreenshot').mockImplementationOnce(() => new Promise((done) => { capture = done }))
  await act(async () => useAppStore.setState({ sessions: [composerSession(), composerSession('agent-2')],
    agentComposerDrafts: { 'agent-1': ("Original @" + _hygiene_fixturePath("repo/old.png") + " "), 'agent-2': ("Second @" + _hygiene_fixturePath("repo/other.png") + " ") } }))
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  const oldEditor = dom.container.querySelector<HTMLElement & { editor: { isDestroyed: boolean } }>('.tiptap')!.editor
  expect(oldEditor).toBeDefined()
  await dom.click('.composer-tool--mode')
  await dom.click('[aria-label="Capture a screen region"]')
  await dom.render(<AgentSessionComposer sessionId="agent-2" />)
  await vi.waitFor(() => expect(oldEditor.isDestroyed).toBe(true))
  expect(dom.container.querySelector('.tiptap')).not.toBeNull()
  await act(async () => capture(_hygiene_fixturePath("repo/old-session.png")))
  expect(dom.draft('agent-1')).toBe(("Original @" + _hygiene_fixturePath("repo/old.png") + " "))
  expect(dom.draft('agent-2')).toBe(("Second @" + _hygiene_fixturePath("repo/other.png") + " "))
  expect(failure()).toBeNull()
})
it.each([false, true])('screenshot failure and explicit Retry retain text, old attachments and newer edits in Session/Launcher %s', async (isLauncher) => {
  const capture = vi.spyOn(api.ui, 'captureScreenshot').mockRejectedValueOnce(new Error('Screenshot could not be saved')).mockResolvedValueOnce(_hygiene_fixturePath("repo/new-shot.png"))
  vi.spyOn(api.ui, 'readPastedImage').mockResolvedValue(null)
  if (isLauncher) await launcher()
  else await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  const id = isLauncher ? 'region' : 'agent-1'
  await act(async () => useAppStore.getState().setAgentComposerDraft(id, ("Keep body @" + _hygiene_fixturePath("repo/old-shot.png") + " ")))
  if (!isLauncher) await dom.click('.composer-tool--mode')
  await dom.click('[aria-label="Capture a screen region"]')
  expect(failure()?.textContent).toContain('Screenshot could not be saved')
  expect(dom.draft(id)).toBe(("Keep body @" + _hygiene_fixturePath("repo/old-shot.png") + " "))
  const editor = dom.container.querySelector<HTMLElement & { editor: Editor }>('.tiptap')!.editor
  expect(editor).toBeDefined()
  expect(editor.isEditable).toBe(true)
  await act(async () => { editor.commands.insertContentAt(1, 'Edited '); editor.commands.setTextSelection(editor.state.doc.content.size - 1) })
  expect(dom.draft(id)).toBe(("Edited Keep body @" + _hygiene_fixturePath("repo/old-shot.png") + " "))
  await retryFeedback()
  expect(capture).toHaveBeenCalledTimes(2)
  expect(dom.draft(id)).toBe(("Edited Keep body @" + _hygiene_fixturePath("repo/old-shot.png") + " @" + _hygiene_fixturePath("repo/new-shot.png") + " "))
  expect(failure()).toBeNull()
  expect(useAppStore.getState().error).toBeNull()
})
it('a late old-target capture error cannot overwrite the current target error or create an old Retry', async () => {
  let reject!: (error: Error) => void
  const capture = vi.spyOn(api.ui, 'captureScreenshot').mockImplementationOnce(() => new Promise((_yes, no) => { reject = no }))
    .mockRejectedValueOnce(new Error('Current target capture failed'))
  await twoProviderLauncher()
  await dom.click('[aria-label="Capture a screen region"]')
  await selectClaude()
  await dom.click('[aria-label="Capture a screen region"]')
  expect(capture).toHaveBeenCalledTimes(2)
  expect(failure()?.textContent).toContain('Current target capture failed')
  await act(async () => reject(new Error('Old capture failed late')))
  expect(failure()?.textContent).toContain('Current target capture failed')
  expect(dom.draft('region')).toBe('Launch draft')
})
it('the real Main native owner reports unknown locally and preserves typing until an explicit retry', async () => {
  const { ScreenCapture } = await import('../src/main/screen-capture')
  const unknown = Object.assign(new Error('The original capture result is unknown. Keep this draft and inspect the original selection.'), {
    code: 'operation_unknown', operation: { operationId: 'original-native-capture', instanceId: 'original-native-instance' }
  })
  const native = { captureScreenshot: vi.fn().mockRejectedValueOnce(unknown).mockResolvedValueOnce({ state: 'cancelled' }), writeClipboardImage: vi.fn() }
  const { presentSelection } = await import('./capture-surface.fixture')
  const captureOwner = new ScreenCapture({ home: _hygiene_fixturePath("home"), native: () => native, appActive: () => true, edit: vi.fn(), present: presentSelection(() => native.captureScreenshot()), reportIssue: vi.fn() })
  vi.spyOn(api.ui, 'captureScreenshot').mockImplementation(() => captureOwner.capture(true))
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await act(async () => useAppStore.getState().setAgentComposerDraft('agent-1', ("Kept body @" + _hygiene_fixturePath("repo/old.png") + " ")))
  await dom.click('.composer-tool--mode')
  await dom.click('[aria-label="Capture a screen region"]')
  expect(failure()?.textContent).toContain('original capture result is unknown')
  expect(native.captureScreenshot).toHaveBeenCalledTimes(1)
  expect(dom.draft()).toBe(("Kept body @" + _hygiene_fixturePath("repo/old.png") + " "))
  const editor = dom.container.querySelector<HTMLElement & { editor: Editor }>('.tiptap')!.editor
  expect(editor.isEditable).toBe(true)
  await act(async () => editor.commands.insertContentAt(1, 'Still typing '))
  expect(native.captureScreenshot).toHaveBeenCalledTimes(1)
  await retryFeedback()
  expect(native.captureScreenshot).toHaveBeenCalledTimes(2)
  expect(dom.draft()).toBe(("Still typing Kept body @" + _hygiene_fixturePath("repo/old.png") + " "))
  expect(failure()).toBeNull()
  expect(useAppStore.getState().error).toBeNull()
})

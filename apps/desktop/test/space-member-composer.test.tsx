// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { tmpdir } from 'node:os'
vi.mock('electron',()=>({app:{getPath:()=>tmpdir()}}))
import { createSpaceSessionsFixture } from '../../../packages/core/test/helpers/space-session-fixture'
import { readSpaceSnapshot } from '../../../packages/core/src/space-authority-stream'
import { FileUploadOwner } from '../../host/src/file-upload-owner'
import { encodeSelectedImageReference, expandComposerInput } from '@agentmux/client-ui/composer-semantic-reference'
import { fileUploadRevision } from '@agentmux/core/files'
import { sourceMemberImageRetention } from '../src/renderer/src/lib/source-member-tools'
import { sourceComposerInputReading, sourceConversationPort } from '../src/renderer/src/lib/focus-source-conversation'
import { DEFAULT_CONFIG } from '../src/main/config-store'
import { spaceMountTransport } from './helpers/space-mount-fixture'
import { composerDOM, composerSession } from './helpers/composer-dom-fixture'
import { api } from '../src/renderer/src/lib/api'
import { consumeOriginalMemberInputReceipt, handoffOriginalMemberComposerInput, inspectOriginalMemberReceipts, useAppStore } from '../src/renderer/src/store'
import { spaceMountKey, type SpaceMountMemberTarget } from '../src/shared/space-mount'
import { AgentSessionComposer } from '../src/renderer/src/components/AgentSessionComposer'
import { originalSourceInputOwnerKey } from '../src/renderer/src/lib/original-space-navigation'
import { RuntimeController } from '../src/main/runtime-controller'
import { promptCarrierTerminal, promptCarrierWaiting } from './helpers/prompt-carrier-receipt'
import { SourceComposerRecovery } from '../src/renderer/src/components/SourceComposerRecovery'
import { WORKBENCH_USER_STATE_KEY } from '../src/renderer/src/lib/workbench-user-storage'

const dom=composerDOM(),cleanup:Array<()=>unknown|Promise<unknown>>=[]
afterEach(async()=>{for(const close of cleanup.splice(0).reverse())await close()})
async function fixture(){
 const f=await createSpaceSessionsFixture(cleanup, undefined, directory => new FileUploadOwner(directory)),sid='original-composer'
 const session=await f.d.put(sid),admitted=await f.admit('D-in-B',f.d.owner.runtimeId,sid,'original-composer-create')
 const main=spaceMountTransport(cleanup,[{id:'original-b-route',carrier:{forwardRpc:f.b.rpc.call.bind(f.b.rpc),subscribeRpc:f.b.rpc.subscribe.bind(f.b.rpc)}}],structuredClone(DEFAULT_CONFIG))
 const target:SpaceMountMemberTarget={hostId:'original-b-route',target:{reference:f.reference,regionId:admitted.address.regionId,runtimeId:f.d.owner.runtimeId,agentSessionId:sid,expectedRun:session.run}}
 vi.spyOn(api.spaceMounts,'member').mockImplementation(main.api.member)
 const surface=await main.api.member(target,()=>{});cleanup.push(()=>surface.dispose())
 const key=spaceMountKey(f.reference),tabId=admitted.address.tabId,zoneId=admitted.address.zoneId
 if(!zoneId)throw Error('Expected the admitted original Zone')
 if(!tabId)throw Error('Expected the admitted original Tab')
 useAppStore.getState().mountSpace({hostId:target.hostId,reference:f.reference,zoneId,workspaceId:'original-b-project'})
 return{...f,main,zoneId,session,target,surface,key,tabId}
}

async function mountedComposer(text: string) {
  cleanup.push(await useAppStore.getState().initialize())
  const instance = await fixture()
  const { target, main, session, b, d } = instance
  const member = { ...target, target: { ...target.target, expectedAdmission: { kind: 'creation' as const, operationId: 'original-composer-create' } } }
  const owner = originalSourceInputOwnerKey(member.target.runtimeId, member.target.agentSessionId)
  const surface = await main.api.member(member, () => {})
  cleanup.push(() => surface.dispose())
  const original = await surface.call('read', {})
  if (original.kind !== 'agent') throw Error('Expected original Agent')
  const runtime = main.runtime
  Object.assign(runtime, { hostOperations: new Map() })
  const submit = vi.spyOn(api.sessions, 'submitPrompt').mockImplementation((route, prompt, operationId, condition, choice, human, note, channel, _continuation, _pmo, _dispatch, capture, images) =>
    runtime.submitPrompt(route, prompt, operationId, condition, undefined, choice, human, note, channel, capture, images))
  vi.spyOn(api.sessions, 'inspectInput').mockImplementation((route, key, adoption) => runtime.inspectInput(route, key, adoption))
  const local = composerSession(member.target.agentSessionId)
  await b.put(local.id, 1, session.run.runId)
  useAppStore.setState({ config: { ...DEFAULT_CONFIG, messageToolInitialLayout: 'two-line' },
    sessions: [{ ...local, control: { ...local.control, run: session.run } }],
    agentComposerDrafts: { [owner]: text, [local.id]: 'Local namesake draft' } })
  const observer = vi.spyOn(b.core, 'submitAgentPrompt')
  vi.spyOn(d.core, 'connect').mockResolvedValue()
  const delivery = vi.spyOn(d.core, 'submitAgentPrompt')
  const calls = vi.spyOn(api.spaceMounts, 'call').mockImplementation(main.api.call)
  const retainImage = sourceMemberImageRetention(main.api, member, surface)
  const render = (state: 'working' | 'done', question?: string) => dom.render(<AgentSessionComposer
    sessionId={owner} visible source={{ target: member, retainImage, session: { ...original,
      status: { ...original.status, state, source: 'native-hook' },
      ...(question ? { pendingInteraction: { kind: 'permission', id: question, agentSessionId: local.id,
        title: 'Allow command?', options: [{ id: 'allow', label: 'Allow', kind: 'allow-once' }],
        evidence: { source: 'native-hook', observedAt: 2, run: session.run, hookReceiptId: question } } } : {}) } }}
    pendingLayout={{ boundaryRef: { current: null }, readOverlapTop: () => undefined, subscribe: () => () => {} }} />)
  const queue = () => useAppStore.getState().agentSteerQueues[owner] ?? []
  async function enter(question?: string) {
    await render('working', question)
    await dom.press('Enter')
    const entry = queue()[0]!
    expect(entry).toMatchObject({ originalMember: member, text, promptCondition: null })
    expect(entry.directInputBinding).toBeUndefined()
    expect(entry.execution).toBeUndefined()
    expect(dom.draft(owner) ?? '').toBe('')
    expect(dom.draft(local.id)).toBe('Local namesake draft')
    expect(submit).not.toHaveBeenCalled()
    return entry
  }
  async function replaceRun(admission?: string) {
    const replacement = await d.put(local.id, 2, 'next-member-run')
    const next = { ...member, target: { ...member.target, expectedRun: replacement.run } }
    const reader = await main.api.member(next, () => {})
    cleanup.push(() => reader.dispose())
    const session = await reader.call('read', {})
    const shown = admission ? { ...next, target: { ...next.target, expectedAdmission: { kind: 'creation' as const, operationId: admission } } } : next
    await dom.render(<AgentSessionComposer sessionId={owner} visible source={{ target: shown, session }}
      pendingLayout={{ boundaryRef: { current: null }, readOverlapTop: () => undefined, subscribe: () => () => {} }} />)
    return next
  }
  return { ...instance, surface, calls, original, member, owner, submit, render, enter, queue, observer, delivery, replaceRun }
}

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64')

it('member review retains a fresh completion arriving while the previous submission is in flight', async () => {
  const { enter, owner, render, queue, submit, member, original } = await mountedComposer('Head in flight')
  const first = await enter()
  expect(useAppStore.getState().enqueueAgentSteer(owner, 'Queued tail', undefined, 'queued-tail', 'manual', undefined,
    { originalMember: member, originalSession: original })).toBe(true)
  let release!: () => void
  const delayed = new Promise<void>(resolve => { release = resolve })
  submit.mockImplementationOnce(() => delayed).mockResolvedValue(undefined)
  try {
    await render('done')
    await vi.waitFor(() => expect(submit).toHaveBeenCalledOnce())
    await render('working')
    await render('done')
    expect(submit).toHaveBeenCalledOnce()
  } finally { release() }
  await vi.waitFor(() => expect(useAppStore.getState().agentSteerInFlight[owner]).toBeUndefined())
  expect(submit.mock.calls.map(call => call[2])).toEqual([first.operationId, 'queued-tail'])
  expect(queue()).toHaveLength(0)
})

it('member review allows only an explicit fresh selection to follow a new Run of the same admission', async () => {
  const { enter, owner, submit, queue, member, replaceRun, observer, delivery } = await mountedComposer('Send after reattach')
  const entry = await enter()
  await replaceRun('unrelated-admission')
  await act(async () => { await expect(useAppStore.getState().sendQueuedAgentSteer(owner, entry.operationId)).rejects.toThrow() })
  expect(queue()[0]?.originalMember).toEqual(member)
  expect(submit).not.toHaveBeenCalled()
  const next = await replaceRun()
  await useAppStore.getState().flushAgentSteerQueue(owner)
  expect(submit).not.toHaveBeenCalled()
  expect(queue()[0]?.originalMember).toEqual(member)
  await act(async () => { await useAppStore.getState().sendQueuedAgentSteer(owner, entry.operationId) })
  expect(submit).toHaveBeenCalledOnce()
  expect(submit.mock.calls[0]![0]).toEqual({ kind: 'space-member-target', target: next })
  expect(delivery.mock.calls[0]![0]).toMatchObject({ expectedRun: next.target.expectedRun, operationId: entry.operationId, prompt: entry.text })
  expect(queue()[0]?.inputReceipt?.key.expectedRun).toEqual(next.target.expectedRun)
  expect(observer).not.toHaveBeenCalled()
})

it.each(['push', 'reconnect', 'manual'] as const)('member review settles a lost conditional submission only by its frozen key on %s', async mode => {
  const { enter, owner, render, queue, submit, member, replaceRun, main, d, b } = await mountedComposer('Lost reply ' + mode)
  const entry = await enter()
  submit.mockRejectedValue(new Error('Lost original conditional response'))
  const inspect = vi.spyOn(api.sessions, 'inspectSubmission').mockImplementation((route, key) => main.runtime.inspectSubmission(route, key))
  const recordRead = vi.spyOn(d.core, 'inspectAgentPromptSubmission').mockResolvedValue(null)
  const localRead = vi.spyOn(b.core, 'inspectAgentPromptSubmission')
  await render('done')
  await vi.waitFor(() => expect(queue()[0]?.awaitingExplicitSend).toBe(true))
  const receipt = promptCarrierTerminal(member.target.agentSessionId, member.target.expectedRun.runId, entry.operationId, entry.text)
  const frozen = queue()[0]!.promptCondition!
  expect(frozen.expectedRun).toEqual(member.target.expectedRun)
  expect(queue()[0]?.directInputBinding).toBeUndefined()
  const other = { ...member, target: { ...member.target, expectedAdmission: { kind: 'creation' as const, operationId: 'other-creation' } } }
  consumeOriginalMemberInputReceipt(other, receipt)
  await inspectOriginalMemberReceipts(other, new AbortController().signal)
  expect(queue()[0]?.archived).toBeUndefined()
  expect(inspect).not.toHaveBeenCalled()
  const record = receipt.admission!
  if (record.admission?.intent) record.admission.intent.admissionIntent = { kind: 'exact-condition', condition: frozen }
  if (mode === 'push') {
    const current = await replaceRun()
    await act(async () => consumeOriginalMemberInputReceipt(current, receipt))
    expect(queue()[0]).toMatchObject({ archived: true, inputReceipt: { key: receipt.key } })
  } else {
    const target = await replaceRun()
    const retry = () => useAppStore.getState().sendQueuedAgentSteer(owner, entry.operationId)
    await act(async () => { await expect(retry()).resolves.toBe('unconfirmed') })
    expect(queue()[0]).toMatchObject({ originalMember: member, promptCondition: frozen })
    inspect.mockResolvedValueOnce({ ...record, run: target.target.expectedRun })
    await act(async () => { await expect(retry()).rejects.toMatchObject({ code: 'CONTROL_REQUEST_CONFLICT' }) })
    expect(queue()[0]?.originalMember).toEqual(member)
    recordRead.mockResolvedValue(record)
    await act(async () => {
      if (mode === 'manual') await expect(retry()).resolves.toBe('submitted')
      else await inspectOriginalMemberReceipts(target, new AbortController().signal)
    })
    expect(inspect).toHaveBeenLastCalledWith({ kind: 'space-member-target', target: member }, receipt.key)
    expect(recordRead).toHaveBeenCalledWith(receipt.key)
  }
  expect(localRead).not.toHaveBeenCalled()
  expect(queue().filter(item => !item.archived)).toHaveLength(0)
  expect(submit).toHaveBeenCalledOnce()
})

it('member review moves a saved image to the exact draft only after the original generation stopped', async () => {
  const { owner, original, member, replaceRun, queue, submit } = await mountedComposer('Keep my draft')
  const upload = { hostId: 'local', agentSessionId: member.target.agentSessionId, expectedRun: original.control.run,
    operationId: 'recover-original-selection', name: 'image', mimeType: 'image/png', byteLength: png.length, revision: fileUploadRevision(png) }
  const draft = 'Before ' + encodeSelectedImageReference('[Selected image]', upload) + ' after'
  const { text, inputImages } = expandComposerInput(draft)
  const operationId = 'image-recovery'
  const waiting = promptCarrierWaiting(upload.agentSessionId, original.control.run.runId, operationId)
  const { ref } = waiting
  useAppStore.setState({ agentSteerQueues: { [owner]: [{ operationId, text, inputImages, originalMember: member, origin: 'manual',
    runId: ref.key.expectedRun.runId, status: 'deferred', promptCondition: null, inputIntakeStarted: true, directInputControl: original.control,
    directInputBinding: { expectedRun: original.control.run, admissionIntent: { kind: 'session-conversation' } },
    inputReceipt: { ...waiting, observation: 'rejoin-needed', control: { ref, state: 'enabled', at: 1,
      waiting: { phase: 'input-environment', reason: 'original-input-unconfirmed', wake: 'explicit-rejoin',
        failure: { name: 'AgentMuxError', code: 'AGENT_PROMPT_IMAGE_UNAVAILABLE', message: 'Unavailable image', detail: '1',
          controlFailure: { disposition: 'not_applied', confirmedInputBytes: 0 } } } } } }] } })
  const next = await replaceRun()
  const move = () => useAppStore.getState().moveQueuedAgentSteerToDraft(owner, operationId, text, next.target.expectedRun.runId, undefined, ref)
  const stop = vi.spyOn(api.sessions, 'stopInputWaiting').mockRejectedValueOnce(Error('Missing stop acknowledgement'))
    .mockImplementation(async (_route, selected, cancelOperationId) => {
      useAppStore.getState().setAgentComposerDraft(owner, 'Latest draft')
      return { ref: selected, cancelOperationId, outcome: 'stopped-before-dispatch', at: 2 }
    })
  vi.mocked(api.sessions.inspectInput).mockResolvedValue({ ...waiting, status: 'stopped', observation: 'closed',
    control: { ref, state: 'stopped-before-dispatch', at: 2 } })
  await expect(useAppStore.getState().moveQueuedAgentSteerToDraft(owner, operationId, text, next.target.expectedRun.runId,
    undefined, { ...ref, waitGeneration: ref.waitGeneration + 1 })).rejects.toMatchObject({ code: 'STALE_AGENT_SESSION' })
  expect(stop).not.toHaveBeenCalled()
  const card = document.querySelector('.composer-pending__card')!
  await act(async () => card.querySelector<HTMLButtonElement>('.composer-pending__disclosure')!.click())
  const recover = card.querySelector<HTMLButtonElement>('.composer-pending__recover')
  expect(recover).not.toBeNull()
  await act(async () => recover!.click())
  expect(dom.draft(owner)).toBe('Keep my draft')
  expect(queue()[0]?.archived).toBeUndefined()
  await act(async () => { await move(); await move() })
  expect(stop).toHaveBeenCalledTimes(2)
  expect(stop.mock.calls[0]).toEqual([{ kind: 'space-member-target', target: member }, ref, expect.any(String)])
  expect(stop.mock.calls[1]).toEqual(stop.mock.calls[0])
  expect(queue()[0]).toMatchObject({ archived: true, movedToDraft: true, originalMember: member })
  const restored = expandComposerInput(dom.draft(owner)!)
  expect(restored.text).toBe('Latest draft\n\n' + text)
  expect(restored.inputImages[0]?.upload).toEqual(upload)
  expect(restored.inputImages[0]?.start).toBe('Latest draft\n\nBefore '.length)
  expect(dom.draft(upload.agentSessionId)).toBe('Local namesake draft')
  expect(submit).not.toHaveBeenCalled()
})

it.each(['check', 'stop', 'rejoin'] as const)('routes a journal-only %s to the original member wait, including its prior Run', async action => {
  const { member, owner, original, main, d, b, queue, submit } = await mountedComposer('Leave this member draft alone')
  const runtime = main.runtime
  const route = { kind: 'space-member-target' as const, target: member }
  const saved = await runtime.submitPrompt(route, 'Member journal input', 'journal-original', {
    expectedRun: member.target.expectedRun, admissionIntent: { kind: 'manual-actor' }
  }, undefined, { execution: 'immediate' }, true)
  if (!saved || !('ref' in saved)) throw Error('Expected original Core waiting receipt')
  const { expectedRun: _run, ...identity } = member.target
  const reading = await main.api.reading({ hostId: member.hostId, target: { ...identity, kind: 'conversation' } }, () => {})
  cleanup.push(() => reading.dispose())
  const lifetime = new AbortController()
  cleanup.push(() => lifetime.abort())
  const port = sourceConversationPort(reading, identity.agentSessionId, new Map(), lifetime.signal)
  const inputReading = sourceComposerInputReading(reading, port, identity.agentSessionId, reading.initial.id)
  const later = { runId: 'later-member-run' }
  const current = { ...member, target: { ...member.target, expectedRun: later } }
  const wrong = [vi.spyOn(b.core, 'inspectAgentInput'), vi.spyOn(b.core, 'stopAgentInputWaiting'), vi.spyOn(b.core, 'rejoinAgentInputWaiting')]
  const inspect = vi.mocked(api.sessions.inspectInput)
  const stop = vi.spyOn(api.sessions, 'stopInputWaiting').mockImplementation((control, ref, operationId) => runtime.stopInputWaiting(control, ref, operationId))
  const rejoin = vi.spyOn(api.sessions, 'rejoinInputWaiting').mockImplementation((control, ref, scope) => runtime.rejoinInputWaiting(control, ref, scope))
  const originalStop = vi.spyOn(d.core, 'stopAgentInputWaiting')
  const originalRejoin = vi.spyOn(d.core, 'rejoinAgentInputWaiting')
  const originalInspect = vi.spyOn(d.core, 'inspectAgentInput')
  await dom.render(<AgentSessionComposer sessionId={owner} visible source={{ target: current, inputReading,
    session: { ...original, control: { ...original.control, run: later } } }}
    pendingLayout={{ boundaryRef: { current: null }, readOverlapTop: () => undefined, subscribe: () => () => {} }} />)
  const panel = dom.container.querySelector<HTMLElement>('.composer-mailbox')!
  const event = new Event('toggle')
  Object.defineProperty(event, 'newState', { value: 'open' })
  await act(async () => { panel.dispatchEvent(event) })
  await dom.click('[id$="-user-tab"]')
  await vi.waitFor(() => expect(panel.querySelector('[data-input-mailbox-key]')?.textContent).toContain('Member journal input'))
  await dom.click('[data-input-mailbox-key] .composer-mailbox__row')
  const disclosure = panel.querySelector<HTMLDetailsElement>('.composer-mailbox__detail .message-delivery-disclosure')!
  await act(async () => { disclosure.open = true; disclosure.dispatchEvent(new Event('toggle')) })
  expect(queue()).toHaveLength(0)
  expect(stop).not.toHaveBeenCalled()
  expect(rejoin).not.toHaveBeenCalled()
  await dom.click(`[data-input-wait-action="${action}"]`)
  if (action === 'stop') {
    expect(stop).toHaveBeenCalledExactlyOnceWith(route, saved.ref, expect.any(String))
    await vi.waitFor(() => expect(panel.querySelector('[data-input-stop-outcome]')).not.toBeNull())
    expect(originalStop.mock.calls[0]?.[0]).toEqual({ ref: saved.ref, cancelOperationId: stop.mock.calls[0]![2] })
  } else if (action === 'rejoin') {
    expect(rejoin).toHaveBeenCalledExactlyOnceWith(route, saved.ref, 'wake-only')
    await vi.waitFor(() => expect(originalRejoin.mock.calls[0]?.[0]).toEqual({ ref: saved.ref, scope: 'wake-only' }))
  } else {
    expect(inspect).toHaveBeenCalledExactlyOnceWith(route, saved.key)
    await vi.waitFor(() => expect(originalInspect).toHaveBeenCalledWith({ key: saved.key }))
  }
  for (const method of wrong) expect(method).not.toHaveBeenCalled()
  expect(submit).not.toHaveBeenCalled()
  expect(dom.draft(owner)).toBe('Leave this member draft alone')
})

const secondPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64')
async function pasteMemberImage(owner: string, bytes: Uint8Array, count: number) {
  const file = new File([new Uint8Array(bytes)], 'selection.png', { type: 'image/png' })
  const event = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', { value: { files: [file], types: ['Files'], getData: () => '',
    items: [{ kind: 'file', type: file.type, getAsFile: () => file }] } })
  await act(async () => { dom.editor().dispatchEvent(event) })
  await vi.waitFor(() => expect(expandComposerInput(dom.draft(owner) ?? '').inputImages).toHaveLength(count))
  return expandComposerInput(dom.draft(owner)!)
}

it.each([0, 1])('retains the other member image after removing node %s from a pending message', async removed => {
  const { render, owner, member, queue, submit, observer, delivery, d } = await mountedComposer('Inspect pair ' + removed)
  vi.spyOn(api.ui, 'savePastedImage').mockResolvedValue('preview-only.png')
  await render('working')
  await pasteMemberImage(owner, png, 1)
  const pair = await pasteMemberImage(owner, secondPng, 2)
  const expected = pair.inputImages[1 - removed]!
  expect(pair.inputImages.map(image => image.upload.revision)).toEqual([fileUploadRevision(png), fileUploadRevision(secondPng)])
  await dom.press('Enter')
  const original = queue()[0]!
  expect(original).toMatchObject({ originalMember: member, text: pair.text, inputImages: pair.inputImages, promptCondition: null })
  const card = document.querySelector<HTMLElement>('.composer-pending [data-operation-id="' + original.operationId + '"]')!
  const click = (selector: string) => act(async () => card.querySelector<HTMLButtonElement>(selector)!.click())
  await click('[aria-label="编辑这条待发消息"]')
  const editor = card.querySelector<HTMLElement>('[aria-label="编辑待发消息"]')!
  const images = () => editor.querySelectorAll<HTMLButtonElement>('.composer-image__remove')
  expect(images()).toHaveLength(2)
  expect(editor.innerHTML).not.toContain('operationId')
  const save = card.querySelector<HTMLButtonElement>('[aria-label="保存待发消息"]')!
  await act(async () => { editor.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })) })
  await dom.press('Escape', { isComposing: true }, editor)
  expect(save.disabled).toBe(true)
  await act(async () => { editor.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })) })
  expect(save.disabled).toBe(false)
  await act(async () => images()[removed]!.click())
  expect(images()).toHaveLength(1)
  expect(document.activeElement).toBe(editor)
  const rich = (editor as HTMLElement & { editor: import('@tiptap/core').Editor }).editor
  await act(async () => { rich.commands.undo() })
  expect(images()).toHaveLength(2)
  await act(async () => { rich.commands.redo() })
  expect(images()).toHaveLength(1)
  await click('[aria-label="保存待发消息"]')
  expect(document.activeElement).toBe(card)
  const saved = queue()[0]!
  expect(saved.text).not.toContain('agentmux-image:')
  expect(saved.text.match(/\[Selected image\]/g)).toHaveLength(1)
  expect(saved.inputImages?.map(image => image.upload)).toEqual([expected.upload])
  expect(submit).not.toHaveBeenCalled()
  const send = vi.spyOn(useAppStore.getState(), 'sendQueuedAgentSteer')
  await click('.composer-pending__send')
  expect(send).toHaveBeenCalledWith(owner, original.operationId)
  await act(async () => { await send.mock.results[0]!.value })
  expect(queue()[0]?.inputReceipt?.key).toBeDefined()
  expect(submit.mock.calls[0]![0]).toEqual({ kind: 'space-member-target', target: member })
  expect(delivery).toHaveBeenCalledOnce()
  expect(delivery.mock.calls[0]![0]).toMatchObject({ operationId: original.operationId, prompt: saved.text, inputImages: saved.inputImages })
  const key = queue()[0]!.inputReceipt!.key
  const bytes = removed === 0 ? secondPng : png
  expect(await d.core.readAgentInputResource({ key, index: 0, revision: expected.upload.revision, maxBytes: bytes.length }))
    .toMatchObject({ status: 'available', dataBase64: bytes.toString('base64') })
  expect(observer).not.toHaveBeenCalled()
})

it('keeps ambiguous text-only edits and stale image edits out of the original pending member message', async () => {
  const { render, owner, queue, submit } = await mountedComposer('Read two images')
  vi.spyOn(api.ui, 'savePastedImage').mockResolvedValue('preview-only.png')
  await render('working')
  const single = await pasteMemberImage(owner, png, 1)
  const pair = await pasteMemberImage(owner, secondPng, 2)
  await dom.press('Enter')
  const original = queue()[0]!
  const edit = useAppStore.getState().editQueuedAgentSteer
  expect(() => edit(owner, original.operationId, pair.text, single.text)).toThrow('which image to keep')
  const foreign = { ...single.inputImages[0]!, upload: { ...single.inputImages[0]!.upload, operationId: 'other-upload' } }
  expect(() => edit(owner, original.operationId, pair.text, single.text, { expected: pair.inputImages, next: [foreign] })).toThrow('not in the original')
  expect(queue()[0]).toBe(original)
  const reversed = pair.inputImages.map((image, index) => ({ ...image, upload: pair.inputImages[1 - index]!.upload }))
  await act(async () => edit(owner, original.operationId, pair.text, pair.text, { expected: pair.inputImages, next: reversed }))
  expect(() => edit(owner, original.operationId, pair.text, single.text, { expected: pair.inputImages, next: single.inputImages })).toThrow('changed while')
  expect(queue()[0]?.inputImages).toEqual(reversed)
  // Replacing the other node with an identical typed label preserves the body, but not its upload.
  const mixed = reversed.slice(0, 1)
  await act(async () => edit(owner, original.operationId, pair.text, pair.text, { expected: reversed, next: mixed }))
  expect(() => edit(owner, original.operationId, pair.text, single.text)).toThrow('which image to keep')
  expect(queue()[0]?.inputImages).toEqual(mixed)
  await act(async () => edit(owner, original.operationId, pair.text, 'Updated ' + pair.text))
  expect(queue()[0]?.inputImages?.map(image => image.upload)).toEqual([mixed[0]!.upload])
  expect(submit).not.toHaveBeenCalled()
})

it.each(['send', 'queue'])('distinguishes two member image uploads with the same display text on rapid %s', async mode => {
  const { render, owner, queue, observer, delivery } = await mountedComposer('')
  vi.spyOn(api.ui, 'savePastedImage').mockResolvedValue('preview-only.png')
  await render(mode === 'queue' ? 'working' : 'done')
  const first = await pasteMemberImage(owner, png, 1)
  // Keep only the submit clock fixed across RPC and rendering delays.
  const clock = vi.spyOn(performance, 'now').mockReturnValue(performance.now())
  const send = () => mode === 'queue' ? dom.press('Enter') : dom.click('.composer-send')
  await send()
  if (mode === 'send') await vi.waitFor(() => expect(queue()[0]?.inputReceipt?.key).toBeDefined())
  const second = await pasteMemberImage(owner, secondPng, 1)
  const draft = dom.draft(owner)!
  expect(second.text).toBe(first.text)
  await send()
  expect(dom.draft(owner) ?? '').toBe('')
  expect(queue().map(entry => entry.inputImages?.[0]?.upload.revision)).toEqual([fileUploadRevision(png), fileUploadRevision(secondPng)])
  if (mode === 'send') {
    await vi.waitFor(() => expect(queue()[1]?.inputReceipt?.key).toBeDefined())
    expect(delivery.mock.calls.map(call => call[0].inputImages?.[0]?.upload.revision)).toEqual([fileUploadRevision(png), fileUploadRevision(secondPng)])
  } else expect(delivery).not.toHaveBeenCalled()
  await act(async () => useAppStore.getState().setAgentComposerDraft(owner, draft))
  await send()
  expect(dom.draft(owner)).toBe(draft)
  expect(queue()).toHaveLength(2)
  expect(observer).not.toHaveBeenCalled()
  clock.mockRestore()
})

it('delivers the pasted bytes and original upload span only to the execution member', async () => {
  const { render, member, original, owner, observer, delivery, queue, surface, d } = await mountedComposer('Inspect my selection')
  vi.spyOn(api.ui, 'savePastedImage').mockResolvedValue('preview-only.png')
  const localUpload = vi.spyOn(api.ui, 'retainInputImage')
  await render('done')
  const { text, inputImages } = await pasteMemberImage(owner, png, 1)
  const image = inputImages[0]!
  expect(text.slice(image.start, image.end)).toBe('[Selected image]')
  expect(text).not.toContain('preview-only.png')
  expect(image.upload).toMatchObject({ agentSessionId: member.target.agentSessionId, hostId: 'local',
    expectedRun: original.control.run, revision: fileUploadRevision(png) })
  expect(await surface.call('file.upload.inspect', image.upload)).toMatchObject({ ...image.upload, status: 'uploaded' })
  expect(delivery).not.toHaveBeenCalled()
  await dom.click('.composer-send')
  await vi.waitFor(() => expect(queue()[0]?.inputReceipt?.key).toBeDefined())
  const key = queue()[0]!.inputReceipt!.key
  expect(delivery).toHaveBeenCalledOnce()
  expect(delivery.mock.calls[0]![0]).toMatchObject({ prompt: text, expectedRun: image.upload.expectedRun, inputImages })
  expect(await d.core.readAgentInputResource({ key, index: 0, revision: image.upload.revision, maxBytes: png.length }))
    .toMatchObject({ status: 'available', dataBase64: png.toString('base64') })
  expect(observer).not.toHaveBeenCalled()
  expect(localUpload).not.toHaveBeenCalled()
  expect(dom.draft(owner) ?? '').toBe('')
})

it.each(['observer', 'other-session'] as const)('keeps an image draft with an upload belonging to %s', async wrong => {
  const { owner, member, render, queue, submit } = await mountedComposer('')
  const image = encodeSelectedImageReference('[Selected image]', {
    hostId: wrong === 'observer' ? member.hostId : 'local',
    agentSessionId: wrong === 'other-session' ? 'other-agent' : member.target.agentSessionId,
    expectedRun: member.target.expectedRun, operationId: 'wrong-image', name: 'image', mimeType: 'image/png',
    byteLength: png.length, revision: fileUploadRevision(png)
  })
  useAppStore.getState().setAgentComposerDraft(owner, image)
  await render('done')
  await dom.click('.composer-send')
  expect(dom.draft(owner)).toBe(image)
  expect(queue()).toHaveLength(0)
  expect(submit).not.toHaveBeenCalled()
})

function trackConditionReader(runtime: RuntimeController) {
  const released = vi.fn()
  const open = runtime.openMountedSpaceMember.bind(runtime)
  vi.spyOn(runtime, 'openMountedSpaceMember').mockImplementation(async (...args) => {
    const surface = await open(...args)
    return { ...surface, async dispose() { await surface.dispose(); released() } }
  })
  return released
}

it.each(['completion', 'interaction', 'manual'] as const)('consumes plain Enter once through the original member after %s', async mode => {
  const context = await mountedComposer('Original queued message ' + mode)
  const { enter, queue, render, member, owner, observer, submit, delivery, original, calls, d, main } = context
  const entry = await enter(mode === 'interaction' ? 'first-request' : undefined)
  const subscriptions = vi.spyOn(main.routes.get(member.hostId)!.client, 'subscribeRpc')
  const released = trackConditionReader(main.runtime)
  const status = vi.spyOn(d.core, 'statusAgent').mockResolvedValue({ run: { ...member.target.expectedRun, state: 'running' } } as never)
  if (mode === 'manual') {
    await act(async () => { await useAppStore.getState().sendQueuedAgentSteer(owner, entry.operationId) })
    expect(queue()[0]?.inputReceipt?.key).toMatchObject({ submissionId: entry.operationId, expectedRun: original.control.run })
    expect(status).not.toHaveBeenCalled()
  } else {
    delivery.mockResolvedValue(undefined)
    if (mode === 'interaction') {
      await render('done', 'second-request')
      await act(async () => { await useAppStore.getState().flushAgentSteerQueue(owner) })
      expect(submit).not.toHaveBeenCalled()
      expect(queue()[0]?.promptCondition).toBeNull()
    }
    await render('done')
    await vi.waitFor(() => expect(delivery, queue()[0]?.error).toHaveBeenCalledOnce())
    await vi.waitFor(() => expect(queue()).toHaveLength(0))
    expect(submit.mock.calls[0]![3]).toEqual({ expectedRun: original.control.run, afterSubmissionId: original.promptSubmissionPredecessor })
    expect(submit.mock.calls[0]![4]).not.toHaveProperty('allowUncertainTurn')
    expect(status).toHaveBeenCalledWith(member.target.agentSessionId)
    expect(calls.mock.calls.filter(([method]) => method === 'readMember')).toEqual([['readMember', member]])
    expect(subscriptions).not.toHaveBeenCalled()
    expect(released).toHaveBeenCalledOnce()
  }
  await act(async () => { await useAppStore.getState().flushAgentSteerQueue(owner) })
  expect(submit).toHaveBeenCalledOnce()
  expect(submit.mock.calls[0]![0]).toEqual({ kind: 'space-member-target', target: member })
  expect(delivery.mock.calls[0]![0]).toMatchObject({ agentSessionId: member.target.agentSessionId,
    expectedRun: original.control.run, operationId: entry.operationId, prompt: entry.text })
  expect(observer).not.toHaveBeenCalled()
  expect(d.inventory).not.toHaveBeenCalled()
})

it('drops only the new pre-dispatch condition if another interaction opens during checkpoint', async () => {
  const { enter, render, owner, queue, d, submit, delivery, original } = await mountedComposer('Wait for the new question')
  const entry = await enter()
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const checkpoint = vi.fn()
  vi.spyOn(api.ui, 'requestStorageFlush').mockImplementation(async () => {
    if (queue()[0]?.promptCondition) { checkpoint(); await gate }
  })
  try {
    await render('done')
    await vi.waitFor(() => expect(checkpoint).toHaveBeenCalled())
    expect(queue()[0]?.promptCondition).toMatchObject({ expectedRun: original.control.run })
    await render('done', 'another-question')
  } finally { release() }
  await vi.waitFor(() => expect(useAppStore.getState().agentSteerInFlight[owner]).toBeUndefined())
  expect(submit).not.toHaveBeenCalled()
  expect(queue()[0]).toMatchObject({ operationId: entry.operationId, promptCondition: null })
  vi.spyOn(d.core, 'statusAgent').mockResolvedValue({ run: { ...original.control.run, state: 'running' } } as never)
  delivery.mockResolvedValue(undefined)
  await render('done')
  await vi.waitFor(() => expect(queue()).toHaveLength(0))
  expect(submit).toHaveBeenCalledOnce()
})

it('retains the queued operation if the saved membership is removed before the next dispatch', async () => {
  const { enter, render, member, owner, b, tabId, reference, queue, observer, delivery, main } = await mountedComposer('Keep after revocation')
  const released = trackConditionReader(main.runtime)
  const entry = await enter()
  const snapshot = await readSpaceSnapshot(b.rpc, reference)
  await b.rpc.call('space.apply', { reference, expectedRevision: snapshot.revision,
    changes: { remove: { tabs: [tabId], regions: [member.target.regionId] } } })
  await render('done')
  await vi.waitFor(() => expect(queue()[0]).toMatchObject({ operationId: entry.operationId, originalMember: member,
    text: entry.text, awaitingExplicitSend: true, promptCondition: null, errorCode: 'SPACE_MEMBER_ADMISSION_UNCONFIRMED' }))
  expect(released).toHaveBeenCalledOnce()
  await act(async () => { await expect(useAppStore.getState().sendQueuedAgentSteer(owner, entry.operationId))
    .rejects.toMatchObject({ code: 'SPACE_MEMBER_ADMISSION_UNCONFIRMED' }) })
  expect(queue()[0]).toMatchObject({ operationId: entry.operationId, originalMember: member, text: entry.text })
  expect(observer).not.toHaveBeenCalled()
  expect(delivery).not.toHaveBeenCalled()
})
it('the shared document checkpoints the canonical copy before pruning old input, and a failed save can reenter without dispatch', async()=>{
 cleanup.push(await useAppStore.getState().initialize())
 const f=await fixture(),member={...f.target,target:{...f.target.target,expectedAdmission:{kind:'creation' as const,operationId:'original-composer-create'}}}
 const owner=originalSourceInputOwnerKey(member.target.runtimeId,member.target.agentSessionId),operationId='retained-source-operation'
 const original={target:member,request:{operationId,prompt:'Original unsent bytes 中',binding:{expectedRun:member.target.expectedRun,admissionIntent:{kind:'manual-actor' as const}}},
   submitted:true,response:promptCarrierWaiting(member.target.agentSessionId,member.target.expectedRun.runId,operationId)}
 const bucket=JSON.stringify([member.hostId,member.target.reference.runtimeId,member.target.reference.spaceId,member.target.regionId,member.target.runtimeId,member.target.agentSessionId])
 useAppStore.setState(state=>({mountedSpaceInputs:{...state.mountedSpaceInputs as Record<string,unknown>,[f.key]:{target:{hostId:member.hostId,reference:member.target.reference,zoneId:f.zoneId,workspaceId:'original-b-project'},drafts:{},memberInputs:{[bucket]:{[operationId]:original}}}}}))
 const submit=vi.spyOn(api.sessions,'submitPrompt'),nativeSet=window.localStorage.setItem.bind(window.localStorage)
 const save=vi.spyOn(window.localStorage,'setItem').mockImplementationOnce(()=>{throw Error('Original document write failed')})
 await expect(handoffOriginalMemberComposerInput(member,f.tabId)).rejects.toThrow('Original document write failed')
 expect((useAppStore.getState().mountedSpaceInputs as any)[f.key]?.memberInputs?.[bucket]?.[operationId]).toEqual(original)
 expect(useAppStore.getState().agentSteerQueues[owner]).toHaveLength(1)
 const copies:Array<any>=[]
 save.mockImplementation((name,value)=>{if(name===WORKBENCH_USER_STATE_KEY)copies.push(JSON.parse(value).state);nativeSet(name,value)})
 await handoffOriginalMemberComposerInput(member,f.tabId)
 expect(copies.some(state=>state.agentSteerQueues?.[owner]?.[0]?.operationId===operationId&&state.mountedSpaceInputs?.[f.key]?.memberInputs?.[bucket]?.[operationId])).toBe(true)
 expect(copies.at(-1).mountedSpaceInputs[f.key]).not.toHaveProperty('memberInputs')
 expect(useAppStore.getState().agentSteerQueues[owner]).toHaveLength(1)
 expect(useAppStore.getState().agentSteerQueues[owner]![0]).toMatchObject({awaitingExplicitSend:true,inputReceipt:original.response,recoveredSourceInput:original})
 const hosts=new Map([['original-b-route',{client:{forwardRpc:f.b.rpc.call.bind(f.b.rpc),subscribeRpc:f.b.rpc.subscribe.bind(f.b.rpc)}}]])
 const runtime=Object.assign(Object.create(RuntimeController.prototype),{hosts,hostOperations:new Map(),hostReconfigurationReservations:new Set()}) as RuntimeController
 vi.spyOn(api.sessions,'inspectInput').mockImplementation((route,key)=>runtime.inspectInput(route,key))
 const inspected=vi.spyOn(f.d.core,'inspectAgentInput').mockResolvedValue(null)
 await expect(useAppStore.getState().sendQueuedAgentSteer(owner,operationId)).rejects.toMatchObject({code:'AGENT_PROMPT_INPUT_UNCONFIRMED'})
 expect(inspected).toHaveBeenCalledWith({key:original.response.key})
 expect(submit).not.toHaveBeenCalled()
 // A failed read must not turn an original known-unsent request into unknown dispatch.
 const unsent={target:member,request:{...original.request,operationId:'known-unsent-operation'},submitted:false}
 useAppStore.setState(state=>({mountedSpaceInputs:{...state.mountedSpaceInputs as Record<string,unknown>,[f.key]:{
   ...(state.mountedSpaceInputs as any)[f.key],memberInputs:{[bucket]:{[unsent.request.operationId]:unsent}}}}}))
 await handoffOriginalMemberComposerInput(member,f.tabId)
 vi.mocked(api.sessions.inspectInput).mockRejectedValueOnce(Error('Original observer unavailable'))
 await expect(useAppStore.getState().sendQueuedAgentSteer(owner,unsent.request.operationId)).rejects.toThrow('Original observer unavailable')
 expect(useAppStore.getState().agentSteerQueues[owner]!.find(entry=>entry.operationId===unsent.request.operationId)!.inputIntakeStarted).toBeUndefined()
 inspected.mockRestore()
 submit.mockImplementation((route,prompt,operationId,condition,choice,human,note,channel,_continuation,_pmo,_dispatch,capture,images)=>runtime.submitPrompt(route,prompt,operationId,condition,undefined,choice,human,note,channel,capture,images))
 await useAppStore.getState().sendQueuedAgentSteer(owner,unsent.request.operationId)
 expect(submit).toHaveBeenCalledOnce()
 // Retained history is not a capacity condition for an independent new message.
 const historical=Object.fromEntries(Array.from({length:100},(_,index)=>{
   const operationId=`historical-original-${index}`
   return[operationId,{target:member,request:{...original.request,operationId},submitted:true}]
 }))
 useAppStore.setState(state=>({mountedSpaceInputs:{...state.mountedSpaceInputs as Record<string,unknown>,[f.key]:{
   ...(state.mountedSpaceInputs as any)[f.key],memberInputs:{[bucket]:historical}}}}))
 await handoffOriginalMemberComposerInput(member,f.tabId)
 expect(useAppStore.getState().agentSteerQueues[owner]!.filter(entry=>entry.recoveredSourceInput!==undefined)).toHaveLength(102)
 const session=await f.surface.call('read',{})
 if(session.kind!=='agent')throw Error('Expected the original Agent')
 expect(useAppStore.getState().send(owner,'Independent new message',undefined,'manual',undefined,{execution:'immediate',originalMember:member,originalSession:session})).toBe(true)
 await vi.waitFor(()=>expect(submit).toHaveBeenCalledTimes(2))
 await vi.waitFor(()=>expect(useAppStore.getState().agentSteerInFlight[owner]).toBeUndefined())
 expect(submit.mock.calls.map(call=>call[1])).toEqual([unsent.request.prompt,'Independent new message'])
 const historyEntry=useAppStore.getState().agentSteerQueues[owner]!.find(entry=>entry.operationId==='historical-original-0')!
 const {recoveredSourceInput:_raw,inputIntakeStarted:_intake,...ordinary}=historyEntry
 const ordinaryRestore={...ordinary,operationId:'ordinary-source-restore',archived:true as const}
 useAppStore.setState(state=>({agentSteerQueues:{...state.agentSteerQueues,[owner]:[...state.agentSteerQueues[owner]!,ordinaryRestore]}}))
 const ordinaryResult=await useAppStore.getState().archiveAgentSteer(owner,ordinaryRestore.operationId,ordinaryRestore.text,false)
   .then(value=>({value}),error=>({error}))
 expect(ordinaryResult).toMatchObject({value:{changed:true,entry:{operationId:ordinaryRestore.operationId,awaitingExplicitSend:true}}})
 useAppStore.setState(state=>({agentSteerQueues:{...state.agentSteerQueues,[owner]:[
   ...Array.from({length:100},(_,index)=>({...ordinary,operationId:'independent-active-'+index})),{...historyEntry,archived:true as const}]}}))
 const recoveredResult=await useAppStore.getState().archiveAgentSteer(owner,historyEntry.operationId,historyEntry.text,false)
   .then(value=>({value}),error=>({error}))
 expect(recoveredResult).toMatchObject({value:{changed:true,entry:{operationId:historyEntry.operationId,awaitingExplicitSend:true}}})
 expect(submit).toHaveBeenCalledTimes(2)
})

it('position-only saved drafts remain visible and fill the current draft only after an explicit edit', async()=>{
 const f=await fixture(),owner=originalSourceInputOwnerKey(f.target.target.runtimeId,f.target.target.agentSessionId),text='Position-only original draft'
 const draftKey=JSON.stringify([f.target.target.reference.runtimeId,f.target.target.reference.spaceId,f.tabId,f.target.target.regionId])
 useAppStore.setState(state=>({agentComposerDrafts:{[owner]:'', [f.target.target.agentSessionId]:'Unrelated local draft'},mountedSpaceInputs:{...state.mountedSpaceInputs as Record<string,unknown>,
   [f.key]:{target:{hostId:f.target.hostId,reference:f.target.target.reference,zoneId:f.zoneId,workspaceId:'original-b-project'},drafts:{[draftKey]:text}}}}))
 const before=useAppStore.getState().mountedSpaceInputs,submit=vi.spyOn(api.sessions,'submitPrompt')
 await dom.render(<SourceComposerRecovery target={f.target} tabId={f.tabId}/>)
 expect(dom.container.textContent).toContain(text)
 expect(useAppStore.getState().agentComposerDrafts[owner]).toBe('')
 const append=Array.from(dom.container.querySelectorAll('button')).find(button=>button.textContent==='Append to current draft')!
 await act(async()=>append.click())
 expect(useAppStore.getState().agentComposerDrafts[owner]).toBe(text)
 expect(useAppStore.getState().agentComposerDrafts[f.target.target.agentSessionId]).toBe('Unrelated local draft')
 expect(useAppStore.getState().mountedSpaceInputs).toBe(before)
 expect(submit).not.toHaveBeenCalled()
})

it('an unconfirmed original Session keeps shared drafting, reference tools and outbox without allowing submission',async()=>{
 const f=await fixture(),owner=originalSourceInputOwnerKey(f.target.target.runtimeId,f.target.target.agentSessionId),text='Keep original unknown draft'
 useAppStore.setState({config:{...DEFAULT_CONFIG,messageToolInitialLayout:'two-line'},agentComposerDrafts:{[owner]:text},agentSteerQueues:{[owner]:[{operationId:'unknown-original-queue',promptCondition:null,enqueuedAt:1,runId:f.session.run.runId,text:'Original queued message',status:'deferred',awaitingExplicitSend:true,origin:'manual',freshComposerIntent:true}]}})
 await dom.render(<AgentSessionComposer sessionId={owner} source={{target:f.target}} visible pendingLayout={{boundaryRef:{current:null},readOverlapTop:()=>undefined,subscribe:()=>()=>{}}}/>)
 const editor=dom.container.querySelector<HTMLElement>('[aria-label="Message Agent"]')!
 expect(editor.getAttribute('contenteditable')).toBe('true')
 expect(dom.container.querySelector<HTMLButtonElement>('[aria-label="Reference files for the Agent to read"]')?.disabled).toBe(false)
 expect(dom.container.querySelector<HTMLButtonElement>('.composer-send')?.disabled).toBe(true)
 await vi.waitFor(()=>expect(document.body.textContent).toContain('Original queued message'))
})

it('the shared Composer submits through the frozen member route to the original Core without a second input ledger',async()=>{
 cleanup.push(await useAppStore.getState().initialize())
 const f=await fixture(),owner=originalSourceInputOwnerKey(f.target.target.runtimeId,f.target.target.agentSessionId),member={...f.target,target:{...f.target.target,
   expectedAdmission:{kind:'creation' as const,operationId:'original-composer-create'}}},session=await f.surface.call('read',{})
 const hosts=new Map([['original-b-route',{client:{forwardRpc:f.b.rpc.call.bind(f.b.rpc),subscribeRpc:f.b.rpc.subscribe.bind(f.b.rpc)}}]])
 const runtime=Object.assign(Object.create(RuntimeController.prototype),{hosts,hostOperations:new Map(),hostReconfigurationReservations:new Set()}) as RuntimeController
 // The production IPC inserts its internal automation argument before choice.
 vi.spyOn(api.sessions,'submitPrompt').mockImplementation((route,prompt,operationId,condition,choice,human,note,channel,_continuation,_pmo,_dispatch,capture,images)=>
   runtime.submitPrompt(route,prompt,operationId,condition,undefined,choice,human,note,channel,capture,images))
 vi.spyOn(api.sessions,'inspectInput').mockImplementation((route,key)=>runtime.inspectInput(route,key))
 vi.spyOn(api.sessions,'rejoinInputWaiting').mockImplementation((route,ref)=>runtime.rejoinInputWaiting(route,ref))
 vi.spyOn(api.sessions,'stopInputWaiting').mockImplementation((route,ref,operationId)=>runtime.stopInputWaiting(route,ref,operationId))
 const observer=vi.spyOn(f.b.core,'submitAgentPrompt').mockRejectedValue(Error('Observer-local same SID must not receive this input'))
 const original=vi.spyOn(f.d.core,'submitAgentPrompt')
 const mountedBefore=useAppStore.getState().mountedSpaceInputs
 useAppStore.setState({config:{...DEFAULT_CONFIG,messageToolInitialLayout:'two-line'},agentComposerDrafts:{[owner]:'Shared Source message through real Core'}})
 await dom.render(<AgentSessionComposer sessionId={owner} source={{target:member,session}} visible pendingLayout={{boundaryRef:{current:null},readOverlapTop:()=>undefined,subscribe:()=>()=>{}}}/>)
 await vi.waitFor(()=>expect(dom.container.querySelector<HTMLButtonElement>('.composer-send')?.disabled).toBe(false))
 await dom.click('.composer-send')
 await vi.waitFor(()=>expect(original).toHaveBeenCalledOnce())
 expect(original.mock.calls[0]![0]).toMatchObject({agentSessionId:f.target.target.agentSessionId,expectedRun:f.session.run,prompt:'Shared Source message through real Core',operationId:expect.any(String)})
 expect(observer).not.toHaveBeenCalled()
 expect(useAppStore.getState().mountedSpaceInputs).toEqual(mountedBefore)
 expect(useAppStore.getState().agentComposerDrafts[owner]??'').toBe('')
 await vi.waitFor(()=>expect(useAppStore.getState().agentSteerQueues[owner]![0]!.inputReceipt?.key)
   .toMatchObject({agentSessionId:f.target.target.agentSessionId,expectedRun:f.session.run}))
 const entry=useAppStore.getState().agentSteerQueues[owner]![0]!
 expect(entry.originalMember).toEqual(member)
 await vi.waitFor(()=>expect(useAppStore.getState().agentSteerInFlight[owner]).toBeUndefined())
 const inspect=vi.spyOn(f.d.core,'inspectAgentInput')
 await act(async()=>{await expect(useAppStore.getState().archiveAgentSteer(owner,entry.operationId,entry.text,true))
   .resolves.toMatchObject({entry:{archived:true}})})
 expect(inspect).toHaveBeenCalledWith({key:entry.inputReceipt!.key})
 expect(useAppStore.getState().agentSteerQueues[owner]![0]).toMatchObject({archived:true,originalMember:member})
 expect(observer).not.toHaveBeenCalled()
})

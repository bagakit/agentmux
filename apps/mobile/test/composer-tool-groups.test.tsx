// @vitest-environment happy-dom
import { act } from 'react'
import type { Editor } from '@tiptap/core'
import { rpcResponseError } from '@agentmux/core/public-rpc-http'
import { assertAgentInputEpoch } from '@agentmux/core/prompt-condition'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MobileConversationSurface } from '../src/conversation/MobileConversationSurface'
import { MobileLocalDraftsOwner } from '../src/conversation/local-drafts-owner'
import { createBrowserPlatform } from '../src/platform/browser'
import { DeviceWorkfaceStore, emptyDeviceWorkface, getDeviceWorkface, parseDeviceWorkface } from '../src/recovery/device-workface'
import { activityStatus } from './activity-status-fixture'
import { MobileConversationHeaderFixture } from './conversation-header-fixture'
import { acceptedPrompt, button, click, deferred, editor, fixture, mount, mounted, paste, plainEnter } from './conversation-fixture'

beforeEach(async () => { localStorage.clear(); await getDeviceWorkface().replaceBackup(emptyDeviceWorkface()) })
afterEach(async () => {
  for (const item of mounted.splice(0)) { await act(async () => item.root.unmount()); item.element.remove() }
  vi.restoreAllMocks()
})
const connection = { state: 'connected' as const, message: 'Original Host' }
const group = (element: HTMLElement) => element.querySelector<HTMLElement>('.composer-tool-group[aria-label="Skills, commands and references"]')!
const turnRefusal = () => rpcResponseError({ jsonrpc: '2.0', id: 1, error: {
  code: -32000, message: 'The previous turn has not ended.',
  data: { code: 'AGENT_TURN_END_UNCONFIRMED', controlFailure: { disposition: 'not_applied', confirmedInputBytes: 0 } }
} })!
const staleCondition = (bytes: number) => rpcResponseError({ jsonrpc: '2.0', id: 1, error: {
  code: -32000, message: 'Previous input changed.',
  data: { code: 'AGENT_PROMPT_CONDITION_CHANGED', controlFailure: { disposition: 'not_applied', confirmedInputBytes: bytes } }
} })!

it('keeps one usable Files beside Commands through all original input modes without replacing the editor or its selection', async () => {
  const f = fixture(), attach = vi.fn()
  const originalSession = f.sessions.get('session-original')
  const view = await mount(<MobileConversationSurface client={f.client} agentSessionId="session-original"
    connection={connection} platform={createBrowserPlatform()} onAttach={attach} />)
  await paste(view.element, '保留原草稿和选区')
  const original = editor(view.element) as HTMLElement & { editor: Editor }
  await act(async () => { original.editor.commands.setTextSelection({ from: 2, to: 5 }) })
  const selection = original.editor.state.selection.toJSON(), document = original.editor.state.doc
  for (const [index, phase] of ['collapsed', 'current', 'expanded', 'collapsed'].entries()) {
    expect(view.element.querySelector('.composer-tools')?.getAttribute('data-mode')).toBe(phase)
    expect(group(view.element), 'Actual reference group').not.toBeNull()
    const files = group(view.element).querySelector<HTMLButtonElement>('[aria-label="Reference files for the Agent to read"]')
    expect(files, 'Original Files is injected into the reference group').not.toBeNull()
    expect(view.element.querySelectorAll('[aria-label="Reference files for the Agent to read"]')).toHaveLength(1)
    expect(group(view.element).contains(button(view.element, 'Choose a command'))).toBe(true)
    await click(files!)
    expect(editor(view.element)).toBe(original)
    expect(original.editor.state.doc).toBe(document)
    expect(original.editor.state.selection.toJSON()).toEqual(selection)
    expect(original.textContent).toBe('保留原草稿和选区')
    if (index < 3) await click(view.element.querySelector('.composer-tool--mode')!)
  }
  expect(attach).toHaveBeenCalledTimes(4)
  expect(f.sessions.get('session-original')).toBe(originalSession)
  expect(f.submit).not.toHaveBeenCalled(); expect(f.signalAgent).not.toHaveBeenCalled(); expect(f.setAgentPosture).not.toHaveBeenCalled()
})

it('keeps IME, regular Enter, immediate Cmd Enter and the independent current-turn interrupt on the original Session and Run', async () => {
  const f = fixture(), originalSession = { ...f.sessions.get('session-original')!, providerId: 'grok',
    semanticStatus: { state: 'working' as const, source: 'native-hook' as const, observedAt: Date.now() } }
  f.sessions.set('session-original', originalSession)
  Object.assign(f.client, { statusAgent: vi.fn(async () => activityStatus(originalSession)) })
  const view = await mount(<MobileConversationSurface client={f.client} agentSessionId="session-original"
    connection={connection} platform={createBrowserPlatform()} />)
  await paste(view.element, '原目标的普通输入')
  const original = editor(view.element)
  const interrupt = button(view.element, 'Interrupt the current turn')
  const actions = interrupt.closest('[aria-label="Message actions"]')
  expect(actions?.contains(button(view.element, 'Send'))).toBe(true)
  expect(actions?.contains(button(view.element, 'Send options'))).toBe(true)
  expect(view.element.querySelectorAll('[aria-label="Interrupt the current turn"]')).toHaveLength(1)
  await click(interrupt)
  expect(f.signalAgent).toHaveBeenCalledExactlyOnceWith('session-original', { runId: 'run-original' }, 'SIGINT')
  expect(original.textContent).toBe('原目标的普通输入')
  for (const marker of [{ isComposing: true }, { keyCode: 229 }]) {
    await act(async () => original.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...marker })))
  }
  expect(f.submit).not.toHaveBeenCalled()
  const regularDraft = getDeviceWorkface().snapshot().record.conversation.drafts.find(([key]) => key === JSON.stringify(['draft', 'session-original']))![1]
  await act(async () => original.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
  expect(f.submit).toHaveBeenCalledOnce()
  expect(f.submit.mock.calls[0]![0]).toMatchObject({ agentSessionId: 'session-original', expectedRun: { runId: 'run-original' }, execution: 'default', prompt: regularDraft })
  await paste(view.element, '原目标的立即输入')
  await act(async () => original.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true })))
  expect(f.submit).toHaveBeenCalledTimes(2)
  expect(f.submit.mock.calls[1]![0]).toMatchObject({ agentSessionId: 'session-original', expectedRun: { runId: 'run-original' }, execution: 'immediate', admissionIntent: { kind: 'manual-actor' }, prompt: '原目标的立即输入' })
  expect(editor(view.element)).toBe(original)
  expect(f.sessions.get('session-original')).toBe(originalSession)
  expect(f.signalAgent).toHaveBeenCalledTimes(1)
})

it.each(['refused', 'unknown'] as const)('starts a separate manual input on explicit Send only after a proven Send if ready refusal (%s)', async outcome => {
  const f = fixture()
  const session = { ...f.sessions.get('session-original')!, semanticStatus: {
    state: 'working' as const, source: 'native-hook' as const, observedAt: Date.now()
  } }
  f.sessions.set('session-original', session)
  Object.assign(f.client, { statusAgent: vi.fn(async () => activityStatus(session)) })
  f.submit.mockRejectedValueOnce(outcome === 'refused' ? turnRefusal() : new Error('Lost acknowledgement'))
  const view = await mount(<MobileConversationSurface client={f.client} agentSessionId="session-original"
    connection={connection} platform={createBrowserPlatform()} />)
  const text = 'Keep this draft'
  await paste(view.element, text)
  const trigger = button(view.element, 'Send options')
  await act(async () => trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
  const menu = document.getElementById(trigger.getAttribute('aria-controls')!)
  const items = [...menu!.querySelectorAll<HTMLElement>('[role="menuitem"]')]
  expect(items.map(item => item.textContent)).toEqual(['Send now', 'Send if ready'])
  await click(items[1]!)
  await vi.waitFor(() => expect(view.element.textContent).toContain(outcome === 'refused' ? 'The previous turn has not ended.' : 'Lost acknowledgement'))
  expect(f.submit).toHaveBeenCalledTimes(1)
  const [request] = f.submit.mock.calls[0]!
  expect(request).toMatchObject({ agentSessionId: session.agentSessionId, expectedRun: session.run, execution: 'default', prompt: text })
  expect(request).not.toHaveProperty('admissionIntent')
  expect(f.signalAgent).not.toHaveBeenCalled()
  expect(editor(view.element).textContent).toBe(text)
  expect(getDeviceWorkface().snapshot().record.conversation.drafts).toContainEqual([JSON.stringify(['draft', session.agentSessionId]), text])
  await click(button(view.element, 'Send'))
  if (outcome === 'unknown') {
    expect(f.submit).toHaveBeenCalledOnce()
    expect(editor(view.element).textContent).toBe(text)
    expect(getDeviceWorkface().snapshot().record.conversation.attempts[0]?.[1]).toMatchObject({ operationId: request.operationId, phase: 'unknown' })
    return
  }
  expect(f.submit).toHaveBeenCalledTimes(2)
  const [manual] = f.submit.mock.calls[1]!
  expect(manual).toMatchObject({ agentSessionId: session.agentSessionId, expectedRun: session.run, prompt: text,
    authorHuman: true, execution: 'immediate', admissionIntent: { kind: 'manual-actor' } })
  expect(manual.operationId).not.toBe(request.operationId)
  expect(manual).not.toHaveProperty('afterSubmissionId')
  expect(editor(view.element).textContent).toBe('')
  expect(getDeviceWorkface().snapshot().record.conversation.attempts).toContainEqual([
    JSON.stringify(['refused-prompt', session.agentSessionId, request.operationId]),
    expect.objectContaining({ operationId: request.operationId, phase: 'rejected', draft: text,
      request: expect.objectContaining({ execution: 'default', explicit: false }) })
  ])
  expect(f.signalAgent).not.toHaveBeenCalled()
})

it.each(['refused', 'unknown', 'partial'] as const)('keeps repeated Enter regular and checks all prior outcomes before changing intent (%s)', async mode => {
  const f = fixture()
  f.submit.mockRejectedValueOnce(mode === 'unknown' ? new Error('Lost acknowledgement')
    : mode === 'partial' ? Object.assign(new Error('Incomplete input'), { code: 'AGENT_TURN_END_UNCONFIRMED', controlFailure: { disposition: 'unknown', confirmedInputBytes: 5 } }) : turnRefusal())
    .mockRejectedValueOnce(turnRefusal())
  const view = await mount(<MobileConversationSurface client={f.client} agentSessionId="session-original"
    connection={connection} platform={createBrowserPlatform()} />)
  await paste(view.element, 'Original regular message')
  await plainEnter(view.element)
  const [request] = f.submit.mock.calls[0]!
  expect(request.execution).toBe('default')
  if (mode !== 'refused') {
    await click(button(view.element, 'Send'))
    expect(f.submit).toHaveBeenCalledOnce()
  }
  await plainEnter(view.element)
  expect(f.submit.mock.calls[1]![0]).toEqual(request)
  await click(button(view.element, 'Send'))
  if (mode === 'refused') expect(f.submit.mock.calls[2]![0]).toMatchObject({ execution: 'immediate', admissionIntent: { kind: 'manual-actor' } })
  else expect(f.submit).toHaveBeenCalledTimes(2)
})

it.each(['fresh', 'lost', 'partial'] as const)('refreshes a refused Enter condition on explicit retry only (%s)', async mode => {
  const f = fixture()
  if (mode !== 'fresh') f.submit.mockRejectedValueOnce(mode === 'lost' ? Error('No reply') : staleCondition(1))
  f.submit.mockRejectedValueOnce(staleCondition(0))
  const view = await mount(<MobileConversationSurface client={f.client} agentSessionId="session-original"
    connection={connection} platform={createBrowserPlatform()} />)
  const text = 'Confirm the original recipient'
  await paste(view.element, text)
  await plainEnter(view.element)
  const [first] = f.submit.mock.calls[0]!
  expect(first.afterSubmissionId).toBeNull()
  const original = f.sessions.get('session-original')!
  const changed = { ...original, promptCompletionAdmission: {
    operationId: 'another-phase', submissionId: 'another-input', startByte: 0, endByte: 8, acknowledged: true as const
  } }
  await act(async () => f.emit({ type: 'agent-session', session: changed }))
  if (mode !== 'fresh') await plainEnter(view.element)
  expect(editor(view.element).textContent).toBe(text)
  expect(f.submit).toHaveBeenCalledTimes(mode === 'fresh' ? 1 : 2)
  await plainEnter(view.element)
  if (mode === 'fresh') {
    const [second] = f.submit.mock.calls[1]!
    expect(second).toMatchObject({ expectedRun: first.expectedRun, afterSubmissionId: 'another-input', execution: 'default', prompt: text })
    expect(second.operationId).not.toBe(first.operationId)
    expect(editor(view.element).textContent).toBe('')
  } else {
    expect(f.submit).toHaveBeenCalledTimes(3)
    for (const [input] of f.submit.mock.calls) expect(input).toEqual(first)
  }
})

it.each(['stale', 'turn-pending', 'accepted', 'edited', 'unknown'] as const)('settles the original Enter after its conversation unmounts (%s)', async outcome => {
  const f = fixture(), held = deferred<void>(), id = 'session-original', text = 'Wait for this input'
  f.submit.mockReturnValueOnce(held.promise)
  const surface = <MobileConversationSurface client={f.client} agentSessionId={id} connection={connection} platform={createBrowserPlatform()} />
  const page = <MobileLocalDraftsOwner>{surface}</MobileLocalDraftsOwner>
  const view = await mount(page)
  await paste(view.element, text)
  await plainEnter(view.element)
  const [first] = f.submit.mock.calls[0]!
  const status = () => view.element.querySelector(`[data-original-operation="${first.operationId}"]`)?.getAttribute('data-phase')
  const saved = () => getDeviceWorkface().snapshot().record.conversation.attempts.find(([, row]) => row.operationId === first.operationId)?.[1]
  await view.render(<MobileLocalDraftsOwner>{null}</MobileLocalDraftsOwner>)
  if (outcome !== 'stale') {
    await view.render(page)
    expect(status()).toBe('sending')
  }
  if (outcome === 'edited') await paste(view.element, 'New edit')
  const latestText = outcome === 'edited' ? editor(view.element).textContent : text
  if (outcome === 'edited') expect(latestText).toContain('New edit')
  await act(async () => {
    if (outcome === 'accepted' || outcome === 'edited') held.resolve()
    else held.reject(outcome === 'stale' ? staleCondition(0) : outcome === 'turn-pending' ? turnRefusal() : new Error('Lost acknowledgement'))
  })
  if (outcome === 'stale') await view.render(page)
  expect(f.submit).toHaveBeenCalledOnce()
  expect(editor(view.element).textContent).toBe(latestText)
  if (outcome === 'accepted' || outcome === 'edited') {
    expect(saved()?.phase).toBe('confirmed')
    expect(status()).toBeUndefined()
    expect(getDeviceWorkface().snapshot().record.conversation.drafts).toContainEqual([JSON.stringify(['draft', id]), latestText])
    return
  }
  expect(saved()?.phase).toBe(outcome === 'unknown' ? 'unknown' : 'rejected')
  expect(status()).toBe(saved()?.phase)
  if (outcome === 'stale') {
    const session = f.sessions.get(id)!
    f.sessions.set(id, { ...session, promptCompletionAdmission: {
      operationId: 'another-phase', submissionId: 'another-input', startByte: 0, endByte: 8, acknowledged: true
    } })
    await click(button(view.element, '重试发送'))
    expect(f.submit.mock.calls[1]![0]).toMatchObject({ prompt: text, execution: 'default', afterSubmissionId: 'another-input' })
  } else {
    await click(button(view.element, 'Send'))
    if (outcome === 'unknown') {
      expect(f.submit).toHaveBeenCalledOnce()
      return
    }
    expect(f.submit.mock.calls[1]![0]).toMatchObject({ prompt: text, execution: 'immediate', admissionIntent: { kind: 'manual-actor' } })
  }
  expect(f.submit).toHaveBeenCalledTimes(2)
  expect(f.submit.mock.calls[1]![0].operationId).not.toBe(first.operationId)
  expect(saved()?.phase).toBe('rejected')
})

it('does not apply a late Enter refusal to a replacement device record', async () => {
  const f = fixture(), held = deferred<void>(), device = getDeviceWorkface(), id = 'session-original'
  f.submit.mockReturnValueOnce(held.promise)
  const view = await mount(<MobileLocalDraftsOwner><MobileConversationSurface client={f.client} agentSessionId={id}
    connection={connection} platform={createBrowserPlatform()} /></MobileLocalDraftsOwner>)
  await paste(view.element, 'Original draft')
  await plainEnter(view.element)
  expect(f.submit).toHaveBeenCalledOnce()
  await view.render(<MobileLocalDraftsOwner>{null}</MobileLocalDraftsOwner>)
  await act(async () => device.replaceBackup({ ...emptyDeviceWorkface(), conversation: {
    version: 1, drafts: [[JSON.stringify(['draft', id]), 'New record']], attempts: [], responses: []
  } }))
  const replacement = device.snapshot().record
  const write = vi.spyOn(device, 'editConversation')
  await act(async () => held.reject(staleCondition(0)))
  expect(write).not.toHaveBeenCalled()
  expect(device.snapshot().record).toEqual(replacement)
})

it.each(['runtime', 'host', 'run', 'epoch', 'payload'] as const)('does not replace a refused Enter if the original %s changed before Send', async change => {
  const f = fixture()
  f.submit.mockRejectedValueOnce(turnRefusal())
  const view = await mount(<MobileConversationSurface client={f.client} agentSessionId="session-original"
    connection={connection} platform={createBrowserPlatform()} />)
  await paste(view.element, 'Original regular message')
  await plainEnter(view.element)
  const [request] = f.submit.mock.calls[0]!, selected = { ...f.sessions.get('session-original')! }
  if (change === 'runtime') Object.assign(f.client, { runtimeOwnerIdentity: () => ({ runtimeId: 'other-runtime' }) })
  if (change === 'host') selected.hostId = 'other-host'
  if (change === 'run') selected.run = { runId: 'other-run' }
  if (change === 'epoch') selected.inputEpoch = 'later:restored'
  if (change === 'payload') selected.terminalPromptSubmission = {
    run: selected.run, submissionId: request.operationId, promptDigest: 'original-digest', outputCursorBytes: 0,
    payload: { operationId: 'payload', inputByteRange: { startByte: 0, endByte: 10 }, acknowledged: true },
    submit: { operationId: 'submit', inputByteRange: { startByte: 10, endByte: 11 }, acknowledged: false }
  }
  f.sessions.set('session-original', selected)
  await click(button(view.element, 'Send'))
  await click(button(view.element, 'Send'))
  expect(f.submit).toHaveBeenCalledOnce()
  expect(editor(view.element).textContent).toBe(request.prompt)
  expect(getDeviceWorkface().snapshot().record.conversation.attempts).toEqual([
    [JSON.stringify(['draft', 'session-original']), expect.objectContaining({ operationId: request.operationId, phase: 'rejected' })]
  ])
})

it('keeps the refused Enter in diagnostics only while the replacement manual input waits', async () => {
  const f = fixture()
  f.submit.mockRejectedValueOnce(turnRefusal()).mockImplementationOnce(async input => {
    const receipt = await acceptedPrompt(input)
    if (!receipt) throw new Error('Expected a manual input')
    return { ...receipt, admission: null, status: 'waiting', observation: 'owned',
      control: { ref: receipt.ref, state: 'enabled', at: receipt.control.at } }
  })
  const surface = <MobileConversationHeaderFixture client={f.client} agentSessionId="session-original"
    connection={connection} platform={createBrowserPlatform()} />
  const view = await mount(surface)
  await paste(view.element, 'Only once')
  await plainEnter(view.element)
  const [original] = f.submit.mock.calls[0]!
  expect(view.element.textContent).toContain('尚未发送')
  await click(button(view.element, 'Send'))
  expect(view.element.textContent).toContain('已保存 · 等待确认')
  const retired = view.element.querySelector<HTMLElement>(`[data-original-operation="${original.operationId}"]`)
  if (retired) await click(button(retired, '重试这条消息'))
  expect(f.submit).toHaveBeenCalledTimes(2)
  expect(retired).toBeNull()
  const previous = mounted.pop()!
  await act(async () => previous.root.unmount())
  previous.element.remove()
  const reopened = await mount(surface)
  expect(reopened.element.querySelector(`[data-original-operation="${original.operationId}"]`)).toBeNull()
  await click(reopened.element.querySelector<HTMLButtonElement>('.mobile-message-tools__trigger')!)
  const diagnostic = document.body.querySelector(`[data-operation-id="${original.operationId}"]`)
  expect(diagnostic?.getAttribute('data-phase')).toBe('rejected')
  expect(diagnostic?.textContent).not.toContain('重试这条消息')
  await click(button(document.body, '关闭通信记录'))
  expect(f.submit).toHaveBeenCalledTimes(2)
})

it.each(['manual', 'offline', 'regular', 'legacy'] as const)('freezes the original storage cut through save and retry (%s)', async mode => {
  const f = fixture(), id = 'session-original', session = f.sessions.get(id)!
  if (mode !== 'legacy') session.inputEpoch = 'restore:original'
  f.submit.mockRejectedValueOnce(Object.assign(new Error('Refused before admission'), { code: 'CONTROL_FORBIDDEN' }))
    .mockImplementationOnce(async input => { assertAgentInputEpoch(f.sessions.get(id)!, input) })
  const props = { client: f.client, agentSessionId: id, platform: createBrowserPlatform(), connection }
  const view = await mount(<MobileConversationSurface {...props} connection={mode === 'offline'
    ? { state: 'disconnected', message: 'Offline' } : connection} />)
  await paste(view.element, 'Preserve the storage cut')
  if (mode === 'regular') await plainEnter(view.element)
  else await click(button(view.element, 'Send'))
  if (mode === 'offline') {
    expect(f.submit).not.toHaveBeenCalled()
    await view.render(<MobileConversationSurface {...props} />)
    await click(button(view.element, '重试发送'))
  }
  const [first] = f.submit.mock.calls[0]!
  expect(first.inputEpoch).toBe(session.inputEpoch)
  const restored = new DeviceWorkfaceStore(() => localStorage).snapshot().record
  expect(restored.conversation.attempts).toHaveLength(1)
  const saved = restored.conversation.attempts[0]![1]
  const binding = mode === 'regular' ? saved.request!.condition : saved.manualInput!
  expect(binding.inputEpoch).toBe(session.inputEpoch)
  Object.assign(binding, { inputEpoch: '' })
  expect(() => parseDeviceWorkface(restored)).toThrow()
  f.sessions.set(id, { ...session, inputEpoch: 'restore:later' })
  await click(button(view.element, '重试发送'))
  expect(f.submit.mock.calls[1]![0]).toEqual(first)
  expect(editor(view.element).textContent).toBe(first.prompt)
})

it('keeps a refused Enter eligible for explicit Send when an intervening retry cannot read the session', async () => {
  const f = fixture()
  f.submit.mockRejectedValueOnce(turnRefusal())
  const view = await mount(<MobileConversationSurface client={f.client} agentSessionId="session-original"
    connection={connection} platform={createBrowserPlatform()} />)
  await paste(view.element, 'Keep the original condition')
  await plainEnter(view.element)
  const attempt = () => getDeviceWorkface().snapshot().record.conversation.attempts[0]![1]
  await vi.waitFor(() => expect(attempt().logId).toBeDefined())
  const original = attempt().logId
  vi.mocked(f.client.readAgentSession).mockRejectedValueOnce(new Error('Offline during retry'))
  await click(button(view.element, '重试发送'))
  await vi.waitFor(() => expect(attempt().logId).not.toBe(original))
  expect(f.submit).toHaveBeenCalledOnce()
  expect(attempt().phase).toBe('rejected')
  await click(button(view.element, 'Send'))
  expect(f.submit).toHaveBeenCalledTimes(2)
  expect(f.submit.mock.calls[1]![0]).toMatchObject({ execution: 'immediate', admissionIntent: { kind: 'manual-actor' } })
})

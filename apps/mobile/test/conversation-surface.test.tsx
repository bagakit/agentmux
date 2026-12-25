import { fixtureEpoch as _reshape_fixtureEpoch } from "../../../test/fixture-values.mjs"
import { fixturePath } from '../../../test/fixture-values.mjs'
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MobileConversationSurface, type MobileConversationSurfaceProps } from '../src/conversation/MobileConversationSurface'
import { createBrowserPlatform } from '../src/platform/browser'
import { DEVICE_WORKFACE_KEY as STORAGE, DeviceWorkfaceStore, emptyDeviceWorkface, getDeviceWorkface } from '../src/recovery/device-workface'
import { acceptedPrompt, button, click, deferred, editor, evidence, fixture, history, mount, mounted, paste, plainEnter, session } from './conversation-fixture'

const connected = { state: 'connected' as const, message: '已连接原 Host' }
async function refreshOriginal(element: HTMLElement) {
  const action = [...element.querySelectorAll<HTMLButtonElement>('button')].find(value => value.getAttribute('aria-label') === '刷新对话')
  if (!action) await click(button(element, 'Show the message tool row'))
  await click(button(element, '刷新对话'))
}
const savedConversation = () => new DeviceWorkfaceStore(() => localStorage).snapshot().record.conversation
beforeEach(async () => { localStorage.clear(); await getDeviceWorkface().replaceBackup(emptyDeviceWorkface()) })
function props(f: ReturnType<typeof fixture>): MobileConversationSurfaceProps {
  return { client: f.client, agentSessionId: 'session-original', connection: connected,
    platform: createBrowserPlatform({ clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } }) }
}
afterEach(async () => {
  for (const item of mounted.splice(0)) { await act(async () => item.root.unmount()); item.element.remove() }
  vi.unstubAllGlobals()
})
describe('mounted mobile consumer of the original hosted Session and shared UI', () => {
  it('preserves an editable draft and references without an authorized client', async () => {
    const f = fixture(), attach = vi.fn(), onStatusChange = vi.fn(), options = { ...props(f), onStatusChange }
    const view = await mount(<MobileConversationSurface {...options} onAttach={attach} />)
    const owned = f.activeSubscriptions()
    expect(owned.events).toBeGreaterThan(0)
    await paste(view.element, '待完成的草稿\n原生输入')
    expect(editor(view.element).textContent).toContain('待完成的草稿')
    expect(editor(view.element).textContent).toContain('原生输入')
    await view.render(<MobileConversationSurface {...options} client={null}
      connection={{ state: 'unavailable', message: '尚未授权' }} onAttach={attach} />)
    expect(onStatusChange.mock.calls.at(-1)?.[0].connection).toMatchObject({ state: 'unavailable', message: '尚未授权' })
    expect(view.element.querySelector('.mobile-conversation__connection')).toBeNull()
    expect(editor(view.element).textContent).toContain('待完成的草稿')
    expect(editor(view.element).textContent).toContain('原生输入')
    expect(button(view.element, 'Send').disabled).toBe(false)
    await paste(view.element, '离线补充')
    expect(editor(view.element).textContent).toContain('离线补充')
    expect(f.submit).not.toHaveBeenCalled()
    // The optional attachment port remains a local chooser operation owned by the shell.
    await click(button(view.element, 'Reference files for the Agent to read'))
    expect(attach).toHaveBeenCalledOnce()
    expect(f.activeSubscriptions()).toEqual({ events: 0, status: 0, history: 0 })
    expect(f.unsubscribe).toHaveBeenCalledTimes(owned.events + owned.status)
    expect(f.disposeHistory).toHaveBeenCalledOnce()
  })

  it('retains native source order and recorded human/peer/unknown authorship; delegates copy and web links', async () => {
    const f = fixture(), copy = vi.fn().mockResolvedValue(undefined), open = vi.fn()
    f.setTimeline({ agentSessionId: 'session-original', revision: 1, items: [
      { id: 'captured-peer', agentSessionId: 'session-original', kind: 'user_message', status: 'complete', source: 'native-hook', createdAt: _reshape_fixtureEpoch(0, 0, 1), updatedAt: _reshape_fixtureEpoch(0, 0, 1), title: 'Input', content: '来自同事', authorAgentSessionId: 'peer' },
      { id: 'captured-human', agentSessionId: 'session-original', kind: 'user_message', status: 'complete', source: 'native-hook', createdAt: _reshape_fixtureEpoch(0, 0, 2), updatedAt: _reshape_fixtureEpoch(0, 0, 2), title: 'Input', content: '来自本人', authorHuman: true },
      { id: 'captured-unknown', agentSessionId: 'session-original', kind: 'user_message', status: 'failed', source: 'native-hook', createdAt: _reshape_fixtureEpoch(0, 0, 3), updatedAt: _reshape_fixtureEpoch(0, 0, 3), title: 'Input', content: '未记录作者' }
    ] })
    const view = await mount(<MobileConversationSurface {...props(f)} openHttpLink={open}
      platform={createBrowserPlatform({ clipboard: { writeText: copy } })} />)
    expect([...view.element.querySelectorAll('[data-native-record-id]')].map(value => value.getAttribute('data-native-record-id')))
      .toEqual(['native-input', 'native-answer'])
    expect(view.element.textContent).toContain('来自同事')
    expect(view.element.textContent).toContain('来自本人')
    expect(view.element.textContent).toContain('未记录作者')
    const link = view.element.querySelector('[role="link"][title="https://example.test/docs"]')
    expect(link?.textContent).toBe('文档')
    await click(link!)
    expect(open).toHaveBeenCalledExactlyOnceWith('https://example.test/docs', expect.objectContaining({ ctrlKey: false }))
    const nativeInput = view.element.querySelector<HTMLElement>('[data-native-record-id="native-input"]')!
    await click(button(nativeInput, 'Copy message'))
    expect(copy).toHaveBeenCalledExactlyOnceWith('原生输入 [文档](https://example.test/docs)')
    await click(button(nativeInput, 'Message details'))
    expect(document.body.textContent).toContain('Not recorded · shown as You')
    expect(document.body.textContent).toContain('native-session-original')
    expect(document.body.textContent).toContain('native-input')
    const human = view.element.querySelector<HTMLElement>('[data-message-id="captured:captured-human"]')
    const unknown = view.element.querySelector<HTMLElement>('[data-message-id="captured:captured-unknown"]')
    expect(human).not.toBeNull(); expect(unknown).not.toBeNull()
    expect(human?.getAttribute('data-speaker-role')).toBe('human')
    expect(view.element.querySelector('[data-message-id="captured:captured-peer"]')?.getAttribute('data-speaker-role')).toBe('agent')
    await click(button(unknown!, 'Message details'))
    expect(unknown!.textContent).toContain('Not recorded · shown as You')
  })

  it('sends one captured condition and preserves unknown delivery without retry on reconnect; settles only its exact receipt', async () => {
    const f = fixture(), original = session()
    original.promptCompletionAdmission = { operationId: 'prior-op', submissionId: 'prior-submission', startByte: 1, endByte: 2 }
    f.sessions.set(original.agentSessionId, original)
    f.submit.mockRejectedValueOnce(Object.assign(new Error('lost after dispatch'), { code: 'STALE_AGENT_SESSION' }))
    const view = await mount(<MobileConversationSurface {...props(f)} />)
    const skillPath = fixturePath('workspace/skill.md')
    await paste(view.element, `[工具](agentmux-skill:${encodeURIComponent(skillPath)}) 保留引用`)
    await act(async () => { editor(view.element).dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter', isComposing: true, keyCode: 229 })) })
    expect(f.submit).not.toHaveBeenCalled()
    await plainEnter(view.element)
    expect(f.submit).toHaveBeenCalledOnce()
    const input = f.submit.mock.calls[0]![0]
    expect(input).toEqual({ agentSessionId: 'session-original', operationId: expect.any(String), prompt: expect.any(String),
      authorHuman: true, expectedRun: { runId: 'run-original' }, afterSubmissionId: 'prior-submission', execution: 'default' })
    expect(input.prompt.trim()).toBe(`${skillPath} 保留引用`)
    expect(input.operationId).not.toBe('')
    expect(editor(view.element).textContent).toContain('保留引用')
    expect(view.element.textContent).toContain('发送结果未确认')
    expect(button(view.element, 'Send').disabled).toBe(false)
    await act(async () => { f.emit({ type: 'connection-state', state: 'lost', evidence }); f.emit({ type: 'connection-state', state: 'restored', evidence }) })
    expect(f.submit).toHaveBeenCalledOnce()
    expect(savedConversation().attempts.at(0)?.[1].phase).toBe('unknown')
    f.setTimeline({ agentSessionId: 'session-original', revision: 2, items: [
      { id: 'prompt:other-operation', agentSessionId: 'session-original', kind: 'user_message', status: 'complete', source: 'native-hook', createdAt: _reshape_fixtureEpoch(0, 0, 2), updatedAt: _reshape_fixtureEpoch(0, 0, 2), title: 'Input', content: input.prompt, authorHuman: true }
    ] })
    await refreshOriginal(view.element)
    expect(editor(view.element).textContent).toContain('保留引用')
    expect(button(view.element, 'Send').disabled).toBe(false)
    f.setTimeline({ agentSessionId: 'session-original', revision: 3, items: [
      { id: `prompt:${input.operationId}`, agentSessionId: 'session-original', kind: 'user_message', status: 'complete', source: 'native-hook', createdAt: _reshape_fixtureEpoch(0, 0, 3), updatedAt: _reshape_fixtureEpoch(0, 0, 3), title: 'Input', content: input.prompt, authorHuman: true }
    ] })
    await refreshOriginal(view.element)
    expect(editor(view.element).textContent).toBe('')
    expect(savedConversation().attempts.at(0)?.[1].draft).toBe('')
    expect(savedConversation().attempts.at(0)?.[1].phase).toBe('confirmed')
    expect(f.submit).toHaveBeenCalledOnce()
  })

  it.each(['done', 'working'] as const)('explicitly sends two messages against the original %s Run without waiting for a completion probe', async state => {
    const f = fixture(), original = session()
    original.semanticStatus = { state, source: 'native-hook', observedAt: _reshape_fixtureEpoch(0, 0, 1) }
    f.sessions.set(original.agentSessionId, original)
    f.submit.mockImplementationOnce(async input => {
      const admitted = { ...original, promptCompletionAdmission: { submissionId: input.operationId, operationId: 'native-phase', startByte: 0, endByte: 8, acknowledged: true } }
      f.sessions.set(original.agentSessionId, admitted)
      f.emit({ type: 'agent-session', session: admitted })
      return acceptedPrompt(input)
    })
    const view = await mount(<MobileConversationSurface {...props(f)} />)
    await paste(view.element, '第一条消息')
    await click(button(view.element, 'Send'))
    expect(editor(view.element).textContent).toBe('')
    await paste(view.element, '第二条消息')
    await click(button(view.element, 'Send'))
    expect(f.submit).toHaveBeenCalledTimes(2)
    const [first, second] = f.submit.mock.calls.map(call => call[0])
    expect(first).toMatchObject({ expectedRun: original.run, admissionIntent: { kind: 'manual-actor' }, execution: 'immediate' })
    expect(second).toMatchObject({ expectedRun: original.run, admissionIntent: { kind: 'manual-actor' }, execution: 'immediate' })
    expect(second).not.toHaveProperty('afterSubmissionId')
    expect(second!.operationId).not.toBe(first!.operationId)
    expect(editor(view.element).textContent).toBe('')
  })

  it('keeps plain Enter separate from explicit Send and Cmd+Enter', async () => {
    const f = fixture(), view = await mount(<MobileConversationSurface {...props(f)} />)
    await paste(view.element, '普通输入')
    await act(async () => editor(view.element).dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' })))
    expect(f.submit).toHaveBeenCalledOnce()
    expect(f.submit.mock.calls[0]![0]).not.toHaveProperty('allowUncertainTurn')
    expect(f.submit.mock.calls[0]![0].execution).toBe('default')
    await paste(view.element, '明确steer')
    await act(async () => editor(view.element).dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter', metaKey: true })))
    expect(f.submit).toHaveBeenCalledTimes(2)
    expect(f.submit.mock.calls[1]![0]).toMatchObject({ admissionIntent: { kind: 'manual-actor' }, execution: 'immediate' })
  })

  it('keeps a pre-input turn-boundary refusal editable with full-width recovery, without treating it as unknown delivery', async () => {
    const f = fixture(), terminal = vi.fn()
    f.submit.mockRejectedValueOnce(Object.assign(new Error('The previous turn has not been confirmed complete.'), { code: 'AGENT_TURN_END_UNCONFIRMED' }))
    const view = await mount(<MobileConversationSurface {...props(f)} onShowTerminal={terminal} />)
    await paste(view.element, '第二条保留')
    await click(button(view.element, 'Send'))
    expect(editor(view.element).textContent).toBe('第二条保留')
    expect(button(view.element, 'Send').disabled).toBe(false)
    expect(view.element.querySelector('.composer .mobile-send-status')).toBeNull()
    expect(view.element.querySelector('.mobile-send-status')?.getAttribute('data-phase')).toBe('rejected')
    await click(button(view.element, '终端'))
    expect(terminal).toHaveBeenCalledOnce()
    await click(button(view.element, 'Send'))
    expect(f.submit).toHaveBeenCalledTimes(2)
    expect(editor(view.element).textContent).toBe('')
  })

  it('keeps authoritative rejection editable and retries only by an explicit new action', async () => {
    const f = fixture()
    f.submit.mockRejectedValueOnce(Object.assign(new Error('Agent prompt exceeds its maximum byte length.'), { code: 'INVALID_AGENT_PROMPT' }))
    const view = await mount(<MobileConversationSurface {...props(f)} />)
    await paste(view.element, '明确拒绝后保留')
    await click(button(view.element, 'Send'))
    expect(editor(view.element).textContent).toBe('明确拒绝后保留')
    expect(view.element.querySelector('.mobile-send-status')?.getAttribute('data-phase')).toBe('rejected')
    expect(button(view.element, 'Send').disabled).toBe(false)
    expect(f.submit).toHaveBeenCalledOnce()
    await click(button(view.element, 'Send'))
    expect(f.submit).toHaveBeenCalledTimes(2)
    expect(f.submit.mock.calls[1]![0]).toEqual(f.submit.mock.calls[0]![0])
    expect(editor(view.element).textContent).toBe('')
  })

  it('keeps a fresh read-only preparation refusal editable without unlocking a previously unknown operation', async () => {
    const f = fixture()
    f.submit.mockRejectedValueOnce(Object.assign(new Error('This call ended during read-only preparation before attempting input.'), {
      code: 'AGENT_PROMPT_PREPARATION_FAILED', controlFailure: { disposition: 'not_applied', confirmedInputBytes: 0 }
    }))
    const view = await mount(<MobileConversationSurface {...props(f)} />)
    await paste(view.element, '准备失败但原Agent健康')
    await click(button(view.element, 'Send'))
    expect(button(view.element, 'Send').disabled).toBe(false)
    expect(editor(view.element).textContent).toBe('准备失败但原Agent健康')
    f.submit.mockRejectedValueOnce(Object.assign(new Error('submit phase not applied after payload'), {
      code: 'AGENT_PROMPT_INPUT_NOT_APPLIED', controlFailure: { disposition: 'not_applied', confirmedInputBytes: 0 }
    }))
    await click(button(view.element, 'Send'))
    const check = () => button(view.element, '核对原消息的发送结果')
    expect(check().disabled).toBe(false)
    await refreshOriginal(view.element)
    expect(check().disabled).toBe(false)
    const count = f.inspectInput.mock.calls.length
    await click(check())
    expect(f.inspectInput).toHaveBeenCalledTimes(count + 1)
    expect(f.inspectInput).toHaveBeenLastCalledWith({ key: { kind: 'prompt', agentSessionId: 'session-original',
      expectedRun: { runId: 'run-original' }, submissionId: f.submit.mock.calls[1]![0].operationId } })
    expect(f.rejoinInput).not.toHaveBeenCalled()
    expect(f.submit).toHaveBeenCalledTimes(2)
    expect(editor(view.element).textContent).toBe('准备失败但原Agent健康')
  })

  it.each(['success', 'failure'] as const)('binds a late %s receipt to its original operation and preserves edits in both mounted Sessions', async outcome => {
    const f = fixture(), ack = deferred<Awaited<ReturnType<typeof acceptedPrompt>>>()
    f.submit.mockImplementationOnce(() => ack.promise)
    const options = props(f), view = await mount(<MobileConversationSurface {...options} />)
    await paste(view.element, '原会话提交')
    await click(button(view.element, 'Send'))
    await paste(view.element, '提交后的原会话补充')
    await view.render(<MobileConversationSurface {...options} agentSessionId="other" />)
    await paste(view.element, '另一个会话新草稿')
    await act(async () => outcome === 'success' ? ack.resolve(await acceptedPrompt(f.submit.mock.calls[0]![0])) : ack.reject(new Error('original mounted late failure')))
    expect(editor(view.element).textContent).toBe('另一个会话新草稿')
    await view.render(<MobileConversationSurface {...options} />)
    expect(editor(view.element).textContent).toContain('原会话提交')
    expect(editor(view.element).textContent).toContain('提交后的原会话补充')
    expect(f.submit).toHaveBeenCalledOnce()
    expect(f.submit.mock.calls[0]![0].agentSessionId).toBe('session-original')
    const stored = savedConversation()
    expect(stored.attempts.find(([key]) => key === JSON.stringify(['draft', 'session-original']))?.[1]).toMatchObject({
      operationId: f.submit.mock.calls[0]![0].operationId, runId: 'run-original', phase: outcome === 'success' ? 'confirmed' : 'unknown'
    })
    expect(stored.drafts.find(([key]) => key === JSON.stringify(['draft', 'other']))?.[1]).toBe('另一个会话新草稿')
  })

  it('does not resend an accepted payload when only its submit phase was rejected', async () => {
    const f = fixture()
    f.submit.mockRejectedValueOnce(Object.assign(new Error('The original prompt phase was not applied. Its accepted payload is kept; this input range cannot be reused.'),
      { code: 'AGENT_PROMPT_INPUT_NOT_APPLIED', detail: 'not_applied' }))
    const view = await mount(<MobileConversationSurface {...props(f)} />)
    await paste(view.element, '已接受的 payload 不能重投')
    await plainEnter(view.element)
    const input = f.submit.mock.calls[0]![0], value = session()
    value.terminalPromptSubmission = { run: value.run, submissionId: input.operationId, promptDigest: 'actual-core-digest', outputCursorBytes: 0,
      payload: { operationId: 'payload-original', inputByteRange: { startByte: 0, endByte: 20 }, acknowledged: true },
      submit: { operationId: 'submit-original', inputByteRange: { startByte: 20, endByte: 21 }, acknowledged: false, notApplied: true } }
    await act(async () => f.emit({ type: 'agent-session', session: value }))
    expect(view.element.textContent).toContain('发送结果未确认')
    expect(editor(view.element).textContent).toBe('已接受的 payload 不能重投')
    expect(button(view.element, 'Send').disabled).toBe(false)
    expect(f.submit).toHaveBeenCalledOnce()
    expect(savedConversation().attempts.at(0)?.[1].phase).toBe('unknown')
  })

  it('does not resend an accepted payload when a pending interaction interrupts submit', async () => {
    const f = fixture(), ack = deferred<void>()
    f.submit.mockImplementationOnce(() => ack.promise)
    const view = await mount(<MobileConversationSurface {...props(f)} />)
    await paste(view.element, '交互之前已接受的 payload')
    await plainEnter(view.element)
    const input = f.submit.mock.calls[0]![0], value = session()
    value.terminalPromptSubmission = { run: value.run, submissionId: input.operationId, promptDigest: 'actual-core-digest', outputCursorBytes: 0,
      payload: { operationId: 'payload-original', inputByteRange: { startByte: 0, endByte: 20 }, acknowledged: true },
      submit: { operationId: 'submit-original', inputByteRange: { startByte: 20, endByte: 21 }, acknowledged: false } }
    value.pendingInteraction = { request: { kind: 'permission', agentSessionId: value.agentSessionId, id: 'request-after-payload', title: 'Payload 后出现的请求', evidence,
      options: [{ id: 'original-allow', label: '允许原请求', kind: 'allow-once' }] } }
    f.sessions.set(value.agentSessionId, value)
    await act(async () => { f.emit({ type: 'agent-session', session: value }); ack.reject(Object.assign(
      new Error('Answer the pending Agent interaction before submitting another prompt.'), { code: 'AGENT_INTERACTION_PENDING' })) })
    expect(view.element.textContent).toContain('Payload 后出现的请求')
    expect(view.element.textContent).toContain('发送结果未确认')
    expect(editor(view.element).textContent).toBe('交互之前已接受的 payload')
    expect(button(view.element, 'Send').disabled).toBe(false)
    // Even disappearance of the interaction cannot turn a phase error into whole-intent nonapplication.
    const settled = { ...value }
    delete settled.pendingInteraction
    f.sessions.set(value.agentSessionId, settled)
    await act(async () => f.emit({ type: 'agent-session', session: settled }))
    await refreshOriginal(view.element)
    expect(button(view.element, 'Send').disabled).toBe(false)
    expect(f.submit).toHaveBeenCalledOnce()
    expect(savedConversation().attempts.at(0)?.[1].phase).toBe('unknown')
  })

  it('unlocks an unknown input only when Core proves this original intent was entirely unapplied', async () => {
    const f = fixture()
    f.client.runtimeOwnerIdentity = () => ({ runtimeId: 'runtime-original', ownerInstanceId: 'original-core-instance', availability: 'connected' })
    f.submit.mockRejectedValueOnce(Object.assign(new Error('The original prompt phase was not applied.'),
      { code: 'AGENT_PROMPT_INPUT_NOT_APPLIED', detail: 'not_applied' }))
    const view = await mount(<MobileConversationSurface {...props(f)} />)
    await paste(view.element, '原意图的未应用事实')
    await plainEnter(view.element)
    const input = f.submit.mock.calls[0]![0], value = session()
    const payloadEnd = new TextEncoder().encode(input.prompt).byteLength, submitEnd = payloadEnd + new TextEncoder().encode('\r').byteLength
    value.promptCompletionAdmission = { submissionId: input.operationId, operationId: 'native-phase-original', startByte: 0, endByte: submitEnd,
      notApplied: true, intent: { run: value.run, ownerInstanceId: 'original-core-instance', prompt: input.prompt,
        plan: { kind: 'render-then-submit', payload: input.prompt, renderedText: input.prompt, submit: '\r' } } }
    value.terminalPromptSubmission = { run: value.run, submissionId: input.operationId, promptDigest: 'controlled-original-digest', outputCursorBytes: 0,
      payload: { operationId: 'native-phase-original', inputByteRange: { startByte: 0, endByte: payloadEnd }, acknowledged: false },
      submit: { operationId: 'submit-original', inputByteRange: { startByte: payloadEnd, endByte: submitEnd }, acknowledged: false } }
    const draftKey = JSON.stringify(['draft', value.agentSessionId])
    const attempts = () => new Map(savedConversation().attempts)
    await vi.waitFor(() => expect(attempts().get(draftKey)?.phase).toBe('unknown'))
    const originalRequest = structuredClone(attempts().get(draftKey)!.request)
    expect(originalRequest).toMatchObject({ runtimeId: 'runtime-original', condition: { expectedRun: value.run, afterSubmissionId: null } })
    const unknown = async (candidate: ReturnType<typeof session>) => {
      f.sessions.set(candidate.agentSessionId, candidate)
      await act(async () => f.emit({ type: 'agent-session', session: candidate }))
      expect(view.element.textContent).not.toContain('这条消息没有送达')
      expect(attempts().get(draftKey)).toMatchObject({ operationId: input.operationId, phase: 'unknown', request: originalRequest })
      expect(editor(view.element).textContent).toBe('原意图的未应用事实')
      expect(button(view.element, 'Send').disabled).toBe(false)
      expect(f.submit).toHaveBeenCalledOnce()
    }
    const missingSubmission = { ...value }; delete missingSubmission.terminalPromptSubmission
    await unknown(missingSubmission)
    await unknown({ ...value, promptCompletionAdmission: { ...value.promptCompletionAdmission, submissionId: 'another-operation' },
      terminalPromptSubmission: { ...value.terminalPromptSubmission, submissionId: 'another-operation' } })
    const wrongRun = { ...value, promptCompletionAdmission: { ...value.promptCompletionAdmission,
      submissionId: input.operationId, intent: { ...value.promptCompletionAdmission.intent!, run: { runId: 'another-run' } } } }
    await unknown(wrongRun)
    await unknown({ ...value, terminalPromptSubmission: { ...value.terminalPromptSubmission,
      payload: { ...value.terminalPromptSubmission.payload, acknowledged: true },
      submit: { ...value.terminalPromptSubmission.submit, notApplied: true } } })
    f.sessions.set(value.agentSessionId, value)
    await act(async () => f.emit({ type: 'agent-session', session: value }))
    expect(view.element.textContent).toContain('这条消息没有送达')
    await vi.waitFor(() => expect(attempts().get(draftKey)).toMatchObject({ phase: 'rejected', request: originalRequest }))
    expect(editor(view.element).textContent).toBe('原意图的未应用事实')
    expect(button(view.element, 'Send').disabled).toBe(false)
    expect(f.submit).toHaveBeenCalledOnce()
    await plainEnter(view.element)
    expect(f.submit).toHaveBeenCalledTimes(2)
    const next = f.submit.mock.calls[1]![0]
    expect(next).toEqual({ ...input, operationId: expect.any(String), afterSubmissionId: input.operationId })
    expect(next.operationId).not.toBe(input.operationId)
    await vi.waitFor(() => expect(attempts().get(JSON.stringify(['refused-prompt', value.agentSessionId, input.operationId])))
      .toMatchObject({ operationId: input.operationId, phase: 'rejected', draft: '原意图的未应用事实', request: originalRequest }))
  })

  it('answers the original permission option once and keeps an unknown request unavailable when another request replaces it', async () => {
    const f = fixture(), value = session(), answer = deferred<void>()
    value.pendingInteraction = { request: { kind: 'permission', agentSessionId: value.agentSessionId, id: 'request-original', title: '原请求', evidence,
      permissionHook: { receiptId: 'request-original' },
      options: [{ id: 'exact-allow', label: '原选项', kind: 'allow-once' }, { id: 'exact-deny', label: '拒绝原请求', kind: 'reject-once' }] } }
    f.sessions.set(value.agentSessionId, value); f.respond.mockImplementationOnce(() => answer.promise)
    const view = await mount(<MobileConversationSurface {...props(f)} />)
    expect(view.element.querySelector('.agent-interaction__status')?.textContent).toBe('需要你答复')
    expect(button(view.element, '取消')).toBeDefined()
    expect(view.element.textContent).not.toContain('Needs your answer')
    await click(button(view.element, '原选项'))
    expect(f.respond).toHaveBeenCalledExactlyOnceWith({ agentSessionId: 'session-original', expectedRun: { runId: 'run-original' },
      expectedRequest: value.pendingInteraction.request, operationId: expect.any(String),
      response: { kind: 'permission', requestId: 'request-original', decision: { outcome: 'selected', optionId: 'exact-allow' } } })
    const newer = { ...value, pendingInteraction: { request: { ...value.pendingInteraction.request, id: 'request-new', title: '新请求', permissionHook: { receiptId: 'request-new' } } } }
    f.sessions.set(value.agentSessionId, newer)
    await act(async () => f.emit({ type: 'agent-session', session: newer }))
    await act(async () => answer.reject(new Error('transport lost')))
    expect(view.element.textContent).toContain('新请求')
    expect(button(view.element, '原选项').disabled).toBe(false)
    // Returning to the still-current original tuple cannot accidentally reopen its unknown answer.
    await act(async () => f.emit({ type: 'agent-session', session: value }))
    expect(view.element.textContent).toContain('还没确认答复是否送达')
    expect(view.element.querySelector('[data-request-id="request-original"]')).not.toBeNull()
    const card = view.element.querySelector('[data-request-id="request-original"]')!
    expect(card.querySelector('.mobile-permission-answer')?.textContent).toContain('原选项 仅本次')
    expect([...card.querySelectorAll('button')].map(item => [item.textContent, item.disabled]))
      .toEqual([['查询答复结果', false]])
    expect(f.respond).toHaveBeenCalledOnce()
  })

  it('retains reading when a history probe fails and accepts healthy Session input without gating on that probe', async () => {
    const f = fixture(), onStatusChange = vi.fn(), view = await mount(<MobileConversationSurface {...props(f)} onStatusChange={onStatusChange} />)
    f.readHistory.mockRejectedValueOnce(new Error('native transcript temporarily unavailable'))
    await refreshOriginal(view.element)
    expect([...view.element.querySelectorAll('[data-native-record-id]')].map(value => value.getAttribute('data-native-record-id')))
      .toEqual(['native-input', 'native-answer'])
    expect(onStatusChange.mock.calls.at(-1)?.[0].readingIssue).toContain('native transcript temporarily unavailable')
    await paste(view.element, '健康会话继续工作')
    await click(button(view.element, 'Send'))
    expect(f.submit).toHaveBeenCalledOnce()
    f.readHistory.mockResolvedValueOnce({ ...history(), agentSessionId: 'unexpected', items: [{ id: 'wrong', kind: 'assistant-message', contentParts: [{ kind: 'text', text: '错误会话历史' }] }] })
    await refreshOriginal(view.element)
    expect(view.element.textContent).not.toContain('错误会话历史')
    expect([...view.element.querySelectorAll('[data-native-record-id]')].map(value => value.getAttribute('data-native-record-id')))
      .toEqual(['native-input', 'native-answer'])
  })

  it('restores the durable draft, references and original unknown input after a cold remount without reinvoking it', async () => {
    const f = fixture(), receipt = deferred<void>(), options = props(f)
    f.submit.mockImplementationOnce(() => receipt.promise)
    const original = await mount(<MobileConversationSurface {...options} />)
    await paste(original.element, '冷启草稿 [工具](agentmux-skill:%2Foriginal%2Ftool.md)')
    await plainEnter(original.element)
    const input = f.submit.mock.calls[0]![0]
    const saved = savedConversation()
    expect(saved.attempts.at(0)?.[0]).toBe(JSON.stringify(['draft', 'session-original']))
    expect(saved.attempts.at(0)?.[1]).toMatchObject({
      operationId: input.operationId, runId: 'run-original', draft: '冷启草稿 [工具](agentmux-skill:%2Foriginal%2Ftool.md)', phase: 'sending',
      inputRequested: true, explicit: false, request: { condition: { expectedRun: { runId: 'run-original' }, afterSubmissionId: null }, execution: 'default' }
    })
    const previous = mounted.pop()!
    await act(async () => previous.root.unmount()); previous.element.remove()
    const restored = await mount(<MobileConversationSurface {...options} client={null}
      connection={{ state: 'unavailable', message: '重启后尚未授权' }} />)
    expect(editor(restored.element).textContent).toContain('冷启草稿')
    expect(editor(restored.element).textContent).toContain('工具')
    expect(restored.element.textContent).toContain('重启前的消息还没确认送达')
    expect(f.submit).toHaveBeenCalledOnce()
    await restored.render(<MobileConversationSurface {...options} />)
    expect(button(restored.element, 'Send').disabled).toBe(false)
    await paste(restored.element, '冷启后的补充')
    const beforeLate = savedConversation()
    const draft = beforeLate.drafts.find(([key]) => key === saved.attempts[0]?.[0])?.[1]
    expect(draft).toContain('冷启后的补充')
    expect(draft).toContain('agentmux-skill:')
    await act(async () => receipt.resolve())
    expect(editor(restored.element).textContent).toContain('冷启后的补充')
    // The original producer can settle after unmount. Its receipt only owns
    // that attempt, never the draft edited by the replacement reader.
    await vi.waitFor(() => expect(savedConversation().attempts[0]?.[1]).toMatchObject({
      operationId: input.operationId, runId: 'run-original', phase: 'confirmed', request: saved.attempts[0]?.[1].request }))
    expect(savedConversation().drafts).toEqual(beforeLate.drafts)
    expect(f.submit).toHaveBeenCalledOnce()
    f.setTimeline({ agentSessionId: 'session-original', revision: 2, items: [
      { id: `prompt:${input.operationId}`, agentSessionId: 'session-original', kind: 'user_message', status: 'complete', source: 'user', createdAt: _reshape_fixtureEpoch(0, 0, 2), updatedAt: _reshape_fixtureEpoch(0, 0, 2), title: 'Prompt', content: input.prompt, authorHuman: true }
    ] })
    await refreshOriginal(restored.element)
    expect(savedConversation().attempts.at(0)?.[1].phase).toBe('confirmed')
    expect(editor(restored.element).textContent).toContain('冷启后的补充')
    expect(button(restored.element, 'Send').disabled).toBe(false)
    expect(f.submit).toHaveBeenCalledOnce()
  })

  it('restores an unconfirmed original permission answer as unavailable and never automatically answers on startup', async () => {
    const f = fixture(), value = session(), receipt = deferred<void>()
    value.pendingInteraction = { request: { kind: 'permission', id: 'request-original', agentSessionId: value.agentSessionId, title: '冷启原请求', evidence,
      permissionHook: { receiptId: 'request-original' },
      options: [{ id: 'allow-original', label: '原答复', kind: 'allow-once' }] } }
    f.sessions.set(value.agentSessionId, value); f.respond.mockImplementationOnce(() => receipt.promise)
    const options = props(f), view = await mount(<MobileConversationSurface {...options} />)
    await click(button(view.element, '原答复'))
    const saved = savedConversation()
    expect(saved.responses).toEqual([[JSON.stringify(['session-original', 'run-original', 'request-original', f.respond.mock.calls[0]![0].operationId]), { phase: 'sending',
      original: { hostId: value.hostId, runtimeId: 'original-runtime', input: f.respond.mock.calls[0]![0] } }]])
    const previous = mounted.pop()!
    await act(async () => previous.root.unmount()); previous.element.remove()
    const restored = await mount(<MobileConversationSurface {...options} />)
    expect(restored.element.querySelector('[data-request-id="request-original"]')).not.toBeNull()
    expect(restored.element.textContent).toContain('重启前的答复还没确认送达')
    const card = restored.element.querySelector('[data-request-id="request-original"]')!
    expect(card.querySelector('.mobile-permission-answer')?.textContent).toContain('原答复 仅本次')
    expect([...card.querySelectorAll('button')].map(item => [item.textContent, item.disabled]))
      .toEqual([['查询答复结果', false]])
    await click(card.querySelector<HTMLElement>('.mobile-permission-answer')!)
    expect(f.respond).toHaveBeenCalledOnce()
    await refreshOriginal(restored.element)
    expect(f.respond).toHaveBeenCalledOnce()
    await act(async () => receipt.resolve())
    expect(restored.element.textContent).toContain('重启前的答复还没确认送达')
  })

  it('keeps unreadable original draft bytes intact while healthy SDK input and copying remain available', async () => {
    localStorage.setItem(STORAGE, '{unreadable-original-drafts')
    const f = fixture(), copy = vi.fn().mockResolvedValue(undefined)
    const view = await mount(<MobileConversationSurface {...props(f)} platform={createBrowserPlatform({ clipboard: { writeText: copy } })} />)
    expect(button(view.element, '复制当前草稿').closest('[role="status"]')).not.toBeNull()
    await paste(view.element, '存储坏了仍可编辑')
    expect(localStorage.getItem(STORAGE)).toBe('{unreadable-original-drafts')
    await click(button(view.element, '复制当前草稿'))
    expect(copy).toHaveBeenCalledExactlyOnceWith('存储坏了仍可编辑')
    expect(button(view.element, '复制当前草稿').disabled).toBe(false)
    await click(button(view.element, 'Send'))
    expect(f.submit).toHaveBeenCalledOnce()
    expect(localStorage.getItem(STORAGE)).toBe('{unreadable-original-drafts')
    expect(button(view.element, '复制当前草稿').closest('[role="status"]')).not.toBeNull()
  })

  it.each(['success', 'failure'] as const)('keeps a delayed conversation clipboard %s with the copied draft', async result => {
    const unreadable = '{unreadable-original-drafts'
    localStorage.setItem(STORAGE, unreadable)
    const f = fixture(), first = deferred<void>()
    const writeText = vi.fn(async (_text: string) => {}).mockImplementationOnce(() => first.promise)
    const view = await mount(<MobileConversationSurface {...props(f)} platform={createBrowserPlatform({ clipboard: { writeText } })} />)
    const originalEditor = editor(view.element)
    await paste(view.element, '原草稿 A')
    await click(button(view.element, '复制当前草稿'))
    expect(writeText).toHaveBeenNthCalledWith(1, '原草稿 A')
    await paste(view.element, '现在编辑 B')
    const currentDraft = originalEditor.textContent
    expect(currentDraft).toContain('现在编辑 B')
    await act(async () => { if (result === 'success') first.resolve(); else first.reject(new Error('原剪贴板写入失败')) })
    expect(view.element.textContent).not.toContain('已复制当前草稿。')
    expect(view.element.textContent).not.toContain('草稿未复制')
    await click(button(view.element, '复制当前草稿'))
    expect(writeText).toHaveBeenNthCalledWith(2, currentDraft)
    expect(view.element.textContent).toContain('已复制当前草稿。')
    expect(button(view.element, '复制当前草稿').disabled).toBe(false)
    expect(editor(view.element)).toBe(originalEditor)
    expect(localStorage.getItem(STORAGE)).toBe(unreadable)
    expect(f.submit).not.toHaveBeenCalled()
  })

  it('preserves previously durable bytes on a failed write, reports the gap, and retries only saving', async () => {
    const f = fixture(), view = await mount(<MobileConversationSurface {...props(f)} />)
    await paste(view.element, '先前保存的草稿')
    const original = localStorage.getItem(STORAGE)
    const originalStorage = localStorage, write = vi.fn(() => { throw new Error('quota exhausted') })
    vi.stubGlobal('localStorage', { getItem: originalStorage.getItem.bind(originalStorage), setItem: write })
    await paste(view.element, '本次未保存的补充')
    expect(editor(view.element).textContent).toContain('本次未保存的补充')
    expect(view.element.textContent).toContain('先前记录仍保留')
    expect(localStorage.getItem(STORAGE)).toBe(original)
    expect(write).toHaveBeenCalled()
    await click(button(view.element, 'Send'))
    expect(f.submit).toHaveBeenCalledOnce()
    expect(localStorage.getItem(STORAGE)).toBe(original)
    expect(view.element.textContent).toContain('先前记录仍保留')
    vi.stubGlobal('localStorage', originalStorage)
    await click(button(view.element, '重试保存'))
    expect(view.element.textContent).not.toContain('草稿暂时存不到这台手机上')
    expect(savedConversation().drafts).toEqual([[JSON.stringify(['draft', 'session-original']), '']])
    expect(f.submit).toHaveBeenCalledOnce()
  })

  it('searches and inserts declared Provider commands from MobileMessageTools without auto-submitting or losing prior draft text', async () => {
    const f = fixture()
    const view = await mount(<MobileConversationSurface {...props(f)} />)
    await paste(view.element, '先保留这段草稿')
    await click(button(view.element, 'Show the message tool row'))
    const trigger = button(view.element, 'Choose a command')
    await click(trigger)
    const search = document.querySelector<HTMLInputElement>('input[aria-label="查找命令"]')!
    expect(search).not.toBeNull()
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(search, 'compact')
      search.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const options = [...document.querySelectorAll<HTMLButtonElement>('.mobile-command-menu [data-choice]')]
    const chosen = options.find(item => item.querySelector('strong')?.textContent === '/compact')
    expect(chosen).toBeDefined()
    expect(options.every(item => item.textContent?.toLowerCase().includes('compact'))).toBe(true)
    await click(chosen!)
    expect(editor(view.element).textContent).toContain('先保留这段草稿')
    expect(editor(view.element).textContent).toContain('/compact')
    expect(f.submit).not.toHaveBeenCalled()
  })

  it('reads Skills only on demand and inserts the original selected reference through the real composer', async () => {
    const f = fixture(), original = f.client.agentSession('session-original'), path = fixturePath('workspace/.skills/review/SKILL.md')
    const forward = vi.fn(async () => ({ hostId: 'local', sourceHostId: original.hostId, agentSessionId: original.agentSessionId,
      providerId: original.providerId, workspacePath: original.workspacePath, skills: [
        { name: 'review-evidence', description: '核对原证据', path, source: 'project', version: '1.8.2' },
        { name: 'review-evidence', description: '历史资料', path: fixturePath('archive/notes/SKILL.md'), source: 'user' },
        { name: 'outline', description: '整理提纲', path: fixturePath('workspace/.skills/outline/SKILL.md'), source: 'project' }
      ] }))
    f.client.forwardRpc = forward as NonNullable<typeof f.client.forwardRpc>
    const view = await mount(<MobileConversationSurface {...props(f)} />)
    await paste(view.element, '保留正在编辑的正文 ')
    await click(button(view.element, 'Show the message tool row'))
    expect(forward).not.toHaveBeenCalled()
    await click(button(view.element, '选择 Skill'))
    expect(forward).toHaveBeenCalledExactlyOnceWith('skill.ls', { hostId: 'local', agentSessionId: original.agentSessionId })
    const search = document.querySelector<HTMLInputElement>('input[aria-label="查找 Skills"]')!
    const searchFor = async (value: string) => await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, value)
      search.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const names = () => [...document.querySelectorAll('.mobile-command-menu[role="dialog"] button[data-choice] strong')].map(choice => choice.textContent)
    await searchFor('evidence'); expect(names()).toEqual(['review-evidence', 'review-evidence'])
    await searchFor('archive/notes'); expect(names()).toEqual(['review-evidence'])
    expect(button(document.body, 'review-evidence 的用户来源与路径')).toBeDefined()
    await searchFor('项目'); expect(names()).toEqual(['review-evidence', 'outline'])
    await searchFor('1.8.2'); expect(names()).toEqual(['review-evidence'])
    const choices = [...document.querySelectorAll<HTMLButtonElement>('.mobile-command-menu[role="dialog"] button[data-choice]')]
    expect(view.element.querySelector('[aria-label="Skills"]')).toBeNull()
    expect(choices.map(choice => choice.querySelector('strong')!.textContent)).toEqual(['review-evidence'])
    const source = button(document.body, 'review-evidence 的项目来源与路径')
    expect(document.getElementById(choices[0]!.getAttribute('aria-describedby')!)?.textContent).toBe('项目')
    const detail = document.getElementById(source.getAttribute('aria-controls')!)!
    expect(detail.hidden).toBe(true)
    await click(source)
    expect(source.getAttribute('aria-expanded')).toBe('true')
    expect(detail.hidden).toBe(false)
    expect(detail.textContent).toBe(`版本 1.8.2${path}`)
    expect(editor(view.element).querySelector('[data-tool-reference]')).toBeNull()
    expect(f.submit).not.toHaveBeenCalled()
    await click(choices[0]!)
    expect(editor(view.element).textContent).toContain('保留正在编辑的正文')
    expect(editor(view.element).textContent).toContain('review-evidence')
    expect(editor(view.element).querySelector('[data-tool-reference="skill"]')?.getAttribute('title')).toBe(`Open reference: @${path}`)
    expect(f.submit).not.toHaveBeenCalled()
    await act(async () => editor(view.element).dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'z', ctrlKey: true })))
    expect(editor(view.element).textContent).toContain('保留正在编辑的正文')
    expect(editor(view.element).textContent).not.toContain('review-evidence')
  })

  it('keeps Skills read failures visible without disabling Send and rejects a late prior Session read', async () => {
    const f = fixture(), late = deferred<any>(), original = f.client.agentSession('session-original')
    const forward = vi.fn().mockRejectedValueOnce(new Error('Original discovery unavailable')).mockReturnValueOnce(late.promise)
    f.client.forwardRpc = forward
    const view = await mount(<MobileConversationSurface {...props(f)} />)
    await paste(view.element, '原草稿')
    await click(button(view.element, 'Show the message tool row')); await click(button(view.element, '选择 Skill'))
    expect(document.body.textContent).toContain('Original discovery unavailable')
    expect(button(view.element, 'Send').disabled).toBe(false)
    expect(editor(view.element).textContent).toContain('原草稿')
    await click(button(document.body, '重试读取 Skills'))
    const next = session('next-session'); f.sessions.set(next.agentSessionId, next)
    await view.render(<MobileConversationSurface {...props(f)} agentSessionId={next.agentSessionId} />)
    await act(async () => late.resolve({ hostId: 'local', sourceHostId: original.hostId, agentSessionId: original.agentSessionId,
      providerId: original.providerId, workspacePath: original.workspacePath, skills: [{ name: 'stale-skill', description: 'Old result', path: fixturePath('old/SKILL.md'), source: 'project' }] }))
    expect(document.body.textContent).not.toContain('stale-skill')
    expect(editor(view.element).textContent).not.toContain('原草稿')
    await view.render(<MobileConversationSurface {...props(f)} />)
    expect(editor(view.element).textContent).toContain('原草稿')
    expect(f.submit).not.toHaveBeenCalled()
  })
})

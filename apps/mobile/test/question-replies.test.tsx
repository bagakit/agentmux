import { readDeviceWorkface } from './read-device-workface'
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentMuxAgentSession, AgentMuxRpcResult, AgentSessionHistoryPage } from '@agentmux/core'
import type { AgentMuxHostedClient } from '@agentmux/core/hosted'
import { projectConversationTimeline, type AgentConversationReadPage } from '@agentmux/core/conversation'
import { questionReplyKey } from '@agentmux/client-ui/conversation-question-reply'
import { MobileApp } from '../src/MobileApp'
import { MobileConversationSurface } from '../src/conversation/MobileConversationSurface'
import { createLocalDrafts } from '../src/conversation/local-drafts'
import { mobileQuestionKey, reconcileMobileQuestionReplies, submitMobileQuestionReply } from '../src/conversation/question-replies'
import { createBrowserPlatform } from '../src/platform/browser'
import { DEVICE_WORKFACE_KEY, emptyDeviceWorkface, getDeviceWorkface } from '../src/recovery/device-workface'
import { mobileMemberDraftScope, parseMobileMemberSelection } from '../src/navigation/mobile-member-target'
import { button, click, deferred, editor, fixture, history, mount, mounted, paste, waitForElement } from './conversation-fixture'
vi.mock('@xterm/xterm', () => ({ Terminal: class {
  options: Record<string, unknown>; unicode = { activeVersion: '6' }; textarea = document.createElement('textarea'); rows = 24
  buffer = { active: { type: 'normal', baseY: 0, viewportY: 0 } }; element: HTMLElement | undefined
  parser = { registerOscHandler: () => ({ dispose() {} }) }
  constructor(options: Record<string, unknown>) { this.options = options }
  loadAddon() {} open(node: HTMLElement) { this.element = node; node.append(this.textarea) } dispose() { this.textarea.remove() }
  user: (() => void) | undefined; data: ((value: string) => void) | undefined
  input(value: string, user: boolean) { if (user) this.user?.(); this.data?.(value) }
  getSelection() { return '' } scrollToLine() {} focus() {} onUserInput(listener: () => void) { this.user = listener; return { dispose() {} } } onData(listener: (value: string) => void) { this.data = listener; return { dispose() {} } } onBinary() { return { dispose() {} } }
} }))
vi.mock('../src/terminal/reader', () => ({ createMobileTerminalReader: () => ({ setVisible() {}, dispose: async () => {}, retry: async () => {} }) }))
const sid = 'session-original', target = { source: history().source, turnId: 'original-turn', recordId: 'original-question' }, key = mobileQuestionKey(sid, target, { hostId: 'host-original', runtimeId: 'original-runtime' })
const page: AgentSessionHistoryPage = { ...history(), nextCursor: null, items: [{ id: target.recordId, turnId: target.turnId, kind: 'assistant-message', contentParts: [{ kind: 'text', text: '原始问题正文' }], questionRequest: { delivery: 'async', questions: [
  { id: 'first', prompt: '如何处理原工作面？', options: [{ id: 'keep', label: 'Keep original' }], acceptsText: true },
  { id: 'second', prompt: '补充说明', options: [], acceptsText: true }
] } }] }
const held = { phase: 'unknown' as const, runtimeId: 'original-runtime', hostId: 'host-original', diagnostic: { code: 'ORIGINAL_UNKNOWN', message: '原答复回执仍未知' }, input: { ...target, operationId: 'original-operation', expectedRun: { runId: 'run-original' }, afterSubmissionId: 'original-predecessor', answers: [{ questionId: 'first', answer: 'Original frozen answer' }] } }
const record = () => readDeviceWorkface().conversation
const attempt = (replyKey = key) => record().questions?.find(([id]: [string]) => id === replyKey)?.[1]
function questionFixture(historyPage = page) {
  const f = fixture(); f.setPage(historyPage)
  const agentSessionId = historyPage.agentSessionId
  const questionTarget = { ...target, source: historyPage.source }, replyKey = mobileQuestionKey(agentSessionId, questionTarget, { hostId: 'host-original', runtimeId: 'original-runtime' })
  f.sessions.set(agentSessionId, { ...f.sessions.get(sid)!, agentSessionId, nativeHandle: { kind: 'provider', providerId: historyPage.source.providerId, sessionId: historyPage.source.nativeSessionId } })
  const rpc = vi.fn(async (method: string) => {
    if (method === 'space.ls') return { catalog: { spaces: [], zones: [], tabs: [], regions: [], bindings: [], locations: [], agentPresentation: [] } }
    if (method === 'app.snapshot') return { agents: [] }
    if (method === 'agent.inspect') return { session: f.client.agentSession(agentSessionId), displayName: { override: null, availability: 'observed' } }
    throw new Error('Unexpected automatic RPC: ' + method)
  })
  const write = vi.fn(async (input: any) => ({ runId: input.expectedRun.runId, appliedByteRange: { startByte: 0, endByte: new TextEncoder().encode(input.data).length }, acceptedThroughByte: new TextEncoder().encode(input.data).length }))
  const reply = vi.fn<AgentMuxHostedClient['replySessionQuestion']>().mockImplementation(async input => ({
    agentSessionId: input.agentSessionId, source: input.source, recordId: input.recordId, questionIds: input.answers.map(answer => answer.questionId),
    operationId: input.operationId, outcome: 'submitted'
  }))
  const read: AgentMuxHostedClient['readAgentConversation'] = async input => {
    const sourceHostId = f.sessions.get(input.agentSessionId)!.hostId
    const original = await f.readHistory(input.agentSessionId)
    const timeline = projectConversationTimeline({ agentSessionId: input.agentSessionId, executionHostId: sourceHostId,
      historyPage: { ...original, sourceHostId } })
    const reference = { hostId: input.hostId, agentSessionId: input.agentSessionId }
    const checkpoint = { ...reference, sourceHostId, frontier: { ...reference, scope: timeline.scope, cuts: [] } }
    return { ...reference, sourceHostId, scope: timeline.scope, coverage: timeline.coverage,
      order: { ...timeline.order, direction: 'newest-first' }, budgetBytes: 4096, nextCursor: null,
      items: [...timeline.events].reverse().map(event => ({ kind: 'item', item: { event,
        records: timeline.records.filter(record => event.recordIds.includes(record.id)) } })),
      window: { id: 'original-question-window', revision: 1, itemCount: timeline.events.length, complete: true,
        view: 'original-question-view', replay: 'original-question-replay', checkpoint,
        outside: { older: null, newer: null }, navigation: { older: null, newer: null } } } satisfies AgentConversationReadPage
  }
  Object.assign(f.client, { forwardRpc: rpc, writeAgent: write, replySessionQuestion: reply,
    reattachAgent: vi.fn(), readRunReplay: vi.fn(), releaseRunAttachment: vi.fn(), resizeAgent: vi.fn(),
    readAgentConversation: read,
    readConversationChanges: async (input: Parameters<AgentMuxHostedClient['readConversationChanges']>[0]) => ({ ...await read(input), checkpoint: input.checkpoint, more: false }),
    observeConversation: async (input: Parameters<AgentMuxHostedClient['observeConversation']>[0]) => {
      const frame = await read(input)
      return { hostId: frame.hostId, sourceHostId: frame.sourceHostId, agentSessionId: frame.agentSessionId,
        scope: frame.scope, coverage: frame.coverage, closed: new AbortController().signal, dispose() {} }
    },
    releaseConversationView: async () => ({}),
    runtimeIdentity: () => ({ hostId: 'host-original', instanceId: 'original-runtime' }), runtimeOwnerIdentity: () => ({ runtimeId: 'original-runtime' }) })
  return { ...f, rpc, write, reply, questionTarget, replyKey }
}
type Declaration = AgentMuxRpcResult<'agent.provider.ls'>
function missingDirectory(historyPage = page) {
  const f = questionFixture(historyPage)
  const fence = { runtimeId: held.runtimeId, ownerInstanceId: 'original-instance' }
  const declaration: Declaration = { runtimeId: fence.runtimeId, routeHostId: 'local', observedAt: 1,
    catalog: f.client.catalog().filter(entry => entry.id === target.source.providerId) }
  const lookup = vi.fn(async (..._args: unknown[]): Promise<Declaration> => declaration)
  Object.assign(f.client, { runtimeOwnerIdentity: () => fence, sessionObservation: () => ({ state: 'unconfirmed', hasSnapshot: false }),
    catalog: () => { throw Object.assign(new Error('Directory unavailable'), { code: 'HOSTED_SESSION_OBSERVATION_UNCONFIRMED' }) },
    forwardRpc: (method: string, ...args: unknown[]) => method.startsWith('agent.provider.') ? lookup(method, ...args) : f.rpc(method) })
  const surface = () => <MobileConversationSurface client={f.client} agentSessionId={sid}
    connection={{ state: 'connected', message: 'connected' }} platform={createBrowserPlatform()} />
  return { ...f, lookup, declaration, fence, surface }
}
async function type(element: HTMLElement, value: string) { const field = element.querySelector<HTMLTextAreaElement>('[aria-label="你的答案，补充说明"]')!; expect(field.disabled).toBe(false); await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, value); field.dispatchEvent(new Event('input', { bubbles: true })) }) }
async function refresh(element: HTMLElement) { if (!element.querySelector('[aria-label="刷新对话"]')) await click(button(element, 'Show the message tool row')); await click(button(element, '刷新对话')) }
beforeEach(async () => { localStorage.clear(); await getDeviceWorkface().replaceBackup(emptyDeviceWorkface()) })
afterEach(async () => { for (const view of mounted.splice(0)) { await act(async () => view.root.unmount()); view.element.remove() } vi.restoreAllMocks() })
it('reads one exact Provider declaration for a visible question without the Hosted directory, then sends only the answer', async () => {
  const f = missingDirectory(), view = await mount(f.surface())
  await vi.waitFor(() => expect(view.element.querySelector('[data-question-action="send"]')).not.toBeNull())
  expect(view.element.textContent).not.toContain('异步问题能力观察未确认')
  await click(button(view.element, 'Keep original')); await type(view.element, 'Exact answer')
  await act(async () => f.emit({ type: 'agent-session', session: structuredClone(f.sessions.get(sid)!) }))
  expect(f.reply).not.toHaveBeenCalled()
  await click(button(view.element, '发送答案'))
  expect(f.lookup).toHaveBeenCalledExactlyOnceWith('agent.provider.ls', { hostId: 'local', providerId: target.source.providerId },
    expect.objectContaining({ signal: expect.anything() }), f.fence)
  expect(f.reply).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ...target, agentSessionId: sid,
    answers: [{ questionId: 'first', answer: 'Keep original' }, { questionId: 'second', answer: 'Exact answer' }] }))
  expect(f.write).not.toHaveBeenCalled(); expect(f.submit).not.toHaveBeenCalled()
})
it.each(['no question', 'declared unsupported', 'member'] as const)('does not request Provider declarations for %s', async reason => {
  const f = missingDirectory(reason === 'no question' ? history() : page)
  if (reason === 'declared unsupported') {
    delete f.declaration.catalog[0]!.capabilities.asyncQuestionReply
    f.client.catalog = () => f.declaration.catalog
  }
  if (reason === 'member') Object.assign(f.client, { memberRuntimeId: held.runtimeId, questionOnlyInteractions: true })
  const view = await mount(f.surface())
  if (reason !== 'no question') await click(button(view.element, 'Keep original'))
  else expect(view.element.textContent).toContain('原生回答')
  expect(view.element.querySelector('[data-question-action="send"]')).toBeNull()
  expect(f.lookup).not.toHaveBeenCalled()
})
it.each(['host', 'runtime', 'provider'] as const)('rejects a foreign %s declaration until explicit recheck without losing the answer', async mismatch => {
  const f = missingDirectory(), foreign = structuredClone(f.declaration)
  if (mismatch === 'host') foreign.routeHostId = 'another-host'
  if (mismatch === 'runtime') foreign.runtimeId = 'another-runtime'
  if (mismatch === 'provider') foreign.catalog[0]!.id = 'another-provider'
  f.lookup.mockResolvedValueOnce(foreign)
  const view = await mount(f.surface())
  await vi.waitFor(() => expect(f.lookup).toHaveBeenCalledOnce())
  await type(view.element, 'Still a draft')
  expect(view.element.querySelector('[data-question-action="send"]')).toBeNull()
  expect(f.lookup).toHaveBeenCalledOnce()
  await click(button(view.element, '重新核对问题能力'))
  await vi.waitFor(() => expect(view.element.querySelector('[data-question-action="send"]')).not.toBeNull())
  expect(view.element.querySelector<HTMLTextAreaElement>('[aria-label="你的答案，补充说明"]')!.value).toBe('Still a draft')
  expect(f.lookup).toHaveBeenCalledTimes(2)
  expect(f.reply).not.toHaveBeenCalled()
})
it('ignores a late Provider declaration from a replaced owner with the same Runtime and Session', async () => {
  const f = missingDirectory(), old = deferred<Declaration>(), current = deferred<Declaration>()
  f.lookup.mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise)
  const view = await mount(f.surface())
  await vi.waitFor(() => expect(f.lookup).toHaveBeenCalledOnce())
  const next = { ...f.fence, ownerInstanceId: 'other-instance' }
  Object.assign(f.client, { runtimeOwnerIdentity: () => next })
  await view.render(f.surface())
  await vi.waitFor(() => expect(f.lookup).toHaveBeenCalledTimes(2))
  expect(f.lookup.mock.calls[0]![2]).toMatchObject({ signal: { aborted: true } })
  expect(f.lookup.mock.calls[1]![3]).toEqual(next)
  await act(async () => old.resolve(f.declaration))
  expect(view.element.querySelector('[data-question-action="send"]')).toBeNull()
  await act(async () => current.resolve(f.declaration))
  expect(view.element.querySelector('[data-question-action="send"]')).not.toBeNull()
  expect(f.lookup).toHaveBeenCalledTimes(2)
})
it('keeps the draft typed on the first frame while the exact Session read is pending', async () => {
  const f = questionFixture(), read = deferred<AgentMuxAgentSession>(), session = f.sessions.get(sid)!
  vi.spyOn(f.client, 'agentSession').mockImplementation(() => { throw Error('Directory reader lost') })
  vi.mocked(f.client.readAgentSession).mockImplementation(() => read.promise)
  const view = await mount(<MobileConversationSurface client={f.client} agentSessionId={sid} preferFirstPage
    connection={{ state: 'connected', message: 'connected' }} platform={createBrowserPlatform()} />)
  await type(view.element, 'Before metadata')
  expect(f.client.readAgentSession).toHaveBeenCalledWith(sid)
  await act(async () => read.resolve(session))
  await vi.waitFor(() => expect(button(view.element, '发送答案')).toBeDefined())
  expect(view.element.querySelector<HTMLTextAreaElement>('[aria-label="你的答案，补充说明"]')!.value).toBe('Before metadata')
  expect(f.reply).not.toHaveBeenCalled()
})
it('isolates same-ID read-only member drafts even without a control channel', async () => {
  const member = (memberRuntimeId: string) => Object.assign(questionFixture().client, {
    memberRuntimeId, runtimeOwnerIdentity: () => null, replySessionQuestion: undefined
  })
  const a = member('member-A'), b = member('member-B'), platform = createBrowserPlatform()
  const surface = (client: typeof a) => <MobileConversationSurface client={client} agentSessionId={sid}
    connection={{ state: 'connected', message: 'connected' }} platform={platform} />
  const view = await mount(surface(a))
  await type(view.element, 'Only A')
  await view.render(<div />)
  await view.render(surface(b))
  const answer = () => view.element.querySelector<HTMLTextAreaElement>('[aria-label="你的答案，补充说明"]')!.value
  expect(answer()).toBe('')
  await type(view.element, 'Only B')
  await view.render(<div />)
  await view.render(surface(a))
  expect(answer()).toBe('Only A')
})
it.each(['host', 'runtime', 'unbound'] as const)('isolates same-ID question drafts and operations by execution owner (%s)', async mismatch => {
  const f = questionFixture(), local = createLocalDrafts()
  const other = { ...held, runtimeId: mismatch === 'runtime' ? 'foreign' : mismatch === 'unbound' ? null : held.runtimeId,
    hostId: mismatch === 'host' ? 'foreign' : held.hostId }
  const foreign = mismatch === 'unbound' ? questionReplyKey(sid, target) : mobileQuestionKey(sid, target, other)
  const drafts = [{ questionId: 'second', answer: 'Private foreign draft' }]
  local.questions.set(foreign, structuredClone(other))
  local.questionDrafts.set(foreign, drafts)
  await local.save('durable')
  const view = await mount(<MobileConversationSurface client={f.client} agentSessionId={sid} connection={{ state: 'connected', message: 'connected' }} platform={createBrowserPlatform()} />)
  expect(view.element.querySelector<HTMLTextAreaElement>('[aria-label="你的答案，补充说明"]')!.value).toBe('')
  expect(button(view.element, '发送答案').disabled).toBe(true)
  await click(button(view.element, 'Keep original')); await type(view.element, 'Only here')
  await click(button(view.element, '发送答案'))
  expect(f.reply).toHaveBeenCalledOnce()
  expect(f.reply.mock.calls[0]![0].answers).toEqual([{ questionId: 'first', answer: 'Keep original' }, { questionId: 'second', answer: 'Only here' }])
  expect(attempt(foreign)).toEqual(other)
  expect(record().questionDrafts).toContainEqual([foreign, drafts])
  expect(attempt()?.phase).toBe('submitted')
})
it('the mounted mobile card persists exact answers before sending them through the public reply API', async () => {
  const f = questionFixture()
  f.reply.mockImplementationOnce(async input => {
    expect(attempt()).toMatchObject({ phase: 'sending', hostId: 'host-original', runtimeId: 'original-runtime', input: {
      ...target, operationId: input.operationId, expectedRun: { runId: 'run-original' }, afterSubmissionId: null, answers: input.answers
    } })
    return { agentSessionId: input.agentSessionId, source: input.source, recordId: input.recordId,
      questionIds: input.answers.map(answer => answer.questionId), operationId: input.operationId, outcome: 'submitted' }
  })
  const view = await mount(<MobileConversationSurface client={f.client} agentSessionId={sid} connection={{ state: 'connected', message: 'connected' }} platform={createBrowserPlatform()} />)
  await click(button(view.element, 'Keep original')); await type(view.element, '  Exact second answer\nPreserve whitespace  ')
  await click(button(view.element, '发送答案'))
  expect(f.reply).toHaveBeenCalledExactlyOnceWith({ ...target, operationId: expect.any(String), expectedRun: { runId: 'run-original' },
    afterSubmissionId: null, answers: [{ questionId: 'first', answer: 'Keep original' }, { questionId: 'second', answer: '  Exact second answer\nPreserve whitespace  ' }],
    agentSessionId: sid, authorHuman: true, sourceChannel: 'question-reply' })
  expect(f.reply.mock.calls[0]![0]).not.toHaveProperty('expectedTurnId')
  expect(attempt().phase).toBe('submitted'); expect(view.element.textContent).toContain('已提交，待记录')
  expect(f.write).not.toHaveBeenCalled(); expect(f.submit).not.toHaveBeenCalled()
})

it.each([255, 256, 257, 'group'] as const)('retains the exact async operation and later draft across a cold open with a %s address', async length => {
  const sessionId = length === 'group' ? 'mote-group-agent-' + 'a'.repeat(64) : sid
  const source = { ...target.source, nativeSessionId: 'n'.repeat(36) }, turnId = 't'.repeat(36)
  const address = (recordId: string) => mobileQuestionKey(sessionId, { source, turnId, recordId }, held)
  const recordId = length === 'group' ? 'original-record-A' : 'r'.repeat(length - address('').length)
  const original = address(recordId)
  if (length === 'group') expect(original.length).toBeGreaterThan(256)
  else expect(original.length).toBe(length)
  const open = async (id: string) => {
    const f = questionFixture({ ...page, agentSessionId: sessionId, source, items: [{ ...page.items[0]!, id, turnId }] })
    const view = await mount(<MobileConversationSurface client={f.client} agentSessionId={sessionId}
      connection={{ state: 'connected', message: 'connected' }} platform={createBrowserPlatform()} />)
    const answer = () => view.element.querySelector<HTMLTextAreaElement>('[aria-label="你的答案，补充说明"]')!.value
    return { ...f, ...view, answer }
  }
  const first = await open(recordId)
  first.reply.mockRejectedValueOnce(new Error('lost original acknowledgement'))
  await click(button(first.element, 'Keep original'))
  await type(first.element, 'Frozen first answer')
  const draft = () => record().questionDrafts?.find(([id]) => id === original)?.[1]
  expect(draft()).toContainEqual({ questionId: 'second', answer: 'Frozen first answer' })
  await click(button(first.element, '发送答案'))
  expect(first.reply).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ agentSessionId: sessionId, source, turnId, recordId }))
  const frozen = first.reply.mock.calls[0]![0]
  expect(attempt(original)).toMatchObject({ phase: 'unknown', input: { operationId: frozen.operationId, answers: frozen.answers } })
  await type(first.element, 'Later private edit')
  await first.render(<div />)
  if (length === 'group') {
    const otherId = 'original-record-B', second = await open(otherId)
    expect(address(otherId).slice(0, 256)).toBe(original.slice(0, 256))
    expect(second.answer()).toBe('')
    await click(button(second.element, 'Keep original'))
    await type(second.element, 'Second record only')
    await click(button(second.element, '发送答案'))
    expect(second.reply).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ recordId: otherId }))
    expect(attempt(address(otherId))).toMatchObject({ phase: 'submitted', input: { recordId: otherId } })
    await second.render(<div />)
  }
  const reopened = await open(recordId)
  expect(reopened.reply).not.toHaveBeenCalled()
  expect(reopened.answer()).toBe('Later private edit')
  expect(attempt(original)?.phase).toBe('unknown')
  await click(button(reopened.element, '继续原发送'))
  expect(reopened.reply).toHaveBeenCalledExactlyOnceWith(frozen)
  expect(attempt(original)?.phase).toBe('submitted')
  expect(draft()).toContainEqual({ questionId: 'second', answer: 'Later private edit' })
  expect(reopened.submit).not.toHaveBeenCalled()
  expect(reopened.write).not.toHaveBeenCalled()
})
it('keeps an original member draft and unknown manual send through a paged cold open', async () => {
  const source = 's'.repeat(64), regionId = 'r'.repeat(80)
  const selection = parseMobileMemberSelection({ sourceRuntimeId: source, target: {
    reference: { runtimeId: source, spaceId: 'p'.repeat(80) }, regionId, runtimeId: held.runtimeId,
    agentSessionId: sid, expectedRun: held.input.expectedRun, expectedAdmission: { kind: 'creation', operationId: 'origin' }
  } })
  const scope = mobileMemberDraftScope(selection, sid), address = JSON.stringify(['draft', scope])
  expect(address.length).toBeGreaterThan(256)
  const f = fixture(), open = () => mount(<MobileConversationSurface client={f.client} agentSessionId={sid} draftScope={scope}
    connection={{ state: 'connected', message: 'connected' }} platform={createBrowserPlatform()} />)
  f.submit.mockRejectedValueOnce(new Error('original receipt unknown'))
  const first = await open()
  await paste(first.element, 'Long member original')
  expect(record().drafts).toContainEqual([address, 'Long member original'])
  await click(button(first.element, 'Send'))
  expect(f.submit).toHaveBeenCalledOnce()
  await paste(first.element, ' later edit')
  await first.render(<div />)
  const reopened = await open()
  expect(record().attempts).toContainEqual([address, expect.objectContaining({ phase: 'unknown', draft: 'Long member original',
    operationId: f.submit.mock.calls[0]![0].operationId, manualInput: expect.objectContaining({ agentSessionId: sid }) })])
  expect(editor(reopened.element).textContent).toContain('later edit')
  expect(f.submit).toHaveBeenCalledOnce()
})

it('uses the clicked native record and exact Session when directory observation is unavailable', async () => {
  const f = questionFixture()
  const view = await mount(<MobileConversationSurface client={f.client} agentSessionId={sid} connection={{ state: 'connected', message: 'connected' }} platform={createBrowserPlatform()} />)
  await click(button(view.element, 'Keep original')); await type(view.element, 'Exact answer')
  vi.spyOn(f.client, 'agentSession').mockImplementation(() => { throw Error('Directory reader lost') })
  const read = vi.mocked(f.client.readAgentSession)
  read.mockClear()
  await click(button(view.element, '发送答案'))
  expect(read).toHaveBeenCalledWith(sid)
  expect(f.reply).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ...target, agentSessionId: sid,
    expectedRun: { runId: 'run-original' }, answers: [{ questionId: 'first', answer: 'Keep original' }, { questionId: 'second', answer: 'Exact answer' }] }))
  expect(attempt().phase).toBe('submitted')
})
it('does not freeze a nonexistent send when the question method disappears after rendering', async () => {
  const f = questionFixture()
  const view = await mount(<MobileConversationSurface client={f.client} agentSessionId={sid} connection={{ state: 'connected', message: 'connected' }} platform={createBrowserPlatform()} />)
  await click(button(view.element, 'Keep original')); await type(view.element, 'Still editable')
  const send = button(view.element, '发送答案')
  Object.assign(f.client, { replySessionQuestion: undefined })
  await click(send)
  expect(f.reply).not.toHaveBeenCalled()
  expect(attempt()).toBeUndefined()
  expect(record().questionDrafts[0][1]).toContainEqual({ questionId: 'second', answer: 'Still editable' })
  expect(view.element.textContent).toContain('原目标尚未提供这项操作能力')
})
it('refuses changed targets at click time and keeps a frozen original independent of the new draft', async () => {
  const f = questionFixture(), session = f.sessions.get(sid)!, local = createLocalDrafts()
  const owner = { session, runtimeId: held.runtimeId }
  const send = () => submitMobileQuestionReply(local, sid, f.client, { ...target, answers: [{ questionId: 'first', answer: 'Later draft' }] }, () => {}, owner)
  for (const changed of [{ ...session, agentSessionId: 'foreign' }, { ...session, hostId: 'foreign' },
    { ...session, run: { runId: 'foreign' } }, { ...session, nativeHandle: { kind: 'provider' as const, providerId: session.providerId, sessionId: 'foreign' } }]) {
    f.sessions.set(sid, changed)
    await expect(send()).rejects.toThrow('无法确认原问题')
    expect(local.questions.has(key)).toBe(false)
  }
  f.sessions.set(sid, session)
  local.questions.set(key, structuredClone(held))
  const identity = vi.spyOn(f.client, 'runtimeOwnerIdentity').mockReturnValue(null)
  await expect(send()).rejects.toThrow('无法确认原问题')
  expect(local.questions.get(key)).toEqual(held)
  identity.mockRestore()
  expect(f.reply).not.toHaveBeenCalled()
  await send()
  expect(f.reply).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(held.input))
})
it('keeps an async failure on the original operation without sending the answer or exception to diagnostics', async () => {
  const f = questionFixture(), local = createLocalDrafts(), report = vi.fn().mockRejectedValue(Error('No journal'))
  const fence = { runtimeId: held.runtimeId, ownerInstanceId: 'instance-one' }
  Object.assign(f.client, { forwardRpc: report, runtimeOwnerIdentity: () => fence })
  local.questions.set(key, structuredClone(held))
  const failure = Object.assign(Error('private body'), { code: 'private-code', detail: 'private detail' })
  f.reply.mockRejectedValue(failure)
  await expect(submitMobileQuestionReply(local, sid, f.client, { ...target, answers: held.input.answers }, () => {},
    { session: f.sessions.get(sid), runtimeId: held.runtimeId })).rejects.toBe(failure)
  await vi.waitFor(() => expect(report).toHaveBeenCalledExactlyOnceWith('message.delivery.report', { hostId: 'local',
    record: expect.objectContaining({ agentSessionId: sid, hostId: held.hostId, operationId: held.input.operationId,
      expectedRunId: 'run-original', stage: 'question.async.dispatch', promptDigest: null }) }, {}, fence))
  const { record } = report.mock.calls[0]![1]
  expect(JSON.stringify(record)).not.toMatch(/private|Original frozen answer|original-question|native-session-original|stack/)
  expect(local.diagnostics.get(record.logId)).toMatchObject({ owner: 'runtime:original-runtime', localSaved: true })
  expect(f.reply).toHaveBeenCalledTimes(1)
  expect(local.questions.get(key)?.phase).toBe('unknown')
})
it.each(['member', 'changed'] as const)('does not forward async diagnostics through a %s connection', async kind => {
  const f = questionFixture(), local = createLocalDrafts()
  Object.assign(f.client, { questionOnlyInteractions: kind === 'member' })
  f.reply.mockImplementation(async () => {
    if (kind === 'changed') Object.assign(f.client, { runtimeOwnerIdentity: () => ({ runtimeId: 'other-runtime' }) })
    throw Error('lost reply')
  })
  const failed = vi.spyOn(local.diagnostics, 'failed')
  await expect(submitMobileQuestionReply(local, sid, f.client, { ...target, answers: held.input.answers }, () => {},
    { session: f.sessions.get(sid), runtimeId: held.runtimeId })).rejects.toThrow('lost reply')
  await vi.waitFor(() => expect(failed).toHaveBeenCalledTimes(1))
  const log = local.diagnostics.get(failed.mock.calls[0]![0].logId)
  expect(log).toMatchObject({ localSaved: true, owner: kind === 'member' ? null : 'runtime:original-runtime' })
  expect(f.rpc).not.toHaveBeenCalled()
  expect(f.reply).toHaveBeenCalledTimes(1)
})
function changedQuestionCondition() {
  return Object.assign(new Error('Another input was admitted first'), { code: 'AGENT_PROMPT_CONDITION_CHANGED',
    controlFailure: { disposition: 'not_applied', confirmedInputBytes: 0 } })
}
it('a competing input before first question admission allows only an explicit new send with the current draft and predecessor', async () => {
  const f = questionFixture(), first = deferred<never>()
  f.reply.mockReturnValueOnce(first.promise)
  const surface = <MobileConversationSurface client={f.client} agentSessionId={sid}
    connection={{ state: 'connected', message: 'connected' }} platform={createBrowserPlatform()} />
  const view = await mount(surface)
  await click(button(view.element, 'Keep original')); await type(view.element, 'First answer')
  await click(button(view.element, '发送答案'))
  expect(f.reply).toHaveBeenCalledOnce()
  const original = f.reply.mock.calls[0]![0]
  expect(original.afterSubmissionId).toBeNull()
  expect(attempt()).toMatchObject({ phase: 'sending', input: { operationId: original.operationId } })
  expect(view.element.querySelector<HTMLButtonElement>('[data-question-action="send"]')?.disabled).toBe(true)
  await type(view.element, 'Edited while waiting')
  const selected = { questionId: 'first', answer: 'Keep original' }
  const edited = [selected, { questionId: 'second', answer: 'Edited while waiting' }]
  await act(async () => first.reject(changedQuestionCondition()))
  expect(attempt()).toMatchObject({ phase: 'rejected', diagnostic: { code: 'AGENT_PROMPT_CONDITION_CHANGED' },
    input: { ...target, operationId: original.operationId, afterSubmissionId: null,
      answers: [selected, { questionId: 'second', answer: 'First answer' }] } })
  expect(record().questionDrafts).toContainEqual([key, edited])
  const notice = view.element.querySelector<HTMLDetailsElement>('.agent-interaction--async details:has(.agent-question__diagnostic)')!
  expect(notice.querySelector('summary')?.textContent).toBe('对话已有新输入，核对草稿后再发送')
  expect(notice.open).toBe(false)
  expect(notice.querySelector('.agent-question__diagnostic')?.textContent).toBe('Another input was admitted first')
  expect(view.element.textContent).not.toContain('继续原发送')
  expect(button(view.element, '发送答案').disabled).toBe(false)
  await view.render(<div />); await view.render(surface)
  expect(view.element.querySelector<HTMLTextAreaElement>('[aria-label="你的答案，补充说明"]')!.value).toBe('Edited while waiting')
  expect(f.reply).toHaveBeenCalledOnce()
  // Only the authoritative point read sees the new predecessor. The displayed Session is stale.
  f.sessions.set(sid, { ...f.sessions.get(sid)!, promptCompletionAdmission: {
    operationId: 'competing-phase', submissionId: 'competing-input', acknowledged: true, startByte: 0, endByte: 1 } })
  await click(button(view.element, '发送答案'))
  expect(f.reply).toHaveBeenCalledTimes(2)
  const next = f.reply.mock.calls[1]![0]
  expect(next.operationId).not.toBe(original.operationId)
  expect(next).toEqual({ ...original, operationId: expect.any(String), afterSubmissionId: 'competing-input', answers: edited })
  expect(attempt()).toMatchObject({ phase: 'submitted', input: { operationId: next.operationId, answers: edited } })
  expect(view.element.textContent).toContain('已提交，待记录')
  expect(view.element.textContent).not.toContain('对话已有新输入，核对草稿后再发送')
  expect(view.element.querySelector('[data-question-action="send"]')).toBeNull()
  for (const action of [f.write, f.submit, f.respond]) expect(action).not.toHaveBeenCalled()
})
it.each(['lost receipt', 'changed condition'])('explicit unknown retries reuse the original reply identity and answers after a %s', async failure => {
  const f = questionFixture(), local = createLocalDrafts(); local.questions.set(key, structuredClone(held)); await local.save()
  f.reply.mockRejectedValueOnce(failure === 'changed condition' ? changedQuestionCondition() : new Error('Original reply acknowledgement unavailable'))
  const view = await mount(<MobileConversationSurface client={f.client} agentSessionId={sid} connection={{ state: 'connected', message: 'connected' }} platform={createBrowserPlatform()} />)
  await click(button(view.element, 'Keep original')); await type(view.element, 'Later editable answer')
  await click(button(view.element, '继续原发送'))
  expect(attempt()).toMatchObject({ phase: 'unknown', input: held.input })
  expect(view.element.textContent).toContain('送达待核对')
  expect(view.element.textContent).not.toContain('对话已有新输入，核对草稿后再发送')
  await click(button(view.element, '继续原发送'))
  expect(f.reply).toHaveBeenCalledTimes(2)
  expect(f.reply.mock.calls[0]![0]).toEqual({ ...held.input, agentSessionId: sid, authorHuman: true, sourceChannel: 'question-reply' })
  expect(f.reply.mock.calls[1]![0]).toEqual(f.reply.mock.calls[0]![0])
  expect(record().questionDrafts[0][1]).toContainEqual({ questionId: 'second', answer: 'Later editable answer' })
  expect(attempt().phase).toBe('submitted')
  for (const action of [f.write, f.submit, f.respond]) expect(action).not.toHaveBeenCalled()
})
it('a failed device write keeps the mounted answer editable and visible without dispatching it', async () => {
  const f = questionFixture(), view = await mount(<MobileConversationSurface client={f.client} agentSessionId={sid} connection={{ state: 'connected', message: 'connected' }} platform={createBrowserPlatform()} />)
  expect(button(view.element, '发送答案').disabled).toBe(true)
  await click(button(view.element, 'Keep original')); await type(view.element, 'Answer retained before dispatch')
  expect(button(view.element, '发送答案').disabled).toBe(false)
  const set = localStorage.setItem.bind(localStorage)
  const write = vi.spyOn(localStorage, 'setItem').mockImplementation((storageKey, value) => {
    if (storageKey === DEVICE_WORKFACE_KEY) throw new Error('Device save unavailable')
    return set(storageKey, value)
  })
  await click(button(view.element, '发送答案'))
  expect(f.reply).not.toHaveBeenCalled(); expect(view.element.textContent).toContain('尚未持久保存')
  expect(view.element.querySelector<HTMLTextAreaElement>('[aria-label="你的答案，补充说明"]')!.value).toBe('Answer retained before dispatch')
  expect(button(view.element, '发送答案').disabled).toBe(false)
  const retained = JSON.parse(await getDeviceWorkface().exportCommittedBackup()).workface.conversation.questions
  expect(retained).toEqual([[key, expect.objectContaining({ phase: 'rejected', input: expect.objectContaining({
    answers: [{ questionId: 'first', answer: 'Keep original' }, { questionId: 'second', answer: 'Answer retained before dispatch' }]
  }) })]])
  write.mockRestore(); await click(button(view.element, '发送答案'))
  expect(f.reply).toHaveBeenCalledExactlyOnceWith({ ...target, operationId: expect.any(String), expectedRun: { runId: 'run-original' },
    afterSubmissionId: null, answers: [{ questionId: 'first', answer: 'Keep original' }, { questionId: 'second', answer: 'Answer retained before dispatch' }],
    agentSessionId: sid, authorHuman: true, sourceChannel: 'question-reply' })
  expect(attempt().phase).toBe('submitted')
})
it('uses the original device owner persistence result even while another storage owner is healthy', async () => {
  const f = questionFixture(), raw = JSON.stringify(emptyDeviceWorkface())
  const storage = { getItem: () => raw, setItem: () => { throw new Error('Original device write unavailable') } }
  const local = createLocalDrafts(() => storage)
  expect(getDeviceWorkface().snapshot().issue).toBeNull()
  await expect(submitMobileQuestionReply(local, sid, f.client, { ...target, answers: held.input.answers }, () => {},
    { session: f.sessions.get(sid), runtimeId: held.runtimeId })).rejects.toThrow('尚未持久保存')
  expect(f.reply).not.toHaveBeenCalled(); expect(local.questions.get(key)).toMatchObject({ phase: 'rejected', input: { answers: held.input.answers } })
  expect(local.saveIssue).toContain('尚未持久保存'); expect(getDeviceWorkface().snapshot().issue).toBeNull()
})
it('actual MobileApp edits two answers, copies a plain answer, opens the same original terminal in watch mode and retains drafts/unknown on return', async () => {
  const f = questionFixture(), local = createLocalDrafts(); local.questions.set(key, structuredClone(held)); await local.save()
  await getDeviceWorkface().updateNavigation({ selectedSessionId: sid, hostUrl: '', panel: 'conversation' })
  const platform = createBrowserPlatform(), copy = vi.spyOn(platform, 'copyText').mockResolvedValue(true)
  const view = await mount(<MobileApp client={f.client} connection={{ state: 'connected', message: '原连接' }} platform={platform}/>)
  await click(button(view.element, 'Keep original')); await type(view.element, '  第二题答案\n保留空白  ')
  await click(button(view.element, '复制答案，补充说明')); expect(copy.mock.calls[0]![0]).toBe('  第二题答案\n保留空白  ')
  const draft = structuredClone(record().questionDrafts), frozen = structuredClone(attempt())
  await click(button(view.element, '打开原终端'))
  expect((await waitForElement(view.element, '.mobile-terminal')).getAttribute('data-control')).toBe('watch')
  expect(readDeviceWorkface().selectedSessionId).toBe(sid)
  expect(f.write).not.toHaveBeenCalled(); expect(f.submit).not.toHaveBeenCalled(); expect(f.rpc.mock.calls.some(([method]) => method === 'agent.question.reply' || method.includes('goal.pause'))).toBe(false)
  await click(button(view.element, '控制终端'))
  await click(button(view.element, '终端 Esc'))
  await vi.waitFor(() => expect(f.write).toHaveBeenCalledExactlyOnceWith({ agentSessionId: sid, expectedRun: { runId: 'run-original' }, data: '\u001b', source: 'user' }))
  await click(button(view.element, '返回对话'))
  expect(view.element.querySelector<HTMLTextAreaElement>('[aria-label="你的答案，补充说明"]')!.value).toBe('  第二题答案\n保留空白  ')
  expect(record().questionDrafts).toEqual(draft); expect(attempt()).toEqual(frozen)
  expect(view.element.querySelector('.agent-question__original')?.textContent).toContain('original-runtime')
})
it('same-source native answers update the card while preserving complete unknown and diagnostic; a previously confirmed record is untouched', async () => {
  const f = questionFixture(), local = createLocalDrafts(); local.questions.set(key, structuredClone(held)); await local.save()
  const platform = createBrowserPlatform(), view = await mount(<MobileConversationSurface client={f.client} agentSessionId={sid} connection={{ state: 'connected', message: 'connected' }} platform={platform} onShowTerminal={vi.fn()}/>)
  for (const answer of ['Original frozen answer', 'Different native answer']) {
    f.setPage({ ...page, items: [...page.items, { id: 'native-answer', kind: 'user-message', contentParts: [], questionAnswers: [{ questionId: 'first', answer }, { questionId: 'second', answer: 'Recorded second answer' }] }] })
    await refresh(view.element); expect(view.element.textContent).toContain('已记录答案'); expect(attempt()).toEqual(held)
    expect(view.element.textContent).toContain('原答复是否送达仍待核对'); expect(view.element.textContent).toContain(held.diagnostic.message)
  }
  const confirmed = { ...held, phase: 'confirmed' as const }, owner = createLocalDrafts(); owner.questions.set(key, confirmed); await owner.save()
  expect(await reconcileMobileQuestionReplies(owner, sid)).toBe(false); expect(owner.questions.get(key)).toBe(confirmed)
})
it('only exact original whole-operation notApplied can release unknown; Host/Run/Runtime/operation and foreign SID never do', async () => {
  const f = questionFixture(), local = createLocalDrafts(); local.questions.set(key, structuredClone(held)); await local.save()
  const session = f.sessions.get(sid)!, negative = { ...session, promptCompletionAdmission: { operationId: 'original-phase', submissionId: held.input.operationId, startByte: 0, endByte: 10, notApplied: true, intent: { run: session.run, ownerInstanceId: 'owner', prompt: 'original', plan: { kind: 'single-phase' as const, data: 'original' } } } }
  for (const wrong of [{ ...negative, hostId: 'other-host' }, { ...negative, run: { runId: 'other-run' } }, { ...negative, agentSessionId: 'other' }, { ...negative, promptCompletionAdmission: { ...negative.promptCompletionAdmission, submissionId: 'other-operation' } }]) { expect(await reconcileMobileQuestionReplies(local, sid, wrong, held.runtimeId)).toBe(false); expect(local.questions.get(key)).toEqual(held) }
  expect(await reconcileMobileQuestionReplies(local, sid, negative, 'other-runtime')).toBe(false)
  expect(await reconcileMobileQuestionReplies(local, sid, negative, held.runtimeId)).toBe(true); expect(local.questions.get(key)?.phase).toBe('rejected')
  const unbound = { ...held, runtimeId: null }; local.questions.set(key, unbound); expect(await reconcileMobileQuestionReplies(local, sid, negative, held.runtimeId)).toBe(false); expect(local.questions.get(key)).toBe(unbound)
})
it('keeps editing/terminal/clipboard failure available after device save failure and ignores clipboard callbacks after another SID/Host/Run/source', async () => {
  const f = questionFixture(), platform = createBrowserPlatform(), copy = vi.spyOn(platform, 'copyText').mockResolvedValue(false), showTerminal = vi.fn()
  const surface = (id = sid) => <MobileConversationSurface client={f.client} agentSessionId={id} connection={{ state: 'connected' as const, message: 'connected' }} platform={platform} onShowTerminal={showTerminal}/>
  const view = await mount(surface()); await click(button(view.element, 'Keep original')); await type(view.element, 'Original answer'); await click(button(view.element, '复制答案，补充说明')); expect(view.element.textContent).toContain('重新复制')
  const set = localStorage.setItem.bind(localStorage); vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => { if (key === DEVICE_WORKFACE_KEY) throw new Error('Device save unavailable'); return set(key, value) })
  await type(view.element, 'Unsaved answer retained'); await vi.waitFor(() => expect(view.element.textContent).toContain('尚未持久保存'))
  expect(button(view.element, '发送答案').disabled).toBe(false)
  await click(button(view.element, '发送答案')); expect(f.reply).not.toHaveBeenCalled()
  expect(view.element.querySelector('.agent-interaction--async')?.textContent).toContain('尚未持久保存')
  await click(button(view.element, '打开原终端')); expect(showTerminal).toHaveBeenCalledOnce(); expect(f.write).not.toHaveBeenCalled()
  const pending = deferred<boolean>(); copy.mockImplementationOnce(() => pending.promise); await click(button(view.element, '复制答案，补充说明'))
  const other = f.sessions.get('other')!; f.sessions.set('other', { ...other, hostId: 'other-host', run: { runId: 'other-run' } }); f.setPage({ ...page, agentSessionId: 'other', source: { ...page.source, nativeSessionId: 'other-source' } })
  await view.render(surface('other')); await act(async () => pending.resolve(true))
  expect(view.element.querySelector('.agent-interaction--async')?.textContent).not.toContain('Copied'); expect(f.write).not.toHaveBeenCalled()
})

it('actual mobile surface treats changed or unknown current native source as retained viewing while keeping the original draft/copy/navigation', async () => {
  const f = questionFixture(), platform = createBrowserPlatform(), copy = vi.spyOn(platform, 'copyText').mockResolvedValue(true), show = vi.fn()
  const view = await mount(<MobileConversationSurface client={f.client} agentSessionId={sid} connection={{ state: 'connected', message: 'connected' }} platform={platform} onShowTerminal={show}/>)
  await type(view.element, 'Kept draft across source changes'); expect(button(view.element, '发送答案')).toBeDefined()
  for (const nativeHandle of [{ kind: 'provider' as const, providerId: 'codex', sessionId: 'changed-native-source' }, undefined]) {
    const { nativeHandle: _previousHandle, ...retained } = f.sessions.get(sid)!
    const next = nativeHandle ? { ...retained, nativeHandle } : retained
    await act(async () => { f.sessions.set(sid, next); f.emit({ type: 'agent-session', session: next }) })
    expect(button(view.element, '打开原终端')).toBeDefined(); expect(view.element.textContent).toContain('准确回复通道暂不可用')
    expect(view.element.querySelector<HTMLTextAreaElement>('[aria-label="你的答案，补充说明"]')!.disabled).toBe(false)
    await click(button(view.element, '复制答案，补充说明')); expect(copy.mock.lastCall?.[0]).toBe('Kept draft across source changes')
  }
  await click(button(view.element, '打开原终端')); expect(show).toHaveBeenCalledOnce(); expect(f.write).not.toHaveBeenCalled(); expect(f.submit).not.toHaveBeenCalled()
})

it.each([target.source.nativeSessionId, 'selected-other-native'])('mounted mobile replies to selected Run member %s with the original operation and separate later drafts', async nativeSessionId => {
  const f = questionFixture({ ...page, source: { ...target.source, nativeSessionId } }), local = createLocalDrafts()
  const original = { ...held, input: { ...held.input, ...f.questionTarget } }
  local.questions.set(f.replyKey, structuredClone(original)); await local.save()
  const session = f.sessions.get(sid)!
  f.sessions.set(sid, { ...session, nativeBinding: { source: 'user-selected', run: session.run, observedAt: session.updatedAt },
    nativeSourceObservation: { state: 'ambiguous', run: session.run, observedAt: session.updatedAt, reason: 'frontend-selection-unconfirmed',
      candidates: [target.source.nativeSessionId, 'selected-other-native'].map(sessionId => ({ kind: 'provider', providerId: 'codex', sessionId })) } })
  f.reply.mockImplementation(async input => {
    expect(attempt(f.replyKey)).toMatchObject({ phase: 'sending', input: original.input })
    return { agentSessionId: input.agentSessionId, source: input.source, recordId: input.recordId,
      questionIds: input.answers.map(answer => answer.questionId), operationId: input.operationId, outcome: 'submitted' }
  }).mockRejectedValueOnce(new Error('Original reply acknowledgement unavailable'))
  const show = vi.fn(), view = await mount(<MobileConversationSurface client={f.client} agentSessionId={sid} connection={{ state: 'connected', message: 'connected' }} platform={createBrowserPlatform()} onShowTerminal={show}/>)
  await type(view.element, 'Later answer stays a separate draft')
  await click(button(view.element, '继续原发送'))
  expect(f.reply).toHaveBeenCalledExactlyOnceWith({ ...original.input, agentSessionId: sid, authorHuman: true, sourceChannel: 'question-reply' })
  expect(attempt(f.replyKey)).toMatchObject({ phase: 'unknown', input: original.input })
  await click(button(view.element, '继续原发送'))
  expect(f.reply).toHaveBeenCalledTimes(2)
  expect(f.reply.mock.calls[1]).toEqual(f.reply.mock.calls[0])
  expect(attempt(f.replyKey).phase).toBe('submitted')
  expect(record().questionDrafts.find(([id]: [string]) => id === f.replyKey)?.[1]).toEqual([...original.input.answers, { questionId: 'second', answer: 'Later answer stays a separate draft' }])
  for (const action of [f.write, f.submit, f.respond, show]) expect(action).not.toHaveBeenCalled()
})

it('mounted mobile retains selected-target drafts and original operations when current source facts cannot qualify their exact owner', async () => {
  const f = questionFixture(), local = createLocalDrafts(); local.questions.set(key, structuredClone(held)); await local.save()
  const session = f.sessions.get(sid)!, selected = { ...session,
    nativeBinding: { source: 'user-selected' as const, run: session.run, observedAt: session.updatedAt },
    nativeSourceObservation: { state: 'ambiguous' as const, run: session.run, observedAt: session.updatedAt, reason: 'frontend-selection-unconfirmed',
      candidates: [{ kind: 'provider' as const, providerId: 'codex', sessionId: target.source.nativeSessionId }] } }
  const show = vi.fn(), view = await mount(<MobileConversationSurface client={f.client} agentSessionId={sid} connection={{ state: 'connected', message: 'connected' }} platform={createBrowserPlatform()} onShowTerminal={show}/>)
  await type(view.element, 'Preserved across unavailable sources')
  const { candidates: _candidates, ...missingCandidates } = selected.nativeSourceObservation
  const states: AgentMuxAgentSession[] = [
    { ...selected, nativeSourceObservation: { ...selected.nativeSourceObservation, state: 'unknown' } },
    { ...selected, nativeSourceObservation: { ...selected.nativeSourceObservation, state: 'changed' } },
    { ...selected, nativeBinding: { ...selected.nativeBinding, run: { runId: 'old-run' } } },
    { ...selected, nativeSourceObservation: missingCandidates },
    { ...selected, nativeSourceObservation: { ...selected.nativeSourceObservation, candidates: [{ kind: 'provider', providerId: 'codex', sessionId: 'foreign-native' }] } },
    { ...selected, nativeHandle: { kind: 'provider', providerId: 'codex', sessionId: 'foreign-native' },
      nativeSourceObservation: { ...selected.nativeSourceObservation, candidates: [{ kind: 'provider', providerId: 'codex', sessionId: 'foreign-native' }] } }
  ]
  for (const next of states) {
    await act(async () => f.emit({ type: 'agent-session', session: next }))
    expect(view.element.querySelector('[data-question-action="send"]')).toBeNull()
    expect(button(view.element, '打开原终端')).toBeDefined()
    expect(view.element.querySelector<HTMLTextAreaElement>('[aria-label="你的答案，补充说明"]')!.value).toBe('Preserved across unavailable sources')
    expect(attempt()).toEqual(held)
    for (const action of [f.reply, f.write, f.submit, f.respond, show]) expect(action).not.toHaveBeenCalled()
  }
  await act(async () => f.emit({ type: 'agent-session', session: { ...selected, nativeSourceObservation: { ...selected.nativeSourceObservation, run: { runId: 'earlier-observation-run' } } } }))
  expect(button(view.element, '继续原发送')).toBeDefined()
  expect(f.reply).not.toHaveBeenCalled(); expect(attempt()).toEqual(held)
})

it('MobileApp retains the original question and answers when a different operation receipt arrives', async () => {
  const f = questionFixture()
  const foreign = (input: Parameters<AgentMuxHostedClient['replySessionQuestion']>[0]) => ({
    agentSessionId: input.agentSessionId, source: input.source, recordId: input.recordId,
    questionIds: input.answers.map(answer => answer.questionId), operationId: 'foreign-operation', outcome: 'submitted' as const
  })
  f.reply.mockImplementationOnce(async input => foreign(input))
  await getDeviceWorkface().updateNavigation({ selectedSessionId: sid, hostUrl: '', panel: 'conversation' })
  const view = await mount(<MobileApp client={f.client} connection={{ state: 'connected', message: '原连接' }} platform={createBrowserPlatform()} />)
  await click(button(view.element, 'Keep original')); await type(view.element, 'Exact original answer')
  await click(button(view.element, '发送答案'))
  const original = f.reply.mock.calls[0]![0]
  expect(attempt()).toMatchObject({ phase: 'unknown', input: { ...target, operationId: original.operationId, answers: original.answers } })
  expect(view.element.querySelector('[data-question-state]')?.getAttribute('data-question-state')).toBe('unknown')
  expect(view.element.textContent).toContain('原始问题正文')
  const detail = view.element.querySelector<HTMLDetailsElement>('details:has(.agent-question__original)')!
  expect(detail.open).toBe(false)
  expect(view.element.querySelector('.agent-interaction--async .agent-interaction__error')).toBeNull()
  expect(detail.textContent).toContain('The original question reply receipt does not match this operation.')
  expect(detail.textContent).toContain('Exact original answer')
  expect(view.element.querySelector('.agent-question__footer')?.textContent).toContain('上次答案')
  await type(view.element, 'Independent later draft')
  await click(button(view.element, '继续原发送'))
  expect(f.reply.mock.calls).toEqual([[original], [original]])
  expect(attempt().phase).toBe('submitted')
  expect(view.element.querySelector('[data-question-state]')?.getAttribute('data-question-state')).toBe('submitted')
  expect(record().questionDrafts[0][1]).toContainEqual({ questionId: 'second', answer: 'Independent later draft' })
  expect(f.submit).not.toHaveBeenCalled()
  expect(f.write).not.toHaveBeenCalled()
})

it('reopens the primary answer and the continued conflict copy only on their original Session, Runtime and Host', async () => {
  const seed = emptyDeviceWorkface()
  seed.conversation.conflicts = [
    mobileQuestionKey('foreign-session', target, held),
    mobileQuestionKey(sid, target, { ...held, runtimeId: 'foreign-runtime' }),
    mobileQuestionKey(sid, target, { ...held, hostId: 'foreign-host' }),
    questionReplyKey(sid, target)
  ].map(key => ({ bucket: 'questionDrafts', key, value: [{ questionId: 'second', answer: 'Foreign private draft' }] }))
  await getDeviceWorkface().replaceBackup(seed)
  const open = async () => {
    const f = questionFixture()
    const view = await mount(<MobileConversationSurface client={f.client} agentSessionId={sid}
      connection={{ state: 'connected', message: 'connected' }} platform={createBrowserPlatform()} />)
    const answer = () => view.element.querySelector<HTMLTextAreaElement>('[aria-label="你的答案，补充说明"]')!.value
    const copies = () => Array.from(view.element.querySelectorAll('details.mobile-conversation__notice pre'), node => node.textContent)
    return { ...view, answer, copies, reply: f.reply }
  }
  const a = await open(), b = await open(), c = await open()
  await type(a.element, 'Owner primary')
  await type(b.element, 'Peer copy')
  await type(b.element, 'Peer continued')
  expect(b.answer()).toBe('Peer continued')
  expect(b.copies()).toEqual(['Owner primary'])
  expect(b.element.textContent).not.toContain('Foreign private draft')
  await type(c.element, 'Peer continued')
  expect(c.copies()).toEqual(['Peer continued', 'Owner primary'])
  await type(c.element, 'Third continued')
  expect(c.answer()).toBe('Third continued')
  expect(c.copies()).toEqual(['Peer continued', 'Owner primary'])
  await c.render(<div />)
  await b.render(<div />)
  await a.render(<div />)
  const cold = await open()
  expect(cold.answer()).toBe('Owner primary')
  expect(cold.copies()).toEqual(['Peer continued', 'Third continued'])
  expect(cold.element.textContent).not.toContain('Foreign private draft')
  expect(record().conflicts).toEqual(expect.arrayContaining(seed.conversation.conflicts))
  for (const view of [a, b, c, cold]) expect(view.reply).not.toHaveBeenCalled()
})

it.each([key, questionReplyKey(sid, target)])('keeps a mismatched short-key intent readable without displaying or replaying it (%s)', async address => {
  expect(address.length).toBeLessThanOrEqual(256)
  const local = createLocalDrafts(), f = questionFixture()
  const foreign = { ...held, input: { ...held.input, recordId: 'different-question',
    answers: [{ questionId: 'first', answer: 'Foreign frozen answer' }] } }
  local.questions.set(address, foreign)
  expect(await local.save('durable')).toBe(true)
  const view = await mount(<MobileConversationSurface client={f.client} agentSessionId={sid}
    connection={{ state: 'connected', message: 'connected' }} platform={createBrowserPlatform()} />)
  expect(view.element.textContent).not.toContain('Foreign frozen answer')
  expect(view.element.textContent).not.toContain('继续原发送')
  expect(view.element.textContent).not.toContain(held.diagnostic.message)
  await click(button(view.element, 'Keep original'))
  await type(view.element, 'Independent new edit')
  await click(button(view.element, '发送答案'))
  expect(f.reply).not.toHaveBeenCalled()
  expect(attempt(address)).toEqual(foreign)
  expect(record().questionDrafts?.find(([id]) => id === key)?.[1]).toContainEqual({ questionId: 'second', answer: 'Independent new edit' })
})

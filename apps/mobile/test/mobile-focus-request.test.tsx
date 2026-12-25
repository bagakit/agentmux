import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentMuxInteractionOperationReceipt, AgentMuxInteractionRequest } from '@agentmux/core'
import type { AgentMuxSpaceCatalog } from '@agentmux/core/control'
import { MobileApp } from '../src/MobileApp'
import { MobileConversationSurface } from '../src/conversation/MobileConversationSurface'
import { createLocalDrafts } from '../src/conversation/local-drafts'
import { mobileMemberSelection } from '../src/navigation/mobile-member-target'
import { createBrowserPlatform } from '../src/platform/browser'
import { DeviceWorkfaceStore, emptyDeviceWorkface, getDeviceWorkface } from '../src/recovery/device-workface'
import { button, click, fixture, mount, mounted, paste, session, waitForElement } from './conversation-fixture'
import { openPrimary } from './mobile-root-navigation'

const original = session('waiting')
const request: AgentMuxInteractionRequest = { kind: 'permission', id: 'read', agentSessionId: original.agentSessionId, title: '读取资料',
  permissionHook: { receiptId: 'read-hook' }, evidence: { source: 'native-hook', observedAt: 1, run: original.run },
  options: [{ id: 'allow', label: '允许读取', kind: 'allow-once' }, { id: 'deny', label: '拒绝读取', kind: 'reject-once' }] }
const row = (hostId: string) => ({ hostId, agentSessionId: original.agentSessionId, name: hostId, project: '原项目', detail: '',
  group: 'attention', state: 'waiting', stateMark: 'attention', providerId: 'codex', recap: null })
const region = (hostId: string, runtimeId?: string) => ({ kind: 'agent', agentSessionId: original.agentSessionId, regionId: hostId,
  tabId: 'tab', runId: original.run.runId, execution: { hostId, runtimeId } })
const catalog = (regions: ReturnType<typeof region>[]) => ({ spaces: [], tabs: [], zones: [], bindings: [], locations: [],
  regions, agentPresentation: regions.map(r => row(r.execution.hostId)) }) as unknown as AgentMuxSpaceCatalog

function source() {
  const f = fixture()
  f.sessions.set(original.agentSessionId, { ...original, pendingInteraction: { request } })
  f.client.runtimeIdentity = () => ({ hostId: original.hostId } as ReturnType<typeof f.client.runtimeIdentity>)
  return f
}
beforeEach(async () => { localStorage.clear(); await getDeviceWorkface().replaceBackup(emptyDeviceWorkface()); window.history.replaceState(null, '') })
afterEach(async () => {
  for (const view of mounted.splice(0)) { await act(async () => view.root.unmount()); view.element.remove() }
  vi.restoreAllMocks()
})

it('opens only the Source Session under its concrete or local name, retaining unavailable and foreign targets', () => {
  const f = source()
  const route = (host: string, ...regions: ReturnType<typeof region>[]) => mobileMemberSelection(f.client, catalog(regions), original.agentSessionId, undefined, host)
  expect(route(original.hostId, region(original.hostId))).toBeUndefined()
  expect(route('local', region('local', 'original-runtime'))).toBeUndefined()
  for (const host of ['local', original.hostId]) {
    expect(route(host, region(host, 'foreign-runtime'))).toHaveProperty('issue')
    expect(route(host, { ...region(host), runId: 'retired-run' })).toHaveProperty('issue')
  }
  const both = [region(original.hostId), region('remote')]
  expect(route('remote', ...both)).toHaveProperty('issue')
  const invalid = source()
  invalid.client.runtimeOwnerIdentity = () => null
  expect(mobileMemberSelection(invalid.client, catalog(both), original.agentSessionId, undefined, original.hostId)).toHaveProperty('issue')
  f.client.runtimeIdentity = () => { throw Error('Native identity unavailable') }
  expect(route(original.hostId, ...both)).toHaveProperty('issue')
  f.sessions.delete(original.agentSessionId)
  expect(route(original.hostId, region(original.hostId))).toHaveProperty('issue')
})

function liveQuestion(): Extract<AgentMuxInteractionRequest, { kind: 'question' }> {
  return { kind: 'question', id: 'form', agentSessionId: original.agentSessionId,
    evidence: { source: 'native-rpc', observedAt: 1, run: original.run }, questions: [
      { id: 'notes', prompt: '备注', options: [], acceptsText: true, textInitialValue: '' },
      { id: 'dest', prompt: '发送到哪里？', options: [{ id: 'group', label: '工作群' }] }
    ] }
}
async function editNotes(parent: HTMLElement, text: string) {
  const field = parent.querySelector<HTMLTextAreaElement>('.agent-question__field textarea')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, text)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(field.value).toBe(text)
}
const notes = (parent: HTMLElement) => parent.querySelector<HTMLTextAreaElement>('.agent-question__field textarea')!.value
function originalSurface(f: ReturnType<typeof source>, id = original.agentSessionId) {
  return <MobileConversationSurface client={f.client} agentSessionId={id} connection={{ state: 'connected', message: '已连接' }} platform={createBrowserPlatform()} />
}

it('opens the original multi-question form from Focus and locates only its unanswered fields', async () => {
  const f = source(), directory = catalog([region(original.hostId)])
  const form = liveQuestion()
  f.sessions.set(original.agentSessionId, { ...original, pendingInteraction: { request: form } })
  f.client.forwardRpc = vi.fn().mockImplementation(async method => method === 'space.ls' ? { catalog: directory } : { catalog: directory, goals: [], unavailable: [] })
  const { element } = await mount(<MobileApp client={f.client} connection={{ state: 'connected', message: '已连接' }} platform={createBrowserPlatform()} />)
  await openPrimary(element, 'Focus')
  await click(await waitForElement<HTMLButtonElement>(element, '.mobile-needs-you-ticket'))
  const live = await waitForElement<HTMLElement>(element, '.mobile-conversation__interaction')
  const jump = await waitForElement<HTMLButtonElement>(live, 'button[aria-label="前往第 2 题 · 发送到哪里？"]')
  expect(live.querySelector('.agent-question__unanswered')?.textContent).toBe('未答2')
  await click(jump)
  expect(document.activeElement).toBe(button(live, '工作群'))
  expect(button(live, '发送答复').disabled).toBe(true)
  await click(button(live, '工作群'))
  expect(live.querySelector('.agent-question__unanswered')).toBeNull()
  expect(button(live, '发送答复').disabled).toBe(false)
  expect(f.respond).not.toHaveBeenCalled()
  expect(f.submit).not.toHaveBeenCalled()
})

it('restores only the exact live answers from Focus after reopening, and submits once on explicit confirmation', async () => {
  const f = source(), directory = catalog([region(original.hostId)]), form = liveQuestion()
  const text = '  保留原选项\n和文字  '
  f.sessions.set(original.agentSessionId, { ...original, pendingInteraction: { request: form } })
  f.client.forwardRpc = vi.fn().mockImplementation(async method => method === 'space.ls' ? { catalog: directory } : { catalog: directory, goals: [], unavailable: [] })
  const view = await mount(<MobileApp client={f.client} connection={{ state: 'connected', message: '已连接' }} platform={createBrowserPlatform()} />)
  await openPrimary(view.element, 'Focus')
  await click(await waitForElement<HTMLButtonElement>(view.element, '.mobile-needs-you-ticket'))
  const card = await waitForElement<HTMLElement>(view.element, '.agent-interaction')
  await click(button(card, '工作群'))
  await editNotes(card, text)
  await view.render(null)
  const saved = new DeviceWorkfaceStore(() => localStorage).snapshot().record.conversation
  expect(saved.responses).toEqual([])
  expect(saved.drafts.filter(([key]) => key.startsWith('["interaction",'))).toHaveLength(1)
  await view.render(originalSurface(f))
  expect(notes(view.element)).toBe(text)
  expect(button(view.element, '工作群').getAttribute('aria-pressed')).toBe('true')
  expect(f.respond).not.toHaveBeenCalled()
  expect(f.submit).not.toHaveBeenCalled()
  f.respond.mockImplementation(async input => ({ agentSessionId: input.agentSessionId, operationId: input.operationId,
    expectedRequest: input.expectedRequest, run: input.expectedRun, response: input.response, delivery: 'bytes-accepted', nativeAdoption: 'unknown' }))
  await click(button(view.element, '发送答复'))
  expect(f.respond).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ expectedRequest: form, expectedRun: original.run,
    response: { kind: 'question', requestId: form.id, outcome: 'answered', answers: [
      { questionId: 'notes', text }, { questionId: 'dest', optionId: 'group' }
    ] } }))
  await view.render(null)
  const delivered = new DeviceWorkfaceStore(() => localStorage).snapshot().record.conversation
  expect(delivered.responses[0]?.[1].phase).toBe('confirmed')
  expect(delivered.drafts).toEqual([])
  await view.render(originalSurface(f))
  expect(notes(view.element)).toBe(text)
  expect(button(view.element, '工作群').getAttribute('aria-pressed')).toBe('true')
  expect(button(view.element, '发送答复').disabled).toBe(true)
  expect(f.respond).toHaveBeenCalledOnce()
})

it.each(['unknown', 'changed'] as const)('keeps a live answer on %s delivery or an intervening edit', async mode => {
  const f = source()
  f.sessions.set(original.agentSessionId, { ...original, pendingInteraction: { request: liveQuestion() } })
  const view = await mount(originalSurface(f))
  await editNotes(view.element, '原答复')
  await click(button(view.element, '工作群'))
  const other = createLocalDrafts()
  const [key, value] = [...other.drafts][0]!
  f.respond.mockImplementation(async input => {
    if (mode === 'changed') await other.saveInteractionDraft(key, value.replace('原答复', '另页新稿'))
    return { agentSessionId: input.agentSessionId, operationId: input.operationId, expectedRequest: input.expectedRequest,
      run: input.expectedRun, response: input.response, delivery: mode === 'unknown' ? 'unknown' : 'bytes-accepted', nativeAdoption: 'unknown' }
  })
  await click(button(view.element, '发送答复'))
  const cold = new DeviceWorkfaceStore(() => localStorage).snapshot().record.conversation
  expect(cold.responses[0]?.[1].phase).toBe(mode === 'unknown' ? 'unknown' : 'confirmed')
  expect(cold.drafts).toHaveLength(1)
  expect(cold.drafts[0]?.[1]).toContain(mode === 'changed' ? '另页新稿' : '原答复')
  if (mode === 'changed') {
    const check = () => {
      const card = view.element.querySelector<HTMLElement>('.mobile-conversation__interaction')!
      expect(notes(card)).toBe('原答复')
      expect(button(card, '工作群').getAttribute('aria-pressed')).toBe('true')
      expect(button(card, '发送答复').disabled).toBe(true)
      expect(card.querySelector('details.mobile-conversation__notice summary')?.textContent).toContain('未发送')
      expect(card.querySelector('details.mobile-conversation__notice pre')?.textContent).toContain('另页新稿')
      expect(card.querySelector('.agent-interaction')?.textContent).not.toContain('另页新稿')
    }
    check()
    await view.render(null)
    await view.render(originalSurface(f))
    check()
  }
  expect(f.respond).toHaveBeenCalledOnce()
})

it('isolates live form drafts by runtime, Host, Session, Run, request and question version', async () => {
  const f = source(), form = liveQuestion()
  const owner = f.client.runtimeOwnerIdentity
  f.sessions.set(original.agentSessionId, { ...original, pendingInteraction: { request: form } })
  const view = await mount(originalSurface(f))
  await editNotes(view.element, '原草稿')
  await click(button(view.element, '工作群'))
  for (const change of ['runtime', 'host', 'session', 'run', 'request', 'binding', 'prompt', 'option'] as const) {
    await view.render(null)
    const session = structuredClone(original), request = structuredClone(form)
    f.client.runtimeOwnerIdentity = change === 'runtime' ? () => ({ ...owner()!, runtimeId: 'other' }) : owner
    if (change === 'host') session.hostId = 'other'
    if (change === 'session') request.agentSessionId = session.agentSessionId = 'other'
    if (change === 'run') request.evidence.run = session.run = { runId: 'other' }
    if (change === 'request') request.id = 'other'
    if (change === 'binding') request.nativeToolCallId = 'other'
    if (change === 'prompt') request.questions[0]!.prompt = '详细备注'
    if (change === 'option') request.questions[1]!.options[0]!.description = '含外部人员'
    f.sessions.set(session.agentSessionId, { ...session, pendingInteraction: { request } })
    await view.render(originalSurface(f, session.agentSessionId))
    expect(notes(view.element), change).toBe('')
    expect(view.element.querySelector('.agent-question__field button[aria-pressed]')?.getAttribute('aria-pressed'), change).toBe('false')
    if (change === 'option') await editNotes(view.element, '新版草稿')
  }
  await view.render(null)
  f.sessions.set(original.agentSessionId, { ...original, pendingInteraction: { request: form } })
  await view.render(originalSurface(f))
  expect(notes(view.element)).toBe('原草稿')
  expect(button(view.element, '工作群').getAttribute('aria-pressed')).toBe('true')
  expect(f.respond).not.toHaveBeenCalled()
})

it('keeps a single live text answer distinct from its option ID, including clearing a native initial value', async () => {
  const f = source(), request = liveQuestion()
  request.questions = [{ ...request.questions[1]!, acceptsText: true, textInitialValue: '初始值' }]
  const hostId = 'h'.repeat(230)
  f.sessions.set(original.agentSessionId, { ...original, hostId, pendingInteraction: { request } })
  const view = await mount(originalSurface(f))
  expect(notes(view.element)).toBe('初始值')
  for (const value of ['', 'group']) {
    await editNotes(view.element, value)
    await view.render(null)
    await view.render(originalSurface(f))
    expect(notes(view.element)).toBe(value)
    expect(button(view.element, '工作群').getAttribute('aria-pressed')).toBe('false')
  }
  await click(button(view.element, '工作群'))
  await view.render(null)
  await view.render(originalSurface(f))
  expect(notes(view.element)).toBe('')
  expect(button(view.element, '工作群').getAttribute('aria-pressed')).toBe('true')
  expect(f.respond).not.toHaveBeenCalled()
})

it('retains live draft edits during storage failure and retries without submitting or redrawing the reader', async () => {
  const f = source(), request = liveQuestion()
  f.sessions.set(original.agentSessionId, { ...original, pendingInteraction: { request } })
  const view = await mount(originalSurface(f))
  const reader = view.element.querySelector('.mobile-conversation__reading')
  const reads = f.readHistory.mock.calls.length
  const fault = vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw Error('device write unavailable') })
  await editNotes(view.element, '仍在编辑')
  await click(button(view.element, '工作群'))
  expect(button(view.element, '发送答复').disabled).toBe(false)
  expect(notes(view.element)).toBe('仍在编辑')
  expect(view.element.querySelector('.mobile-conversation__reading')).toBe(reader)
  expect(f.readHistory).toHaveBeenCalledTimes(reads)
  fault.mockRestore()
  await click(button(view.element, '重试保存'))
  await view.render(null)
  await view.render(originalSurface(f))
  expect(notes(view.element)).toBe('仍在编辑')
  expect(button(view.element, '工作群').getAttribute('aria-pressed')).toBe('true')
  expect(f.respond).not.toHaveBeenCalled()
})

it('writes only the active live form and cold-reads every draft beside 1.5 MB of unrelated text', async () => {
  const record = emptyDeviceWorkface(), f = source()
  record.conversation.drafts = Array.from({ length: 24 }, (_, index) => ['foreign-' + index, 'x'.repeat(65536)])
  await getDeviceWorkface().replaceBackup(record)
  f.sessions.set(original.agentSessionId, { ...original, pendingInteraction: { request: liveQuestion() } })
  const first = await mount(originalSurface(f)), peer = await mount(originalSurface(f))
  const writes = vi.spyOn(localStorage, 'setItem')
  const bytes = () => {
    const count = writes.mock.calls.reduce((sum, [, value]) => sum + new TextEncoder().encode(value).byteLength, 0)
    writes.mockClear()
    return count
  }
  const measured: number[] = []
  for (const text of ['甲', '甲乙', '甲乙丙']) {
    await editNotes(first.element, text)
    measured.push(bytes())
  }
  await click(button(first.element, '工作群'))
  measured.push(bytes())
  const beforeConflict = new DeviceWorkfaceStore(() => localStorage).snapshot().record.conversation
  expect(beforeConflict.drafts.slice(0, 24)).toEqual(record.conversation.drafts)
  expect(beforeConflict.drafts[24]?.[1]).toContain('甲乙丙')
  expect(beforeConflict.drafts[24]?.[1]).toContain('group')
  await editNotes(peer.element, '另一页')
  const collision = [bytes()]
  for (const text of ['另一页继续', '另一页继续编辑']) {
    await editNotes(peer.element, text)
    collision.push(bytes())
  }
  writes.mockRestore()
  if (process.env.MOBILE_DRAFT_COST_FACTS) console.log('live form storage bytes', { measured, collision })
  expect(measured.every(size => size > 0 && size < 2048), JSON.stringify(measured)).toBe(true)
  expect(collision.slice(1).every(size => size > 0 && size < 2048), JSON.stringify(collision)).toBe(true)
  const cold = new DeviceWorkfaceStore(() => localStorage).snapshot().record.conversation
  expect(cold.drafts.slice(0, 24)).toEqual(record.conversation.drafts)
  expect(cold.drafts[24]?.[1]).toBe(beforeConflict.drafts[24]?.[1])
  expect(cold.conflicts).toHaveLength(1)
  expect(cold.conflicts![0]!.value).toContain('另一页继续编辑')
  await first.render(null)
  await first.render(originalSurface(f))
  expect(notes(first.element)).toBe('甲乙丙')
  expect(button(first.element, '工作群').getAttribute('aria-pressed')).toBe('true')
  expect(first.element.querySelector('details.mobile-conversation__notice pre')?.textContent).toContain('另一页继续编辑')
  expect(f.respond).not.toHaveBeenCalled()
})

it('keeps two editing pages on their own live answer copies and isolates conflicting versions', async () => {
  const f = source(), request = liveQuestion()
  f.sessions.set(original.agentSessionId, { ...original, pendingInteraction: { request } })
  const a = await mount(originalSurface(f)), b = await mount(originalSurface(f))
  await editNotes(a.element, '第一页的草稿')
  await editNotes(b.element, '第二页的草稿')
  await editNotes(b.element, '第二页继续编辑')
  expect(notes(b.element)).toBe('第二页继续编辑')
  expect(b.element.querySelector('details.mobile-conversation__notice pre')?.textContent).toContain('第一页的草稿')
  await a.render(null)
  await b.render(null)
  await a.render(originalSurface(f))
  expect(notes(a.element)).toBe('第一页的草稿')
  expect(a.element.querySelector('details.mobile-conversation__notice pre')?.textContent).toContain('第二页继续编辑')
  const changed = structuredClone(request)
  changed.questions[0]!.prompt = '新问题'
  await act(async () => f.emit({ type: 'agent-session', session: { ...original, pendingInteraction: { request: changed } } }))
  expect(notes(a.element)).toBe('')
  expect(a.element.textContent).not.toContain('第二页继续编辑')
  expect(f.respond).not.toHaveBeenCalled()
})

it('never preselects an unknown option from a damaged local answer or turns it into a write', async () => {
  const f = source(), request = liveQuestion()
  f.sessions.set(original.agentSessionId, { ...original, pendingInteraction: { request } })
  const view = await mount(originalSurface(f))
  await click(button(view.element, '工作群'))
  await view.render(null)
  const record = new DeviceWorkfaceStore(() => localStorage).snapshot().record
  const saved = record.conversation.drafts.find(([key]) => key.startsWith('["interaction",'))!
  saved[1] = JSON.stringify([['dest', 'option', 'unknown']])
  await getDeviceWorkface().replaceBackup(record)
  await view.render(originalSurface(f))
  expect(view.element.textContent).toContain('无法核对本机答案草稿')
  expect(button(view.element, '发送答复').disabled).toBe(true)
  await click(button(view.element, '工作群'))
  expect(button(view.element, '发送答复').disabled).toBe(false)
  expect(f.respond).not.toHaveBeenCalled()
  expect(getDeviceWorkface().snapshot().record.conversation.drafts).toEqual(record.conversation.drafts)
})

it.each([['hook-written', 'confirmed'], ['connection-written', 'unknown']] as const)(
  'keeps duplicate-SID tickets separate, reads the selected request again, and ties the answer to its exact receipt (%s)', async (delivery, phase) => {
  const f = source(), directory = catalog([region(original.hostId), region('remote')])
  f.client.forwardRpc = vi.fn().mockImplementation(async method => method === 'space.ls' ? { catalog: directory } : { catalog: directory, goals: [], unavailable: [] })
  // Core maps the Hook's private connection-written stage to hook-written.
  // Inject the private stage as an untrusted operation receipt for the negative case.
  f.respond.mockImplementation(async input => ({ agentSessionId: input.agentSessionId, operationId: input.operationId, expectedRequest: input.expectedRequest,
    run: input.expectedRun, response: input.response, delivery: delivery as AgentMuxInteractionOperationReceipt['delivery'], nativeAdoption: 'unknown' }))
  const view = await mount(<MobileApp client={f.client} connection={{ state: 'connected', message: '已连接' }} platform={createBrowserPlatform()} />)
  await openPrimary(view.element, 'Focus')
  const cards = () => [...view.element.querySelectorAll<HTMLElement>('.mobile-needs-you-card')]
  const remoteHeading = await waitForElement<HTMLButtonElement>(view.element, '.mobile-needs-you-ticket[aria-label^="remote ·"]')
  expect(cards()).toHaveLength(2)
  const remote = remoteHeading.closest<HTMLElement>('.mobile-needs-you-card')!
  expect(remote.querySelector('.mobile-ticket-answer')).toBeNull()
  await click(remoteHeading)
  await vi.waitFor(() => expect(view.element.querySelector('[data-focus-request-status]')?.textContent).toContain('原成员'))
  expect(view.element.querySelector('.mobile-conversation-panel .agent-interaction')).toBeNull()
  await click(button(view.element.querySelector('[data-focus-request-status]')!, '返回 Focus'))
  const card = cards().find(c => c.textContent!.includes(original.hostId))!
  expect(card.querySelector('.mobile-ticket-answer__title')?.textContent).toBe(request.title)
  // Between the visible card and the next observed read, the native request changed in place.
  const next = { ...request, title: '读取另一份资料', permissionHook: { receiptId: 'changed-hook' } }
  f.sessions.set(original.agentSessionId, { ...original, pendingInteraction: { request: next } })
  await click(card.querySelector('button')!)
  const changed = await waitForElement<HTMLElement>(view.element, '[data-focus-request-status]')
  expect(changed.textContent).toContain(request.title)
  expect(view.element.querySelector('.mobile-conversation-panel .agent-interaction')).toBeNull()
  const owner = f.client.runtimeOwnerIdentity
  f.client.runtimeOwnerIdentity = () => ({ ...owner()!, runtimeId: 'another-runtime' })
  await act(async () => { f.emit({ type: 'agent-session', session: { ...original, pendingInteraction: { request: next } } }) })
  expect(changed.textContent).toContain('尚未确认这项待办的原执行端')
  expect(changed.textContent).not.toContain('查看当前请求')
  expect(f.respond).not.toHaveBeenCalled()
  f.client.runtimeOwnerIdentity = owner
  await act(async () => { f.emit({ type: 'agent-session', session: { ...original, pendingInteraction: { request: next } } }) })
  await paste(view.element, '留在原对话的草稿')
  await click(button(changed, '查看当前请求'))
  const live = await waitForElement<HTMLElement>(view.element, '.mobile-conversation-panel .agent-interaction')
  expect(live.textContent).toContain(next.title)
  await click(button(live, '拒绝读取'))
  await vi.waitFor(() => expect(f.respond).toHaveBeenCalledTimes(1))
  const input = f.respond.mock.calls[0]![0]
  expect(input).toMatchObject({ agentSessionId: original.agentSessionId, expectedRun: original.run, expectedRequest: next })
  await act(async () => { f.emit({ type: 'agent-session', session: original }) })
  const receipt = await waitForElement<HTMLElement>(view.element, '[data-original-response]')
  expect(receipt.dataset.originalResponse).toBe(input.operationId)
  expect(receipt.dataset.phase).toBe(phase)
  expect(f.respond).toHaveBeenCalledOnce()
  expect(f.submit).not.toHaveBeenCalled()
})

it('keeps the original selection readable after a reload with the same or a replacement request', async () => {
  const f = source(), form = liveQuestion()
  const destination = form.questions[1]!
  form.questions = [{ ...destination, options: [{ id: 'private', label: '私信' }, ...destination.options] }]
  f.sessions.set(original.agentSessionId, { ...original, pendingInteraction: { request: form } })
  f.respond.mockImplementation(async input => ({ agentSessionId: input.agentSessionId, operationId: input.operationId,
    expectedRequest: input.expectedRequest, run: input.expectedRun, response: input.response, delivery: 'bytes-accepted', nativeAdoption: 'unknown' }))
  const view = await mount(originalSurface(f))
  await click(button(view.element, '工作群'))
  expect(f.respond).toHaveBeenCalledOnce()
  await view.render(null)
  await view.render(originalSurface(f))
  const current = view.element.querySelector<HTMLElement>('.agent-interaction [data-original-request="form"]')!
  expect(current.dataset.phase).toBe('confirmed')
  expect(current.textContent).toContain('答复已送达')
  expect(current.querySelector('summary')?.textContent).toBe('我的选择 · 工作群')
  expect(f.respond).toHaveBeenCalledOnce()
  await view.render(null)
  f.sessions.set(original.agentSessionId, { ...original, pendingInteraction: { request } })
  await view.render(originalSurface(f))
  const status = view.element.querySelector<HTMLElement>('[data-original-request="form"]')!
  expect(status.querySelector('summary')?.textContent).toBe('我的选择 · 工作群')
  expect(status.querySelector('pre')?.textContent).toBe('工作群')
  expect(status.textContent).toContain('答复已送达')
  expect(button(view.element, '允许读取').disabled).toBe(false)
  expect(f.respond).toHaveBeenCalledOnce()
})

it('keeps a failed Question preflight retryable with the raw diagnostic only in closed connection details', async () => {
  const f = source(), form = liveQuestion()
  form.questions = form.questions.slice(1)
  f.sessions.set(original.agentSessionId, { ...original, pendingInteraction: { request: form } })
  const view = await mount(originalSurface(f))
  const diagnostic = 'Original relay disconnected during request lookup'
  vi.mocked(f.client.readAgentSession).mockRejectedValueOnce(new Error(diagnostic))
  await click(button(view.element, '工作群'))
  const card = view.element.querySelector<HTMLElement>('.agent-interaction')!
  const status = card.querySelector<HTMLElement>('[data-original-request="form"]')!
  expect(status.dataset.phase).toBe('rejected')
  expect(status.querySelector('.mobile-send-status__line')?.textContent).toContain('这次没有发送答复')
  const details = status.querySelector<HTMLDetailsElement>('details')!
  expect(details.open).toBe(false)
  expect(details.querySelector('summary')?.textContent).toBe('连接详情')
  expect(details.querySelector('pre')?.textContent).toContain(diagnostic)
  expect(card.textContent?.split(diagnostic)).toHaveLength(2)
  expect(card.querySelector('.agent-interaction__error')?.textContent ?? '').not.toContain(diagnostic)
  expect(button(card, '工作群').disabled).toBe(false)
  expect(f.respond).not.toHaveBeenCalled()
  expect(f.submit).not.toHaveBeenCalled()
})

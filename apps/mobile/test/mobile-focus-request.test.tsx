import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentMuxInteractionOperationReceipt, AgentMuxInteractionRequest } from '@agentmux/core'
import type { AgentMuxSpaceCatalog } from '@agentmux/core/control'
import { MobileApp } from '../src/MobileApp'
import { mobileMemberSelection } from '../src/navigation/mobile-member-target'
import { createBrowserPlatform } from '../src/platform/browser'
import { emptyDeviceWorkface, getDeviceWorkface } from '../src/recovery/device-workface'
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

it('opens the original multi-question form from Focus and locates only its unanswered fields', async () => {
  const f = source(), directory = catalog([region(original.hostId)])
  const form: AgentMuxInteractionRequest = { kind: 'question', id: 'form', agentSessionId: original.agentSessionId,
    evidence: { source: 'native-rpc', observedAt: 1, run: original.run }, questions: [
      { id: 'notes', prompt: '备注', options: [], acceptsText: true, textInitialValue: '' },
      { id: 'dest', prompt: '发送到哪里？', options: [{ id: 'group', label: '工作群' }] }
    ] }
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

import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentConfigurationSet } from '@agentmux/core'
import { MobileConversationSurface } from '../src/conversation/MobileConversationSurface'
import { createBrowserPlatform } from '../src/platform/browser'
import { emptyDeviceWorkface, getDeviceWorkface, parseDeviceWorkface } from '../src/recovery/device-workface'
import { button, click, deferred, editor, fixture, mount, mounted, paste, waitForElement } from './conversation-fixture'

const device = getDeviceWorkface()
beforeEach(async () => { localStorage.clear(); await device.replaceBackup(emptyDeviceWorkface()) })
afterEach(async () => {
  for (const item of mounted.splice(0)) { await act(async () => item.root.unmount()); item.element.remove() }
})

function original() {
  const f = fixture(), session = f.sessions.get('session-original')!, platform = createBrowserPlatform()
  const owner = { runtimeId: 'original-runtime', ownerInstanceId: 'original-instance' }
  const nativeSessionId = 'native-original'
  Object.assign(session, { nativeHandle: { kind: 'provider', providerId: session.providerId, sessionId: nativeSessionId } })
  const target = { hostId: 'local', providerId: session.providerId, runtimeId: 'native-runtime', agentSessionId: session.agentSessionId, expectedRun: { ...session.run } }
  const option = { id: 'settings/engine', category: 'model', name: '引擎', type: 'select', currentValue: 'legacy',
    choices: [{ value: 'east', name: '东' }, { value: 'west', name: '西' }] }
  const configuration = { kind: 'configuration', target, snapshot: { revision: 'rev-A', options: [option],
    observation: { state: 'confirmed', sourceId: 'source', nativeSessionId, observedAt: Date.now(), sequence: 1 } } }
  const submitted = vi.fn(async (input: AgentConfigurationSet) => ({
    action: 'agent-configuration', target: input.target, operationId: input.operationId, configId: input.configId, value: input.value,
    phase: 'settled', outcome: 'applied', diskDurability: 'confirmed', actor: { kind: 'device', id: 'original-device' },
    runtime: { runtimeId: input.target.runtimeId, instanceId: 'native-instance', protocolVersion: 18, buildIdentity: 'native-build' },
    nativeOperationId: 'native-op', acknowledgement: { revision: 'rev-B', options: [{ ...option, currentValue: input.value }] }
  }))
  const rpc = vi.fn(async (method: string, input: AgentConfigurationSet, _context: unknown, _fence: unknown): Promise<unknown> => {
    if (method === 'agent.configuration.inspect') return configuration
    if (method === 'agent.configuration.set') return submitted(input)
    throw new Error(method)
  })
  Object.assign(f.client, { runtimeOwnerIdentity: () => ({ ...owner }), forwardRpc: rpc })
  const surface = (id = session.agentSessionId, member = false) => <MobileConversationSurface client={f.client}
    agentSessionId={id} draftScope={member ? 'other-source' : undefined} connection={{ state: 'connected', message: '原 Host' }} platform={platform} />
  const setCalls = () => rpc.mock.calls.filter(([method]) => method === 'agent.configuration.set')
  const intent = () => device.modelIntent(owner.runtimeId, session.agentSessionId)
  const open = async (element: HTMLElement) => { await click(button(element, '下一轮模型')); return waitForElement(document, '.mobile-model-menu') }
  return { f, session, owner, target, configuration, option, submitted, rpc, setCalls, intent, surface, open }
}

it('reads only on demand and sets an exact native choice after saving the operation, never sending the draft', async () => {
  const { f, owner, session, target, rpc, submitted, intent, surface, open } = original()
  const { element } = await mount(surface())
  await paste(element, '保留原草稿')
  const initial = editor(element)
  expect(rpc.mock.calls.filter(([method]) => method.startsWith('agent.configuration'))).toEqual([])
  const menu = await open(element)
  expect(rpc).toHaveBeenCalledWith('agent.configuration.inspect', { hostId: 'local', agentSessionId: session.agentSessionId, expectedRun: session.run }, {}, owner)
  expect(menu.textContent).toContain('当前选择 · legacy')
  expect(menu.querySelectorAll('[data-choice]')).toHaveLength(2)
  const ack = deferred<Awaited<ReturnType<typeof submitted>>>()
  const apply = submitted.getMockImplementation()!
  let saved: unknown
  submitted.mockImplementationOnce(() => { saved = intent(); return ack.promise })
  const east = button(menu, '东')
  await click(east)
  await vi.waitFor(() => expect(submitted).toHaveBeenCalledOnce())
  const request = { target, configId: 'settings/engine', value: 'east', expectedRevision: 'rev-A', operationId: expect.any(String) }
  expect(rpc).toHaveBeenCalledWith('agent.configuration.set', request, {}, owner)
  expect(saved).toEqual({ runtimeId: owner.runtimeId, request })
  await click(east)
  expect(submitted).toHaveBeenCalledOnce()
  await act(async () => ack.resolve(await apply(submitted.mock.calls[0]![0])))
  expect(intent()).toBeUndefined()
  expect(menu.textContent).toContain('原切换请求已生效')
  expect(editor(element)).toBe(initial)
  expect(initial.textContent).toBe('保留原草稿')
  expect(f.submit).not.toHaveBeenCalled()
})

it.each(['provider', 'run', 'native', 'unconfirmed', 'ambiguous'] as const)('does not set on a mismatched or ambiguous %s read', async change => {
  const { configuration, target, option, surface, setCalls, open } = original()
  if (change === 'provider') target.providerId = 'unrelated'
  if (change === 'run') target.expectedRun.runId = 'other-run'
  if (change === 'native') configuration.snapshot.observation.nativeSessionId = 'unrelated'
  if (change === 'unconfirmed') configuration.snapshot.observation.state = 'unconfirmed'
  if (change === 'ambiguous') configuration.snapshot.options.push({ ...option, id: 'duplicate' })
  const { element } = await mount(surface())
  const menu = await open(element)
  expect(menu.querySelector('[data-choice]:not(:disabled)')).toBeNull()
  expect(setCalls()).toHaveLength(0)
})

it.each(['runtime', 'owner', 'run', 'native', 'workface'] as const)('checks %s again after saving, before dispatch', async change => {
  const { session, owner, surface, setCalls, open } = original()
  const { element } = await mount(surface())
  const menu = await open(element)
  const retain = device.retainModelIntent.bind(device)
  vi.spyOn(device, 'retainModelIntent').mockImplementationOnce(async (...args) => {
    const saved = await retain(...args)
    if (change === 'runtime') owner.runtimeId = 'another-mac'
    if (change === 'owner') owner.ownerInstanceId = 'another-owner'
    if (change === 'run') session.run = { runId: 'other' }
    if (change === 'native') session.nativeHandle!.sessionId = 'other'
    if (change === 'workface') await device.replaceBackup(emptyDeviceWorkface())
    return saved
  })
  await click(button(menu, '东'))
  expect(setCalls()).toHaveLength(0)
  expect(device.snapshot().record.modelIntents ?? []).toEqual([])
})

it.each(['lost', 'wrong-ack', 'durability'] as const)('inspects only the retained request after a %s result, including across a Run change', async change => {
  const { session, surface, setCalls, open, intent, rpc, submitted } = original()
  const acknowledge = submitted.getMockImplementation()!
  if (change === 'lost') submitted.mockRejectedValueOnce(new Error('网络中断'))
  else submitted.mockImplementationOnce(async input => ({ ...await acknowledge(input),
    ...(change === 'wrong-ack' ? { operationId: 'other-op' } : { diskDurability: 'unconfirmed' }) }))
  const view = await mount(surface())
  await paste(view.element, '原文')
  const menu = await open(view.element)
  await click(button(menu, '西'))
  const request = intent()!.request
  expect(request).toEqual(setCalls()[0]![1])
  const record = parseDeviceWorkface(JSON.parse(JSON.stringify(device.snapshot().record)))
  expect(record.modelIntents?.[0]?.request).toEqual(request)
  await view.render(surface('other'))
  session.run = { runId: 'replacement-run' }
  await view.render(surface())
  const restored = await open(view.element)
  expect(restored.textContent).toContain('待核对')
  expect(restored.querySelector('[data-choice]')).toBeNull()
  const lookup = { kind: 'operation', agentSessionId: session.agentSessionId, operationId: request.operationId }
  const receipt = await acknowledge(request)
  for (const operation of [null, { ...receipt, value: 'east' }, { ...receipt, target: { ...receipt.target, expectedRun: session.run } }]) {
    rpc.mockResolvedValueOnce({ ...lookup, operation })
    await click(button(restored, '核对原回执'))
    expect(intent()?.request).toEqual(request)
  }
  rpc.mockResolvedValueOnce({ ...lookup, operation: receipt })
  await click(button(restored, '核对原回执'))
  expect(rpc).toHaveBeenLastCalledWith('agent.configuration.inspect',
    { hostId: 'local', agentSessionId: session.agentSessionId, operationId: request.operationId }, {}, expect.anything())
  expect(intent()).toBeUndefined()
  expect(setCalls()).toHaveLength(1)
  expect(editor(view.element).textContent).toBe('原文')
})

it('allows a fresh read after Core confirms non-application and never borrows member capabilities', async () => {
  const { surface, submitted, open, intent, setCalls } = original()
  const view = await mount(surface(undefined, true))
  expect(view.element.querySelector('.mobile-model-picker')).toBeNull()
  await view.render(surface())
  const menu = await open(view.element)
  submitted.mockRejectedValueOnce(Object.assign(new Error('原模型列表已变化'), { controlFailure: { disposition: 'not_applied' } }))
  await click(button(menu, '东'))
  expect(intent()).toBeUndefined()
  expect(menu.textContent).toContain('原模型列表已变化')
  await click(button(menu, '刷新'))
  expect(button(menu, '东').disabled).toBe(false)
  expect(setCalls()).toHaveLength(1)
})

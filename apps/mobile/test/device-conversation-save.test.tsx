import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentInputSubmissionReceipt } from '@agentmux/core'
import { createLocalDrafts } from '../src/conversation/local-drafts'
import { MobileConversationSurface } from '../src/conversation/MobileConversationSurface'
import { createBrowserPlatform } from '../src/platform/browser'
import { DEVICE_WORKFACE_KEY, DeviceWorkfaceStore, emptyDeviceWorkface, getDeviceWorkface } from '../src/recovery/device-workface'
import { button, click, editor, fixture, mount, mounted, paste } from './conversation-fixture'
import { readDeviceWorkface } from './read-device-workface'

const sessionId = 'session-original'
const draftKey = JSON.stringify(['draft', sessionId])
const body = '原投递正文'
const input = { agentSessionId: sessionId, expectedRun: { runId: 'run-original' }, runtimeId: 'original-runtime' }
const attempt = { operationId: 'original-operation', runId: input.expectedRun.runId, draft: body, phase: 'unknown' as const,
  explicit: true, inputRequested: true, manualInput: input, message: '' }

function retainedPages() {
  return Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index)!)
    .filter(key => key.startsWith(DEVICE_WORKFACE_KEY)).sort()
}

beforeEach(async () => {
  localStorage.clear()
  await getDeviceWorkface().replaceBackup(emptyDeviceWorkface())
})
afterEach(async () => {
  for (const view of mounted.splice(0)) {
    await act(async () => view.root.unmount())
    view.element.remove()
  }
  vi.restoreAllMocks()
})

it.each([0, 100])('resumes a stopped input without rewriting the device record beside %i unrelated drafts', async count => {
  const device = getDeviceWorkface(), source = fixture()
  const initial = emptyDeviceWorkface()
  const unrelated = 'x'.repeat(4096)
  initial.conversation.drafts = Array.from({ length: count }, (_, index) => [`other-${index}`, unrelated])
  await device.replaceBackup(initial)
  let waiting: AgentInputSubmissionReceipt
  source.submit.mockImplementation(async request => {
    const key = { kind: 'prompt' as const, agentSessionId: request.agentSessionId, expectedRun: request.expectedRun, submissionId: request.operationId! }
    const ref = { key, waitGeneration: 1 }
    return waiting = { key, ref, admission: null, persistence: 'confirmed', status: 'waiting', observation: 'owned',
      control: { ref, state: 'enabled', at: 1 } }
  })
  source.stopInput.mockImplementation(async stop => ({ ...stop, outcome: 'stopped-before-dispatch', at: 2 }))
  const view = await mount(<MobileConversationSurface client={source.client} agentSessionId={sessionId}
    connection={{ state: 'connected', message: '原连接' }} platform={createBrowserPlatform()} />)
  await paste(view.element, body)
  await click(button(view.element, 'Send'))
  const panel = view.element.querySelector<HTMLDetailsElement>('.mobile-delivery-details')!
  await act(async () => { panel.open = true; panel.dispatchEvent(new Event('toggle')) })
  await click(button(panel, '停止等待'))
  expect((await device.preparePageReload())()).toBe(true)
  const stopped = readDeviceWorkface(), original = waiting!
  expect(stopped.conversation.attempts[0]![1].manualInput?.stopReceipt?.ref).toEqual(original.ref)
  source.inspectInput.mockResolvedValue({ ...original, status: 'stopped', observation: 'closed',
    control: { ref: original.ref, state: 'stopped-before-dispatch', at: 2 } })
  const next = { ...original.ref, waitGeneration: 2 }
  source.rejoinInput.mockResolvedValue({ ...original, ref: next, control: { ref: next, state: 'enabled', at: 3 } })
  const writes = vi.spyOn(localStorage, 'setItem'), retained = retainedPages()
  const encodings = vi.spyOn(JSON, 'stringify')
  await click(button(panel, '恢复原投递'))
  expect((await device.preparePageReload())()).toBe(true)
  const unrelatedEncodings = encodings.mock.calls.filter(([value]) => value === unrelated).length
  encodings.mockRestore()
  expect(source.rejoinInput).toHaveBeenCalledExactlyOnceWith({ ref: original.ref })
  expect(source.submit).toHaveBeenCalledOnce()
  expect(editor(view.element).textContent).toBe(body)
  expect(readDeviceWorkface()).toEqual(stopped)
  const bytes = writes.mock.calls.filter(([key]) => key.startsWith(DEVICE_WORKFACE_KEY))
    .map(([, value]) => new TextEncoder().encode(value).byteLength)
  expect({ writes: bytes.length, bytes: bytes.reduce((sum, size) => sum + size, 0) }).toEqual({ writes: 0, bytes: 0 })
  expect(unrelatedEncodings).toBe(0)
  expect(retainedPages()).toEqual(retained)
  writes.mockClear()
  await click(button(panel, '停止等待'))
  expect((await device.preparePageReload())()).toBe(true)
  expect(writes.mock.calls.filter(([key]) => key === DEVICE_WORKFACE_KEY)).toHaveLength(2)
  expect(readDeviceWorkface().conversation.attempts[0]![1].manualInput?.stopReceipt?.ref).toEqual(next)
})

it('adopts a competing page’s replacement of the same operation slot on an empty save', async () => {
  const local = createLocalDrafts()
  local.attempts.set(draftKey, attempt)
  await local.save('durable')
  const peer = createLocalDrafts()
  peer.attempts.set(draftKey, { ...attempt, operationId: 'independent-operation' })
  await peer.save('durable')
  const writes = vi.spyOn(localStorage, 'setItem')
  expect(await local.save('durable')).toBe(true)
  expect(local.attempts.get(draftKey)).toMatchObject({ operationId: 'independent-operation', draft: body })
  expect(writes).not.toHaveBeenCalled()
})

it.each([false, true])('checks a queued duplicate against its actual predecessor (first write fails: %s)', async fail => {
  const local = createLocalDrafts()
  local.attempts.set(draftKey, attempt)
  const writes = vi.spyOn(localStorage, 'setItem')
  if (fail) writes.mockImplementationOnce(() => { throw new Error('quota') })
  const first = local.save('durable'), second = local.save('durable')
  expect(local.hasUnconfirmedSave).toBe(true)
  expect(await first).toBe(!fail)
  expect(await second).toBe(!fail)
  expect(local.attempts.get(draftKey)).toBe(attempt)
  if (fail) {
    expect(local.hasUnconfirmedSave).toBe(true)
    expect(local.notice).toBeTruthy()
    expect(readDeviceWorkface().conversation.attempts).toEqual([])
    expect(await local.save('durable')).toBe(true)
  }
  expect(local.hasUnconfirmedSave).toBe(false)
  expect(local.notice).toBeNull()
  expect(writes.mock.calls.filter(([key]) => key === DEVICE_WORKFACE_KEY)).toHaveLength(1)
  expect(readDeviceWorkface().conversation.attempts[0]![1]).toMatchObject({ operationId: attempt.operationId, draft: body })
})

it('does not rewrite a single-slot device when a second page changes the draft before an empty save', async () => {
  let raw: string | null = null
  const write = vi.fn((_key: string, value: string) => { raw = value })
  const page = () => ({ getItem: () => raw, setItem: write })
  const local = createLocalDrafts(page), peer = createLocalDrafts(page)
  peer.drafts.set(draftKey, body)
  await peer.saveText(draftKey, undefined)
  expect(await local.save('durable')).toBe(true)
  expect(local.drafts.get(draftKey)).toBe(body)
  expect(await local.saveText(draftKey, body)).toBe(true)
  expect(write).toHaveBeenCalledOnce()
  expect(new DeviceWorkfaceStore(page).snapshot().record.conversation.drafts).toEqual([[draftKey, body]])
})

it('checks the device identity under the shared lock even when the old page has no changes', async () => {
  const local = createLocalDrafts(), peer = new DeviceWorkfaceStore(() => localStorage)
  const replacement = emptyDeviceWorkface()
  replacement.conversation.drafts.push([draftKey, '另一台设备的草稿'])
  const replacing = peer.replaceBackup(replacement)
  const checking = local.save()
  expect(local.hasUnconfirmedSave).toBe(true)
  await replacing
  expect(await checking).toBe(false)
  expect(local.recordChanged).toBe(true)
  expect(readDeviceWorkface().conversation).toEqual(replacement.conversation)
})

it('repairs a failed publication of an already committed input without creating another generation', async () => {
  const local = createLocalDrafts(), write = localStorage.setItem.bind(localStorage)
  const retained = retainedPages().length
  local.attempts.set(draftKey, attempt)
  let fail = true
  const writes = vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
    if (fail && key === DEVICE_WORKFACE_KEY) { fail = false; throw new Error('publication failed') }
    write(key, value)
  })
  expect(await local.save('durable')).toBe(false)
  expect(local.hasUnconfirmedSave).toBe(true)
  const head = writes.mock.calls.find(([key]) => key === DEVICE_WORKFACE_KEY)![1]
  writes.mockClear()
  expect(await local.save('durable')).toBe(true)
  expect(writes).toHaveBeenCalledExactlyOnceWith(DEVICE_WORKFACE_KEY, head)
  expect(retainedPages()).toHaveLength(retained)
  expect(local.hasUnconfirmedSave).toBe(false)
  expect(local.notice).toBeNull()
  expect(readDeviceWorkface().conversation.attempts[0]![1]).toMatchObject({ operationId: attempt.operationId, draft: body })
})

import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentInputSubmissionReceipt } from '@agentmux/core'
import { createLocalDrafts, type PromptAttempt } from '../src/conversation/local-drafts'
import { MobileConversationSurface } from '../src/conversation/MobileConversationSurface'
import { createBrowserPlatform } from '../src/platform/browser'
import { DEVICE_WORKFACE_KEY, DeviceWorkfaceStore, emptyDeviceWorkface, getDeviceWorkface } from '../src/recovery/device-workface'
import { button, click, deferred, editor, fixture, mount, mounted, paste } from './conversation-fixture'
import { readDeviceWorkface } from './read-device-workface'
import { fixturePath } from '../../../test/fixture-values.mjs'

const sessionId = 'session-original'
const draftKey = JSON.stringify(['draft', sessionId])
const body = '原投递正文'
const input = { agentSessionId: sessionId, expectedRun: { runId: 'run-original' }, runtimeId: 'original-runtime' }
const attempt = { operationId: 'original-operation', runId: input.expectedRun.runId, draft: body, phase: 'unknown' as const,
  explicit: true, inputRequested: true, manualInput: input, message: '' }

function question(operationId: string) {
  const hostId = 'host-original'
  const mainThread: NonNullable<PromptAttempt['mainThread']> = {
    identity: { hostId, moteId: operationId }, target: { spaceId: operationId, zoneId: 'zone',
      expectedResource: { hostId, workspaceId: 'workspace', workspacePath: fixturePath('saved-thread') } }
  }
  return { operationId, draft: `retained-body-${operationId}`, phase: 'unknown' as const, message: '', runId: null,
    originalRuntimeId: input.runtimeId, originalHostId: hostId, explicit: true, inputRequested: true, mainThread }
}
function cancellation(submissionId: string, waitGeneration = 1) {
  const key = { kind: 'prompt' as const, agentSessionId: sessionId, expectedRun: input.expectedRun, submissionId }
  return { ref: { key, waitGeneration }, cancelOperationId: `cancel-${submissionId}-${waitGeneration}` }
}
function stopped(submissionId: string) {
  return { ...cancellation(submissionId), outcome: 'stopped-before-dispatch' as const, at: 2 }
}
function singleSlot() {
  let raw: string | null = null
  return { getItem: () => raw, setItem: (_key: string, value: string) => { raw = value } }
}
function cold(storage: Pick<Storage, 'getItem' | 'setItem'>) {
  const snapshot = new DeviceWorkfaceStore(() => storage).snapshot()
  expect(snapshot.issue).toBeNull()
  return snapshot.record.conversation
}
function observeQuestionCost(unrelated?: string) {
  const encodings = vi.spyOn(JSON, 'stringify'), copies = vi.spyOn(globalThis, 'structuredClone')
  return () => {
    const encoded = encodings.mock.results.filter(result => result.value?.includes('retained-body-unrelated-') ||
      unrelated && result.value === `"${unrelated}"`).length
    encodings.mockRestore()
    const cloned = copies.mock.calls.filter(([value]) => JSON.stringify(value)?.includes('unrelated-')).length
    copies.mockRestore()
    return { encoded, cloned }
  }
}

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

it.each([
  ['same page', 'oversized first'], ['another page', 'oversized first'],
  ['same page', 'earlier full ACK'], ['another page', 'earlier full ACK']
])('a failed full save never retries text already confirmed before a later edit (%s, %s)', async (mode, order) => {
  const local = createLocalDrafts(), large = 'x'.repeat(65537), other = 'other-draft'
  local.drafts.set(draftKey, 'v0')
  await local.saveText(draftKey, undefined)
  const oversized = () => {
    local.drafts.set(other, large)
    return local.saveText(other, undefined)
  }
  const earlier = order === 'earlier full ACK' ? local.save('durable') : undefined
  if (!earlier) {
    await oversized()
    expect(local.hasUnconfirmedSave).toBe(true)
  }
  local.drafts.set(draftKey, 'v1')
  const written = local.saveText(draftKey, 'v0')
  if (earlier) expect(await earlier).toBe(true)
  const pending = earlier && oversized()
  const failed = local.save('durable')
  await Promise.all([written, pending])
  expect(await failed).toBe(false)
  expect(createLocalDrafts().drafts.get(draftKey)).toBe('v1')
  const writer = mode === 'another page' ? createLocalDrafts() : local
  const expected = mode === 'another page' ? 'v0' : 'v2'
  writer.drafts.set(draftKey, expected)
  await writer.saveText(draftKey, 'v1')
  expect(createLocalDrafts().drafts.get(draftKey)).toBe(expected)
  local.drafts.set(other, 'valid')
  await local.saveText(other, large)
  expect(await local.save('durable')).toBe(true)
  const reopened = createLocalDrafts()
  expect(reopened.drafts.get(draftKey)).toBe(expected)
  expect(reopened.drafts.get(other)).toBe('valid')
  expect(reopened.conflicts).toEqual([])
})

it.each(['text', 'full'])('keeps a later oversized edit unconfirmed across a queued %s save and an independent write', async mode => {
  const local = createLocalDrafts(), oversized = 'x'.repeat(65537)
  local.drafts.set(draftKey, 'v0')
  expect(await local.save('durable')).toBe(true)
  const firstKey = mode === 'text' ? draftKey : 'other'
  local.drafts.set(firstKey, 'v1')
  const first = mode === 'text' ? local.saveText(firstKey, 'v0') : local.save('durable')
  const expected = local.drafts.get(draftKey)!
  local.drafts.set(draftKey, oversized)
  const second = local.saveText(draftKey, expected)
  await second
  expect(await first).toBe(true)
  local.drafts.set('third', 'independent')
  await local.saveText('third', undefined)
  const saved = cold(localStorage)
  expect(local.hasUnconfirmedSave).toBe(true)
  expect(local.notice).toBeTruthy()
  expect(local.drafts.get(draftKey)).toBe(oversized)
  expect(saved.drafts).toContainEqual([firstKey, 'v1'])
  expect(saved.drafts).toContainEqual(['third', 'independent'])
  expect(new Map(saved.drafts).get(draftKey)).toBe(expected)
  expect(saved.conflicts ?? []).toEqual([])
  local.drafts.set(draftKey, 'v3')
  await local.saveText(draftKey, oversized)
  expect(local.hasUnconfirmedSave).toBe(false)
  expect(local.notice).toBeNull()
  expect(cold(localStorage).drafts).toContainEqual([draftKey, 'v3'])
})

it('keeps the original baseline when a failed save and its queued duplicate precede an oversized edit', async () => {
  const local = createLocalDrafts()
  local.drafts.set(draftKey, 'v0')
  expect(await local.save('durable')).toBe(true)
  const head = localStorage.getItem(DEVICE_WORKFACE_KEY)
  vi.spyOn(localStorage, 'setItem').mockImplementationOnce(() => { throw new Error('quota') })
  local.drafts.set(draftKey, 'v1')
  const first = local.save('durable'), duplicate = local.save('durable')
  local.drafts.set(draftKey, 'x'.repeat(65537))
  await local.saveText(draftKey, 'v1')
  expect(await Promise.all([first, duplicate])).toEqual([false, false])
  expect(localStorage.getItem(DEVICE_WORKFACE_KEY)).toBe(head)
  expect(local.hasUnconfirmedSave).toBe(true)
  local.drafts.set(draftKey, 'v3')
  expect(await local.save('durable')).toBe(true)
  expect(cold(localStorage).drafts).toEqual([[draftKey, 'v3']])
  expect(local.hasUnconfirmedSave).toBe(false)
})

it.each(['single', 'paged'] as const)('retries failed A with queued B under the %s device lock', async mode => {
  const storage = mode === 'paged' ? localStorage : singleSlot()
  const local = createLocalDrafts(() => storage), first = question('first'), second = question('second')
  const writes = vi.spyOn(storage, 'setItem').mockImplementationOnce(() => { throw new Error('quota') })
  local.attempts.set('first', first)
  const saving = local.save('durable')
  local.attempts.set('second', second)
  const next = local.save('durable')
  expect(await saving).toBe(false)
  expect(local.hasUnconfirmedSave).toBe(true)
  expect(local.notice).toBeTruthy()
  expect(await next).toBe(true)
  expect(writes.mock.results[0]?.type).toBe('throw')
  expect(local.attempts.get('first')).toBe(first)
  expect(local.attempts.get('second')).toBe(second)
  expect(local.hasUnconfirmedSave).toBe(false)
  expect(local.notice).toBeNull()
  const reopened = new Map(cold(storage).attempts)
  for (const original of [first, second]) expect(reopened.get(original.operationId)).toMatchObject({
    operationId: original.operationId, draft: original.draft, mainThread: original.mainThread })
})

it.each([false, true])('preserves a failed stop ACK through a queued duplicate and new question (retry also fails %s)', async failAgain => {
  const local = createLocalDrafts(), first = question('first'), second = question('second')
  first.mainThread.stopIntent = cancellation('first')
  local.attempts.set('first', first)
  expect(await local.save('durable')).toBe(true)
  first.mainThread.stopReceipt = stopped('first')
  const reject = () => { throw new Error('failed before publication') }
  const writes = vi.spyOn(localStorage, 'setItem').mockImplementationOnce(reject)
  if (failAgain) writes.mockImplementationOnce(reject)
  const saving = local.save('durable'), duplicate = local.save('durable')
  local.attempts.set('second', second)
  const next = local.save('durable')
  expect.soft(await Promise.all([saving, duplicate, next])).toEqual([false, false, !failAgain])
  expect(local.attempts.get('first')).toBe(first)
  expect(first.mainThread.stopReceipt).toEqual(stopped('first'))
  if (failAgain) {
    expect(cold(localStorage).attempts[0]![1].mainThread?.stopReceipt).toBeUndefined()
    local.drafts.set(draftKey, '后来编辑的内容')
    expect(await local.saveText(draftKey, undefined)).toBe(true)
    expect(local.hasUnconfirmedSave).toBe(true)
    expect(local.notice).toBeTruthy()
    expect(await local.save('durable')).toBe(true)
    expect(cold(localStorage).drafts).toContainEqual([draftKey, '后来编辑的内容'])
  }
  const reopened = new Map(cold(localStorage).attempts)
  expect(reopened.get('first')).toMatchObject({ draft: first.draft, mainThread: first.mainThread })
  expect(reopened.get('second')).toMatchObject({ draft: second.draft, operationId: second.operationId })
  expect(local.hasUnconfirmedSave).toBe(false)
  expect(local.notice).toBeNull()
})

it('keeps the winning same-key replacement and the failed writer’s original stop ACK in a conflict', async () => {
  const local = createLocalDrafts(), original = question('first')
  original.mainThread.stopIntent = cancellation('first')
  local.attempts.set(draftKey, original)
  await local.save('durable')
  const peer = createLocalDrafts(), winner = question('other-page')
  original.mainThread.stopReceipt = stopped('first')
  vi.spyOn(localStorage, 'setItem').mockImplementationOnce(() => { throw new Error('quota') })
  const saving = local.save('durable')
  peer.attempts.set(draftKey, winner)
  const replacing = peer.save('durable')
  local.attempts.set('second', question('second'))
  const next = local.save('durable')
  expect(await Promise.all([saving, replacing, next])).toEqual([false, true, true])
  expect(local.attempts.get(draftKey)).not.toBe(original)
  expect(local.attempts.get(draftKey)?.operationId).toBe(winner.operationId)
  const saved = cold(localStorage)
  expect(new Map(saved.attempts).get(draftKey)?.operationId).toBe(winner.operationId)
  expect(saved.conflicts ?? []).toContainEqual({ bucket: 'attempts', key: draftKey,
    value: expect.objectContaining({ draft: original.draft, mainThread: original.mainThread }) })
  expect(local.conflicts).toEqual(saved.conflicts)
  expect(local.notice).toContain('两份正文')
})

it('does not resurrect an already saved question deleted by another page between queued saves', async () => {
  const local = createLocalDrafts(), owner = getDeviceWorkface(), first = question('first')
  local.attempts.set('first', first)
  const saving = local.save('durable')
  const expected = owner.snapshot().record.conversation.attempts[0]![1]
  const deleting = owner.editConversation([{ bucket: 'attempts', key: 'first', expected }], owner.recordIdentity())
  local.attempts.set('second', question('second'))
  const next = local.save('durable')
  await Promise.all([saving, deleting, next])
  expect(local.attempts.has('first')).toBe(false)
  expect(cold(localStorage).attempts.map(([key]) => key)).toEqual(['second'])
  expect(local.conflicts).toEqual([])
})

it('ignores a delayed whole-save ACK after a newer stop ACK and new body are durable', async () => {
  const local = createLocalDrafts(), owner = getDeviceWorkface(), first = question('first')
  first.mainThread.stopIntent = cancellation('first')
  local.attempts.set('first', first)
  const edit = owner.editConversation.bind(owner), entered = deferred<void>(), release = deferred<void>()
  vi.spyOn(owner, 'editConversation').mockImplementationOnce(async (...args) => {
    const result = await edit(...args)
    entered.resolve()
    await release.promise
    return result
  })
  const saving = local.save('durable')
  try {
    await entered.promise
    first.mainThread.stopReceipt = stopped('first')
    local.attempts.set('second', question('second'))
    local.drafts.set(draftKey, 'new body')
    expect(await local.save('durable')).toBe(true)
    expect(local.hasUnconfirmedSave).toBe(true)
  } finally { release.resolve(); await saving }
  expect(local.hasUnconfirmedSave).toBe(false)
  expect(local.attempts.get('first')).toBe(first)
  expect(local.drafts.get(draftKey)).toBe('new body')
  const writes = vi.spyOn(localStorage, 'setItem')
  expect(await local.save('durable')).toBe(true)
  expect(writes).not.toHaveBeenCalled()
  const reopened = cold(localStorage)
  expect(new Map(reopened.attempts).get('first')?.mainThread?.stopReceipt).toEqual(stopped('first'))
  expect(reopened.drafts).toContainEqual([draftKey, 'new body'])
})

it('writes a stop ACK appended to the same nested intent after reopening', async () => {
  const storage = singleSlot(), first = question('first'), seed = createLocalDrafts(() => storage)
  first.mainThread.stopIntent = cancellation('first')
  seed.attempts.set('first', first)
  expect(await seed.save('durable')).toBe(true)
  const local = createLocalDrafts(() => ({ ...storage })), restored = local.attempts.get('first')!
  restored.mainThread!.stopReceipt = stopped('first')
  expect(await local.save('durable')).toBe(true)
  expect(cold(storage).attempts[0]![1].mainThread?.stopReceipt).toEqual(stopped('first'))
  expect(local.attempts.get('first')).toBe(restored)
})

it.each(['same wait', 'next generation', 'another run'])('checks the full stop identity on cold read for %s', async mode => {
  const storage = singleSlot(), seed = createLocalDrafts(() => storage), first = question('first')
  const intent = cancellation('first', mode === 'next generation' ? 2 : 1)
  if (mode === 'another run') intent.ref.key.expectedRun = { runId: 'another-run' }
  first.mainThread.stopIntent = { ...intent, cancelOperationId: 'new-cancellation' }
  first.mainThread.stopReceipt = stopped('first')
  seed.attempts.set('first', first)
  seed.drafts.set(draftKey, body)
  expect(await seed.save('durable')).toBe(true)
  const writes = vi.spyOn(storage, 'setItem'), reopened = createLocalDrafts(() => ({ ...storage }))
  expect(reopened.attempts.get('first')?.mainThread).toEqual(first.mainThread)
  expect(reopened.drafts.get(draftKey)).toBe(body)
  expect(reopened.canSave).toBe(true)
  if (mode === 'same wait') expect(reopened.notice).toMatch(/停止.*核对/)
  else expect(reopened.notice).toBeNull()
  expect(await reopened.save('durable')).toBe(true)
  if (mode === 'same wait') expect(reopened.notice).toMatch(/停止.*核对/)
  else expect(reopened.notice).toBeNull()
  expect(writes).not.toHaveBeenCalled()
})

it('updates the stop notice on changed attempts and preserves it through text saves', async () => {
  const local = createLocalDrafts(), first = question('first')
  first.mainThread.stopIntent = cancellation('first')
  first.mainThread.stopReceipt = { ...stopped('first'), cancelOperationId: 'different' }
  local.attempts.set('first', first)
  expect(await local.save('durable')).toBe(true)
  expect(local.notice).toMatch(/停止.*核对/)
  local.drafts.set(draftKey, body)
  await local.saveText(draftKey, undefined)
  expect(local.notice).toMatch(/停止.*核对/)
  first.mainThread.stopReceipt = stopped('first')
  expect(await local.save('durable')).toBe(true)
  expect(local.notice).toBeNull()
})

it.each([0, 256])('reads no rows from %i unrelated attempts while acknowledging single-key text saves', async count => {
  const owner = getDeviceWorkface(), seed = createLocalDrafts()
  for (let index = 0; index < count; index++) {
    const other = question(`unrelated-${index}`)
    seed.attempts.set(other.operationId, other)
  }
  expect(await seed.save('durable')).toBe(true)
  const snapshot = owner.snapshot(), { attempts } = snapshot.record.conversation
  let reads = 0
  attempts.forEach((row, index) => Object.defineProperty(attempts, index, { get() { reads++; return row } }))
  vi.spyOn(owner, 'snapshot').mockReturnValueOnce(snapshot)
  const local = createLocalDrafts()
  expect(reads).toBeGreaterThanOrEqual(count)
  reads = 0
  local.drafts.set(draftKey, 'v1')
  await local.saveText(draftKey, undefined)
  local.drafts.set(draftKey, 'v2')
  await local.saveText(draftKey, 'v1')
  expect(reads).toBe(0)
  expect(local.hasUnconfirmedSave).toBe(false)
  expect(cold(localStorage).drafts).toEqual([[draftKey, 'v2']])
})

it.each([0, 100])('avoids encoding and cloning %i unrelated questions on a durable observation', async count => {
  const local = createLocalDrafts(), target = question('target')
  local.attempts.set('target', target)
  for (let index = 0; index < count; index++) {
    const unrelated = question(`unrelated-${index}`)
    unrelated.draft += 'x'.repeat(4096)
    local.attempts.set(unrelated.operationId, unrelated)
  }
  expect(await local.save('durable')).toBe(true)
  target.message = 'only a live observation'
  const cost = observeQuestionCost()
  const writes = vi.spyOn(localStorage, 'setItem')
  const saved = await local.save('durable')
  expect({ ...cost(), saved, writes: writes.mock.calls.length }).toEqual({ encoded: 0, cloned: 0, saved: true, writes: 0 })
  expect(cold(localStorage).attempts).toHaveLength(1 + count)
})

it.each([0, 100])('resumes a stopped input without rewriting the device record beside %i unrelated drafts', async count => {
  const device = getDeviceWorkface(), source = fixture()
  const initial = emptyDeviceWorkface()
  const unrelated = 'x'.repeat(4096)
  initial.conversation.drafts = Array.from({ length: count }, (_, index) => [`other-${index}`, unrelated])
  for (let index = 0; index < count; index++) {
    const { message: _message, ...other } = question(`unrelated-${index}`)
    other.draft += unrelated
    initial.conversation.attempts.push([other.operationId, other])
    const attachment = { sessionId: other.operationId, hostId: 'host-original', runtimeId: input.runtimeId,
      runId: input.expectedRun.runId, uploadIds: [other.operationId], body: other.draft }
    initial.conversation.attachmentDrafts ??= []
    initial.conversation.attachmentDrafts.push([other.operationId, JSON.stringify(attachment)])
  }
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
  expect(new Map(stopped.conversation.attempts).get(draftKey)?.manualInput?.stopReceipt?.ref).toEqual(original.ref)
  source.inspectInput.mockResolvedValue({ ...original, status: 'stopped', observation: 'closed',
    control: { ref: original.ref, state: 'stopped-before-dispatch', at: 2 } })
  const next = { ...original.ref, waitGeneration: 2 }
  source.rejoinInput.mockResolvedValue({ ...original, ref: next, control: { ref: next, state: 'enabled', at: 3 } })
  const writes = vi.spyOn(localStorage, 'setItem'), retained = retainedPages()
  const resumeCost = observeQuestionCost(unrelated)
  await click(button(panel, '恢复原投递'))
  expect((await device.preparePageReload())()).toBe(true)
  expect(resumeCost()).toEqual({ encoded: 0, cloned: 0 })
  expect(source.rejoinInput).toHaveBeenCalledExactlyOnceWith({ ref: original.ref })
  expect(source.submit).toHaveBeenCalledOnce()
  expect(editor(view.element).textContent).toBe(body)
  expect(readDeviceWorkface()).toEqual(stopped)
  const bytes = writes.mock.calls.filter(([key]) => key.startsWith(DEVICE_WORKFACE_KEY))
    .map(([, value]) => new TextEncoder().encode(value).byteLength)
  expect({ writes: bytes.length, bytes: bytes.reduce((sum, size) => sum + size, 0) }).toEqual({ writes: 0, bytes: 0 })
  expect(retainedPages()).toEqual(retained)
  writes.mockClear()
  const stopCost = observeQuestionCost(unrelated)
  await click(button(panel, '停止等待'))
  expect((await device.preparePageReload())()).toBe(true)
  expect(stopCost()).toEqual({ encoded: 0, cloned: 0 })
  expect(writes.mock.calls.filter(([key]) => key === DEVICE_WORKFACE_KEY)).toHaveLength(2)
  const after = readDeviceWorkface().conversation
  expect(new Map(after.attempts).get(draftKey)?.manualInput?.stopReceipt?.ref).toEqual(next)
  expect(after.attempts.filter(([key]) => key !== draftKey)).toEqual(initial.conversation.attempts)
  expect(after.attachmentDrafts).toEqual(initial.conversation.attachmentDrafts)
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

it.each(['input', 'retried input', 'text'])('repairs failed publication of committed %s without creating another generation', async mode => {
  const local = createLocalDrafts(), write = localStorage.setItem.bind(localStorage)
  const retained = retainedPages().length
  if (mode === 'text') local.drafts.set(draftKey, body)
  else local.attempts.set(draftKey, attempt)
  if (mode === 'retried input') {
    vi.spyOn(localStorage, 'setItem').mockImplementationOnce(() => { throw new Error('quota') })
    expect(await local.save('durable')).toBe(false)
    expect(local.saveIssue).not.toBeNull()
  }
  let fail = true
  const writes = vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
    if (fail && key === DEVICE_WORKFACE_KEY) { fail = false; throw new Error('publication failed') }
    write(key, value)
  })
  if (mode === 'text') await local.saveText(draftKey, undefined)
  else expect(await local.save('durable')).toBe(false)
  expect(local.hasUnconfirmedSave).toBe(true)
  expect(local.saveIssue).not.toBeNull()
  const head = writes.mock.calls.find(([key]) => key === DEVICE_WORKFACE_KEY)![1]
  writes.mockClear()
  expect(await (mode === 'text' ? local.saveText(draftKey, body) : local.save('durable'))).toBe(true)
  expect(writes).toHaveBeenCalledExactlyOnceWith(DEVICE_WORKFACE_KEY, head)
  if (mode !== 'text') expect(retainedPages()).toHaveLength(retained)
  expect(local.saveIssue).toBeNull()
  expect(local.hasUnconfirmedSave).toBe(false)
  expect(local.notice).toBeNull()
  expect((await getDeviceWorkface().preparePageReload())()).toBe(true)
  if (mode === 'text') expect(readDeviceWorkface().conversation.drafts).toEqual([[draftKey, body]])
  else expect(readDeviceWorkface().conversation.attempts[0]![1]).toMatchObject({ operationId: attempt.operationId, draft: body })
})

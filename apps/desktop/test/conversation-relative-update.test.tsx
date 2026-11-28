import { appendFile } from 'node:fs/promises'
import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import * as conversation from '@agentmux/core/conversation'
import { AgentMuxError } from '../../../packages/core/src/errors'
import { nativeHistoryFixture, jsonl } from '../../../packages/core/test/fixtures/native-history-session'
import { ActivityView } from '../src/renderer/src/components/ActivityView'
import { api } from '../src/renderer/src/lib/api'
import { inspectConversationConsumers } from '../src/renderer/src/lib/conversation-consumer-observation'
import { activityReadingProps } from './helpers/activity-reading-props'
import { createClientUiRoot } from './helpers/client-ui-render'
import { desktopConversationReadBridge } from './helpers/conversation-read-bridge'

const closes: Array<() => unknown | Promise<unknown>> = []
afterEach(async () => {
  getSelection()?.removeAllRanges()
  for (const close of closes.splice(0).reverse()) await close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
const wait = (verify: () => void) => vi.waitFor(async () => {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 15)) })
  verify()
}, { timeout: 10000, interval: 15 })
const original = (id: string, text: string) => ({ type: 'user', uuid: id, sessionId: 'native-main',
  message: { role: 'user', content: text } })

it('retries an unchanged accepted view on the Desktop path, retaining selected DOM and admitting a later original', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} })
  const projectWindow = vi.spyOn(conversation, 'projectConversationWindow')
  const f = await nativeHistoryFixture('claude', jsonl([original('selected', 'Original **selected words** from the native transcript.')]))
  closes.push(f.close)
  const bridge = await desktopConversationReadBridge(f, closes)
  let unblock!: () => void
  const blocked = new Promise<void>(resolve => { unblock = resolve })
  closes.push(unblock)
  const responses: Awaited<ReturnType<typeof bridge.readConversationChanges>>[] = []
  const requests = vi.mocked(api.conversation.readConversationChanges).mockImplementation(async (...args) => {
    const page = await bridge.readConversationChanges(...args)
    responses.push(page)
    return page
  })
  let interruptedRequest: Parameters<typeof bridge.readConversationChanges>[0] | undefined
  const readChanges = f.client.readConversationChanges.bind(f.client)
  vi.spyOn(f.client, 'readConversationChanges').mockImplementation(async (...args) => {
    const request = requests.mock.lastCall?.[0]
    const page = await readChanges(...args)
    // Opening the other source can advance coverage without adding any body.
    // Interrupt the actual stable-cut receipt after the sources have settled.
    if (request && !interruptedRequest && page.update === 'unchanged') {
      interruptedRequest = request
      await blocked
      throw new AgentMuxError('Original changes response interrupted.', 'CONTROL_TIMEOUT')
    }
    return page
  })
  const host = document.createElement('div')
  document.body.append(host)
  const root = createClientUiRoot(host)
  closes.push(async () => { await act(async () => root.unmount()); host.remove() })
  const control = { hostId: 'local', agentSessionId: f.session.agentSessionId, run: f.session.run }
  await act(async () => root.render(<ActivityView {...activityReadingProps({ control, workspaceRoot: f.root })} />))
  const originalNode = () => host.querySelector('[data-native-record-id="selected"] strong')
  await wait(() => { expect(originalNode()).not.toBeNull(); expect(interruptedRequest).toBeDefined() })
  const selected = originalNode()!
  const range = document.createRange()
  range.selectNodeContents(selected)
  await act(async () => { getSelection()!.addRange(range) })
  await act(async () => unblock())
  const retry = () => [...host.querySelectorAll('button')].find(button => button.textContent?.includes('Retry conversation records'))
  await wait(() => expect(retry()).toBeDefined())
  expect(originalNode()).toBe(selected)
  const retryRequest = requests.mock.calls.length
  const retryResponse = responses.length
  await act(async () => { retry()!.click() })
  await wait(() => {
    expect(responses[retryResponse]).toMatchObject({ update: 'unchanged', items: [] })
    expect(retry()).toBeUndefined()
  })
  const retried = requests.mock.calls[retryRequest]![0]
  expect(retried).toEqual(interruptedRequest)
  expect(originalNode()).toBe(selected)
  expect(getSelection()!.getRangeAt(0)).toBe(range)
  expect(getSelection()!.toString()).toBe('selected words')

  await act(async () => { await appendFile(f.path, jsonl([original('later', 'A later original continues the same native cut.')])) })
  await wait(() => expect(host.querySelector('[data-native-record-id="later"]')?.textContent ?? '').toContain('A later original'))
  const unchanged = responses[retryResponse]!, appended = responses[retryResponse + 1]!
  expect(appended.update).toEqual({ kind: 'relative', base: { id: unchanged.window.id, revision: unchanged.window.revision } })
  expect(appended.items.filter(entry => entry.kind === 'base')).toEqual([{ kind: 'base', from: 0, count: 1 }])
  expect(originalNode()).toBe(selected)
  expect(getSelection()!.getRangeAt(0)).toBe(range)
  expect(requests.mock.calls[retryRequest + 1]![0]).toMatchObject({
    hostId: retried.hostId, agentSessionId: retried.agentSessionId, view: retried.view, checkpoint: retried.checkpoint,
    source: { kind: 'native', providerId: 'claude', nativeSessionId: 'native-main' },
  })
  const projected = projectWindow.mock.calls.map(([snapshot]) => snapshot)
  expect(projected.length).toBeGreaterThanOrEqual(2)
  expect(projected.length, 'Admission and presentation must share the same original projection').toBe(new Set(projected).size)
  expect(f.controls.every(control => !control.mock.calls.length)).toBe(true)
})

it('shows real adjacent earlier records from a relative frame while keeping the accepted head nodes', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} })
  const f = await nativeHistoryFixture('claude', jsonl(Array.from({ length: 105 }, (_, index) =>
    original('adjacent-' + index, 'Original adjacent message ' + index))))
  closes.push(f.close)
  const bridge = await desktopConversationReadBridge(f, closes)
  const reads: Array<{ cursor?: string; page: Awaited<ReturnType<typeof bridge.readAgentConversation>> }> = []
  vi.mocked(api.conversation.readAgentConversation).mockImplementation(async (...args) => {
    const page = await bridge.readAgentConversation(...args)
    reads.push({ ...(args[0].cursor ? { cursor: args[0].cursor } : {}), page })
    return page
  })
  const changes: Awaited<ReturnType<typeof bridge.readConversationChanges>>[] = []
  vi.mocked(api.conversation.readConversationChanges).mockImplementation(async (...args) => {
    const page = await bridge.readConversationChanges(...args)
    changes.push(page)
    return page
  })
  const host = document.createElement('div')
  document.body.append(host)
  const root = createClientUiRoot(host)
  closes.push(async () => { await act(async () => root.unmount()); host.remove() })
  const control = { hostId: 'local', agentSessionId: f.session.agentSessionId, run: f.session.run }
  await act(async () => root.render(<ActivityView {...activityReadingProps({ control, workspaceRoot: f.root })} />))
  const node = (index: number) => host.querySelector(`[data-native-record-id="adjacent-${index}"]`)
  const earlier = () => [...host.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Earlier')
  const consumer = () => inspectConversationConsumers(control).consumers[0]
  await wait(() => {
    expect(node(104)).not.toBeNull()
    expect(earlier()?.disabled).toBe(false)
    expect(consumer()?.loading).toBe(false)
    expect(consumer()?.accepted?.checkpoint.frontier.cuts.map(cut => cut.kind)).toEqual(expect.arrayContaining(['native', 'captured']))
  })
  // Read the parent the Desktop actually admitted, after establishing both cuts.
  const parent = consumer()!.accepted!
  const parentPage = [...reads.map(({ page }) => page), ...changes].find(page =>
    page.window.complete && page.window.id === parent.id && page.window.revision === parent.revision)
  expect(parentPage?.window.checkpoint).toEqual(parent.checkpoint)
  expect(parentPage?.window.navigation.older).toBeTruthy()
  const cursor = conversation.requestRelativeConversationView(parentPage!.window.navigation.older!)
  const head = node(104)!
  expect(node(0)).toBeNull()
  await act(async () => { earlier()!.click() })
  await wait(() => expect(node(0)?.textContent ?? '').toContain('Original adjacent message 0'))
  expect(node(104)).toBe(head)
  const relative = reads.filter(read => read.cursor === cursor).map(read => read.page)
  expect(relative).toHaveLength(1)
  const [page] = relative
  expect(page!.update).toEqual({ kind: 'relative', base: { id: parent.id, revision: parent.revision } })
  expect(page!.items.filter(entry => entry.kind === 'base')).toEqual([{ kind: 'base', from: 0, count: 100 }])
  expect(page!.items.filter(entry => entry.kind === 'item')).toHaveLength(5)
  expect(page!.window.checkpoint).toEqual(parent.checkpoint)
  expect(consumer()?.accepted?.checkpoint).toEqual(parent.checkpoint)
  expect(f.controls.every(control => !control.mock.calls.length)).toBe(true)
})

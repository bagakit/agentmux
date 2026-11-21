import { appendFile } from 'node:fs/promises'
import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import * as conversation from '@agentmux/core/conversation'
import { AgentMuxError } from '../../../packages/core/src/errors'
import { nativeHistoryFixture, jsonl } from '../../../packages/core/test/fixtures/native-history-session'
import { ActivityView } from '../src/renderer/src/components/ActivityView'
import { api } from '../src/renderer/src/lib/api'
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
  vi.spyOn(f.client, 'readConversationChanges').mockImplementationOnce(async () => {
    await blocked
    throw new AgentMuxError('Original changes response interrupted.', 'CONTROL_TIMEOUT')
  })
  const responses: Awaited<ReturnType<typeof bridge.readConversationChanges>>[] = []
  const requests = vi.mocked(api.conversation.readConversationChanges).mockImplementation(async (...args) => {
    const page = await bridge.readConversationChanges(...args)
    responses.push(page)
    return page
  })
  const host = document.createElement('div')
  document.body.append(host)
  const root = createClientUiRoot(host)
  closes.push(async () => { await act(async () => root.unmount()); host.remove() })
  const control = { hostId: 'local', agentSessionId: f.session.agentSessionId, run: f.session.run }
  await act(async () => root.render(<ActivityView {...activityReadingProps({ control, workspaceRoot: f.root })} />))
  const originalNode = () => host.querySelector('[data-native-record-id="selected"] strong')
  await wait(() => { expect(originalNode()).not.toBeNull(); expect(requests).toHaveBeenCalledTimes(1) })
  const selected = originalNode()!
  const range = document.createRange()
  range.selectNodeContents(selected)
  await act(async () => { getSelection()!.addRange(range) })
  await act(async () => unblock())
  const retry = () => [...host.querySelectorAll('button')].find(button => button.textContent?.includes('Retry conversation records'))
  await wait(() => expect(retry()).toBeDefined())
  expect(originalNode()).toBe(selected)
  await act(async () => { retry()!.click() })
  await wait(() => {
    expect(responses[0]).toMatchObject({ update: 'unchanged', items: [] })
    expect(retry()).toBeUndefined()
  })
  expect(requests.mock.calls[1]![0]).toEqual(requests.mock.calls[0]![0])
  expect(originalNode()).toBe(selected)
  expect(getSelection()!.getRangeAt(0)).toBe(range)
  expect(getSelection()!.toString()).toBe('selected words')

  await act(async () => { await appendFile(f.path, jsonl([original('later', 'A later original continues the same native cut.')])) })
  await wait(() => expect(host.querySelector('[data-native-record-id="later"]')?.textContent ?? '').toContain('A later original'))
  expect(responses[1]!.update).toEqual({ kind: 'relative', base: { id: responses[0]!.window.id, revision: responses[0]!.window.revision } })
  expect(responses[1]!.items.filter(entry => entry.kind === 'base')).toEqual([{ kind: 'base', from: 0, count: 1 }])
  expect(originalNode()).toBe(selected)
  expect(getSelection()!.getRangeAt(0)).toBe(range)
  expect(requests.mock.calls[2]![0]).toEqual(requests.mock.calls[1]![0])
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
  const pages: Awaited<ReturnType<typeof bridge.readAgentConversation>>[] = []
  vi.mocked(api.conversation.readAgentConversation).mockImplementation(async (...args) => {
    const page = await bridge.readAgentConversation(...args)
    pages.push(page)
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
  await wait(() => { expect(node(104)).not.toBeNull(); expect(earlier()?.disabled).toBe(false) })
  const head = node(104)!
  expect(node(0)).toBeNull()
  await act(async () => { earlier()!.click() })
  await wait(() => expect(node(0)?.textContent ?? '').toContain('Original adjacent message 0'))
  expect(node(104)).toBe(head)
  const relative = pages.filter(page => typeof page.update === 'object')
  expect(relative).toHaveLength(1)
  expect(relative[0]!.items.filter(entry => entry.kind === 'base')).toEqual([{ kind: 'base', from: 0, count: 100 }])
  expect(relative[0]!.items.filter(entry => entry.kind === 'item')).toHaveLength(5)
  expect(relative[0]!.window.checkpoint).toEqual(pages[0]!.window.checkpoint)
  expect(f.controls.every(control => !control.mock.calls.length)).toBe(true)
})

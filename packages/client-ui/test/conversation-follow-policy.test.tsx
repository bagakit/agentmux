// @vitest-environment happy-dom
import '../../../apps/mobile/test/device-locks'
import { act } from 'react'
import { appendFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentSessionHistoryPage } from '@agentmux/core'
import { AgentProviderRegistry } from '../../core/src/agent-provider'
import { ConversationView } from '../src/components/ConversationView'
import { ClientUiProvider, type ClientUiPlatform } from '../src/platform'
import { projectConversationReading } from '../src/lib/conversation-records'
import type { ConversationPresentationController } from '../src/lib/use-conversation-record-layout'
import { ActivityView } from '../../../apps/desktop/src/renderer/src/components/ActivityView'
import { createClientUiRoot } from '../../../apps/desktop/test/helpers/client-ui-render'
import { activityReadingProps } from '../../../apps/desktop/test/helpers/activity-reading-props'
import { api } from '../../../apps/desktop/src/renderer/src/lib/api'
import { MobileConversationSurface } from '../../../apps/mobile/src/conversation/MobileConversationSurface'
import { createBrowserPlatform } from '../../../apps/mobile/src/platform/browser'
import { emptyDeviceWorkface, getDeviceWorkface } from '../../../apps/mobile/src/recovery/device-workface'
import { fixture, session } from '../../../apps/mobile/test/conversation-fixture'

const source = { providerId: 'codex', nativeSessionId: 'native-session-original' }
const platform: ClientUiPlatform = { copyText: async () => true, overlayContainer: () => document.body, bindComposerFocus: () => () => {},
  renderMessageAvatar: () => null, renderProjectIcon: () => null, renderProjectLabel: () => null, renderIcon: () => null }
const item = (id: string) => ({ id, kind: 'assistant-message' as const, contentParts: [{ kind: 'text' as const, text: id }] })
const page = (...items: AgentSessionHistoryPage['items']): AgentSessionHistoryPage => ({ agentSessionId: 'session-original', sourceHostId: 'local', source, nextCursor: null, items })
function frame(page: AgentSessionHistoryPage) {
  const reading = projectConversationReading({ agentSessionId: page.agentSessionId, executionHostId: 'local', historyPage: page })
  return { page, records: reading.records, originalRecords: reading.originalRecords, coverage: reading.timeline.coverage }
}
const closes: Array<() => void | Promise<void>> = []
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} })
  localStorage.clear(); await getDeviceWorkface().replaceBackup(emptyDeviceWorkface())
})
afterEach(async () => {
  getSelection()?.removeAllRanges()
  for (const close of closes.splice(0).reverse()) await close()
  vi.restoreAllMocks(); vi.unstubAllGlobals()
})
function mounted(desktop = false) {
  const host = document.createElement('div'); document.body.append(host)
  const root: Root = desktop ? createClientUiRoot(host) : createRoot(host)
  closes.push(async () => { await act(async () => root.unmount()); host.remove() })
  return { host, root }
}
function readingGeometry(viewport: HTMLElement, visible: HTMLElement) {
  viewport.setAttribute('data-workbench-reading-scroll', '')
  Object.defineProperties(viewport, { clientHeight: { configurable: true, value: 300 }, scrollHeight: { configurable: true, value: 900 } })
  viewport.scrollTop = 600
  const viewportRect = vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 600, 300))
  const visibleRect = vi.spyOn(visible, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 30, 600, 120))
  return { viewportRect, visibleRect }
}
async function shared() {
  const view = mounted(), controller = { current: null as ConversationPresentationController | null }, pinToBottom = vi.fn()
  let following = true
  const geometry = { viewport: () => view.host, following: () => following, pinToBottom }
  const draw = (value: ReturnType<typeof frame>, intent = 0) => act(async () => view.root.render(
    <ClientUiProvider platform={platform}><ConversationView {...value} sessionId="session-original" executionHostId="local"
      readingGeometry={geometry} presentation={{ controller, pending: false, intent, onRelease() {} }} /></ClientUiProvider>))
  await draw(frame(page(item('visible-head'), item('retained-tail'))))
  const visible = view.host.querySelector<HTMLElement>('[data-native-record-id="visible-head"]')!
  const measured = readingGeometry(view.host, visible)
  return { ...view, ...measured, controller, pinToBottom, visible, draw, follow: (value: boolean) => { following = value } }
}

it('following admits and presents a replacement that removes the visible anchor without measuring or capturing it', async () => {
  const x = await shared(), next = frame(page(item('retained-tail'), item('new-original')))
  expect(x.controller.current!.canPresent(next)).toBe(true)
  await x.draw(next)
  expect(x.visible.isConnected, 'Following must not retain a stale render frame after admission').toBe(false)
  expect(x.host.querySelector('[data-native-record-id="new-original"]')).not.toBeNull()
  expect(x.viewportRect).not.toHaveBeenCalled(); expect(x.visibleRect).not.toHaveBeenCalled()
})

it('admission reads the current host following fact rather than an earlier rendered copy', async () => {
  const x = await shared(), next = frame(page(item('retained-tail')))
  x.follow(false)
  expect(x.controller.current!.canPresent(next)).toBe(false)
  x.follow(true)
  expect(x.controller.current!.canPresent(next, { preserveAnchor: true })).toBe(true)
})

it('historical reading still holds an evicted visible anchor until explicit navigation changes intent', async () => {
  const x = await shared(), next = frame(page(item('retained-tail'), item('new-original')))
  x.follow(false)
  expect(x.controller.current!.canPresent(next)).toBe(false)
  await x.draw(next)
  expect(x.visible.isConnected).toBe(true)
  expect(x.host.scrollTop).toBe(600); expect(x.pinToBottom).not.toHaveBeenCalled()
  expect(x.host.querySelector('[data-native-record-id="new-original"]')).toBeNull()
  expect(x.controller.current!.canPresent(next, { preserveAnchor: false })).toBe(true)
  await x.draw(next, 1)
  expect(x.visible.isConnected).toBe(false)
  expect(x.host.querySelector('[data-native-record-id="new-original"]')).not.toBeNull()
})

it.each(['selection', 'focus'])('following still protects an affected original %s when its record is removed', async protection => {
  const x = await shared(), next = frame(page(item('retained-tail')))
  if (protection === 'selection') {
    const text = x.visible.querySelector('p')!.firstChild!, range = document.createRange()
    range.selectNodeContents(text); getSelection()!.addRange(range)
  } else {
    const button = x.visible.querySelector<HTMLButtonElement>('button')!
    button.focus(); expect(document.activeElement).toBe(button)
  }
  expect(x.controller.current!.canPresent(next, { preserveAnchor: false })).toBe(false)
  await x.draw(next)
  expect(x.visible.isConnected).toBe(true)
  if (protection === 'selection') expect(getSelection()!.toString()).toBe('visible-head')
  else expect(x.visible.contains(document.activeElement)).toBe(true)
})

it('a focused control inside a record that only gains a new version does not freeze following', async () => {
  const x = await shared()
  const button = x.visible.querySelector<HTMLButtonElement>('button')!
  button.focus(); expect(document.activeElement).toBe(button)
  // The same record grows in place (a running turn appends to it): its keyed node stays mounted.
  const grown = frame(page({ ...item('visible-head'), contentParts: [{ kind: 'text', text: 'visible-head and more' }] }, item('retained-tail'), item('new-original')))
  expect(x.controller.current!.canPresent(grown, { preserveAnchor: false })).toBe(true)
  await x.draw(grown)
  expect(x.host.querySelector('[data-native-record-id="new-original"]')).not.toBeNull()
  expect(x.visible.isConnected).toBe(true)
  expect(document.activeElement).toBe(button)
})

/** The Provider supplies both frozen pages and cuts. Only window replacement
 * and invalidation are controlled at the public SDK port. Both production
 * hosts, their original Reader hooks and the common presentation transaction run.
 * This does not claim a naturally occurring 1200-record eviction or native GUI proof. */
async function followingHost(kind: string, limit: number) {
  const f = fixture(), agentSessionId = 'session-original'
  const cwd = await mkdtemp(join(tmpdir(), 'amux-follow-'))
  closes.push(() => rm(cwd, { recursive: true, force: true }))
  const transcriptPath = join(cwd, 'original.jsonl'), provider = new AgentProviderRegistry().get(source.providerId)
  const row = (id: string) => JSON.stringify({ type: 'response_item', payload: { type: 'message', id, role: 'assistant',
    phase: 'final_answer', content: [{ type: 'output_text', text: id }] } }) + '\n'
  await appendFile(transcriptPath, JSON.stringify({ type: 'session_meta', payload: {
    id: source.nativeSessionId, cwd, history_mode: 'paginated' } }) + '\n' + row('visible-head') + row('retained-tail'))
  const currentPage = async () => ({ agentSessionId, ...await provider.readSessionHistoryPage!({
    agentSessionId, source, transcriptPath, workspacePath: cwd, command: 'codex', args: [], env: {},
    signal: new AbortController().signal, limit }) })
  const initial = await currentPage()
  expect(initial.changesCursor).toBeTruthy()
  f.sessions.set(agentSessionId, { ...session(), hostId: 'local', workspacePath: cwd })
  f.setPage(initial)
  const changes = vi.spyOn(f.client, 'readConversationChanges')
  if (kind === 'Desktop') {
    vi.spyOn(api.conversation, 'readAgentConversation').mockImplementation(f.client.readAgentConversation)
    vi.spyOn(api.conversation, 'readConversationChanges').mockImplementation(f.client.readConversationChanges)
    vi.spyOn(api.conversation, 'observeConversation').mockImplementation(f.client.observeConversation)
    vi.spyOn(api.conversation, 'releaseConversationView').mockImplementation(f.client.releaseConversationView)
  }
  const x = mounted(kind === 'Desktop')
  const content = kind === 'Desktop'
    ? <ActivityView {...activityReadingProps({ control: { hostId: 'local', agentSessionId, run: { runId: 'run-original' } } })} />
    : <MobileConversationSurface client={f.client} agentSessionId={agentSessionId} connection={{ state: 'connected', message: 'Original Host' }} platform={createBrowserPlatform()} />
  await act(async () => x.root.render(content))
  const settle = (assertion: () => void) => vi.waitFor(async () => {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) }); assertion()
  }, { timeout: 3000, interval: 10 })
  await settle(() => {
    expect(x.host.querySelector('[data-native-record-id="visible-head"]')).not.toBeNull()
    expect(changes).toHaveBeenCalled()
    expect(f.activeSubscriptions().history).toBeGreaterThan(0)
  })
  const viewport = x.host.querySelector<HTMLElement>(kind === 'Desktop' ? '.activity-feed' : '.mobile-conversation__reading')!
  const visible = x.host.querySelector<HTMLElement>('[data-native-record-id="visible-head"]')!
  const { visibleRect } = readingGeometry(viewport, visible)
  const cut = (cursor?: string) => ({ kind: 'native', checkpoint: { agentSessionId, source, cursor } })
  expect(changes.mock.calls[0]![0].checkpoint.frontier.cuts).toContainEqual(cut(initial.changesCursor))
  return { ...x, f, changes, viewport, visible, visibleRect, settle, cut, initial, append: async () => {
    await appendFile(transcriptPath, row('new-original'))
    const replacement = await currentPage()
    expect(replacement.changesCursor).toBeTruthy()
    expect(replacement.changesCursor).not.toBe(initial.changesCursor)
    const beforeAppend = changes.mock.calls.length
    f.setPage(replacement)
    await act(async () => f.observe({ agentSessionId, kind: 'invalidated', source }))
    return { replacement, beforeAppend }
  } }
}

it.each(['Desktop', 'Mobile'])('%s follows an original accepted replacement through its real Reader and common presentation', async kind => {
  const { host, visible, changes, f, settle, cut, initial, append } = await followingHost(kind, 2)
  const { replacement, beforeAppend } = await append()
  await settle(() => {
    expect(host.querySelector('[data-native-record-id="new-original"]'), 'The original host must render the accepted current frame').not.toBeNull()
    expect(host.querySelector('[data-native-record-id="retained-tail"]')).not.toBeNull()
    expect(visible.isConnected).toBe(false)
  })
  expect(changes.mock.calls[beforeAppend]?.[0].checkpoint.frontier.cuts).toContainEqual(cut(initial.changesCursor))
  const changed = await changes.mock.results[beforeAppend]!.value
  expect(changed.checkpoint).toEqual(changed.window.checkpoint)
  expect(changed.checkpoint.frontier.cuts).toContainEqual(cut(replacement.changesCursor))
  expect(changes.mock.calls.every(([input]) => input.hostId === 'local' && input.agentSessionId === 'session-original')).toBe(true)
  expect(f.submit).not.toHaveBeenCalled(); expect(f.respond).not.toHaveBeenCalled()
})

it.each(['Desktop', 'Mobile'])('%s keeps a selected original in place during a live append and later resize, then resumes following', async kind => {
  let resize: () => void
  vi.stubGlobal('ResizeObserver', class {
    constructor(private callback: () => void) {}
    observe(node: Element) { if (node.matches('.conversation-native-thread')) resize = this.callback }
    unobserve() {}
    disconnect() {}
  })
  const { host, viewport, visible, visibleRect, append, settle } = await followingHost(kind, 3)
  const added = () => host.querySelector('[data-native-record-id="new-original"]')
  let extra = 0, top = viewport.scrollTop
  const height = () => 900 + (added() ? 64 : 0) + extra
  Object.defineProperties(viewport, {
    scrollHeight: { configurable: true, get: height },
    scrollTop: { configurable: true, get: () => top, set: (y: number) => { top = Math.min(height() - viewport.clientHeight, y) } }
  })
  if (kind === 'Desktop') {
    const tail = viewport.querySelector<HTMLElement>('[data-conversation-reading-tail]')!
    vi.spyOn(tail, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, height() - top, 600, 0))
  }
  visibleRect.mockImplementation(() => new DOMRect(0, 674 + extra - top, 600, 120))
  const range = document.createRange(), selection = getSelection()!
  range.selectNodeContents(visible.querySelector('p')!)
  await act(async () => { selection.addRange(range); document.dispatchEvent(new Event('selectionchange')) })
  expect(selection.toString()).toBe('visible-head')
  const before = visible.getBoundingClientRect().top
  await append()
  await settle(() => expect(added()).not.toBeNull())
  expect(visible.getBoundingClientRect().top).toBe(before)
  extra = 40 // Earlier content grows above the selected row after the append.
  await act(async () => resize!())
  expect(visible.getBoundingClientRect().top).toBe(before)
  expect(visible.isConnected).toBe(true)
  expect(selection.getRangeAt(0)).toBe(range)
  expect(selection.toString()).toBe('visible-head')
  await act(async () => { selection.removeAllRanges(); document.dispatchEvent(new Event('selectionchange')) })
  expect(viewport.scrollTop).toBe(height() - viewport.clientHeight)
  const outside = document.createTextNode('Other surface')
  host.append(outside)
  for (const node of [outside, visible]) {
    const other = document.createRange()
    other.selectNodeContents(node)
    if (node === visible) other.collapse(true)
    await act(async () => {
      selection.removeAllRanges(); selection.addRange(other); document.dispatchEvent(new Event('selectionchange'))
      extra += 40; resize!()
    })
    expect(viewport.scrollTop).toBe(height() - viewport.clientHeight)
    expect(selection.getRangeAt(0)).toBe(other)
  }
  await act(async () => {
    viewport.dispatchEvent(new Event('scroll'))
    selection.removeAllRanges(); selection.addRange(range); document.dispatchEvent(new Event('selectionchange'))
    viewport.scrollTop -= 100; viewport.dispatchEvent(new Event('scroll'))
    selection.removeAllRanges(); document.dispatchEvent(new Event('selectionchange'))
  })
  expect(viewport.scrollTop, 'Upward reading before release cancels follow').toBe(height() - viewport.clientHeight - 100)
})

import './mobile-lan-crypto.setup'
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MobileApp } from '../src/MobileApp'
import { createBrowserPlatform } from '../src/platform/browser'
import { emptyDeviceWorkface, getDeviceWorkface } from '../src/recovery/device-workface'
import { saveMobileHome } from '../src/navigation/home-preference'
import { button, click, deferred, editor, evidence, fixture, mount, mounted, paste, session, waitForElement } from './conversation-fixture'
import { openPrimary } from './mobile-root-navigation'

const counter = vi.hoisted(() => ({ renders: 0 }))
vi.mock('../src/navigation/MobileAgentRow', async importOriginal => {
  const original = await importOriginal<typeof import('../src/navigation/MobileAgentRow')>()
  return { ...original, MobileAgentRow: (props: Parameters<typeof original.MobileAgentRow>[0]) => {
    counter.renders += 1
    return <original.MobileAgentRow {...props} />
  } }
})
// Canvas painting has separate renderer coverage; routing and the original session stay real.
vi.mock('../src/terminal/MobileTerminalViewer', () => ({ MobileTerminalViewer: ({ agentSessionId }: { agentSessionId: string }) => <div data-terminal-session={agentSessionId} /> }))

const connected = { state: 'connected' as const, message: '原 Host' }
const restored = { type: 'connection-state', state: 'restored', evidence, observationOrigin: { kind: 'runtime-connection', boundary: 'consumer-core' } } as const
function waitingPeer(index: number): ReturnType<typeof session> {
  const peer = session('peer-' + index)
  return { ...peer, pendingInteraction: { request: {
    id: 'question-' + index, kind: 'question', agentSessionId: peer.agentSessionId, evidence: { ...evidence, source: 'native-rpc', run: peer.run },
    questions: [{ id: 'q', prompt: '继续？', options: [{ id: 'ok', label: '继续' }] }]
  } } }
}
beforeEach(async () => { window.history.replaceState(null, ''); localStorage.clear(); await getDeviceWorkface().replaceBackup(emptyDeviceWorkface()); counter.renders = 0 })
afterEach(async () => {
  for (const view of mounted.splice(0)) { await act(async () => view.root.unmount()); view.element.remove() }
  document.body.replaceChildren(); vi.restoreAllMocks()
})

it.each([false, true])('opens the first named Focus row with full catalog and point metadata pending, then returns with changed Runtime = %s', async changedRuntime => {
  vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(390)
  const f = fixture(), reads: Array<true | 'status' | 'titles'> = []
  const selected = { ...session(), hostId: 'local' }
  f.sessions.clear()
  f.sessions.set(selected.agentSessionId, selected)
  const catalog = { spaces: [], zones: [], tabs: [], regions: [], locations: [], bindings: [],
    agentPresentation: Array.from({ length: 20 }, (_, index) => ({ hostId: 'local', agentSessionId: index === 0 ? selected.agentSessionId : 'peer-' + index,
      providerId: 'codex', name: 'Agent ' + index, project: 'Original Project', state: 'working', group: 'working' })) }
  const pendingMetadata = deferred<typeof selected>()
  f.client.readAgentSession = vi.fn(() => pendingMetadata.promise)
  const conversation = vi.spyOn(f.client, 'readAgentConversation')
  const pendingFull = deferred<{ catalog: typeof catalog }>()
  f.client.forwardRpc = vi.fn().mockImplementation(async (method, params) => {
    if (method === 'space.ls') {
      if (!params.presentation) return { catalog: { ...catalog, agentPresentation: [] } }
      if (params.presentation === 'status' && !reads.length) return { catalog: { ...catalog, agentPresentation: [] } }
      reads.push(params.presentation)
      return params.presentation === true ? pendingFull.promise : { catalog }
    }
    throw Error('Unconfigured observation: ' + method)
  })
  saveMobileHome('focus')
  const view = await mount(<MobileApp client={f.client} connection={connected} platform={createBrowserPlatform()} />)
  await click(button(view.element, '已有对话'))
  const open = await waitForElement(view.element, '.mobile-focus-project .mobile-agent-row__open')
  expect(open.textContent).toContain('Agent 0')
  expect(reads).toEqual([true, 'titles', 'status'])
  const before = reads.slice()
  const pane = open.closest<HTMLElement>('.mobile-focus-pane')!
  pane.scrollTop = 200
  counter.renders = 0
  await click(open)
  expect(conversation.mock.calls[0]?.[0].agentSessionId).toBe(selected.agentSessionId)
  expect(view.element.querySelector('.mobile-conversation')?.textContent).toContain('原生回答')
  const original = editor(view.element)
  await paste(view.element, '已编辑')
  expect(original.textContent).toBe('已编辑')
  expect(pane.hidden).toBe(true)
  expect(reads).toEqual(before)
  expect(counter.renders).toBe(0)
  await act(async () => { pendingMetadata.resolve(selected); pendingFull.resolve({ catalog }) })
  expect(editor(view.element)).toBe(original)
  expect(original.textContent).toBe('已编辑')
  expect(counter.renders).toBe(0)
  expect(open.isConnected).toBe(true)
  // Simulate the observed browser clamp while the tab bar's grid track is absent.
  pane.scrollTop = 143
  if (changedRuntime) f.client.runtimeOwnerIdentity = () => ({ runtimeId: 'replacement-runtime' })
  await click(button(view.element, '返回 Focus'))
  expect(pane.scrollTop).toBe(changedRuntime ? 143 : 200)
  if (!changedRuntime) expect(view.element.querySelector('.mobile-focus-project .mobile-agent-row__open')).toBe(open)
  expect(f.submit).not.toHaveBeenCalled()
})

async function openFocus(size: number, waiting = false) {
  vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(390)
  const f = fixture(), owner = getDeviceWorkface(), record = owner.recordIdentity()
  f.client.runtimeIdentity = () => ({ hostId: 'host-original', instanceId: 'original-runtime',
    buildIdentity: 'fixture', protocolVersion: 1, processId: null })
  const catalog = { spaces: [], zones: [], tabs: [], regions: [], locations: [], bindings: [],
    agentPresentation: Array.from({ length: size }, (_, index) => {
      const agentSessionId = index === 0 ? 'session-original' : `peer-${index}`
      if (waiting && index) f.sessions.set(agentSessionId, session(agentSessionId))
      return { agentSessionId, providerId: 'codex', name: `Agent ${index}`, project: 'Original Project',
        ...(waiting ? { hostId: 'host-original' } : {}),
        ...(waiting && index ? { state: 'waiting', group: 'attention' } : { state: 'working', group: 'working' }) }
    }) }
  f.client.forwardRpc = vi.fn().mockImplementation(async method => {
    if (method === 'space.ls') return { catalog }
    if (method === 'goal.ls') return { goals: [] }
    if (method === 'topic.category.ls') return { categories: [], unavailable: [] }
    if (method === 'app.snapshot') return { agents: [] }
    throw new Error('Unconfigured observation: ' + method)
  })
  saveMobileHome('focus')
  await owner.updatePresentation({ selectedSessionId: 'session-original', hostUrl: '', panel: 'sessions' },
    { primary: 'focus', showSession: false, showGoalWork: false, identity: null, profile: null })
  const view = await mount(<MobileApp client={f.client} connection={connected} platform={createBrowserPlatform()} />)
  await openPrimary(view.element, 'Focus')
  await vi.waitFor(() => expect(view.element.querySelectorAll('.mobile-focus-project .mobile-agent-row__open')).toHaveLength(size), { timeout: 4000, interval: 10 })
  return { f, owner, record, view }
}

it.each([0, 2, 14])('pauses %i idle Focus tickets on hidden reconnect and refreshes them on return', async size => {
  const { f, view } = await openFocus(size + 1, true)
  const tickets = [...view.element.querySelectorAll('.mobile-needs-you-card')]
  expect(tickets).toHaveLength(size)
  expect(f.activeSubscriptions().status).toBe(size)
  const open = button(view.element, 'Agent 0 · 更多操作').closest('li')!.querySelector<HTMLButtonElement>('.mobile-agent-row__open')!
  const cached = vi.spyOn(f.client, 'agentSession'), reads = vi.mocked(f.client.readAgentSession)
  reads.mockClear()
  await click(open)
  expect(view.element.querySelector('.mobile-conversation')?.textContent).toContain('原生回答')
  await paste(view.element, '原对话的草稿')
  for (let i = 1; i <= size; i++) f.sessions.delete('peer-' + i)
  await act(async () => f.emit(restored))
  const peers = ([id]: [string, ...unknown[]]) => id.startsWith('peer-')
  expect(reads.mock.calls.filter(peers)).toHaveLength(0)
  expect(cached.mock.calls.filter(peers)).toHaveLength(0)
  expect(f.activeSubscriptions().status).toBe(0)
  expect(editor(view.element).textContent).toBe('原对话的草稿')
  for (let i = 1; i <= size; i++) f.sessions.set('peer-' + i, waitingPeer(i))
  await click(button(view.element, '返回 Focus'))
  expect(f.activeSubscriptions().status).toBe(size)
  expect(view.element.querySelectorAll('.mobile-ticket-answer__choices')).toHaveLength(size)
  tickets.forEach(ticket => expect(ticket.isConnected).toBe(true))
  expect(reads.mock.calls.filter(peers)).toHaveLength(0)
  expect(f.respond).not.toHaveBeenCalled()
  expect(f.submit).not.toHaveBeenCalled()
})

it('aborts an idle ticket inspection but follows the chosen answer through preflight, receipt and closure while hidden', async () => {
  const { f, view } = await openFocus(3, true)
  const reads = vi.mocked(f.client.readAgentSession)
  const preflight = deferred<ReturnType<typeof session>>(), idle = deferred<ReturnType<typeof session>>()
  f.sessions.set('peer-1', waitingPeer(1))
  f.sessions.delete('peer-2')
  reads.mockImplementation(async id => id === 'peer-2' ? idle.promise : id === 'peer-1' ? preflight.promise : f.sessions.get(id) ?? null)
  f.respond.mockImplementation(async input => ({ ...input, run: input.expectedRun, delivery: 'bytes-accepted', nativeAdoption: 'unknown' }))
  await act(async () => f.emit(restored))
  const inspection = reads.mock.calls.find(([id]) => id === 'peer-2')?.[1]?.signal
  expect(inspection?.aborted).toBe(false)
  await click(button(view.element.querySelector<HTMLElement>('.mobile-needs-you')!, '继续'))
  expect(reads.mock.calls.filter(([id]) => id === 'peer-1')).toHaveLength(1)
  await click(button(view.element, 'Agent 0 · 更多操作').closest('li')!.querySelector<HTMLButtonElement>('.mobile-agent-row__open')!)
  expect(inspection?.aborted).toBe(true)
  expect(f.activeSubscriptions().status).toBe(1)
  expect(f.respond).not.toHaveBeenCalled()
  f.sessions.delete('peer-1')
  await act(async () => f.emit(restored))
  expect(f.activeSubscriptions().status).toBe(1)
  expect(reads.mock.calls.filter(([id]) => id === 'peer-2')).toHaveLength(1)
  await act(async () => { idle.resolve(waitingPeer(2)); preflight.resolve(waitingPeer(1)) })
  expect(f.respond).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ agentSessionId: 'peer-1' }))
  expect(view.element.querySelector('.mobile-ticket-answer')?.getAttribute('data-phase')).toBe('confirmed')
  expect(f.activeSubscriptions().status).toBe(1)
  await act(async () => f.emit({ type: 'agent-session', session: session('peer-1') }))
  expect(f.activeSubscriptions().status).toBe(0)
  expect(view.element.querySelector('.mobile-ticket-answer')).toBeNull()
  expect(f.respond).toHaveBeenCalledOnce()
})

it.each([20, 480])('keeps %i hidden Focus rows stable across conversation actions and restores their original search and DOM', async size => {
  const { f, owner, record, view } = await openFocus(size)
  const search = view.element.querySelector<HTMLInputElement>('[aria-label="查找"]')!
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'Agent'); search.dispatchEvent(new Event('input', { bubbles: true })) })
  expect(search.value).toBe('Agent')
  const row = button(view.element, 'Agent 0 · 更多操作').closest('li')!, open = row.querySelector<HTMLButtonElement>('.mobile-agent-row__open')!
  const pane = open.closest<HTMLElement>('.mobile-focus-pane')!
  pane.scrollTop = 96
  open.focus()
  const focus = vi.spyOn(HTMLButtonElement.prototype, 'focus')
  const pointReads = vi.spyOn(f.client, 'agentSession')
  const directoryReads = () => vi.mocked(f.client.forwardRpc!).mock.calls.filter(([method]) => method === 'space.ls').length
  const before = directoryReads()
  counter.renders = 0
  await click(open)
  expect(focus).toHaveBeenCalledOnce()
  expect(document.activeElement === view.element.querySelector('.mobile-header--session [data-mobile-back]')).toBe(true)
  focus.mockRestore()
  expect(view.element.querySelector('.mobile-spatial-panel')?.closest('[hidden]')).not.toBeNull()
  const originalEditor = editor(view.element)
  await paste(view.element, '保留原草稿')
  expect(counter.renders, 'hiding the directory must not reconstruct every row before the first edit').toBe(0)
  expect(pointReads.mock.calls.filter(([id]) => id.startsWith('peer-'))).toHaveLength(0)
  expect(directoryReads()).toBe(before)
  const header = view.element.querySelector<HTMLElement>('.mobile-header')!
  await click(button(header, '当前对话操作'))
  await click(button(document.body, '关闭面板'))
  await click(button(header, '查看终端'))
  expect(view.element.querySelector('[data-terminal-session]')?.getAttribute('data-terminal-session')).toBe('session-original')
  await click(button(header, '查看对话'))
  expect(counter.renders, 'hidden directory rows should not be reconstructed for unrelated conversation actions').toBe(0)
  expect(editor(view.element)).toBe(originalEditor); expect(originalEditor.textContent).toBe('保留原草稿')
  expect(owner.recordIdentity()).toBe(record); expect(owner.snapshot().record.selectedSessionId).toBe('session-original')
  expect(f.submit).not.toHaveBeenCalled(); expect(f.respond).not.toHaveBeenCalled(); expect(f.signalAgent).not.toHaveBeenCalled()
  await click(button(header, '返回 Focus'))
  expect(view.element.querySelector('[aria-label="查找"]')).toBe(search); expect(search.value).toBe('Agent')
  expect(button(view.element, 'Agent 0 · 更多操作').closest('li')).toBe(row)
  expect(row.querySelector('.mobile-agent-row__open')).toBe(open)
  expect(pane.scrollTop).toBe(96)
  expect(view.element.querySelectorAll('.mobile-focus-project .mobile-agent-row__open')).toHaveLength(size)
  pane.scrollTop = 110
  const beforeMenu = directoryReads()
  counter.renders = 0
  await click(button(view.element, 'Agent 0 · 更多操作'))
  await click(button(document.body, '打开对话'))
  expect(view.element.querySelector('.mobile-focus-pane')?.hasAttribute('hidden')).toBe(true)
  expect(editor(view.element)).toBe(originalEditor)
  expect(originalEditor.textContent).toBe('保留原草稿')
  expect(directoryReads()).toBe(beforeMenu)
  expect(counter.renders).toBe(0)
  pane.scrollTop = 53
  await click(button(view.element, '返回 Focus'))
  expect(pane.hidden).toBe(false)
  expect(pane.scrollTop).toBe(110)
})

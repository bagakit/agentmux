import './mobile-lan-crypto.setup'
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentMuxSpaceCatalog } from '@agentmux/core/control'
import { MobileApp } from '../src/MobileApp'
import { useMobileAttentionCatalog } from '../src/navigation/use-mobile-attention-catalog'
import { MobileSpatialNavigation } from '../src/navigation/MobileSpatialNavigation'
import { createBrowserPlatform } from '../src/platform/browser'
import { saveMobileHome } from '../src/navigation/home-preference'
import { emptyDeviceWorkface, getDeviceWorkface } from '../src/recovery/device-workface'
import { button, click, fixture, mount, mounted, session } from './conversation-fixture'
import { openPrimary } from './mobile-root-navigation'

type Row = NonNullable<AgentMuxSpaceCatalog['agentPresentation']>[number]
const row = (name = '原目录 Agent'): Row => ({ agentSessionId: 'peer', name, project: '原项目', providerId: 'claude',
  state: 'done', group: 'results', recap: null, projectGroup: { key: 'original-project', projectId: 'project-original', hostId: 'host-original', name: '原项目', spaceId: null } })
const catalog = (rows?: Row[]): AgentMuxSpaceCatalog => ({ spaces: [], zones: [], tabs: [], regions: [], bindings: [], locations: [],
  ...(rows === undefined ? {} : { agentPresentation: rows }) })
const unavailable = { code: 'ORIGINAL_PRESENTATION_UNAVAILABLE', message: 'Original presentation did not arrive.', recovery: 'Reread the original source.' }
function source(initial?: Row[]) {
  const f = fixture()
  f.sessions.set('peer', { ...session('peer'), providerId: 'claude' })
  let read: () => unknown = () => ({ catalog: catalog(initial), presentation: { region: null, tab: null, unavailable: [unavailable] } })
  const rpc = vi.fn(async (method: string) => {
    if (method === 'space.ls') return await read()
    if (method === 'topic.category.ls') return { categories: [], unavailable: [] }
    if (method === 'goal.ls') return { goals: [] }
    return { agents: [], topics: [], categories: [], unavailable: [] }
  })
  f.client.forwardRpc = rpc as never
  const ensure = vi.fn(); f.client.ensureAgentContinuity = ensure
  return { ...f, rpc, ensure, setRead(next: () => unknown) { read = next } }
}
function exposed(node: HTMLElement | null) {
  if (!node || node.closest('[hidden], [inert]')) return false
  for (let parent = node.parentElement; parent; parent = parent.parentElement) if (parent.tagName === 'DETAILS' && !parent.hasAttribute('open')) return false
  return true
}
const focus = (element: HTMLElement) => element.querySelector<HTMLElement>('.mobile-focus-facet')!
const opens = (element: HTMLElement) => [...focus(element).querySelectorAll<HTMLButtonElement>('.mobile-agent-row__open')]
async function settled(check: () => void) { await vi.waitFor(async () => { await act(async () => {}); check() }, { timeout: 5000 }) }
beforeEach(async () => {
  window.history.replaceState(null, ''); localStorage.clear()
  await getDeviceWorkface().replaceBackup(emptyDeviceWorkface())
  const loaded = (globalThis as any).__mobileFocusAvailabilityLoaded ?? []
  for (const owner of ['MobileSpatialNavigation.tsx', 'MobileDirectoryNotice.tsx', 'MobileApp.tsx']) expect(loaded.some((item: any) => item.file.endsWith(owner)), 'Actual product source evaluated: ' + owner).toBe(true)
  if (process.env.MOBILE_FOCUS_MUTATION) expect(loaded.some((item: any) => item.applied)).toBe(true)
})
afterEach(async () => {
  for (const view of mounted.splice(0)) { await act(async () => view.root.unmount()); view.element.remove() }
  document.body.replaceChildren(); vi.restoreAllMocks()
})

it('shows SDK conversations visibly in actual App when Focus is omitted, keeps attention unknown and opens the exact original conversation', async () => {
  const f = source(), owner = getDeviceWorkface()
  saveMobileHome('focus')
  await owner.updateNavigation({ selectedSessionId: 'session-original', hostUrl: '', panel: 'sessions' })
  await owner.updateConversation({ version: 1, drafts: [['session-original', 'Original retained draft']], attempts: [], responses: [] })
  const original = owner.snapshot().record.conversation
  const view = await mount(<MobileApp client={f.client} connection={{ state: 'connected', message: '原 Host' }} platform={createBrowserPlatform()} />)
  await openPrimary(view.element, 'Focus')
  await settled(() => expect(opens(view.element)).toHaveLength(3))
  expect(opens(view.element).every(exposed), 'SDK conversations must be directly visible, not merely present in closed details').toBe(true)
  expect(focus(view.element).textContent).toContain('项目与工作排序尚未确认')
  expect(focus(view.element).textContent).not.toContain('暂无会话')
  expect(view.element.querySelector('[data-workface="focus"] [data-unconfirmed]')?.textContent).toBe('?')
  await click(button(focus(view.element), '目录信息 · 1 项待确认'))
  expect(document.querySelector('.mobile-directory-issues')?.textContent).toContain(unavailable.code)
  expect(document.querySelector('.mobile-directory-issues')?.textContent).toContain(unavailable.recovery)
  await click(button(document.body, '关闭目录信息'))
  const peer = opens(view.element).find(node => node.textContent?.includes('Claude'))!
  await click(peer)
  expect(owner.snapshot().record.selectedSessionId).toBe('peer')
  expect(owner.snapshot().record.conversation.drafts).toEqual(original.drafts)
  expect(f.submit).not.toHaveBeenCalled(); expect(f.ensure).not.toHaveBeenCalled(); expect(f.signalAgent).not.toHaveBeenCalled()
})

it('treats a confirmed empty Focus array as empty without claiming SDK membership or unknown attention', async () => {
  const f = source([])
  f.setRead(() => ({ catalog: catalog([]) }))
  const publish = vi.fn()
  const view = await mount(<MobileSpatialNavigation home="focus" client={f.client} connected openSession={vi.fn()} onPresentation={publish} />)
  await settled(() => expect(focus(view.element).textContent).toContain('暂无会话'))
  expect(opens(view.element)).toHaveLength(0)
  expect(focus(view.element).querySelector('.mobile-focus-read-status')).toBeNull()
  expect(publish).toHaveBeenLastCalledWith(f.client, [], null)
})

it('retains same-client confirmed rows and DOM through omitted and failed reads, keeps SDK extras separate, then accepts a new empty array', async () => {
  const f = source([row()]), publish = vi.fn(), open = vi.fn()
  f.setRead(() => ({ catalog: catalog([row()]) }))
  const view = await mount(<MobileSpatialNavigation home="focus" client={f.client} connected openSession={open} onPresentation={publish} />)
  await settled(() => expect(opens(view.element)[0]?.textContent).toContain('原目录 Agent'))
  const original = opens(view.element)[0]!
  f.setRead(() => ({ catalog: catalog() }))
  await click(button(focus(view.element), '刷新空间目录'))
  await settled(() => expect(focus(view.element).textContent).toContain('当前显示上次读取的内容'))
  expect(opens(view.element)[0]).toBe(original)
  expect(exposed(original)).toBe(true)
  expect(focus(view.element).querySelectorAll('.mobile-focus-available .mobile-agent-row__open')).toHaveLength(2)
  expect(publish).toHaveBeenLastCalledWith(f.client, undefined, expect.stringContaining('未返回'))
  f.setRead(() => { throw Error('Original failed read') })
  await click(button(focus(view.element), '重新读取 Focus'))
  await settled(() => expect(publish).toHaveBeenLastCalledWith(f.client, undefined, 'Original failed read'))
  expect(opens(view.element)[0]).toBe(original)
  await click(original); expect(open).toHaveBeenLastCalledWith('peer', expect.objectContaining({ name: '原目录 Agent' }))
  f.setRead(() => ({ catalog: catalog([]) }))
  await click(button(focus(view.element), '重新读取 Focus'))
  await settled(() => expect(focus(view.element).textContent).toContain('暂无会话'))
  expect(opens(view.element)).toHaveLength(0)
  expect(f.submit).not.toHaveBeenCalled(); expect(f.ensure).not.toHaveBeenCalled()
})

it('retries the same original source locally and recovers confirmed Focus rows without Agent control', async () => {
  const f = source(), publish = vi.fn()
  const view = await mount(<MobileSpatialNavigation home="focus" client={f.client} connected openSession={vi.fn()} onPresentation={publish} />)
  await settled(() => expect(opens(view.element).every(exposed)).toBe(true))
  const before = f.rpc.mock.calls.filter(([method]) => method === 'space.ls').length
  f.setRead(() => ({ catalog: catalog([row('恢复的原 Agent')]) }))
  await click(button(focus(view.element), '重新读取 Focus'))
  await settled(() => expect(opens(view.element)[0]?.textContent).toContain('恢复的原 Agent'))
  expect(f.rpc.mock.calls.filter(([method]) => method === 'space.ls')).toHaveLength(before + 1)
  expect(publish).toHaveBeenLastCalledWith(f.client, [row('恢复的原 Agent')], null)
  expect(focus(view.element).querySelector('.mobile-focus-read-status')).toBeNull()
  expect(f.submit).not.toHaveBeenCalled(); expect(f.ensure).not.toHaveBeenCalled(); expect(f.signalAgent).not.toHaveBeenCalled()
})

it('does not borrow the previous client list before a replacement connection can read', async () => {
  const a = source([row('前一来源')]), b = source(), open = vi.fn()
  b.sessions.clear(); b.sessions.set('replacement', session('replacement'))
  const view = await mount(<MobileSpatialNavigation home="focus" client={a.client} connected openSession={open} />)
  await settled(() => expect(opens(view.element)[0]?.textContent).toContain('前一来源'))
  await view.render(<MobileSpatialNavigation home="focus" client={b.client} connected={false} openSession={open} />)
  expect(focus(view.element).textContent).not.toContain('前一来源')
  expect(opens(view.element)).toHaveLength(1)
  await click(opens(view.element)[0]!)
  expect(open).toHaveBeenLastCalledWith('replacement', expect.anything())
  expect(b.rpc).not.toHaveBeenCalled()
})

it('ignores a disposed old-client late read while preserving the current client confirmed list', async () => {
  const a = source(), b = source([row('当前来源')]), open = vi.fn()
  let resolve!: (value: unknown) => void
  a.setRead(() => new Promise(done => { resolve = done }))
  const view = await mount(<MobileSpatialNavigation home="focus" client={a.client} connected openSession={open} />)
  await settled(() => expect(resolve).toBeTypeOf('function'))
  await view.render(<MobileSpatialNavigation home="focus" client={b.client} connected openSession={open} />)
  await settled(() => expect(opens(view.element)[0]?.textContent).toContain('当前来源'))
  await act(async () => resolve({ catalog: catalog([row('旧迟到来源')]) }))
  expect(opens(view.element)[0]?.textContent).toContain('当前来源')
  expect(focus(view.element).textContent).not.toContain('旧迟到来源')
})

it('does not report checking after the original pending read is disposed by disconnect or inactive navigation', async () => {
  const f = source(), open = vi.fn()
  f.setRead(() => new Promise(() => {}))
  const view = await mount(<MobileSpatialNavigation home="focus" client={f.client} connected openSession={open} />)
  await settled(() => expect(focus(view.element).querySelector('.mobile-focus-read-status')?.textContent).toContain('正在核对'))
  await view.render(<MobileSpatialNavigation home="focus" client={f.client} connected={false} openSession={open} />)
  expect(focus(view.element).querySelector('.mobile-focus-read-status')?.textContent).not.toContain('正在核对')
  expect(focus(view.element).textContent?.match(/连接暂不可用/g)).toHaveLength(1)
  await view.render(<MobileSpatialNavigation home="focus" client={f.client} connected visible={false} openSession={open} />)
  expect(focus(view.element).querySelector('.mobile-focus-read-status')?.textContent).not.toContain('正在核对')
})

it('keeps conversation availability unknown when neither SDK nor Focus has confirmed a conversation', async () => {
  const f = source(), publish = vi.fn()
  f.sessions.clear()
  const view = await mount(<MobileSpatialNavigation home="focus" client={f.client} connected openSession={vi.fn()} onPresentation={publish} />)
  await settled(() => expect(publish).toHaveBeenCalled())
  expect(opens(view.element)).toHaveLength(0)
  expect(focus(view.element).querySelector('.mobile-focus-read-status')?.textContent).not.toContain('已有会话仍可打开')
  expect(focus(view.element).textContent).not.toContain('暂无会话')
})

const activeTitle = (name = '核对上线清单'): Row => ({ ...row(name), hostId: 'local',
  group: 'working', state: 'working', stateMark: 'working', stateLabel: '正在执行' })

function slowFocus() {
  const f = source(), publish = vi.fn(), preview = vi.fn(), open = vi.fn()
  f.sessions.clear()
  let full!: (rows?: Row[]) => void, fail!: () => void
  let light!: (rows: Row[]) => void
  const calls: { mode: true | 'status'; signal: AbortSignal }[] = []
  f.client.forwardRpc = vi.fn(async (method: string, { presentation }: { presentation: true | 'status' }, { signal }: { signal: AbortSignal }) => {
    if (method !== 'space.ls') throw Error('Unexpected detail read')
    calls.push({ mode: presentation, signal })
    return new Promise((resolve, reject) => {
      const complete = (rows?: Row[]) => resolve({ catalog: catalog(rows) })
      if (presentation === true) { full = complete; fail = () => reject(Error('full read failed')) }
      else light = complete
    })
  }) as never
  const render = (home: 'space' | 'focus') =>
    <MobileSpatialNavigation home={home} client={f.client} connected openSession={open} onPresentation={publish} onFocusPreview={preview} />
  return { ...f, calls, render, publish, preview, open, fail: () => fail(), full: (rows?: Row[]) => full(rows), light: (rows: Row[]) => light(rows) }
}

it('opens active titles from the same directory before a slow full Focus read, without another status request', async () => {
  const f = slowFocus(), view = await mount(f.render('space'))
  await act(async () => f.light([activeTitle()]))
  f.publish.mockClear()
  await view.render(f.render('focus'))
  const first = opens(view.element)[0]!
  expect(first?.textContent).toContain('核对上线清单')
  expect(exposed(first)).toBe(true)
  expect(focus(view.element).querySelector('.mobile-focus-read-status')).toBeNull()
  await click(first)
  expect(f.open).toHaveBeenCalledExactlyOnceWith('peer', expect.objectContaining({ name: '核对上线清单', project: '原项目' }))
  expect(f.publish).not.toHaveBeenCalled()
  await act(async () => f.full([{ ...activeTitle(), recap: { text: '会话摘要稍后到达', source: 'native-hook' } }]))
  expect(opens(view.element)[0]).toBe(first)
  expect(first.textContent).toContain('会话摘要稍后到达')
  expect(f.calls.map(call => call.mode)).toEqual(['status', true])
  expect(f.publish).toHaveBeenCalledOnce()
})

it.each(['space', 'focus'] as const)('keeps the %s title and route when full rows are omitted, then honors a confirmed empty retry', async home => {
  const f = slowFocus(), view = await mount(f.render(home))
  if (home === 'focus') await settled(() => expect(f.calls).toHaveLength(2))
  await act(async () => f.light([{ ...activeTitle(), hostId: 'foreign' }]))
  if (home === 'space') await view.render(f.render('focus'))
  const original = opens(view.element)[0]!
  expect(original?.textContent).toContain('核对上线清单')
  await act(async () => f.full())
  expect(opens(view.element)[0]).toBe(original)
  const header = focus(view.element).querySelector<HTMLElement>('.mobile-page-header')!
  const reason = button(header, '目录待核对')
  expect(reason.textContent).toBe('目录待核对')
  await click(reason)
  expect(document.querySelector('.mobile-directory-issues')?.textContent).toContain('项目和排序')
  expect(f.calls).toHaveLength(2)
  await click(button(document.body, '关闭目录信息'))
  expect(opens(view.element)[0]).toBe(original)
  const retry = button(focus(view.element), '重新读取 Focus')
  expect(original.compareDocumentPosition(retry) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  await click(original)
  expect(f.open.mock.calls[0]![1].member.issue).toContain('未改用本机')
  await click(button(focus(view.element), '重新读取 Focus'))
  await act(async () => f.full([]))
  expect(opens(view.element)).toHaveLength(0)
  expect(focus(view.element).textContent).toContain('暂无会话')
})

it('opens a cold Focus title with the original host binding while full details are held', async () => {
  const f = slowFocus(), view = await mount(f.render('focus'))
  await settled(() => expect(f.calls.map(call => call.mode)).toEqual([true, 'status']))
  await act(async () => f.light([activeTitle(), { ...activeTitle('远端同名会话'), hostId: 'foreign' }]))
  expect(f.publish).not.toHaveBeenCalled()
  expect(f.preview).toHaveBeenCalledExactlyOnceWith(f.client, expect.objectContaining({ agentPresentation: [activeTitle(), { ...activeTitle('远端同名会话'), hostId: 'foreign' }] }))
  expect(focus(view.element).querySelector('[role="status"]')?.textContent).toContain('更新中')
  const [local, foreign] = opens(view.element)
  expect(local?.textContent).toContain('核对上线清单')
  expect(foreign?.textContent).toContain('远端同名会话')
  await click(local!)
  expect(f.open.mock.calls[0]![1].member).toBeUndefined()
  await click(foreign!)
  expect(f.open.mock.calls[1]![1].member.issue).toContain('未改用本机')
  await act(async () => f.full([]))
  expect(focus(view.element).textContent).toContain('暂无会话')
  expect(opens(view.element)).toHaveLength(0)
  expect(f.submit).not.toHaveBeenCalled()
  expect(f.ensure).not.toHaveBeenCalled()
  expect(f.signalAgent).not.toHaveBeenCalled()
})

it('never treats an empty title preview as an empty directory or publishes it as a full response', async () => {
  const f = slowFocus(), view = await mount(f.render('focus'))
  await settled(() => expect(f.calls).toHaveLength(2))
  await act(async () => f.light([]))
  expect(focus(view.element).textContent).not.toContain('暂无会话')
  expect(f.publish).not.toHaveBeenCalled()
  await act(async () => f.full([activeTitle()]))
  expect(opens(view.element)[0]?.textContent).toContain('核对上线清单')
})

it('aborts a late cold preview and never lets it replace completed Focus facts', async () => {
  const f = slowFocus(), view = await mount(f.render('focus'))
  await settled(() => expect(f.calls).toHaveLength(2))
  await act(async () => f.full([activeTitle('新的完整标题')]))
  expect(f.calls[1]!.signal.aborted).toBe(true)
  await act(async () => f.light([activeTitle('迟到的旧名')]))
  expect(f.preview).not.toHaveBeenCalled()
  expect(opens(view.element)[0]?.textContent).toContain('新的完整标题')
  expect(f.publish).toHaveBeenCalledOnce()
})

it('drops titles and ignores late details when the same client changes Runtime', async () => {
  const f = slowFocus(), view = await mount(f.render('space'))
  await act(async () => f.light([activeTitle('原端标题')]))
  await view.render(f.render('focus'))
  expect(opens(view.element)[0]?.textContent).toContain('原端标题')
  const original = f.calls[1]!.signal
  f.client.runtimeOwnerIdentity = () => ({ runtimeId: 'changed-runtime' })
  await view.render(f.render('space'))
  expect(original.aborted).toBe(true)
  await act(async () => f.full([activeTitle('原端迟到')]))
  await view.render(f.render('focus'))
  expect(focus(view.element).textContent).not.toContain('原端')
  await act(async () => f.full([activeTitle('新端标题')]))
  expect(opens(view.element)[0]?.textContent).toContain('新端标题')
})

it.each(['failed', 'missing'])('keeps an in-flight title request usable when the full read is %s', async kind => {
  const f = slowFocus(), view = await mount(f.render('focus'))
  await settled(() => expect(f.calls).toHaveLength(2))
  await act(async () => kind === 'failed' ? f.fail() : f.full())
  expect(f.calls[1]!.signal.aborted).toBe(false)
  await act(async () => f.light([activeTitle()]))
  expect(opens(view.element)[0]?.textContent).toContain('核对上线清单')
  expect(focus(view.element).textContent).toContain('重新读取 Focus')
  await click(opens(view.element)[0]!)
  expect(f.open).toHaveBeenCalledExactlyOnceWith('peer', expect.objectContaining({ name: '核对上线清单' }))
  expect(f.preview).toHaveBeenCalledOnce()
})

it.each(['space', 'focus'] as const)('uses the latest shell directory over a retained %s read and isolates Runtime changes', async home => {
  const f = slowFocus()
  function Shell({ page }: { page: 'space' | 'focus' | 'session' }) {
    const attention = useMobileAttentionCatalog(f.client, true, page !== 'session')
    return <><output>{JSON.stringify([attention.items, [...attention.names], attention.unconfirmed])}</output>
      <MobileSpatialNavigation home={page === 'session' ? 'focus' : page} visible={page !== 'session'}
        client={f.client} connected openSession={f.open} onPresentation={attention.publish} needsYou={attention.items}
        focusPreview={attention.focusPreview} onFocusPreview={attention.publishStatus} /></>
  }
  const view = await mount(<Shell page={home} />)
  if (home === 'space') await act(async () => f.light([{ ...activeTitle('较早的目录'), state: 'error', stateMark: 'error' }]))
  else await act(async () => f.full([]))
  await view.render(<Shell page="session" />)
  await act(async () => f.light([activeTitle('刚刚读到的名字')]))
  await view.render(<Shell page="focus" />)
  expect(opens(view.element)[0]?.textContent).toContain('刚刚读到的名字')
  expect(view.element.querySelector('output')?.textContent).not.toContain('较早的目录')
  expect(focus(view.element).querySelector('.mobile-needs-you')).toBeNull()
  await act(async () => f.full([{ ...activeTitle('新待办'), state: 'error', stateMark: 'error' }]))
  expect(view.element.querySelector('output')?.textContent).toContain('新待办')
  f.client.runtimeOwnerIdentity = () => ({ runtimeId: 'next-runtime' })
  await view.render(<Shell page="focus" />)
  expect(view.element.querySelector('output')?.textContent).toBe('[[],[],true]')
  expect(focus(view.element).textContent).not.toContain('新待办')
})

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
import { OfflineReadingScope } from '../src/recovery/offline-reading'
import { readingPages } from './device-locks'
import { button, click, fixture, mount, mounted, session } from './conversation-fixture'
import { openPrimary } from './mobile-root-navigation'

type Row = NonNullable<AgentMuxSpaceCatalog['agentPresentation']>[number]
const row = (name = '原目录 Agent'): Row => ({ agentSessionId: 'peer', name, project: '原项目', providerId: 'claude',
  state: 'done', group: 'results', detail: '', recap: null, projectGroup: { key: 'original-project', projectId: 'project-original', hostId: 'host-original', name: '原项目', spaceId: null } })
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
  expect(focus(view.element).textContent).toContain('名称、项目与排序待确认')
  expect(focus(view.element).textContent).not.toContain('暂无会话')
  expect(view.element.querySelector('[data-workface="focus"] [data-unconfirmed]')?.textContent).toBe('?')
  await click(button(focus(view.element), '目录待核对 · 1 项待确认'))
  expect(document.querySelector('.mobile-directory-issues')?.textContent).toContain(unavailable.code)
  expect(document.querySelector('.mobile-directory-issues')?.textContent).toContain(unavailable.recovery)
  await click(button(document.body, '关闭目录信息'))
  const peer = opens(view.element).find(node => node.querySelector('.mobile-row-title')?.textContent?.includes('Claude'))!
  await click(peer)
  expect(owner.snapshot().record.selectedSessionId).toBe('peer')
  expect(owner.snapshot().record.conversation.drafts).toEqual(original.drafts)
  expect(f.submit).not.toHaveBeenCalled(); expect(f.ensure).not.toHaveBeenCalled(); expect(f.signalAgent).not.toHaveBeenCalled()
})

it('distinguishes SDK-only conversations by visible creation time under one pending directory action', async () => {
  const f = source(), open = vi.fn(), first = Date.now() - 180_000
  f.sessions.clear()
  f.sessions.set('first', { ...session('first'), createdAt: first })
  f.sessions.set('second', { ...session('second'), createdAt: first + 120_000 })
  f.setRead(() => new Promise(() => {}))
  const view = await mount(<MobileSpatialNavigation home="focus" client={f.client} connected openSession={open} />)
  const panel = focus(view.element)
  await settled(() => expect(panel.querySelector('.mobile-focus-read-status')?.textContent).toContain('正在核对'))
  expect(panel.querySelector('.mobile-directory-notice')).toBeNull()
  expect(panel.querySelectorAll('[aria-label="重新读取 Focus"], [aria-label="刷新空间目录"]')).toHaveLength(1)
  expect(panel.textContent?.match(/项目与排序/g)).toHaveLength(1)
  const rows = opens(view.element)
  expect(rows).toHaveLength(2)
  const times = rows.map(row => {
    expect(row.querySelector('.mobile-row-title')?.textContent).toContain('Codex')
    expect(row.querySelector('.mobile-row-detail')?.textContent).not.toContain('名称未确认')
    const time = row.querySelector('time')
    expect(exposed(time)).toBe(true)
    expect(time?.textContent).toContain('创建于')
    return time!.textContent
  })
  expect(times[0]).not.toBe(times[1])
  expect(f.readHistory).not.toHaveBeenCalled()
  await click(rows[1]!)
  expect(open).toHaveBeenCalledExactlyOnceWith('second', expect.objectContaining({ name: '名称未确认' }))
  expect(f.submit).not.toHaveBeenCalled()
  expect(f.ensure).not.toHaveBeenCalled()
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
  await settled(() => expect(focus(view.element).querySelector('.mobile-page-header')?.textContent).toContain('目录待核对'))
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

it.each([
  { width: 320, retained: false, direct: true },
  { width: 390, retained: true, direct: true },
  { width: 1024, retained: true, direct: false },
])('opens connection details from offline Focus and resumes on the same surface (width = $width, retained = $retained)', async ({ width, retained, direct }) => {
  vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(width)
  const f = source(), platform = createBrowserPlatform()
  const connect = vi.fn(async () => {})
  f.client.connect = connect
  f.setRead(() => ({ catalog: catalog(retained ? [row()] : []) }))
  const app = (online: boolean) => <MobileApp platform={platform} client={online || retained ? f.client : null}
    connection={online ? { state: 'connected', message: '已连接 Mac' } : { state: 'disconnected', message: '连接中断，正在自动重连。', paired: true }} />
  const view = await mount(app(true))
  await openPrimary(view.element, 'Focus')
  await settled(() => expect(focus(view.element).textContent).toContain(retained ? '原目录 Agent' : '暂无会话'))
  await view.render(app(false))
  const panel = focus(view.element)
  expect(panel.textContent).toContain(retained ? '原目录 Agent' : '恢复后自动更新目录')
  expect(panel.querySelector('[aria-label="重新读取 Focus"], [aria-label="刷新空间目录"]')).toBeNull()
  f.rpc.mockClear()
  // A wide header with retained rows offers recovery only through its directory notice.
  if (direct) {
    const details = button(panel, '连接详情')
    await click(details)
    await settled(() => expect(document.querySelector('.mobile-connection-state')?.textContent).toContain('正在自动重连'))
    await click(button(document.body, '关闭面板'))
    await settled(() => expect(document.activeElement === details).toBe(true))
  } else expect(panel.querySelector('[aria-label="连接详情"]')).toBeNull()
  const notice = panel.querySelector<HTMLButtonElement>('.mobile-directory-notice')!
  await click(notice)
  const dialog = document.querySelector<HTMLElement>('.mobile-directory-issues')!
  expect(dialog.textContent).toContain('连接恢复后会自动更新目录')
  await click(button(dialog, '连接详情'))
  await settled(() => expect(document.querySelector('.mobile-connection-state')?.textContent).toContain('正在自动重连'))
  expect(document.querySelector('.mobile-directory-issues')).toBeNull()
  await click(button(document.body, '关闭面板'))
  await settled(() => expect(document.activeElement === notice).toBe(true))
  expect(f.rpc).not.toHaveBeenCalled()
  expect(connect).not.toHaveBeenCalled()
  f.setRead(() => ({ catalog: catalog([row('恢复后的目录')]) }))
  await view.render(app(true))
  await settled(() => expect(focus(view.element).textContent).toContain('恢复后的目录'))
  expect(focus(view.element).textContent).not.toContain('连接详情')
  f.setRead(() => ({ catalog: catalog([row('手动刷新后的目录')]) }))
  await click(button(focus(view.element), '刷新空间目录'))
  await settled(() => expect(focus(view.element).textContent).toContain('手动刷新后的目录'))
  expect(f.submit).not.toHaveBeenCalled()
  expect(f.ensure).not.toHaveBeenCalled()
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

it('reopens only original local Focus titles after a cold offline mount, without restoring controls or activity', async () => {
  vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(390)
  const f = source(), owner = getDeviceWorkface()
  const rows: Row[] = [
    { ...activeTitle('外部同 SID'), hostId: 'remote' },
    { ...activeTitle(), recap: { text: '仅实时显示的摘要', source: 'native-hook' } },
    { ...activeTitle('第二个会话'), agentSessionId: 'other' },
    { ...activeTitle('关联成员'), agentSessionId: 'member' },
    { ...activeTitle('不可见\n下一行'), agentSessionId: 'lines' },
    { ...activeTitle('长'.repeat(257)), agentSessionId: 'long' }
  ]
  const directory = catalog(rows)
  directory.regions.push({ kind: 'agent', agentSessionId: 'member', tabId: 'tab', regionId: 'region', runId: null,
    execution: { hostId: 'local', cwd: '', runtimeId: 'member-runtime' }, association: { operationId: 'original-association' } })
  f.setRead(() => ({ catalog: directory }))
  const view = await mount(<OfflineReadingScope.Provider value="original">
    <MobileSpatialNavigation home="focus" client={f.client} connected openSession={vi.fn()} />
  </OfflineReadingScope.Provider>)
  await settled(() => expect(readingPages.get('focus')).toMatchObject({ value: [['peer', '核对上线清单'], ['other', '第二个会话']] }))
  await view.render(null)
  f.rpc.mockClear()
  await owner.updatePresentation({ selectedSessionId: 'session-original', hostUrl: '', panel: 'conversation' },
    { primary: 'focus', showSession: false, showGoalWork: false, identity: null, profile: null })
  const app = (scope: string) => <OfflineReadingScope.Provider value={scope}>
    <MobileApp client={null} connection={{ state: 'disconnected', paired: true, message: '原连接断开' }} platform={createBrowserPlatform()} />
  </OfflineReadingScope.Provider>
  await view.render(app('replacement'))
  await settled(() => expect(focus(view.element).textContent).toContain('连接暂不可用'))
  expect(opens(view.element)).toHaveLength(0)
  await view.render(app('original'))
  await settled(() => expect(opens(view.element).map(node => node.textContent)).toEqual(['核对上线清单', '第二个会话']))
  const panel = focus(view.element)
  expect(panel.closest('[hidden]')).toBeNull()
  expect(panel.textContent).toContain('上次读取的会话')
  expect(panel.querySelector('.mobile-row-status, .mobile-agent-row__more, .mobile-needs-you, .mobile-session-recap')).toBeNull()
  const search = panel.querySelector<HTMLInputElement>('[aria-label="查找"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, '第二个')
    search.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(opens(view.element)).toHaveLength(1)
  await click(opens(view.element)[0]!)
  await settled(() => expect(owner.snapshot().record.selectedSessionId).toBe('other'))
  expect(view.element.querySelector('.mobile-session-title')?.textContent).toBe('第二个会话')
  expect(owner.snapshot().record.presentation?.identity).toBeNull()
  await view.render(<></>)
  await view.render(app('original'))
  await settled(() => expect(view.element.querySelector('.mobile-session-title')?.textContent).toBe('第二个会话'))
  expect(f.rpc).not.toHaveBeenCalled()
  expect(f.submit).not.toHaveBeenCalled()
  expect(f.ensure).not.toHaveBeenCalled()
})

it('keeps cold titles through an omitted read, yields to live previews and clears the projection on confirmed empty Focus', async () => {
  const f = slowFocus()
  const saved = { address: JSON.stringify(['original', 'directory']), value: [['peer', '上次的标题']] }
  readingPages.set('focus', saved)
  const render = () => <OfflineReadingScope.Provider value="original">{f.render('focus')}</OfflineReadingScope.Provider>
  const view = await mount(render())
  await settled(() => expect(opens(view.element)[0]?.textContent).toBe('上次的标题'))
  expect(f.publish).not.toHaveBeenCalled()
  await act(async () => f.full())
  await settled(() => expect(f.calls.map(call => call.mode)).toEqual([true, 'titles']))
  expect(opens(view.element)[0]?.textContent).toBe('上次的标题')
  await act(async () => f.light([activeTitle('正在核对的新名称')]))
  await settled(() => expect(opens(view.element)[0]?.textContent).toContain('正在核对的新名称'))
  expect(readingPages.get('focus')).toEqual(saved)
  await click(button(focus(view.element), '重新读取 Focus'))
  await act(async () => f.full([]))
  await settled(() => expect(focus(view.element).textContent).toContain('暂无会话'))
  expect(opens(view.element)).toHaveLength(0)
  expect(readingPages.get('focus')).toEqual({ ...saved, value: [] })
})

it('ignores malformed or ambiguous offline targets without turning them into an empty directory', async () => {
  const view = await mount(null), open = vi.fn()
  for (const value of [null, [['peer', '原名称', 'remote']], [['peer', '原名称'], ['peer', '不同名称']], [['peer', 3]],
    [['', '非法目标']], Array.from({ length: 41 }, (_, index) => ['peer-' + index, '名称'])]) {
    readingPages.set('focus', { address: JSON.stringify(['original', 'directory']), value })
    await view.render(<OfflineReadingScope.Provider value="original">
      <MobileSpatialNavigation home="focus" client={null} connected={false} openSession={open} />
    </OfflineReadingScope.Provider>)
    expect(opens(view.element)).toHaveLength(0)
    expect(focus(view.element).textContent).not.toContain('暂无会话')
    await view.render(null)
  }
  expect(open).not.toHaveBeenCalled()
})

function slowFocus() {
  const f = source(), publish = vi.fn(), preview = vi.fn(), open = vi.fn()
  f.sessions.clear()
  let full!: (rows?: Row[]) => void, fail!: (code?: string) => void
  let light!: (rows: Row[]) => void, rejectLight!: (error: unknown) => void
  type Read = true | 'status' | 'titles'
  const calls: { mode: Read; signal: AbortSignal }[] = []
  f.client.forwardRpc = vi.fn(async (method: string, { presentation }: { presentation: Read }, { signal }: { signal: AbortSignal }) => {
    if (method !== 'space.ls') throw Error('Unexpected detail read')
    calls.push({ mode: presentation, signal })
    return new Promise((resolve, reject) => {
      const complete = (rows?: Row[]) => resolve({ catalog: catalog(rows) })
      if (presentation === true) { full = complete; fail = code => reject(Object.assign(Error('full read failed'), { code })) }
      else { light = complete; rejectLight = reject }
    })
  }) as never
  const render = (home: 'space' | 'focus') =>
    <MobileSpatialNavigation home={home} client={f.client} connected openSession={open} onPresentation={publish} onFocusPreview={preview} />
  return { ...f, calls, render, publish, preview, open, rejectLight: (code: string) => rejectLight(Object.assign(Error(code), { code })), fail: (code?: string) => fail(code), full: (rows?: Row[]) => full(rows), light: (rows: Row[]) => light(rows) }
}

it('keeps a provider search through the title preview without rereading SDK inventory or per-project status', async () => {
  const f = slowFocus(), peer = { ...session('peer'), providerId: 'claude' }
  f.sessions.set('peer', peer)
  const directory = vi.spyOn(f.client, 'agentSessions')
  const observer = class {
    constructor(readonly callback: IntersectionObserverCallback) {}
    observe(target: Element) { this.callback([{ target, isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver) }
    disconnect() {}
    unobserve() {}
  }
  vi.stubGlobal('IntersectionObserver', observer)
  try {
    const view = await mount(f.render('focus'))
    await settled(() => expect(f.calls.map(item => item.mode)).toEqual([true, 'titles']))
    const search = focus(view.element).querySelector<HTMLInputElement>('[aria-label="查找"]')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'claude')
      search.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(opens(view.element)).toHaveLength(1)
    const preview = { ...row(), hostId: peer.hostId, providerId: '', group: 'unknown', state: 'unknown',
      stateMark: 'unknown', presenceUnknown: true, projectGroup: { ...row().projectGroup!, spaceId: 'project-space' } } as const
    await act(async () => f.light([preview]))
    expect(opens(view.element)[0]?.textContent).toContain('原目录 Agent')
    expect(f.client.forwardRpc).not.toHaveBeenCalledWith('space.inspect', expect.anything(), expect.anything())
    directory.mockClear()
    for (let i = 0; i < 5; i++) await act(async () => f.emit({ type: 'agent-session', session: { ...peer, updatedAt: peer.updatedAt + i } }))
    expect(directory).not.toHaveBeenCalled()
    await act(async () => f.light([{ ...preview, ...row(), projectGroup: preview.projectGroup }]))
    expect(f.client.forwardRpc).toHaveBeenCalledWith('space.inspect', expect.anything(), expect.anything())
  } finally { vi.unstubAllGlobals() }
})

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
  expect(f.calls.map(call => call.mode)).toEqual(home === 'focus' ? [true, 'titles', 'status'] : ['status', true])
  await click(button(document.body, '关闭目录信息'))
  expect(opens(view.element)[0]).toBe(original)
  const retry = button(focus(view.element), '重新读取 Focus')
  expect(header.contains(retry)).toBe(true)
  expect(focus(view.element).querySelector('.mobile-focus-read-status')).toBeNull()
  expect(focus(view.element).querySelectorAll('[aria-label="重新读取 Focus"], [aria-label="刷新空间目录"]')).toHaveLength(1)
  await click(original)
  expect(f.open.mock.calls[0]![1].member.issue).toContain('未改用本机')
  await click(button(focus(view.element), '重新读取 Focus'))
  await act(async () => f.full([]))
  expect(opens(view.element)).toHaveLength(0)
  expect(focus(view.element).textContent).toContain('暂无会话')
})

it.each([false, true])('keeps only the first admitted control connection for an on-demand Focus read (replaced = %s)', async replaced => {
  const f = slowFocus()
  const original = f.client.runtimeOwnerIdentity()!
  let admitted = false
  f.client.runtimeOwnerIdentity = () => admitted ? { ...original, runtimeId: replaced ? 'replacement' : original.runtimeId } : null
  f.client.captureControlConnection = () => () => admitted && !replaced
  const view = await mount(f.render('focus'))
  admitted = true
  await act(async () => f.full([activeTitle('首次连接的结果')]))
  expect(f.calls.map(call => call.mode)).toEqual([true])
  expect(f.publish).toHaveBeenCalledTimes(replaced ? 0 : 1)
  expect(focus(view.element).textContent?.includes('首次连接的结果')).toBe(!replaced)
})

it.each([
  ['focus', 'failed'], ['attention', 'failed'],
  ['focus', 'disconnected'], ['attention', 'disconnected'],
  ['focus', 'admitted-then-disconnected'], ['attention', 'admitted-then-disconnected']
] as const)('reports first handshake failures but ignores revoked %s errors (%s)', async (stage, admission) => {
  const f = slowFocus(), owner = f.client.runtimeOwnerIdentity()
  let connected = admission === 'disconnected', revoked = false
  f.client.runtimeOwnerIdentity = () => connected ? owner : null
  f.client.captureControlConnection = () => check => !revoked && (check === 'not-revoked' || connected)
  function Attention() {
    const attention = useMobileAttentionCatalog(f.client, true, false)
    return <output>{attention.issue}</output>
  }
  const view = await mount(stage === 'attention' ? <Attention /> : f.render('focus'))
  if (admission === 'admitted-then-disconnected') connected = true
  if (connected) { revoked = true; connected = false }
  await act(async () => stage === 'attention' ? f.rejectLight('handshake rejected') : f.fail())
  if (stage === 'attention') expect(view.element.textContent?.includes('handshake rejected')).toBe(admission === 'failed')
  else expect(f.publish).toHaveBeenCalledTimes(admission === 'failed' ? 1 : 0)
})

it.each(['titles', 'status', 'attention'])('rejects a late %s response after first admission and explicit disconnect', async stage => {
  const f = slowFocus(), original = f.client.runtimeOwnerIdentity()!
  let admitted = false, epoch = 0
  f.client.runtimeOwnerIdentity = () => admitted ? original : null
  f.client.captureControlConnection = () => {
    const captured = epoch
    return () => admitted && captured === epoch
  }
  f.client.disconnect = () => { admitted = false; epoch++ }
  function Attention() {
    const attention = useMobileAttentionCatalog(f.client, true, false)
    return <output>{attention.unconfirmed ? '?' : attention.items.length}</output>
  }
  const view = await mount(stage === 'attention' ? <Attention /> : f.render('focus'))
  admitted = true
  if (stage !== 'attention') await settled(() => expect(f.calls.map(call => call.mode)).toEqual([true, 'titles']))
  if (stage === 'status') {
    await act(async () => f.light([{ ...activeTitle('原端名称'), group: 'unknown', state: 'unknown', presenceUnknown: true }]))
    expect(opens(view.element)[0]?.textContent).toContain('原端名称')
  }
  // The shell has not rerendered yet. Both the initial and revoked owner
  // identity are null, but the original Core connection is no longer valid.
  f.client.disconnect()
  await act(async () => f.light([{ ...activeTitle('迟到的状态'), group: 'attention', state: 'error', stateMark: 'error' }]))
  if (stage === 'attention') {
    expect(view.element.querySelector('output')?.textContent).toBe('?')
    return
  }
  expect(focus(view.element).textContent).not.toContain('迟到的状态')
  await act(async () => f.full([activeTitle('迟到的完整目录')]))
  expect(f.publish).not.toHaveBeenCalled()
  expect(f.preview).not.toHaveBeenCalled()
  expect(focus(view.element).textContent).not.toContain('迟到的完整目录')
  expect(f.calls).toHaveLength(stage === 'titles' ? 2 : 3)
})

it.each(['rows', 'empty'])('uses one request when Focus is promptly available (%s)', async kind => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const f = slowFocus(), view = await mount(f.render('focus'))
    await act(async () => { await vi.advanceTimersByTimeAsync(20); f.full(kind === 'empty' ? [] : [activeTitle('立即确认')]) })
    await act(async () => { await vi.advanceTimersByTimeAsync(500) })
    expect(f.calls.map(call => call.mode)).toEqual([true])
    if (kind === 'empty') expect(focus(view.element).textContent).toContain('暂无会话')
    else expect(opens(view.element)[0]?.textContent).toContain('立即确认')
    expect(f.publish).toHaveBeenCalledOnce()
    expect(f.preview).not.toHaveBeenCalled()
  } finally { vi.useRealTimers() }
})

it('opens a cold Focus title with the original host binding while full details are held', async () => {
  const f = slowFocus(), view = await mount(f.render('focus'))
  await settled(() => expect(f.calls.map(call => call.mode)).toEqual([true, 'titles']))
  const first = { ...row('核对上线清单'), hostId: 'local', group: 'unknown', state: 'unknown', stateMark: 'unknown' as const, presenceUnknown: true }
  await act(async () => f.light([first, { ...first, name: '远端同名会话', hostId: 'foreign' }]))
  expect(f.publish).not.toHaveBeenCalled()
  expect(f.preview, 'A title response has no confirmed attention membership').not.toHaveBeenCalled()
  expect(f.calls.map(call => call.mode)).toEqual([true, 'titles', 'status'])
  expect(focus(view.element).querySelector('[role="status"]')?.textContent).toContain('更新中')
  const [local, foreign] = opens(view.element)
  expect(local?.textContent).toContain('核对上线清单')
  expect(foreign?.textContent).toContain('远端同名会话')
  await click(local!)
  expect(f.open.mock.calls[0]![1].member).toBeUndefined()
  await click(foreign!)
  expect(f.open.mock.calls[1]![1].member.issue).toContain('未改用本机')
  await act(async () => f.light([activeTitle()]))
  expect(f.preview).toHaveBeenCalledExactlyOnceWith(f.client, expect.objectContaining({ agentPresentation: [activeTitle()] }))
  expect(opens(view.element)[0]).toBe(local)
  await act(async () => f.full([]))
  expect(focus(view.element).textContent).toContain('暂无会话')
  expect(opens(view.element)).toHaveLength(0)
  expect(f.submit).not.toHaveBeenCalled()
  expect(f.ensure).not.toHaveBeenCalled()
  expect(f.signalAgent).not.toHaveBeenCalled()
})

it('retains the same remote title button and exact route through hiding, disconnect and return to Focus', async () => {
  const f = slowFocus()
  const render = (visible: boolean, connected: boolean) => <MobileSpatialNavigation home="focus" visible={visible}
    client={f.client} connected={connected} openSession={f.open} onPresentation={f.publish} onFocusPreview={f.preview} />
  const view = await mount(render(true, true))
  await settled(() => expect(f.calls.map(call => call.mode)).toEqual([true, 'titles']))
  await act(async () => f.light([{ ...row('远端首批名称'), hostId: 'foreign', group: 'unknown', state: 'unknown', presenceUnknown: true }]))
  const original = opens(view.element)[0]!
  expect(original.textContent).toContain('远端首批名称')
  await view.render(render(false, true))
  await view.render(render(false, false))
  await view.render(render(true, false))
  expect(opens(view.element)[0]).toBe(original)
  expect(focus(view.element).textContent).toContain('未连接')
  expect(focus(view.element).textContent).not.toContain('更新中')
  await click(original)
  expect(f.open.mock.calls[0]![1].member.issue).toContain('未改用本机')
  expect(f.publish).not.toHaveBeenCalled()
  expect(f.preview).not.toHaveBeenCalled()
  await view.render(render(true, true))
  expect(opens(view.element)[0]).toBe(original)
  expect(f.calls[2]!.signal.aborted).toBe(true)
  await settled(() => expect(f.calls.map(call => call.mode)).toEqual([true, 'titles', 'status', true, 'status']))
  await act(async () => f.light([{ ...activeTitle(), hostId: 'foreign' }]))
  expect(f.preview).toHaveBeenCalledOnce()
  expect(opens(view.element)[0]).toBe(original)
  const owner = f.client.runtimeOwnerIdentity()!
  f.client.runtimeOwnerIdentity = () => ({ ...owner, runtimeId: 'successor-runtime' })
  await view.render(render(true, false))
  expect(original.isConnected).toBe(false)
  expect(focus(view.element).textContent).not.toContain('远端首批名称')
})

it('retries an interrupted status read without losing the title or asking for it again', async () => {
  const f = slowFocus(), view = await mount(f.render('focus'))
  await settled(() => expect(f.calls.map(call => call.mode)).toEqual([true, 'titles']))
  await act(async () => f.light([{ ...activeTitle(), group: 'unknown', state: 'unknown', presenceUnknown: true }]))
  const original = opens(view.element)[0]!
  await act(async () => f.fail())
  await click(button(focus(view.element), '重新读取 Focus'))
  expect(f.calls[2]!.signal.aborted).toBe(true)
  await settled(() => expect(f.calls.map(call => call.mode)).toEqual([true, 'titles', 'status', true, 'status']))
  expect(opens(view.element)[0]).toBe(original)
  expect(f.preview).not.toHaveBeenCalled()
  await act(async () => f.light([activeTitle('补回的状态')]))
  expect(original.textContent).toContain('补回的状态')
  expect(f.preview).toHaveBeenCalledOnce()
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
  const owner = f.client.runtimeOwnerIdentity()!
  f.client.runtimeOwnerIdentity = () => ({ ...owner, runtimeId: 'changed-runtime' })
  await view.render(f.render('space'))
  expect(original.aborted).toBe(true)
  await act(async () => f.full([activeTitle('原端迟到')]))
  await view.render(f.render('focus'))
  expect(focus(view.element).textContent).not.toContain('原端')
  await act(async () => f.full([activeTitle('新端标题')]))
  expect(opens(view.element)[0]?.textContent).toContain('新端标题')
})

it.each([['failed', 20], ['missing', 20], ['failed', 180], ['missing', 180]] as const)(
  'keeps the first title usable when the full read is %s at %i ms', async (kind, delay) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const f = slowFocus(), view = await mount(f.render('focus'))
      await act(async () => { await vi.advanceTimersByTimeAsync(delay) })
      await act(async () => kind === 'failed' ? f.fail() : f.full())
      await act(async () => { await vi.advanceTimersByTimeAsync(500 - delay) })
      expect(f.calls.map(call => call.mode)).toEqual([true, 'titles'])
      expect(f.calls[1]!.signal.aborted).toBe(false)
      await act(async () => f.light([activeTitle()]))
      const [title] = opens(view.element).filter(exposed)
      expect(title?.textContent).toContain('核对上线清单')
      expect(exposed(button(focus(view.element), '重新读取 Focus'))).toBe(true)
      await click(title!)
      expect(f.open).toHaveBeenCalledExactlyOnceWith('peer', expect.objectContaining({ name: '核对上线清单' }))
      expect(f.preview).not.toHaveBeenCalled()
      expect(f.publish).toHaveBeenCalledExactlyOnceWith(f.client, undefined, expect.any(String))
      expect(f.calls.map(call => call.mode)).toEqual([true, 'titles', 'status'])
      await act(async () => f.light([activeTitle()]))
      expect(f.preview).toHaveBeenCalledOnce()
    } finally { vi.useRealTimers() }
  })

it.each(['missing', 'failed', 'empty', 'denied'])('resumes a due preview only on original late admission when full read is %s', async kind => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const f = slowFocus(), owner = f.client.runtimeOwnerIdentity()
    let admitted = false
    f.client.runtimeOwnerIdentity = () => admitted ? owner : null
    f.client.captureControlConnection = () => check => check === 'not-revoked' || admitted
    const view = await mount(f.render('focus'))
    await act(async () => { await vi.advanceTimersByTimeAsync(180) })
    expect(f.calls.map(call => call.mode)).toEqual([true])
    admitted = true
    await act(async () => kind === 'missing' ? f.full() : kind === 'empty' ? f.full([]) : f.fail(kind === 'denied' ? 'CONTROL_PERMISSION_DENIED' : undefined))
    if (kind === 'missing' || kind === 'failed') {
      expect(f.calls.map(call => call.mode)).toEqual([true, 'titles'])
      await act(async () => f.light([activeTitle()]))
      expect(opens(view.element).filter(exposed)).toHaveLength(1)
    } else expect(f.calls.map(call => call.mode)).toEqual([true])
  } finally { vi.useRealTimers() }
})

it.each(['denied', 'revoked', 'late denial'])('does not continue a title preview after the original full read is %s', async kind => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const f = slowFocus()
    let epoch = 1
    f.client.captureControlConnection = () => {
      const original = epoch
      return () => original === epoch
    }
    const view = await mount(f.render('focus'))
    await act(async () => { await vi.advanceTimersByTimeAsync(kind === 'late denial' ? 180 : 20) })
    await act(async () => kind === 'revoked' ? f.full() : f.fail('CONTROL_PERMISSION_DENIED'))
    if (kind === 'revoked') epoch++
    await act(async () => { await vi.advanceTimersByTimeAsync(500) })
    if (kind === 'late denial') {
      expect(f.calls[1]!.signal.aborted).toBe(true)
      await act(async () => f.light([activeTitle()]))
    }
    expect(f.calls.map(call => call.mode)).toEqual(kind === 'late denial' ? [true, 'titles'] : [true])
    expect(opens(view.element)).toHaveLength(0)
    expect(f.preview).not.toHaveBeenCalled()
  } finally { vi.useRealTimers() }
})

it.each(['INVALID_CONTROL_REQUEST', 'CONTROL_PERMISSION_DENIED', 'CONTROL_UNAVAILABLE'])('falls back only for the title selector rejection (%s)', async code => {
  const f = slowFocus(), view = await mount(f.render('focus'))
  await settled(() => expect(f.calls.map(call => call.mode)).toEqual([true, 'titles']))
  await act(async () => f.rejectLight(code))
  if (code === 'INVALID_CONTROL_REQUEST') {
    expect(f.calls.map(call => call.mode)).toEqual([true, 'titles', 'status'])
    await act(async () => f.light([activeTitle('旧版状态标题')]))
    expect(opens(view.element)[0]?.textContent).toContain('旧版状态标题')
  } else expect(f.calls.map(call => call.mode)).toEqual([true, 'titles'])
  await act(async () => f.full([activeTitle('原始目录')]))
  expect(opens(view.element)[0]?.textContent).toContain('原始目录')
  expect(f.submit).not.toHaveBeenCalled()
})

it.each(['before', 'after'] as const)('carries one status read into Focus and honors full completion %s its reply', async timing => {
  const f = slowFocus()
  const held = new Map<string, (rows: Row[]) => void>()
  f.client.forwardRpc = vi.fn(async (_method, { presentation }, { signal }) => {
    f.calls.push({ mode: presentation, signal })
    return new Promise(resolve => held.set(String(presentation), rows => resolve({ catalog: catalog(rows) })))
  }) as never
  function Shell({ shown }: { shown: boolean }) {
    const a = useMobileAttentionCatalog(f.client, true, shown, shown)
    return <><output>{a.unconfirmed ? '?' : a.items.length}</output>
      {shown && <MobileSpatialNavigation home="focus" client={f.client} connected openSession={f.open}
        focusPreview={a.focusPreview} onPresentation={a.publish} onFocusPreview={a.publishStatus}
        focusStatusPending={a.statusPending} needsYou={a.items} />}</>
  }
  const view = await mount(<Shell shown={false} />)
  await view.render(<Shell shown />)
  const badge = () => view.element.querySelector('output')?.textContent
  await settled(() => expect(f.calls.map(call => call.mode)).toEqual(['status', true, 'titles']))
  expect(f.calls[0]?.signal.aborted).toBe(false)
  await act(async () => held.get('titles')!([{ ...row('首批名称'), hostId: 'local', group: 'unknown', state: 'unknown', presenceUnknown: true }]))
  expect(opens(view.element)[0]?.textContent).toContain('首批名称')
  expect(badge()).toBe('?')
  expect(f.calls.map(call => call.mode)).toEqual(['status', true, 'titles'])
  const full = () => act(async () => held.get('true')!([activeTitle('完整结果')]))
  if (timing === 'before') {
    await full()
    expect(f.calls[0]?.signal.aborted).toBe(true)
  }
  await act(async () => held.get('status')!([{ ...activeTitle('待核对'), group: 'attention', state: 'error', stateMark: 'error' }]))
  if (timing === 'after') {
    expect(badge()).toBe('1')
    expect(opens(view.element)[0]?.textContent).toContain('待核对')
    await full()
  }
  expect(badge()).toBe('0')
  expect(opens(view.element)[0]?.textContent).toContain('完整结果')
  expect(f.calls.filter(call => call.mode === 'status')).toHaveLength(1)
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
  const owner = f.client.runtimeOwnerIdentity()!
  f.client.runtimeOwnerIdentity = () => ({ ...owner, runtimeId: 'next-runtime' })
  await view.render(<Shell page="focus" />)
  expect(view.element.querySelector('output')?.textContent).toBe('[[],[],true]')
  expect(focus(view.element).textContent).not.toContain('新待办')
})

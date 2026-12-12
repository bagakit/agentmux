const { fixtureFileUrl: _hygiene_fixtureFileUrl } = await vi.hoisted(async () => await import("../scripts/lib/fixture-values.mjs"))
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  appLinkOutcome,
  appLinkRefusedMessage,
  browserWindowOpenOutcome,
  classifyBrowserTarget
} from '../src/main/browser-app-link.js'

/**
 * 守的缺陷：内置 Browser 里点外部应用页面的交接控件 什么都不发生。不止一种应用——
 * 自定义应用 scheme 和 `mailto:` 在这里都是坏的。用户定的策略是
 * **「对齐一般浏览器，假定用户会自己把本应用当做浏览器」**。
 *
 * 每一条正向断言都配一条反向的。只证「应用链接被交出去」的实现，把 http(s) 也一起交出去照样全绿，
 * 而那是把用户的每一次普通导航都甩给系统浏览器——比原来的缺陷严重得多。
 */

const fakeElectron = vi.hoisted(() => {
  type Listener = (...args: any[]) => void

  class FakeWebContents {
    url = ''
    title = ''
    loading = false
    destroyed = false
    readonly listeners = new Map<string, Listener[]>()
    readonly navigationHistory = { canGoBack: () => false, canGoForward: () => false }
    windowOpenHandler: null | ((details: { url: string }) => { action: string }) = null
    readonly setWindowOpenHandler = vi.fn((handler: (details: { url: string }) => { action: string }) => {
      this.windowOpenHandler = handler
    })
    readonly executeJavaScriptInIsolatedWorld = vi.fn(async () => true)
    readonly setZoomFactor = vi.fn()
    readonly enableDeviceEmulation = vi.fn()
    readonly disableDeviceEmulation = vi.fn()
    readonly send = vi.fn()
    readonly close = vi.fn()
    // 手搭的替身缺一个 slice 就抛 TypeError，而栈指向生产文件，看起来像组件回归。
    readonly session = {
      on: vi.fn(), removeListener: vi.fn(),
      setPermissionCheckHandler: vi.fn(),
      setPermissionRequestHandler: vi.fn(),
      setDevicePermissionHandler: vi.fn()
    }
    readonly on = vi.fn((event: string, listener: Listener) => {
      const bucket = this.listeners.get(event) ?? []
      bucket.push(listener)
      this.listeners.set(event, bucket)
      return this
    })
    readonly prependListener = vi.fn((event: string, listener: Listener) => {
      const bucket = this.listeners.get(event) ?? []
      this.listeners.set(event, [listener, ...bucket])
      return this
    })
    readonly once = vi.fn(() => this)
    readonly removeListener = vi.fn(() => this)
    isDestroyed(): boolean { return this.destroyed }
    getURL(): string { return this.url }
    getTitle(): string { return this.title }
    isLoading(): boolean { return this.loading }
    isLoadingMainFrame(): boolean { return this.loading }
    getZoomFactor() { return 1 }
    async loadURL(next: string): Promise<void> {
      this.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false, url: next })
      this.url = next
      this.emit('did-navigate', {}, next)
      this.emit('dom-ready')
      this.emit('did-stop-loading')
    }
    emit(event: string, ...args: unknown[]): void {
      for (const listener of this.listeners.get(event) ?? []) listener(...args)
    }
  }

  class FakeWebContentsView {
    static readonly instances: FakeWebContentsView[] = []
    readonly webContents = new FakeWebContents()
    constructor() { FakeWebContentsView.instances.push(this) }
    getVisible() { return false }
    setVisible(): void {}
    setBounds(): void {}
    setBorderRadius(): void {}
  }

  return { FakeWebContentsView }
})

vi.mock('electron', () => ({ WebContentsView: fakeElectron.FakeWebContentsView }))

const { BrowserViewManager } = await import('../src/main/browser-view-manager.js')
const { BrowserRefLedgerStore } = await import('@agentmux/browser/operations')

const profiles = { defaultProfileId: () => 'default', resolvePartition: (id: string) => `persist:${id}` }

/**
 * 一个记账的应用链接宿主。`openExternal` 必须是假的——真的 `shell.openExternal` 会在跑测试的人脸上
 * 弹出外部应用。记下 URL 而不是只数次数：判据要能说出交出去的是**哪一个**。
 */
function appLinkHost(remembered: Record<string, 'allow' | 'deny'> = {}) {
  const opened: string[] = []
  const saved: Array<{ scheme: string; choice: 'allow' | 'deny' }> = []
  return {
    opened,
    saved,
    remembered,
    rememberedSchemes: async () => remembered,
    rememberScheme: async (scheme: string, choice: 'allow' | 'deny') => {
      saved.push({ scheme, choice })
      remembered[scheme] = choice
    },
    openExternal: (target: string) => { opened.push(target) }
  }
}

function fakeWindow() {
  const sent: unknown[] = []
  return {
    sent,
    window: {
      isDestroyed: () => false,
      getContentBounds: () => ({ x: 0, y: 0, width: 1024, height: 768 }),
      contentView: { addChildView() {}, removeChildView() {} },
      webContents: { isDestroyed: () => false, send: (_channel: string, event: unknown) => { sent.push(event) } }
    }
  }
}

/** 取这一格最近一次广播出去的快照——渲染进程看到的就是它，所以判据落在这里而不是私有字段。 */
function latest(fixture: ReturnType<typeof fakeWindow>) {
  const updates = fixture.sent.filter(
    (event): event is { type: 'updated'; browser: any } =>
      typeof event === 'object' && event !== null && (event as { type?: string }).type === 'updated'
  )
  expect(updates.length, '一次 updated 都没广播——判据没有靶子').toBeGreaterThan(0)
  return updates[updates.length - 1]!.browser
}

const cleanup: Array<() => void> = []
afterEach(() => { for (const release of cleanup.splice(0).reverse()) release() })

async function managerWith(host: ReturnType<typeof appLinkHost>) {
  fakeElectron.FakeWebContentsView.instances.length = 0
  const fixture = fakeWindow()
  const directory = mkdtempSync(join(tmpdir(), 'agentmux-applink-'))
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }))
  const manager = new BrowserViewManager(
    fixture.window as never,
    profiles,
    new BrowserRefLedgerStore(join(directory, 'ledger.json')),
    host
  )
  cleanup.push(() => manager.dispose())
  await manager.create('b1', 'https://example.com/')
  const view = fakeElectron.FakeWebContentsView.instances[0]!
  return { manager, view, fixture }
}

/** 跑一次 `will-navigate`，返回它有没有被拦下。 */
function navigateTo(view: { webContents: { emit(event: string, ...args: unknown[]): void } }, url: string, isMainFrame = true, event = 'will-navigate') {
  const preventDefault = vi.fn()
  view.webContents.emit(event, { url, isMainFrame, preventDefault })
  return { prevented: preventDefault.mock.calls.length > 0 }
}

describe('应用链接的三段分类', () => {
  it('视图装得下的那些进视图，一个都不交给系统', () => {
    // 反向的一半：漏了这条，一个「非 about:blank 就交出去」的实现会让下面 hand-off 那条全绿，
    // 而那是把用户每一次普通导航都甩给系统浏览器。
    for (const url of ['https://example.com/', 'http://localhost:4173/', _hygiene_fixtureFileUrl("tmp/x.html")]) {
      expect(classifyBrowserTarget(url), url).toEqual({ kind: 'embed', scheme: null })
    }
  })

  it('伪 scheme 既不进视图也不交给系统', () => {
    for (const url of ['javascript:alert(1)', 'data:text/html,<b>x', 'blob:https://example.com/abc']) {
      expect(classifyBrowserTarget(url), url).toEqual({ kind: 'refuse', scheme: null })
    }
    // `about:` 是浏览器自己的伪 scheme，不是任何一个应用的。递出去会得到一句
    // 「open about: links in another app?」——而 `about:blank` 是每一个无参 `window.open()` 的目标，
    // 等于每开一个空白页都弹一次。这一条是弹窗路那半边的测试反过来抓出来的。
    for (const url of ['about:blank', 'about:srcdoc']) {
      expect(classifyBrowserTarget(url), url).toEqual({ kind: 'refuse', scheme: null })
    }
    // 连 scheme 都解析不出来的东西，没有任何理由递给 shell.openExternal。
    expect(classifyBrowserTarget('not a url at all')).toEqual({ kind: 'refuse', scheme: null })
  })

  it('其余一律算应用链接，未知 scheme 也算——兜底不是白名单', () => {
    // 枚举得出的那几个是人人都想到的；`fictional-app` 是这条判据的要害：一般浏览器把未知 scheme
    // 交给 OS 判，我们枚举不完。把第三段写成白名单时，这一行会红。
    const cases: Array<[string, string]> = [
      ['customapp://open', 'customapp'],
      ['custom-app://channel?id=1', 'custom-app'],
      ['mailto:hi@example.com', 'mailto'],
      ['fictional-app://whatever', 'fictional-app']
    ]
    expect(cases.map(([url]) => classifyBrowserTarget(url)))
      .toEqual(cases.map(([, scheme]) => ({ kind: 'hand-off', scheme })))
  })
})

describe('记住的答案决定这一次怎么走', () => {
  it('没记过就问，而且一个字节都还没交出去', () => {
    const opened: string[] = []
    const outcome = appLinkOutcome('customapp://open', 'customapp', undefined, (t) => opened.push(t))
    expect(outcome).toEqual({ kind: 'ask', scheme: 'customapp', url: 'customapp://open' })
    // 承重的反向一半：`ask` 档要是顺手也开了，那一问就成了摆设——先斩后奏地问「刚才那下行吗」。
    expect(opened, '还没问就已经把它交出去了').toEqual([])
  })

  it('记过 allow 就直接开；记过 deny 就不开，且有话说', () => {
    const allowed: string[] = []
    expect(appLinkOutcome('customapp://open', 'customapp', 'allow', (t) => allowed.push(t)))
      .toEqual({ kind: 'dispatched', scheme: 'customapp' })
    expect(allowed).toEqual(['customapp://open'])

    const denied: string[] = []
    expect(appLinkOutcome('customapp://open', 'customapp', 'deny', (t) => denied.push(t)))
      .toEqual({ kind: 'refused', scheme: 'customapp' })
    expect(denied, 'deny 记着却照样开了').toEqual([])
  })

  it('拒绝的话点名一个真能走到的地方', () => {
    const message = appLinkRefusedMessage('customapp')
    expect(message).toContain('customapp')
    // 房规（browser-automation-setting-reachable）：文案点名的位置要被证明存在且可达。
    // Settings › Browser 这一节是真的，用户当初也正是在那里回答的。
    expect(message, '没告诉人怎么改回来，等于一句无法行动的拒绝').toContain('Settings › Browser')
  })
})

describe('嵌入 frame 的应用链接', () => {
  it('嵌入 frame 的自定义应用导航也走同一条交接路', async () => {
    const host = appLinkHost()
    const { manager, view, fixture } = await managerWith(host)

    const { prevented } = navigateTo(view, 'customapp://app.example.invalid/client/security/bind_device', false, 'will-frame-navigate')
    await Promise.resolve()
    await Promise.resolve()

    expect(prevented).toBe(true)
    expect(latest(fixture).appLinkPrompt).toEqual({
      requestId: expect.any(String),
      url: 'customapp://app.example.invalid/client/security/bind_device',
      scheme: 'customapp'
    })
    expect(host.opened).toEqual([])
    void manager
  })

  it('普通 child-frame http 导航仍由页面自己处理', async () => {
    const host = appLinkHost()
    const { view } = await managerWith(host)
    expect(navigateTo(view, 'https://example.com/frame', false).prevented).toBe(false)
  })
})

describe('导航路：闸门之前分流，闸门本身不变', () => {
  it('应用链接被拦下并挂出提问，没记过时不开', async () => {
    const host = appLinkHost()
    const { manager, view, fixture } = await managerWith(host)

    const { prevented } = navigateTo(view, 'customapp://open?token=1')
    await Promise.resolve()
    await Promise.resolve()

    expect(prevented, '没拦住——页面会真的导航到一个装不下的地址').toBe(true)
    expect(latest(fixture).appLinkPrompt).toEqual({ requestId: expect.any(String), url: 'customapp://open?token=1', scheme: 'customapp' })
    expect(host.opened, '还没问就交出去了').toEqual([])
  })

  it('记过 allow 的 scheme 直接交给系统，不再问', async () => {
    const host = appLinkHost({ customapp: 'allow' })
    const { manager, view, fixture } = await managerWith(host)

    navigateTo(view, 'customapp://open?token=2')
    await Promise.resolve()
    await Promise.resolve()

    expect(host.opened).toEqual(['customapp://open?token=2'])
    expect(latest(fixture).appLinkPrompt, '记过 allow 还在问').toBeNull()
  })

  it('系统交接失败时在当前 Browser 留下可恢复的反馈', async () => {
    const host = appLinkHost()
    host.openExternal = async target => { throw new Error(`no handler for ${target}`) }
    const { manager, view, fixture } = await managerWith(host)
    navigateTo(view, 'customapp://open?token=failure')
    await Promise.resolve(); await Promise.resolve()
    await manager.answerAppLink('b1', latest(fixture).appLinkPrompt.requestId, true, false)
    await Promise.resolve(); await Promise.resolve()
    expect(latest(fixture).error).toBeNull()
    expect(latest(fixture).appLinkNotice?.message).toMatch(/customapp:.*check.*before retrying/iu)
    expect(latest(fixture).appLinkNotice?.message).not.toContain('token=failure')
    expect(manager.targets()[0]?.navigation).toMatchObject({ error: null, documentUrl: 'https://example.com/',
      navigationId: latest(fixture).navigationId, committedNavigationId: latest(fixture).navigationId })
    expect(latest(fixture).appLinkPrompt).toBeNull()
  })

  it('http(s) 与 file 照旧进视图：既不被拦，也不交给系统', async () => {
    const host = appLinkHost()
    const { view } = await managerWith(host)

    // 承重的反向一半。一个「非 about:blank 一律移交」的实现会让上面两条全绿，而它会把用户的
    // 每一次点击都甩给系统浏览器——内置浏览器从此什么都打不开。
    for (const url of ['https://example.com/next', 'http://localhost:4173/', _hygiene_fixtureFileUrl("tmp/x.html")]) {
      expect(navigateTo(view, url).prevented, `${url} 被拦下了`).toBe(false)
    }
    expect(host.opened, 'http(s)/file 被交给了系统浏览器').toEqual([])
  })

  it('伪 scheme 仍然死在原来的闸门上，且绝不递给系统', async () => {
    const host = appLinkHost()
    const { manager, view, fixture } = await managerWith(host)

    const { prevented } = navigateTo(view, 'javascript:alert(1)')
    await Promise.resolve()

    expect(prevented).toBe(true)
    expect(latest(fixture).error).toBeNull()
    expect(latest(fixture).appLinkNotice?.message).toContain('Check the link')
    expect(latest(fixture).appLinkPrompt, '伪 scheme 也去问用户了').toBeNull()
    expect(host.opened, 'javascript: 被交给了系统').toEqual([])
  })
})

describe('弹窗路：只截应用链接，其余交回 Chromium', () => {
  it('应用链接的 window.open 被截走，并按同一条路移交', () => {
    const handed: Array<[string, string]> = []
    expect(browserWindowOpenOutcome('customapp://open?token=6', (u, s) => handed.push([u, s])))
      .toEqual({ action: 'deny' })
    expect(handed).toEqual([['customapp://open?token=6', 'customapp']])
  })

  it('http(s) 与 about:blank 的弹窗一律 allow，且一个字节都不移交', () => {
    // 承重的反向一半。`649df3a2` 删掉的那段正是把**每一个** window-open 都改道再 deny；一个
    // 「一律截走」的实现会让上一条全绿，而它就是把 649df3a2 修的那个 bug 重新引入。
    const handed: string[] = []
    for (const url of ['https://example.com/popup', 'http://localhost:4173/x', 'about:blank']) {
      expect(browserWindowOpenOutcome(url, (u) => handed.push(u)), url).toEqual({ action: 'allow' })
    }
    expect(handed, 'http(s) 的弹窗被当成应用链接交出去了').toEqual([])
  })

  it('伪 scheme 的弹窗也不插手：交回 Chromium，绝不移交', () => {
    // `refuse` 那一档走 allow 不是放行，是**不插手**——由 Chromium 按 opener 自己的规则处置，
    // 与今天逐字相同。要害在后半句：它绝不能掉进移交那条路。
    const handed: string[] = []
    for (const url of ['javascript:alert(1)', 'data:text/html,<b>x', 'not a url at all']) {
      expect(browserWindowOpenOutcome(url, (u) => handed.push(u)), url).toEqual({ action: 'allow' })
    }
    expect(handed, '伪 scheme 被递给了 shell.openExternal').toEqual([])
  })

  it('装在 view 上的 handler 与导航路共用同一份记住的答案，不是第二份判定', async () => {
    // 两个写入点收成一处投影：导航路上答过 allow 的 scheme，弹窗路直接开，不该再问一次。
    const host = appLinkHost({ customapp: 'allow' })
    const { view, fixture } = await managerWith(host)
    const handler = view.webContents.windowOpenHandler
    expect(handler, 'handler 根本没装上——弹窗会开出一个没人管的窗口').not.toBeNull()

    expect(handler!({ url: 'customapp://open?token=7' })).toEqual({ action: 'deny' })
    await Promise.resolve()
    await Promise.resolve()

    expect(host.opened).toEqual(['customapp://open?token=7'])
    expect(latest(fixture).appLinkPrompt, '记过 allow 的 scheme 在弹窗路上又问了一次').toBeNull()
  })
})

describe('应用链接回执与页面生命周期相互独立', () => {
  it.each(['frame', 'popup', 'redirect'])('已记住的拒绝只约束 %s 目标，保留当前页面和其他原生能力', async kind => {
    const host = appLinkHost({ customapp: 'deny' })
    const { manager, view, fixture } = await managerWith(host)
    const original = manager.targets()[0]!.navigation
    const url = 'customapp://open?private=secret'
    if (kind === 'popup') expect(view.webContents.windowOpenHandler!({ url })).toEqual({ action: 'deny' })
    else expect(navigateTo(view, url, kind === 'redirect', kind === 'redirect' ? 'will-redirect' : 'will-frame-navigate').prevented).toBe(true)
    await Promise.resolve()
    expect(host.opened).toEqual([])
    expect(latest(fixture)).toMatchObject({ appLinkPrompt: null, error: null, appLinkNotice: { requestId: expect.any(String), message: expect.stringMatching(/saved choice.*Remembered app links/u) } })
    expect(latest(fixture).appLinkNotice?.message).not.toContain('secret')
    expect(manager.targets()[0]!.navigation).toEqual(original)
    expect(navigateTo(view, 'https://example.com/next').prevented).toBe(false)
  })

  it('同一链接再次命中同一偏好会产生新回执，页面状态刷新保留本次回执', async () => {
    const { view, fixture } = await managerWith(appLinkHost({ customapp: 'deny' }))
    const select = async () => {
      expect(navigateTo(view, 'customapp://open').prevented).toBe(true)
      await Promise.resolve()
      return latest(fixture).appLinkNotice
    }
    const first = await select()
    const second = await select()
    expect(first).toEqual({ requestId: expect.any(String), message: expect.stringContaining('saved choice') })
    expect(second).toEqual({ requestId: expect.any(String), message: first.message })
    expect(second.requestId).not.toBe(first.requestId)
    view.webContents.emit('did-stop-loading')
    expect(latest(fixture).appLinkNotice).toEqual(second)
  })

  it('保留主文档真失败，外链提示可独立更新和清除', async () => {
    const host = appLinkHost({ customapp: 'allow' })
    const { view, fixture } = await managerWith(host)
    const page = view.webContents
    page.emit('did-fail-load', {}, -105, 'DNS failed', page.url, true)
    navigateTo(view, 'mailto:reader@example.com')
    await Promise.resolve()
    expect(latest(fixture)).toMatchObject({ error: 'DNS failed (-105)', appLinkPrompt: { scheme: 'mailto' } })
    expect(navigateTo(view, 'blob:https://example.com/file', true, 'will-redirect').prevented).toBe(true)
    expect(latest(fixture)).toMatchObject({ error: 'DNS failed (-105)', appLinkNotice: { requestId: expect.any(String), message: expect.stringContaining('Check the link') } })
    navigateTo(view, 'customapp://open')
    await Promise.resolve()
    expect(host.opened).toEqual(['customapp://open'])
    expect(latest(fixture)).toMatchObject({ error: 'DNS failed (-105)', appLinkPrompt: null, appLinkNotice: null })
  })

  it('同协议提问先后到达时只接受本人看到的那一次，拒绝不记住时不引导删除设置', async () => {
    const host = appLinkHost(), { manager, fixture } = await managerWith(host)
    const old = (await manager.navigate('b1', 'customapp://first')).appLinkPrompt!
    const current = (await manager.navigate('b1', 'customapp://second')).appLinkPrompt!
    expect(current.requestId).not.toBe(old.requestId)
    await expect(manager.answerAppLink('b1', old.requestId, true, true)).rejects.toThrow(/current request/u)
    expect(latest(fixture).appLinkPrompt).toEqual(current)
    await expect(manager.answerAppLink('b1', current.requestId, false, false)).resolves.toBeUndefined()
    const snapshot = latest(fixture)
    expect(snapshot).toMatchObject({ error: null, appLinkPrompt: null, appLinkNotice: { requestId: expect.any(String), message: expect.stringContaining('Select the link again') } })
    expect(snapshot.appLinkNotice?.message).not.toContain('Settings')
    expect(host.saved).toEqual([])
    expect(host.opened).toEqual([])
  })

  it.each(['navigation', 'profile', 'renderer'])('%s 替换原文档后旧回答不外唤也不保存', async action => {
    const host = appLinkHost(), { manager, view, fixture } = await managerWith(host)
    const pending = (await manager.navigate('b1', 'customapp://first')).appLinkPrompt!
    if (action === 'navigation') await manager.navigate('b1', 'https://example.com/next')
    else if (action === 'profile') expect((await manager.switchProfile('b1', 'second')).profileId).toBe('second')
    else view.webContents.emit('render-process-gone', {}, { reason: 'crashed' })
    expect(latest(fixture)).toMatchObject({ appLinkPrompt: null, appLinkNotice: null,
      error: action === 'renderer' ? 'Browser renderer stopped: crashed' : null })
    await expect(manager.answerAppLink('b1', pending.requestId, true, true)).rejects.toThrow(/current request/u)
    expect(host.saved).toEqual([])
    expect(host.opened).toEqual([])
  })

  it.each([true, false])('偏好迟迟未写入或失败时只执行一次原答案 %s', async allow => {
    const host = appLinkHost(), { manager, fixture, view } = await managerWith(host)
    const storage = Promise.withResolvers<void>()
    host.rememberScheme = vi.fn(() => storage.promise)
    const prompt = (await manager.navigate('b1', 'mailto:reader@example.com')).appLinkPrompt!
    const first = manager.answerAppLink('b1', prompt.requestId, allow, true)
    expect(host.opened).toEqual(allow ? [prompt.url] : [])
    expect(latest(fixture).appLinkPrompt).toBeNull()
    const again = manager.answerAppLink('b1', prompt.requestId, true, true)
    storage.reject(new Error('private storage path'))
    await first
    await expect(again).rejects.toThrow(/current request/u)
    expect(host.rememberScheme).toHaveBeenCalledExactlyOnceWith('mailto', allow ? 'allow' : 'deny')
    expect(host.opened).toEqual(allow ? [prompt.url] : [])
    view.webContents.emit('did-stop-loading')
    expect(latest(fixture)).toMatchObject({ error: null, appLinkNotice: { requestId: expect.any(String), message: expect.stringMatching(/saving.*Settings › Browser/u) } })
    expect(latest(fixture).appLinkNotice?.message).not.toMatch(/private storage path|saved choice|Remembered app links/u)
  })

  it.each(['open', 'save'])('外唤和记住都失败，先收到 %s 失败仍保留两项回执', async first => {
    const host = appLinkHost(), { manager, fixture } = await managerWith(host)
    const open = Promise.withResolvers<void>(), save = Promise.withResolvers<void>()
    host.openExternal = () => open.promise
    host.rememberScheme = () => save.promise
    const prompt = (await manager.navigate('b1', 'customapp://open?private=secret')).appLinkPrompt!
    await manager.answerAppLink('b1', prompt.requestId, true, true)
    for (const action of first === 'save' ? [save, open] : [open, save]) {
      action.reject(new Error(prompt.url))
      await Promise.resolve()
      expect(latest(fixture).appLinkNotice?.requestId).toBe(prompt.requestId)
    }
    expect(latest(fixture).error).toBeNull()
    expect(latest(fixture).appLinkNotice?.message).toContain('opening')
    expect(latest(fixture).appLinkNotice?.message).toContain('saving')
    expect(latest(fixture).appLinkNotice?.message).not.toContain('secret')
    await manager.navigate('b1', 'https://example.com/next')
    expect(latest(fixture).appLinkNotice).toBeNull()
  })

  it('迟到的外唤和设置回执不覆盖后来的拒绝，旧偏好读取不再发起移交', async () => {
    const host = appLinkHost({ mailto: 'deny' }), { manager, fixture, view } = await managerWith(host)
    const open = Promise.withResolvers<void>(), save = Promise.withResolvers<void>()
    host.openExternal = vi.fn(() => open.promise)
    host.rememberScheme = () => save.promise
    const prompt = (await manager.navigate('b1', 'customapp://first')).appLinkPrompt!
    await manager.answerAppLink('b1', prompt.requestId, true, true)
    const read = Promise.withResolvers<Record<string, 'allow' | 'deny'>>()
    host.rememberedSchemes = vi.fn(host.rememberedSchemes).mockReturnValueOnce(read.promise)
    navigateTo(view, 'customapp://second')
    const latestChoice = await manager.navigate('b1', 'mailto:reader@example.com')
    expect(latestChoice.appLinkNotice?.message).toContain('saved choice')
    open.reject(new Error('late open'))
    save.reject(new Error('late save'))
    read.resolve({ customapp: 'allow' })
    await Promise.resolve()
    expect(latest(fixture)).toMatchObject({ error: null, appLinkNotice: latestChoice.appLinkNotice, appLinkPrompt: null })
    expect(host.openExternal).toHaveBeenCalledExactlyOnceWith(prompt.url)
  })

  it('读取偏好不可用时仍需本人回答', async () => {
    const host = appLinkHost({ customapp: 'allow' })
    host.rememberedSchemes = async () => { throw new Error('private path') }
    const { manager } = await managerWith(host)
    const question = await manager.navigate('b1', 'customapp://open')
    expect(question).toMatchObject({ error: null, appLinkPrompt: { scheme: 'customapp' }, appLinkNotice: { requestId: expect.any(String), message: expect.stringContaining('check saved') } })
    expect(host.opened).toEqual([])
    await manager.answerAppLink('b1', question.appLinkPrompt!.requestId, true, false)
    expect(host.opened).toEqual(['customapp://open'])
  })
})

describe('回答那一问', () => {
  it('答 Open 就开；勾了记住才落盘', async () => {
    const host = appLinkHost()
    const { manager, view, fixture } = await managerWith(host)
    navigateTo(view, 'customapp://open?token=3')
    await Promise.resolve()
    await Promise.resolve()

    await manager.answerAppLink('b1', latest(fixture).appLinkPrompt.requestId, true, true)

    expect(host.opened).toEqual(['customapp://open?token=3'])
    expect(host.saved).toEqual([{ scheme: 'customapp', choice: 'allow' }])
    expect(latest(fixture).appLinkPrompt, '答完了还挂着那一问').toBeNull()
  })

  it('没勾记住就只答这一次：开了，但什么都没存', async () => {
    const host = appLinkHost()
    const { manager, view, fixture } = await managerWith(host)
    navigateTo(view, 'customapp://open?token=4')
    await Promise.resolve()
    await Promise.resolve()

    await manager.answerAppLink('b1', latest(fixture).appLinkPrompt.requestId, true, false)

    expect(host.opened).toEqual(['customapp://open?token=4'])
    // 反向的一半：一个「答了就记住」的实现会让上一条全绿，而它把「就这一次」变成了永久授权。
    expect(host.saved, '没勾记住却把选择存下来了').toEqual([])
  })

  it('答 Not now 不开，并留下一句能走到下一步的话', async () => {
    const host = appLinkHost()
    const { manager, view, fixture } = await managerWith(host)
    navigateTo(view, 'customapp://open?token=5')
    await Promise.resolve()
    await Promise.resolve()

    await manager.answerAppLink('b1', latest(fixture).appLinkPrompt.requestId, false, true)

    expect(host.opened, '答了 Not now 还是开了').toEqual([])
    expect(host.saved).toEqual([{ scheme: 'customapp', choice: 'deny' }])
    const snapshot = latest(fixture)
    expect(snapshot.appLinkPrompt).toBeNull()
    expect(snapshot.error).toBeNull()
    expect(snapshot.appLinkNotice?.message).toContain('Settings › Browser')
  })

  it('没有待答的提问时回答会抛，而不是默默开一个上次的地址', async () => {
    const host = appLinkHost()
    const { manager } = await managerWith(host)
    await expect(manager.answerAppLink('b1', 'expired', true, false)).rejects.toThrow(/current request/u)
    expect(host.opened).toEqual([])
  })
})

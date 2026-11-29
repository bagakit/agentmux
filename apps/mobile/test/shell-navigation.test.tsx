import { openPrimary } from './mobile-root-navigation'
import './mobile-lan-crypto.setup'
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MobileApp } from '../src/MobileApp'
import { parseConnectionOffer } from '@agentmux/relay/offer'
import { createBrowserPlatform } from '../src/platform/browser'
import { DeviceWorkfaceStore, emptyDeviceWorkface, getDeviceWorkface } from '../src/recovery/device-workface'
import { button, click, editor, fixture, mount, mounted, paste, waitForElement } from './conversation-fixture'

const STORAGE = 'agentmux-mobile-workface-v1'
const unavailable = { state: 'unavailable' as const, message: '设备未授权；原 Host 与 Run 状态未知。' }
const connected = { state: 'connected' as const, message: '已连接原 Host' }
function clientFixture() {
  const f = fixture()
  f.client.runtimeIdentity = () => ({ hostId: 'host-original', instanceId: 'original-runtime',
    buildIdentity: 'fixture', protocolVersion: 1, processId: null })
  f.client.subscribeRpc = vi.fn().mockResolvedValue({ subscriptionId: 'fixture-appearance', dispose: async () => {} })
  f.client.forwardRpc = vi.fn().mockImplementation(async method => {
    if (method === 'space.ls') return { catalog: { spaces: [], zones: [], tabs: [], regions: [], bindings: [], locations: [],
      agentPresentation: [{ agentSessionId: 'session-original', name: '原 Agent', project: '原项目', group: 'working', state: 'working', detail: '执行中', providerId: 'codex' }] } }
    if (method === 'app.snapshot') return { agents: [] }
    if (method === 'agent.inspect') return { session: f.client.agentSession('session-original'), displayName: { override: null, availability: 'observed' } }
    throw new Error('Observation unavailable: ' + method)
  })
  return f
}
beforeEach(async () => { localStorage.clear(); await getDeviceWorkface().replaceBackup(emptyDeviceWorkface()) })
afterEach(async () => {
  for (const item of mounted.splice(0)) { await act(async () => item.root.unmount()); item.element.remove() }
  document.body.replaceChildren(); vi.restoreAllMocks()
})
describe('actual Relay mobile shell and shared conversation caller', () => {
  it.each([['Topics', 'Escape'], ['Focus', 'close button']] as const)('returns from the settings drawer to the original %s opener after %s', async (page, close) => {
    const f = clientFixture()
    const view = await mount(<MobileApp client={f.client} connection={connected} platform={createBrowserPlatform()} />)
    await openPrimary(view.element, page)
    const header = page === 'Topics' ? '.mobile-topics-primary .mobile-topics-actions' : '.mobile-focus-facet .mobile-page-header'
    const trigger = await waitForElement<HTMLButtonElement>(view.element, `${header} [aria-label="手机设置与连接"]`)
    expect(trigger.closest('[hidden], [inert]')).toBeNull()
    const before = getDeviceWorkface().snapshotIdentity()
    trigger.focus()
    expect(document.activeElement === trigger).toBe(true)
    await click(trigger)
    const dialog = await waitForElement<HTMLElement>(document.body, '.mobile-drawer')
    await vi.waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true))
    if (close === 'Escape') await act(async () => {
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    else await click(button(dialog, '关闭面板'))
    await vi.waitFor(() => expect(document.querySelector('.mobile-drawer')).toBeNull())
    await vi.waitFor(() => expect(document.activeElement === trigger).toBe(true), { timeout: 600 })
    expect(getDeviceWorkface().snapshotIdentity()).toEqual(before)
  })

  it('leaves the settings drawer for Survey and focuses the new workface', async () => {
    const f = clientFixture()
    const view = await mount(<MobileApp client={f.client} connection={connected} platform={createBrowserPlatform()} />)
    await openPrimary(view.element, 'Topics')
    const trigger = await waitForElement<HTMLButtonElement>(view.element, '.mobile-topics-primary .mobile-topics-actions [aria-label="手机设置与连接"]')
    trigger.focus()
    await click(trigger)
    const dialog = await waitForElement<HTMLElement>(document.body, '.mobile-drawer')
    await click(await waitForElement<HTMLButtonElement>(dialog, '.mobile-drawer-workfaces button'))
    await vi.waitFor(() => expect(document.querySelector('.mobile-drawer')).toBeNull())
    const main = view.element.querySelector('main.mobile-main')
    expect(main?.getAttribute('aria-hidden')).toBeNull()
    await vi.waitFor(() => expect(document.activeElement).toBe(main), { timeout: 600 })
    expect(view.element.querySelector('.mobile-topics-host')?.hasAttribute('hidden')).toBe(true)
  })

  it('opens the client-owned connection dialog without claiming authentication or replacing original connection records', async () => {
    const overlay = document.createElement('div'); document.body.append(overlay)
    const original = localStorage.getItem(STORAGE)
    const view = await mount(<MobileApp client={null} connection={unavailable} platform={createBrowserPlatform({ overlayContainer: () => overlay })} />)
    expect(view.element.querySelector('.mobile-connect-page')).not.toBeNull()
    expect(view.element.querySelector('.mobile-session-list')).toBeNull()
    expect(view.element.textContent).toContain(unavailable.message)
    await click(button(view.element, '连接详情'))
    expect(overlay.querySelector('[role="dialog"]')).not.toBeNull()
    expect(overlay.textContent).toContain('Agent 与会话由 Mac 管理')
    expect(overlay.querySelector('#mobile-host-address')).toBeNull()
    expect(view.element.querySelector('[data-connection="connected"]')).toBeNull()
    expect(localStorage.getItem(STORAGE)).toBe(original)
    await click(button(overlay, '关闭面板')); expect(overlay.querySelector('[role="dialog"]')).toBeNull()
  })

  it('keeps the actual composer through five-entry navigation and restores the original saved Session while offline', async () => {
    getDeviceWorkface().updateNavigation({ selectedSessionId: 'session-original', hostUrl: '', panel: 'conversation' })
    const f = clientFixture(), platform = createBrowserPlatform()
    const view = await mount(<MobileApp client={f.client} connection={connected} platform={platform} />)
    expect(view.element.querySelector('.mobile-conversation-panel')?.hasAttribute('hidden')).toBe(false)
    expect(view.element.querySelector('.mobile-header--session .mobile-session-toolbar')).not.toBeNull()
    expect(view.element.querySelector('.mobile-header .mobile-brand')).toBeNull()
    expect(view.element.querySelector('.mobile-project-avatar')).not.toBeNull()
    const originalEditor = editor(view.element)
    await paste(view.element, '切换页面仍保留的草稿')
    await openPrimary(view.element, 'Space')
    expect(view.element.querySelector('.mobile-conversation-panel')?.hasAttribute('hidden')).toBe(true)
    expect(editor(view.element)).toBe(originalEditor)
    await openPrimary(view.element, 'Focus')
    await click(await waitForElement(view.element, '.mobile-session-list button'))
    expect(editor(view.element)).toBe(originalEditor); expect(originalEditor.textContent).toBe('切换页面仍保留的草稿')
    await view.render(<MobileApp client={null} connection={unavailable} platform={platform} />)
    expect(originalEditor.textContent).toBe('切换页面仍保留的草稿')
    expect(view.element.querySelector('[data-agent-session-id]')?.getAttribute('data-agent-session-id')).toBe('session-original')
    expect(f.submit).not.toHaveBeenCalled()
    expect(new DeviceWorkfaceStore(() => localStorage).snapshot().record.selectedSessionId).toBe('session-original')
    const second = await mount(<MobileApp client={null} connection={unavailable} platform={platform} />)
    expect(second.element.querySelector('.mobile-conversation-panel')?.hasAttribute('hidden')).toBe(false)
    expect(second.element.querySelector('[data-agent-session-id]')?.getAttribute('data-agent-session-id')).toBe('session-original')
    expect(editor(second.element).textContent).toBe('切换页面仍保留的草稿')
    expect(second.element.querySelector('.mobile-connect-page')).toBeNull()
  })

  it.each(['keyboard', 'pointer', 'split', 'moved'] as const)('hands off Focus row activation only when the keyboard opener disappears (%s)', async mode => {
    vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(mode === 'split' ? 1050 : 390)
    const f = clientFixture()
    const { element } = await mount(<MobileApp client={f.client} connection={connected} platform={createBrowserPlatform()} />)
    await openPrimary(element, 'Focus')
    const opener = await waitForElement<HTMLButtonElement>(element, '.mobile-session-list .mobile-agent-row__open')
    const next = document.createElement('button')
    document.body.append(next)
    await act(async () => {
      opener.focus()
      opener.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: mode === 'pointer' ? 1 : 0 }))
      if (mode === 'moved') next.focus()
    })
    const back = await waitForElement<HTMLButtonElement>(element, '.mobile-header--session [data-mobile-back]')
    expect(element.querySelector('.mobile-conversation')?.getAttribute('data-agent-session-id')).toBe('session-original')
    expect(back.closest('[hidden], [inert]')).toBeNull()
    if (mode === 'keyboard') expect(document.activeElement === back).toBe(true)
    if (mode === 'split') {
      expect(opener.closest('[hidden], [inert]')).toBeNull()
      expect(document.activeElement === opener).toBe(true)
    }
    if (mode === 'moved') expect(document.activeElement === next).toBe(true)
    if (mode === 'pointer') expect(document.activeElement === back).toBe(false)
    expect(document.activeElement === editor(element)).toBe(false)
    expect(f.submit).not.toHaveBeenCalled()
  })

  it.each(['unknown', 'foreign'] as const)('keeps the original draft separate from a same-ID Focus row with %s Host', async host => {
    await getDeviceWorkface().updateNavigation({ selectedSessionId: 'session-original', hostUrl: '', panel: 'conversation' })
    const f = clientFixture()
    const { element } = await mount(<MobileApp client={f.client} connection={connected} platform={createBrowserPlatform()} />)
    await paste(element, '原 Host 的草稿')
    const before = getDeviceWorkface().snapshot().record.conversation.drafts
    const original = f.client.runtimeIdentity()
    f.client.runtimeIdentity = () => {
      if (host === 'unknown') throw new Error('Host unavailable')
      return { ...original, hostId: 'different-host' }
    }
    await openPrimary(element, 'Focus')
    await click(await waitForElement(element, '.mobile-session-list .mobile-agent-row__open'))
    expect(editor(element).textContent).not.toContain('原 Host 的草稿')
    expect(getDeviceWorkface().snapshot().record.conversation.drafts).toEqual(before)
    expect(f.submit).not.toHaveBeenCalled()
  })

  it('retains unreadable original bytes through healthy navigation and replaces them only by the explicit restore action', async () => {
    localStorage.setItem(STORAGE, '{cannot-read-original-reference')
    const view = await mount(<MobileApp client={clientFixture().client} connection={connected} platform={createBrowserPlatform()} />)
    expect(view.element.textContent).toContain('已存的记录尚未覆盖')
    await openPrimary(view.element, 'Space')
    expect(localStorage.getItem(STORAGE)).toBe('{cannot-read-original-reference')
    await click(button(view.element, '用当前工作面替换记录'))
    const restored = new DeviceWorkfaceStore(() => localStorage).snapshot()
    expect(restored.issue).toBeNull()
    expect(restored.record).toMatchObject(emptyDeviceWorkface())
    expect(view.element.textContent).toContain('已用当前工作面替换')
    expect(view.element.textContent).toContain('Mac 上的对话不受影响')
  })

  it('keeps the connection reason in the fixed conversation action while retaining independent unknown delivery and the original draft', async () => {
    getDeviceWorkface().updateNavigation({ selectedSessionId: 'session-original', hostUrl: '', panel: 'conversation' })
    const f = clientFixture(), platform = createBrowserPlatform()
    f.submit.mockRejectedValueOnce(Object.assign(new Error('Receipt lost after dispatch'), { code: 'STALE_AGENT_SESSION' }))
    const view = await mount(<MobileApp client={f.client} connection={connected} platform={platform} />)
    const originalEditor = editor(view.element)
    await paste(view.element, '原请求与草稿都保留')
    await click(button(view.element, 'Send'))
    const originalRequest = f.submit.mock.calls[0]![0]
    const offline = { state: 'disconnected' as const, message: '连接中断，正在自动重连。' }
    await view.render(<MobileApp client={f.client} connection={offline} platform={platform} />)
    expect(view.element.querySelector('.mobile-conversation__connection')).toBeNull()
    expect(view.element.querySelector('.mobile-service-notice')).toBeNull()
    await click(button(view.element, '当前对话操作'))
    expect(document.body.querySelector('.mobile-session-diagnostic')?.textContent).toContain(offline.message)
    await click(button(document.body, '关闭面板'))
    expect(view.element.querySelector('.mobile-send-status[data-phase="unknown"]')).not.toBeNull()
    expect(editor(view.element)).toBe(originalEditor)
    expect(originalEditor.textContent).toBe('原请求与草稿都保留')
    expect(button(view.element, 'Send').disabled).toBe(false)

    await openPrimary(view.element, 'Focus')
    expect(view.element.querySelector('.mobile-conversation-panel')?.hasAttribute('hidden')).toBe(true)
    expect(view.element.querySelector('.mobile-service-notice')?.textContent).toContain(offline.message)
    await view.render(<MobileApp client={f.client} connection={connected} platform={platform} />)
    expect(view.element.querySelector('.mobile-service-notice')).toBeNull()
    await click(await waitForElement(view.element, '.mobile-session-list button'))
    expect(editor(view.element)).toBe(originalEditor)
    expect(view.element.querySelector('.mobile-send-status[data-phase="unknown"]')).not.toBeNull()
    const retained = getDeviceWorkface().snapshot().record.conversation.attempts
    expect(retained).toHaveLength(1)
    expect(retained[0]![1].operationId).toBe(originalRequest.operationId)
    expect(f.submit).toHaveBeenCalledOnce()
  })

  it('uses the current public offer boundary: LAN plaintext is supported, remote plaintext and credential/path/token destinations are rejected', () => {
    const offer = { v: 2 as const, serverId: 'original-host', daemonPublicKeyB64: 'A'.repeat(43) + '=', relay: { endpoint: '192.168.1.20:43123', useTls: false } }
    expect(parseConnectionOffer(offer)).toEqual(offer)
    for (const endpoint of ['public.example:43123', 'user:secret@192.168.1.20', '192.168.1.20/token', '192.168.1.20/?code=secret', '192.168.1.20/#token']) {
      expect(() => parseConnectionOffer({ ...offer, relay: { endpoint, useTls: false } })).toThrow()
    }
  })

  it('preserves malformed original records through a temporarily usable connection and primary navigation', async () => {
    const original = JSON.stringify({ version: 1, selectedSessionId: 42, hostUrl: false, panel: 'lost' })
    localStorage.setItem(STORAGE, original)
    const f = clientFixture(), platform = createBrowserPlatform()
    const view = await mount(<MobileApp client={f.client} connection={connected} platform={platform} />)
    expect(view.element.textContent).toContain('已存的记录尚未覆盖')
    await openPrimary(view.element, 'Focus')
    await click(await waitForElement(view.element, '.mobile-session-list button'))
    await view.render(<MobileApp client={null} connection={unavailable} platform={platform} />)
    expect(localStorage.getItem(STORAGE)).toBe(original)
    expect(view.element.querySelector('[data-agent-session-id]')?.getAttribute('data-agent-session-id')).toBe('session-original')
    expect(view.element.textContent).toContain('暂时无法保存导航位置')
  })

  it('never claims durable navigation when device storage writes fail', async () => {
    const original = localStorage.getItem(STORAGE), f = clientFixture()
    const view = await mount(<MobileApp client={f.client} connection={connected} platform={createBrowserPlatform()} />)
    const write = vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('device storage unavailable') })
    await openPrimary(view.element, 'Focus')
    await click(await waitForElement(view.element, '.mobile-session-list button'))
    expect(write).toHaveBeenCalledWith(expect.stringContaining(STORAGE + '/'), expect.stringContaining('"selectedSessionId":"session-original"'))
    expect(view.element.textContent).toContain('暂时无法保存导航位置')
    expect(localStorage.getItem(STORAGE)).toBe(original)
    expect(view.element.querySelector('.mobile-conversation-panel')?.hasAttribute('hidden')).toBe(false)
    await view.render(<MobileApp client={f.client} connection={unavailable} platform={createBrowserPlatform()} />)
    expect(view.element.querySelector('.mobile-service-notice')?.textContent).toContain('暂时无法保存导航位置')
    expect(view.element.querySelector('.mobile-conversation__connection')).toBeNull()
    await click(button(view.element, '当前对话操作'))
    expect(document.body.querySelector('.mobile-session-diagnostic')?.textContent).toContain(unavailable.message)
    expect(view.element.querySelector('.mobile-service-notice')?.textContent).toContain('暂时无法保存导航位置')
  })
})

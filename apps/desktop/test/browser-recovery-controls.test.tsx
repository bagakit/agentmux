// @vitest-environment happy-dom
import { act } from 'react'
import { createClientUiRoot } from './helpers/client-ui-render'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { BrowserPane } from '../src/renderer/src/components/BrowserPane'
import { isMacPlatform } from '../src/renderer/src/lib/host-platform'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import type { BrowserSnapshot } from '../src/shared/contracts'

const initial = useAppStore.getState()
let container: HTMLDivElement, root: ReturnType<typeof createClientUiRoot>
let page: BrowserSnapshot & { nativeOwnerReleased?: true }
let rendered: boolean
function deferred<T>() { let resolve!: (value: T) => void, reject!: (cause: Error) => void; const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no }); return { promise, resolve, reject } }
const close = vi.fn()
function render(released: boolean, snapshot = page) {
  if (!rendered) { rendered = true; if (released) { page.nativeOwnerReleased = true; snapshot = { ...snapshot, nativeOwnerReleased: true } } }
  return act(async () => root.render(<BrowserPane tab={{ ...snapshot, kind: 'browser', browserId: snapshot.id, regionId: 'original-region', workspaceId: 'original-workspace' }} visible released={released} onRegionClose={close} />)) }
function address() { const field = container.querySelector<HTMLInputElement>('input[aria-label="Browser address"]'); expect(field).not.toBeNull(); return field! }
async function fill(value: string) { await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(address(), value); address().dispatchEvent(new Event('input', { bubbles: true })) }) }
beforeEach(async () => {
  rendered = false
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  page = await api.browser.create('recovery-page', 'https://example.invalid/original', 'original-workspace')
  const config = await api.config.get()
  useAppStore.setState({ ...initial, config, toolsOpen: false }, true)
  container = document.createElement('div'); document.body.append(container); root = createClientUiRoot(container); close.mockClear()
  vi.spyOn(api.browser, 'setAnnotationMarkers').mockResolvedValue(undefined)
  vi.spyOn(api.browser, 'cancelElementSelection').mockResolvedValue(undefined)
})
afterEach(async () => { await act(async () => root.unmount()); container.remove(); useAppStore.setState(initial, true); vi.restoreAllMocks(); vi.unstubAllGlobals(); document.getElementById('agentmux-window-overlay-host')?.remove() })

it('keeps the original address and real leave controls while restore remains unconfirmed', async () => {
  const waiting = deferred<BrowserSnapshot>(), restore = vi.spyOn(api.browser, 'restore').mockReturnValue(waiting.promise)
  const external = vi.spyOn(api.ui, 'openExternal').mockResolvedValue(undefined), navigate = vi.spyOn(api.browser, 'navigate'), reload = vi.spyOn(api.browser, 'reload')
  await render(true); await render(false)
  expect(container.textContent).toContain('Restoring browser')
  const retry = container.querySelector<HTMLButtonElement>('[aria-label="Retry browser connection"]')!
  expect(retry.title).toBe('Waiting for the original page connection')
  expect(retry.disabled).toBe(true)
  expect(address().value).toBe(page.url); expect(address().disabled).toBe(false)
  await fill('keep this human draft'); expect(address().value).toBe('keep this human draft')
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Open in external browser"]')!.click())
  expect(external).toHaveBeenCalledExactlyOnceWith(page.url)
  await act(async () => address().form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  expect(navigate).not.toHaveBeenCalled(); expect(reload).not.toHaveBeenCalled(); expect(container.textContent).toContain('Your input is kept')
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Close split"]')!.click()); expect(close).toHaveBeenCalledOnce()
  expect(restore).toHaveBeenCalledExactlyOnceWith(page.id, { workspaceId: 'original-workspace', profileId: page.profileId, mode: page.mode, viewport: page.viewport })
  await act(async () => waiting.resolve(page)); expect(address().value).toBe('keep this human draft')
})
it.each(['body', 'toolbar', 'More', 'shortcut'])('retries the same failed connection via %s without reloading or losing a draft', async origin => {
  const waiting = deferred<BrowserSnapshot>(), retried = deferred<BrowserSnapshot>()
  const restore = vi.spyOn(api.browser, 'restore').mockReturnValueOnce(waiting.promise).mockReturnValueOnce(retried.promise)
  const apply = vi.spyOn(useAppStore.getState(), 'applyBrowserEvent'), report = vi.spyOn(useAppStore.getState(), 'reportError'), reload = vi.spyOn(api.browser, 'reload')
  await render(true); await render(false); await fill('my next search')
  await act(async () => waiting.reject(new Error('Profile metadata could not be read')))
  expect(container.textContent).toContain('Browser connection needs attention'); expect(container.textContent).toContain('Profile metadata could not be read')
  expect(address().value).toBe('my next search'); expect(report).not.toHaveBeenCalled()
  const toolbar = container.querySelector<HTMLButtonElement>('[aria-label="Retry browser connection"]')!
  const shortcut = () => act(async () => {
    address().dispatchEvent(new KeyboardEvent('keydown', { key: 'r', bubbles: true, cancelable: true, metaKey: isMacPlatform(), ctrlKey: !isMacPlatform() }))
  })
  if (origin === 'More') {
    const trigger = container.querySelector<HTMLButtonElement>('[aria-label="More browser tools"]')!
    await act(async () => { trigger.focus(); trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })) })
    const item = [...document.querySelectorAll<HTMLElement>('.browser-menu [role="menuitem"]')].find(node => node.textContent?.trim() === 'Retry browser connection')!
    await act(async () => item.click())
  } else if (origin === 'shortcut') await shortcut()
  else {
    const button = origin === 'toolbar' ? toolbar : [...container.querySelectorAll<HTMLButtonElement>('button')].find(value => value.textContent === 'Retry connection')!
    await act(async () => button.click())
  }
  expect(toolbar.disabled).toBe(true)
  await shortcut()
  expect(restore).toHaveBeenCalledTimes(2); expect(restore.mock.calls[1]).toEqual(restore.mock.calls[0]); expect(reload).not.toHaveBeenCalled()
  await act(async () => retried.resolve({ ...page, navigationId: 'confirmed-original' }))
  expect(container.textContent).not.toContain('Browser connection needs attention'); expect(container.textContent).not.toContain('Restoring browser')
  expect(apply).toHaveBeenCalledWith({ type: 'updated', browser: { ...page, navigationId: 'confirmed-original' } }, page.navigationId); expect(address().value).toBe('my next search')
})
it('keeps page navigation independent of external opens and deduplicates each pending URL', async () => {
  const pending = deferred<void>(), next = deferred<void>()
  const external = vi.spyOn(api.ui, 'openExternal').mockReturnValueOnce(pending.promise).mockReturnValueOnce(next.promise)
  const navigate = vi.spyOn(api.browser, 'navigate').mockResolvedValue(undefined)
  const back = vi.spyOn(api.browser, 'back').mockResolvedValue(undefined)
  const original = { ...page, canGoBack: true, loading: false }
  await render(false, original)
  const open = container.querySelector<HTMLButtonElement>('[aria-label="Open in external browser"]')!
  await act(async () => open.click())
  await act(async () => open.click())
  expect(external).toHaveBeenCalledExactlyOnceWith(page.url)
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Back"]')!.click())
  expect(back).toHaveBeenCalledExactlyOnceWith(page.id)
  const url = 'https://another.example.test/docs'
  await fill(url)
  await act(async () => { address().form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) })
  expect(navigate).toHaveBeenCalledExactlyOnceWith(page.id, url)
  await render(false, { ...original, url })
  await act(async () => open.click())
  expect(external.mock.calls).toEqual([[page.url], [url]])
  await act(async () => pending.resolve())
  expect(open.disabled).toBe(true)
  await act(async () => next.resolve())
  expect(open.disabled).toBe(false)
  expect(navigate).toHaveBeenCalledOnce()
})

it('ignores a late rejected restore after the original projection unmounts', async () => {
  const waiting = deferred<BrowserSnapshot>(), report = vi.spyOn(useAppStore.getState(), 'reportError')
  vi.spyOn(api.browser, 'restore').mockReturnValue(waiting.promise)
  await render(true); await render(false); await act(async () => root.render(null)); await act(async () => waiting.reject(new Error('Old owner attempt')))
  expect(container.childElementCount).toBe(0); expect(report).not.toHaveBeenCalled()
})
it('does not restore a present owner on unrelated normal commits', async () => {
  const restore = vi.spyOn(api.browser, 'restore')
  await render(false); await render(false, { ...page, title: 'Still the original page' }); expect(restore).not.toHaveBeenCalled(); expect(address().value).toBe(page.url)
})

it('keeps the pending request through a URL update and a new presentation callback', async () => {
  const waiting = deferred<BrowserSnapshot>(), restore = vi.spyOn(api.browser, 'restore').mockReturnValue(waiting.promise)
  const release = vi.spyOn(api.browser, 'release').mockImplementation(async (browserId,navigationId)=>({browserId,navigationId,status:'retained',reasons:['visible']}))
  await render(true); await render(false)
  const confirm = vi.fn()
  await act(async () => root.render(<BrowserPane tab={{ ...page, url: page.url + '/updated', kind: 'browser', browserId: page.id, regionId: 'original-region', workspaceId: 'original-workspace' }} visible released={false} onControlConfirmation={confirm} />))
  await act(async () => waiting.resolve({ ...page, url: page.url + '/updated' }))
  expect(restore).toHaveBeenCalledTimes(1); expect(release).not.toHaveBeenCalled(); expect(container.textContent).not.toContain('Restoring browser')
  expect(confirm).toHaveBeenCalledWith('original-region', false)
})
it('does not release a late healthy Main owner merely because its Renderer unmounted', async () => {
  const waiting = deferred<BrowserSnapshot>(), release = vi.spyOn(api.browser, 'release').mockImplementation(async (browserId,navigationId)=>({browserId,navigationId,status:'retained',reasons:['visible']}))
  vi.spyOn(api.browser, 'restore').mockReturnValue(waiting.promise)
  await render(true); await render(false); await act(async () => root.render(null)); await act(async () => waiting.resolve(page))
  expect(release).not.toHaveBeenCalled(); expect(container.childElementCount).toBe(0)
})
it('requires a new exact-source admission before considering a late restored owner released', async () => {
  const waiting = deferred<BrowserSnapshot>(), release = vi.spyOn(api.browser, 'release').mockImplementation(async (browserId,navigationId)=>({browserId,navigationId,status:'retained',reasons:['visible']}))
  vi.spyOn(api.browser, 'restore').mockReturnValue(waiting.promise)
  await render(true); await render(false); await render(true); await act(async () => waiting.resolve(page))
  expect(release.mock.calls).toEqual([[page.id,page.navigationId]]); expect(container.textContent).not.toContain('Browser parked')
})
it('refuses a foreign restore result without applying or releasing that page', async () => {
  vi.spyOn(api.browser, 'restore').mockResolvedValue({ ...page, id: 'foreign-browser' })
  const release = vi.spyOn(api.browser, 'release').mockImplementation(async (browserId,navigationId)=>({browserId,navigationId,status:'retained',reasons:['visible']})), apply = vi.spyOn(useAppStore.getState(), 'applyBrowserEvent')
  await render(true); await render(false)
  expect(container.textContent).toContain('different page identity'); expect(apply).not.toHaveBeenCalled(); expect(release).not.toHaveBeenCalled()
})

it('keeps a pending Main connection through a child render fault and local view retry', async () => {
  const waiting = deferred<BrowserSnapshot>(), retried = deferred<BrowserSnapshot>()
  const restore = vi.spyOn(api.browser, 'restore').mockReturnValueOnce(waiting.promise).mockReturnValueOnce(retried.promise)
  const release = vi.spyOn(api.browser, 'release').mockImplementation(async (browserId,navigationId)=>({browserId,navigationId,status:'retained',reasons:['visible']})), reload = vi.spyOn(api.browser, 'reload')
  vi.spyOn(console, 'error').mockImplementation(() => {})
  await render(true); await render(false); await fill('draft survives both failures')
  let fault = true
  const tab = { ...page, kind: 'browser' as const, browserId: page.id, regionId: 'original-region', workspaceId: 'original-workspace' }
  Object.defineProperty(tab, 'faviconDataUrl', { get() { if (fault) throw new Error('Actual Browser child render failed'); return page.faviconDataUrl } })
  await act(async () => root.render(<BrowserPane tab={tab} visible released={false} />))
  expect(container.textContent).toContain('Browser view could not display')
  fault = false
  const localRetry = [...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Retry Browser view')!
  await act(async () => localRetry.click())
  expect(container.textContent).toContain('Restoring browser'); expect(address().value).toBe(page.url)
  await act(async () => address().focus())
  expect(address().value).toBe('draft survives both failures')
  expect(restore).toHaveBeenCalledTimes(1); expect(release).not.toHaveBeenCalled(); expect(reload).not.toHaveBeenCalled()
  await act(async () => waiting.reject(new Error('Original Profile remains unavailable')))
  expect(container.textContent).toContain('Original Profile remains unavailable')
  const connectionRetry = [...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Retry connection')!
  expect(connectionRetry).toBeDefined(); await act(async () => connectionRetry.click())
  expect(restore).toHaveBeenCalledTimes(2); expect(restore.mock.calls[1]).toEqual(restore.mock.calls[0])
  await act(async () => retried.resolve(page))
  expect(container.textContent).not.toContain('Restoring browser'); expect(address().value).toBe('draft survives both failures')
})


it.each(['retained','unknown'] as const)('keeps real controls and drafts when the release result is %s',async status=>{
  const waiting=deferred<Awaited<ReturnType<typeof api.browser.release>>>()
  const release=vi.spyOn(api.browser,'release').mockReturnValue(waiting.promise),restore=vi.spyOn(api.browser,'restore')
  await render(false);await fill('original user input');address().setSelectionRange(3,8)
  await render(true)
  expect(release).toHaveBeenCalledExactlyOnceWith(page.id,page.navigationId)
  expect(container.textContent).not.toContain('Browser parked');expect(address().disabled).toBe(false)
  expect(address().selectionStart).toBe(3);expect(address().selectionEnd).toBe(8)
  await act(async()=>waiting.resolve({browserId:page.id,navigationId:page.navigationId,status,reasons:['close-unconfirmed']}))
  await render(false)
  expect(address().value).toBe('original user input');expect(restore).not.toHaveBeenCalled();expect(container.textContent).not.toContain('Browser parked')
})
it('does not rebuild a hidden released page merely because the policy stopped requesting release',async()=>{
  const restore=vi.spyOn(api.browser,'restore')
  await act(async()=>root.render(<BrowserPane tab={{...page,nativeOwnerReleased:true,kind:'browser',browserId:page.id,regionId:'original-region',workspaceId:'original-workspace'}} visible={false} released={false}/>))
  expect(restore).not.toHaveBeenCalled()
  expect(container.querySelector('.browser-recovery')).toBeNull()
  expect(address().value).toBe(page.url)
  expect(container.querySelector('[aria-label="Retry browser connection"]')).not.toBeNull()
})
it('does not let an old restore overwrite a newer source that was released again',async()=>{
  const older=deferred<BrowserSnapshot>(),newer=deferred<BrowserSnapshot>()
  const restore=vi.spyOn(api.browser,'restore').mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise)
  const apply=vi.spyOn(useAppStore.getState(),'applyBrowserEvent')
  await render(true);await render(false)
  await render(false,{...page,navigationId:'later-document',nativeOwnerReleased:true})
  await act(async()=>older.resolve({...page,navigationId:'later-document'}))
  expect(restore).toHaveBeenCalledTimes(2)
  expect(apply).not.toHaveBeenCalled();expect(container.textContent).toContain('Restoring browser')
})


it('keeps Browser close unconfirmed visible without disabling browsing or the original address draft', async () => {
  const unknown = { ...page, retention: { status: 'unknown' as const, reasons: ['close-unconfirmed' as const] } }
  const release = vi.spyOn(api.browser, 'release'), restore = vi.spyOn(api.browser, 'restore')
  const navigate = vi.spyOn(api.browser, 'navigate').mockResolvedValue(undefined)
  const reload = vi.spyOn(api.browser, 'reload').mockResolvedValue(undefined)
  await render(false, unknown)
  const notice = container.querySelector<HTMLElement>('.service-window')
  expect(notice?.getAttribute('role')).toBe('status')
  expect(notice?.textContent).toContain('Browser close unconfirmed')
  expect(notice?.textContent).toContain('This page remains available.')
  expect(notice?.textContent).toContain('reopen this same Browser')
  expect(address().disabled).toBe(false)
  await fill('keep browsing with this draft'); address().setSelectionRange(4, 12)
  await render(false, { ...unknown, title: 'A normal later title' })
  expect(container.querySelector('.service-window')?.textContent).toContain('Browser close unconfirmed')
  expect(address().value).toBe('keep browsing with this draft')
  expect(address().selectionStart).toBe(4); expect(address().selectionEnd).toBe(12)
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Reload"]')!.click())
  expect(reload).toHaveBeenCalledExactlyOnceWith(page.id)
  await act(async () => address().form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  expect(navigate).toHaveBeenCalledOnce()
  expect(release).not.toHaveBeenCalled(); expect(restore).not.toHaveBeenCalled()
  expect(container.textContent).not.toContain('Browser parked')
  await render(false, { ...page, retention: { status: 'retained', reasons: ['beforeunload'] } })
  expect(container.textContent).not.toContain('Browser close unconfirmed')
})


it('does not describe an unconfirmed cold or confirmed released Browser as an available closing page', async () => {
  await render(false, { ...page, retention: { status: 'unknown', reasons: ['document-unconfirmed'] } })
  expect(container.textContent).not.toContain('Browser close unconfirmed')
  await act(async () => root.render(<BrowserPane tab={{ ...page, nativeOwnerReleased: true,
    retention: { status: 'unknown', reasons: ['close-unconfirmed'] }, kind: 'browser', browserId: page.id,
    regionId: 'original-region', workspaceId: 'original-workspace' }} visible={false} />))
  expect(container.textContent).not.toContain('Browser close unconfirmed')
  expect(container.querySelector('.browser-recovery')).toBeNull()
  expect(address().value).toBe(page.url)
  expect(container.querySelector('[aria-label="Retry browser connection"]')).not.toBeNull()
})

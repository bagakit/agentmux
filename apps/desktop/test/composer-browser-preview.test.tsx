// @vitest-environment happy-dom
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { act } from 'react'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import type { AgentMuxBrowserTarget } from '@agentmux/core'
import { BrowserRecoveryPreviewStore } from '../src/main/browser-recovery-preview'
import type { BrowserRecoveryPreview, BrowserRecoveryPreviewReadResult } from '../src/shared/browser-recovery-preview'
import { ComposerBrowserPreview } from '../src/renderer/src/components/ComposerBrowserPreview'
import { api } from '../src/renderer/src/lib/api'
import { composerDOM } from './helpers/composer-dom-fixture'
import { previewVisibility } from './helpers/preview-visibility'

afterEach(() => { vi.unstubAllGlobals() })
const dom = composerDOM()
const page = { id: 'original', source: 'embedded', status: 'ready', workspaceId: 'workspace',
  mode: 'normal', profile: { id: 'profile', label: 'Work' }, url: 'https://preview.example.test/page?private=value',
  navigationId: 'nav-1', title: 'Plan', capabilities: [] } satisfies AgentMuxBrowserTarget
const preview = { scope: { browserId: page.id, workspaceId: page.workspaceId, mode: page.mode, profileId: page.profile.id },
  navigationId: page.navigationId, url: page.url, title: page.title, capturedAt: 1,
  image: { dataUrl: 'data:image/jpeg;base64,/9j/2Q==', width: 320, height: 200 } } satisfies BrowserRecoveryPreview
const show = (target: AgentMuxBrowserTarget) => dom.render(<ComposerBrowserPreview target={target} />)
const thumbnail = () => dom.container.querySelector<HTMLImageElement>('.composer-browser-preview img')
function expectIcon() {
  expect(thumbnail()).toBeNull()
  expect(dom.container.querySelector('.composer-browser-preview svg')).not.toBeNull()
}

it('reads only a visible foreground target from the original store, once despite new title observations', async () => {
  const visibility = previewVisibility(false, false)
  const root = await mkdtemp(join(tmpdir(), 'composer-preview-'))
  const store = new BrowserRecoveryPreviewStore(root)
  onTestFinished(async () => { await store.dispose(); await rm(root, { recursive: true, force: true }) })
  expect(await store.record(preview.scope, preview, () => true)).toEqual({ status: 'recorded' })
  const read = vi.spyOn(api.browser, 'getRecoveryPreview').mockImplementation(id => store.read({ ...preview.scope, browserId: id }))
  const live = [vi.spyOn(api.browser, 'captureInputFrame'), vi.spyOn(api.browser, 'restoreResource'),
    vi.spyOn(api.browser, 'navigate'), vi.spyOn(api.browser, 'create'), vi.spyOn(api.browser, 'listTargets')]
  await show(page)
  expectIcon()
  await act(async () => visibility.viewport(true))
  expect(read).not.toHaveBeenCalled()
  await act(async () => visibility.foreground(true))
  await act(async () => { await read.mock.results[0]!.value })
  expect(thumbnail()?.src).toBe(preview.image.dataUrl)
  for (let i = 0; i < 12; i++) await show({ ...page, title: 'New title ' + i, profile: { ...page.profile } })
  expect(read).toHaveBeenCalledExactlyOnceWith(page.id)
  expect(dom.container.innerHTML).not.toContain(page.url)
  await act(async () => visibility.viewport(false))
  await show({ ...page, navigationId: 'nav-2' })
  expectIcon()
  expect(read).toHaveBeenCalledOnce()
  for (const action of live) expect(action).not.toHaveBeenCalled()
})

it('limits reads to visible rows and releases observers when the options close', async () => {
  const { observers } = previewVisibility(false)
  const read = vi.spyOn(api.browser, 'getRecoveryPreview').mockResolvedValue({ status: 'missing' })
  await dom.render(<>{Array.from({ length: 30 }, (_, i) => <ComposerBrowserPreview key={i} target={{ ...page, id: 'tab-' + i }} />)}</>)
  expect(read).not.toHaveBeenCalled()
  const rows = dom.container.querySelectorAll('.composer-browser-preview')
  await act(async () => {
    for (const i of [4, 5]) {
      const target = rows[i]!
      const observer = observers.find(observer => observer.target === target)!
      observer.callback([{ target, isIntersecting: true } as IntersectionObserverEntry], observer as unknown as IntersectionObserver)
    }
  })
  expect(read.mock.calls).toEqual([['tab-4'], ['tab-5']])
  await dom.render(null)
  expect(observers.some(observer => observer.active)).toBe(false)
})

it('skips external, cold, and unconfirmed targets without borrowing a local Profile', async () => {
  previewVisibility()
  const read = vi.spyOn(api.browser, 'getRecoveryPreview')
  const { profile, ...withoutProfile } = page
  const { navigationId, ...cold } = page
  const navigation = { navigationId, documentUrl: page.url, requestedUrl: page.url, committedNavigationId: null, loading: true, error: null }
  const targets: AgentMuxBrowserTarget[] = [withoutProfile, cold, { ...page, mode: 'private' }, { ...page, workspaceId: null },
    { ...page, status: 'unavailable' }, { ...page, navigation }, { ...page, source: 'external' }, { ...page, source: 'standalone' },
    { ...page, navigation: { ...navigation, committedNavigationId: navigationId, error: 'failed' } }]
  for (const target of targets) { await show(target); expectIcon() }
  expect(read).not.toHaveBeenCalled()
})

it.each(['browser', 'workspace', 'mode', 'profile', 'url', 'navigation', 'remote image'])('rejects a mismatched %s preview', async field => {
  previewVisibility()
  const other: BrowserRecoveryPreview = structuredClone(preview)
  if (field === 'browser') other.scope.browserId = 'other'
  if (field === 'workspace') other.scope.workspaceId = 'other'
  if (field === 'mode') other.scope = { ...other.scope, mode: 'private', profileId: null }
  if (field === 'profile' && other.scope.mode === 'normal') other.scope.profileId = 'other'
  if (field === 'url') other.url += '&another=page'
  if (field === 'navigation') other.navigationId = 'older-document'
  if (field === 'remote image') other.image.dataUrl = page.url
  const read = vi.spyOn(api.browser, 'getRecoveryPreview').mockResolvedValue({ status: 'available', preview: other })
  await show(page)
  expect(read).toHaveBeenCalledOnce()
  expectIcon()
})

it('withdraws the previous image on navigation and ignores late reads after a switch or hiding', async () => {
  const visibility = previewVisibility()
  let finish!: (result: BrowserRecoveryPreviewReadResult) => void
  const read = vi.spyOn(api.browser, 'getRecoveryPreview').mockResolvedValueOnce({ status: 'available', preview })
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  await show(page)
  expect(thumbnail()?.src).toBe(preview.image.dataUrl)
  await show({ ...page, navigationId: 'nav-2' })
  expectIcon()
  const { profile, ...identity } = page
  const privatePreview: BrowserRecoveryPreview = { ...preview, scope: { ...preview.scope, mode: 'private', profileId: null },
    image: { ...preview.image, dataUrl: 'data:image/jpeg;base64,/9gB/9k=' } }
  read.mockResolvedValueOnce({ status: 'available', preview: privatePreview })
  await show({ ...identity, mode: 'private' })
  expect(thumbnail()?.src).toBe(privatePreview.image.dataUrl)
  await act(async () => finish({ status: 'available', preview: { ...preview, navigationId: 'nav-2' } }))
  expect(thumbnail()?.src).toBe(privatePreview.image.dataUrl)
  read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  await show(page)
  await act(async () => visibility.foreground(false))
  await act(async () => finish({ status: 'available', preview }))
  expectIcon()
})

it('keeps the icon and the choice usable when the stored image is missing, unreadable or broken', async () => {
  previewVisibility()
  const read = vi.spyOn(api.browser, 'getRecoveryPreview').mockResolvedValueOnce({ status: 'missing' })
    .mockResolvedValueOnce({ status: 'unavailable' }).mockRejectedValueOnce(new Error('unavailable'))
    .mockResolvedValueOnce({ status: 'available', preview })
  const choose = vi.fn()
  for (const id of ['missing', 'unavailable', 'error', page.id]) {
    await dom.render(<button onClick={choose}><ComposerBrowserPreview target={{ ...page, id }} />Plan</button>)
    if (id === page.id) await act(async () => { thumbnail()!.dispatchEvent(new Event('error')) })
    expectIcon()
    await dom.click('button')
  }
  expect(read).toHaveBeenCalledTimes(4)
  expect(choose).toHaveBeenCalledTimes(4)
})

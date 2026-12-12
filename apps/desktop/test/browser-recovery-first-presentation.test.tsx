// @vitest-environment happy-dom
import { act, Profiler, useLayoutEffect, type ComponentProps } from 'react'
import { appendFileSync } from 'node:fs'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createClientUiRoot } from './helpers/client-ui-render'
import { previewFrame, previewMedia } from './helpers/browser-preview-media'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { BrowserPane } from '../src/renderer/src/components/BrowserPane'
import { BrowserRecoverySurface } from '../src/renderer/src/components/BrowserRecoverySurface'
import type { WorkbenchBrowserPresentation } from '../src/renderer/src/components/BrowserPresentationStage'
import type { BrowserSnapshot } from '../src/shared/contracts'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'

const initial = useAppStore.getState()
let container: HTMLDivElement, root: ReturnType<typeof createClientUiRoot>, page: BrowserSnapshot
let firstCommitFacts: boolean[]
function record(value: unknown): void {
  if (process.env.BROWSER_RECOVERY_FACTS) appendFileSync(process.env.BROWSER_RECOVERY_FACTS, JSON.stringify(value) + '\n')
}
function Frame({ visible, released, aliasVisible }: { visible: boolean; released: boolean; aliasVisible?: boolean }) {
  const presentations: WorkbenchBrowserPresentation[] | undefined = aliasVisible === undefined ? undefined : [{
    occurrence: { presentationId: 'original-occurrence', location: { displayWorkspaceId: 'workspace', groupId: 'group', tabId: 'tab', regionId: 'region' } },
    stageHostId: 'original-stage', visible: aliasVisible, active: true, yieldToFocusRing: false,
    target: { hostId: 'original-stage', active: true, visible: aliasVisible, surface: 'survey' }
  }]
  useLayoutEffect(() => {
    if (visible || aliasVisible) firstCommitFacts.push(Boolean(container.querySelector('.browser-recovery')))
  })
  return <BrowserPane tab={{ ...page, kind: 'browser', browserId: page.id, regionId: 'region', workspaceId: 'workspace' }}
    visible={visible} released={released} {...(presentations ? { presentations } : {})} />
}
function render(visible: boolean, released = true, aliasVisible?: boolean) {
  return act(async () => root.render(<Frame visible={visible} released={released} {...(aliasVisible === undefined ? {} : { aliasVisible })} />))
}
function address(): HTMLInputElement {
  const input = container.querySelector<HTMLInputElement>('input[aria-label="Browser address"]')
  expect(input).not.toBeNull()
  return input!
}
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  page = await api.browser.create('original-browser', 'https://recovery.example.invalid/original', 'workspace')
  page = { ...page, error: 'Original recovery diagnostic', title: 'Original page' }
  const config = await api.config.get()
  useAppStore.setState({ ...initial, config, toolsOpen: false }, true)
  container = document.createElement('div')
  document.body.append(container)
  root = createClientUiRoot(container)
  firstCommitFacts = []
  vi.spyOn(api.browser, 'setAnnotationMarkers').mockResolvedValue(undefined)
  vi.spyOn(api.browser, 'cancelElementSelection').mockResolvedValue(undefined)
  vi.spyOn(api.browser, 'release').mockImplementation(async (browserId, navigationId) => ({
    browserId, navigationId, status: 'released', reasons: []
  }))
  vi.spyOn(api.browser, 'restore').mockImplementation(() => new Promise<BrowserSnapshot>(() => {}))
  vi.spyOn(api.browser, 'registerPresentation').mockResolvedValue({ leaseId: 'original-lease' })
  vi.spyOn(api.browser, 'updatePresentation').mockResolvedValue(undefined)
  vi.spyOn(api.browser, 'removePresentation').mockResolvedValue(undefined)
  vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  useAppStore.setState(initial, true)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.getElementById('agentmux-window-overlay-host')?.remove()
})

it('releases an unseen Browser without mounting recovery chrome or creating a presentation', async () => {
  await render(false)
  expect(api.browser.release).toHaveBeenCalledExactlyOnceWith(page.id, page.navigationId)
  expect(api.browser.restore).not.toHaveBeenCalled()
  expect(container.querySelector('.browser-surface')).not.toBeNull()
  expect(container.querySelector('.browser-stage')).not.toBeNull()
  expect(address().value).toBe(page.url)
  expect(api.browser.registerPresentation).not.toHaveBeenCalled()
  expect(api.browser.updatePresentation).not.toHaveBeenCalled()
  const initialRecoveryDOM = container.querySelectorAll('.browser-recovery').length
  record({ case: 'unseen-recovery', initialRecoveryDOM, originalRelease: true, originalAddressAndStage: true, noUnownedGeometry: true })
  expect(initialRecoveryDOM, 'Only unseen recovery chrome waits; its Browser resource consumers must still execute').toBe(0)
})

it('does not park a replacement owner when the old release arrives on the same navigation', async () => {
  page = { ...page, presentationOwnerId: 'original', error: null }
  let finish!: () => void
  vi.mocked(api.browser.release).mockImplementationOnce((browserId, navigationId) => new Promise(resolve => {
    finish = () => resolve({ browserId, navigationId, status: 'released', reasons: [] })
  }))
  await render(false)
  expect(api.browser.release).toHaveBeenCalledOnce()
  page = { ...page, presentationOwnerId: 'replacement' }
  await render(true, false)
  await act(async () => finish())
  expect(api.browser.restore).not.toHaveBeenCalled()
  expect(container.querySelector('.browser-recovery')).toBeNull()
})

it('shows in the first visible layout commit and preserves recovery state, address DOM and pending restore across warm hiding', async () => {
  await render(false)
  const input = address(), stage = container.querySelector('.browser-stage')
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Preserved address draft 中文')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  input.setSelectionRange(3, 8)
  await render(true)
  expect(firstCommitFacts[0], 'The first visible parent layout commit must already contain the original recovery controls').toBe(true)
  const recovery = container.querySelector('.browser-recovery')!
  expect(recovery).not.toBeNull()
  expect(container.querySelector('.browser-stage')).toBe(stage)
  expect(address()).toBe(input)
  expect(input.value).toBe('Preserved address draft 中文')
  expect(input.selectionStart).toBe(3)
  expect(input.selectionEnd).toBe(8)
  const details = recovery.querySelector('details')!
  details.open = true
  await act(async () => recovery.querySelector<HTMLButtonElement>('[aria-label="Copy page address"]')!.click())
  expect(api.ui.writeClipboardText).toHaveBeenCalledExactlyOnceWith(page.url)
  expect(recovery.textContent).toContain('Address copied')
  await render(false)
  expect(container.querySelector('.browser-recovery'), 'Visited recovery DOM must remain mounted while hidden').toBe(recovery)
  expect(details.open).toBe(true)
  expect(recovery.textContent).toContain('Address copied')
  await render(true)
  expect(container.querySelector('.browser-recovery')).toBe(recovery)
  expect(details.open).toBe(true)
  expect(address()).toBe(input)
  await render(true, false)
  expect(api.browser.restore).toHaveBeenCalledExactlyOnceWith(page.id, {
    workspaceId: 'workspace', profileId: page.profileId, mode: page.mode, viewport: page.viewport
  })
  await render(false, false)
  await render(true, false)
  expect(api.browser.restore).toHaveBeenCalledTimes(1)
  expect(container.querySelector('.browser-recovery')).toBe(recovery)
  expect(address()).toBe(input)
  expect(input.value).toBe('Preserved address draft 中文')
  expect(input.selectionStart).toBe(3)
  expect(input.selectionEnd).toBe(8)
  expect(details.open).toBe(true)
  expect(recovery.textContent).toContain('Address copied')
  record({ case: 'first-show-and-warm-state', firstVisibleLayout: firstCommitFacts[0], sameRecoveryDOM: true,
    detailsAndCopyFeedbackWarm: true, sameAddressAndStageDOM: true, originalDraftSelection: true, exactPendingRestoreWarm: true })
})

it('shows recovery in the first synchronous placement commit of a cold Survey alias', async () => {
  const commits: { phase: string; recovery: boolean }[] = []
  // StableWorkbenchView mounts parked, then confirms its actual slot in a layout effect.
  await act(async () => root.render(<Profiler id="cold-alias" onRender={(_, phase) => {
    commits.push({ phase, recovery: Boolean(container.querySelector('[data-browser-presentation-id="original-occurrence"] .browser-recovery')) })
  }}><Frame visible={false} released={false} aliasVisible /></Profiler>))
  expect(commits.slice(0, 2)).toEqual([
    { phase: 'mount', recovery: false },
    { phase: 'nested-update', recovery: true }
  ])
  expect(api.browser.registerPresentation).not.toHaveBeenCalled()
})

it('uses the visible alias in its first visible layout and retains the same Stage and lease after recovery', async () => {
  await render(false, false, false)
  const stage = container.querySelector<HTMLElement>('[data-browser-presentation-id="original-occurrence"]')!
  expect(stage).not.toBeNull()
  expect(container.querySelector('.browser-recovery')).toBeNull()
  const bounds = { x: 20, y: 60, width: 640, height: 320 }
  vi.spyOn(stage, 'getBoundingClientRect').mockReturnValue(DOMRect.fromRect(bounds))
  await render(false, false, true)
  expect(firstCommitFacts[0], 'A visible alias must not inherit the original owner false visibility').toBe(true)
  expect(stage.querySelector('.browser-recovery')).not.toBeNull()
  expect(api.browser.registerPresentation).not.toHaveBeenCalled()

  page = { ...page, error: null }
  await render(false, false, true)
  expect(stage.querySelector('.browser-recovery')).toBeNull()
  expect(api.browser.registerPresentation).toHaveBeenCalledExactlyOnceWith({ browserId: page.id,
    occurrence: { presentationId: 'original-occurrence', surface: 'survey',
      location: { displayWorkspaceId: 'workspace', groupId: 'group', tabId: 'tab', regionId: 'region' } },
    geometry: { visible: true, bounds } })
  await render(false, false, false)
  expect(api.browser.updatePresentation).toHaveBeenLastCalledWith('original-lease', { visible: false })
  await render(false, false, true)
  expect(api.browser.updatePresentation).toHaveBeenLastCalledWith('original-lease', { visible: true, bounds })
  expect(container.querySelector('[data-browser-presentation-id="original-occurrence"]')).toBe(stage)
  expect(api.browser.registerPresentation).toHaveBeenCalledTimes(1)
  expect(api.browser.removePresentation).not.toHaveBeenCalled()
  expect(api.browser.release).not.toHaveBeenCalled()
  record({ case: 'actual-alias-and-lease', firstAliasLayout: firstCommitFacts[0], nonemptyLeaseRegistration: true,
    originalOccurrence: true, sameStageDOM: true, noLeaseRestartOrRemoval: true, actualHiddenGeometryUpdate: true })
})

it('restores the retained Stage and address draft after the original native owner is lost', async () => {
  const primaryStage: WorkbenchBrowserPresentation = {
    occurrence: { presentationId: 'original-occurrence', location: { displayWorkspaceId: 'workspace', groupId: 'group', tabId: 'tab', regionId: 'region' } },
    stageHostId: 'original-stage', visible: true, active: true, yieldToFocusRing: false,
    target: { hostId: 'original-stage', active: true, visible: true, surface: 'space' }
  }
  page = { ...page, error: null, presentationOwnerId: 'owner-A' }
  const tab = createWorkbenchTab('tab', { ...page, kind: 'browser', workspaceId: 'workspace', browserId: page.id, regionId: 'region' })
  useAppStore.setState({ tabs: { tab } })
  function LivePane() {
    const browser = useAppStore(state => state.tabs.tab!.regions.region!)
    return browser.kind === 'browser' ? <BrowserPane tab={browser} primaryStage={primaryStage} visible /> : null
  }
  const register = vi.mocked(api.browser.registerPresentation).mockImplementation(async input => ({ leaseId: 'lease-' + input.presentationOwnerId }))
  const activate = vi.spyOn(api.browser, 'activatePresentation').mockResolvedValue({ outcome: 'selected' })
  vi.spyOn(api.browser, 'armPresentationCapture').mockImplementation(async leaseId => ({ captureId: 'capture-' + leaseId, browserId: page.id }))
  const ack = vi.spyOn(api.browser, 'ackPresentationCapture').mockResolvedValue(undefined)
  vi.mocked(api.browser.restore).mockResolvedValue({ ...page, navigationId: 'new-document', presentationOwnerId: 'owner-B' })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 60, 640, 320))
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (this: HTMLMediaElement) { previewFrame(this); return Promise.resolve() })
  const old = previewMedia('original-track'), fresh = previewMedia('restored-track')
  const capture = vi.fn().mockResolvedValueOnce(old.stream).mockResolvedValueOnce(fresh.stream)
  const previousMedia = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices')
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getDisplayMedia: capture } })
  try {
    await act(async () => root.render(<LivePane />))
    const stage = container.querySelector('[data-browser-presentation-id="original-occurrence"]')
    expect(stage?.querySelector('video')?.srcObject).toBe(old.stream)
    const input = address()
    await act(async () => {
      input.focus()
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Original address draft')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      input.setSelectionRange(4, 8)
    })
    const { applyBrowserEvent } = useAppStore.getState()
    vi.mocked(api.browser.updatePresentation).mockClear()
    await act(async () => applyBrowserEvent({ type: 'unavailable', id: page.id, error: 'Original native page was destroyed' }))
    expect(api.browser.restore).toHaveBeenCalledTimes(1)
    expect(register.mock.calls.map(([input]) => input.presentationOwnerId)).toEqual(['owner-A', 'owner-B'])
    expect(activate.mock.calls).toEqual(['lease-owner-A', 'lease-owner-B'].map(id => [id, { kind: 'select', focus: 'preserve' }]))
    expect(old.track.stop).toHaveBeenCalledTimes(1)
    expect(api.browser.removePresentation).not.toHaveBeenCalled()
    expect(vi.mocked(api.browser.updatePresentation).mock.calls.map(([id]) => id)).toEqual(['lease-owner-B'])
    expect(ack).not.toHaveBeenCalledWith('capture-lease-owner-A', expect.objectContaining({ outcome: 'stopped' }))
    expect(container.querySelector('[data-browser-presentation-id="original-occurrence"]')).toBe(stage)
    expect(stage?.querySelector('video')?.srcObject).toBe(fresh.stream)
    expect(ack).toHaveBeenCalledWith('capture-lease-owner-B', { outcome: 'presented', trackIds: ['restored-track'] })
    expect(address()).toBe(input)
    expect(input.value).toBe('Original address draft')
    expect([input.selectionStart, input.selectionEnd]).toEqual([4, 8])
    expect(document.activeElement).toBe(input)
  } finally {
    if (previousMedia) Object.defineProperty(navigator, 'mediaDevices', previousMedia)
    else Reflect.deleteProperty(navigator, 'mediaDevices')
  }
})

it.each(['same', 'new'])('accepts a live Main update before its restore receipt with the %s navigation and restores only once', async navigation => {
  const confirmation = vi.fn()
  const tab = createWorkbenchTab('tab', { ...page, kind: 'browser', workspaceId: 'workspace', browserId: page.id,
    regionId: 'region', error: null, presentationOwnerId: 'original-owner' })
  useAppStore.setState({ tabs: { tab } })
  function LivePane() {
    const browser = useAppStore(state => state.tabs.tab!.regions.region!)
    return browser.kind === 'browser' ? <BrowserPane tab={browser} visible onControlConfirmation={confirmation} /> : null
  }
  const { applyBrowserEvent } = useAppStore.getState()
  let finish!: (value: BrowserSnapshot) => void
  vi.mocked(api.browser.restore).mockReturnValue(new Promise<BrowserSnapshot>(resolve => { finish = resolve }))
  await act(async () => root.render(<LivePane />))
  expect(api.browser.restore).not.toHaveBeenCalled()
  await act(async () => applyBrowserEvent({ type: 'released', id: page.id, navigationId: page.navigationId }))
  expect(api.browser.restore).toHaveBeenCalledTimes(1)
  expect(confirmation.mock.calls).toEqual([['region', true]])
  const live = { ...page, presentationOwnerId: 'new-owner', navigationId: navigation === 'same' ? page.navigationId : 'live-navigation', error: null }
  await act(async () => applyBrowserEvent({ type: 'updated', browser: live }))
  expect(api.browser.restore).toHaveBeenCalledTimes(1)
  expect(confirmation.mock.calls).toEqual([['region', true], ['region', false]])
  expect(container.querySelector('.browser-recovery')).toBeNull()
  await act(async () => finish(page))
  expect(useAppStore.getState().tabs.tab!.regions.region).toMatchObject(live)
  expect(container.querySelector('.browser-recovery')).toBeNull()
  expect(api.browser.restore).toHaveBeenCalledTimes(1)
  expect(confirmation.mock.calls).toEqual([['region', true], ['region', false]])
})

it('keeps the default caller eager and preserves both local failed-image states with its visited DOM', async () => {
  const props: ComponentProps<typeof BrowserRecoverySurface> = {
    url: page.url, title: page.title, heading: 'Browser parked', description: 'Original page is retained', error: page.error,
    faviconDataUrl: 'data:image/png;base64,AA==', busy: false,
    preview: { status: 'available', preview: {
      scope: { browserId: page.id, workspaceId: 'workspace', mode: 'normal', profileId: 'default' },
      url: page.url, title: 'Previous page', navigationId: page.navigationId, capturedAt: 1,
      image: { dataUrl: 'data:image/jpeg;base64,AA==', width: 120, height: 80 }
    } },
    onCopy: async text => { await api.ui.writeClipboardText(text); return true }, onEditAddress: vi.fn(), onRetry: vi.fn()
  }
  await act(async () => root.render(<BrowserRecoverySurface {...props} />))
  const recovery = container.querySelector('.browser-recovery')
  expect(recovery, 'Omitted visibility must preserve the previous eager surface contract').not.toBeNull()
  const images = [...container.querySelectorAll('img')]
  expect(images).toHaveLength(2)
  await act(async () => { for (const image of images) image.dispatchEvent(new Event('error')) })
  expect(container.querySelectorAll('img')).toHaveLength(0)
  expect(container.textContent).toContain('The previous preview could not be displayed')
  await act(async () => root.render(<BrowserRecoverySurface {...props} visible={false} />))
  expect(container.querySelector('.browser-recovery')).toBe(recovery)
  await act(async () => root.render(<BrowserRecoverySurface {...props} visible />))
  expect(container.querySelector('.browser-recovery')).toBe(recovery)
  expect(container.querySelectorAll('img')).toHaveLength(0)
  expect(container.textContent).toContain('The previous preview could not be displayed')
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Copy page address"]')!.click())
  expect(api.ui.writeClipboardText).toHaveBeenCalledExactlyOnceWith(page.url)
  await act(async () => [...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Edit address')!.click())
  expect(props.onEditAddress).toHaveBeenCalledOnce()
  record({ case: 'default-and-failed-images', omittedVisibilityEager: true, twoRealImagesFailed: true,
    bothFailedImageStatesWarm: true, sameRecoveryDOM: true, originalCopyAndEditControls: true })
})

// @vitest-environment happy-dom
import { act, type ReactNode } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { previewMedia } from './helpers/browser-preview-media'
import { createClientUiRoot } from './helpers/client-ui-render'
import { BrowserPresentationStage, useBrowserPresentationCapture, type BrowserStagePresentation } from '../src/renderer/src/components/BrowserPresentationStage'
import { StableWorkbenchView } from '../src/renderer/src/components/StableWorkbenchView'
import { WorkbenchSlot } from '../src/renderer/src/components/WorkbenchSlot'

const browser = vi.hoisted(() => ({
  registerPresentation: vi.fn(async () => ({ leaseId: 'lease' })),
  activatePresentation: vi.fn(async () => ({ outcome: 'selected' })),
  updatePresentation: vi.fn(async () => {}), removePresentation: vi.fn(async () => {}),
  armPresentationCapture: vi.fn(async () => ({ captureId: 'capture', browserId: 'page' })),
  ackPresentationCapture: vi.fn(async () => {}), onPresentationEvent: () => () => {}
}))
vi.mock('../src/renderer/src/lib/api', () => ({ api: { browser, ui: { getZoomFactor: () => 1 } } }))
vi.mock('../src/renderer/src/store', async () => {
  const { create } = await import('zustand')
  return { useAppStore: create(() => ({ noticeReadReceipts: {} })), currentCoreSpatialGraph: () => null }
})
vi.mock('../src/renderer/src/components/SpatialWindowGrip', () => ({ SpatialWindowGrip: () => null }))
vi.mock('../src/renderer/src/components/WorkbenchWindowPlaceholder', () => ({ WorkbenchWindowPlaceholder: () => null }))
vi.mock('../src/renderer/src/lib/workbench-windows', () => ({ returnWorkbenchWindow: vi.fn() }))
vi.mock('../src/renderer/src/components/DesktopClientUiProvider', () => ({ DesktopClientUiProvider: ({ children }: { children: ReactNode }) => children }))
vi.mock('../src/renderer/src/lib/mote-presentation-context', () => ({ MotePresentationContext: ({ children }: { children: ReactNode }) => children }))

const presentation: BrowserStagePresentation = {
  occurrence: { presentationId: 'occurrence', location: {
    displayWorkspaceId: 'workspace', groupId: 'group', tabId: 'tab', regionId: 'region'
  } },
  stageHostId: 'inner', visible: true, active: true, yieldToFocusRing: false,
  target: { hostId: 'outer', surface: 'space', active: true }
}
function Page() {
  const media = useBrowserPresentationCapture('page')
  return <BrowserPresentationStage browserId="page" navigationId="navigation" presentation={presentation}
    inputSelected blocked={false} media={media} />
}

let root: ReturnType<typeof createClientUiRoot>, container: HTMLDivElement, y: number
let preview: ReturnType<typeof previewMedia>
beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  preview = previewMedia()
  vi.stubGlobal('navigator', { mediaDevices: { getDisplayMedia: async () => preview.stream } })
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
  // Parking keeps a positive rectangle. A scroll changes position alone, never size.
  y = 40
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => new DOMRect(10, y, 640, 320))
  container = document.createElement('div')
  document.body.append(container)
  root = createClientUiRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

// The inner slot and requested presentation stay constant across outer slot changes.
async function render(generation?: number, siblings?: ReactNode) {
  await act(async () => root.render(<>
    <WorkbenchSlot id={generation === undefined ? undefined : 'outer'} generation={generation} style={{ overflow: 'auto' }} />
    <StableWorkbenchView homeId="home" targetId="outer" active visible retainedRegionId={null}>
      <WorkbenchSlot id="inner" />
      <StableWorkbenchView kind="region" homeId="region-home" targetId="inner" active visible retainedRegionId="region">
        <Page />
      </StableWorkbenchView>
    </StableWorkbenchView>
    {siblings}
  </>))
  await act(async () => { await vi.advanceTimersByTimeAsync(0) })
  return container.querySelector<HTMLElement>('#inner [data-native-browser-stage="page"]')!
}

it('parks a measurable nested page until its outer slot exists and resumes the same lease', async () => {
  const stage = await render()
  expect(stage.isConnected).toBe(true)
  expect(stage.getBoundingClientRect().width).toBeGreaterThan(0)
  expect(stage.closest('#outer')).toBeNull()
  expect(browser.registerPresentation).not.toHaveBeenCalled()
  expect(browser.activatePresentation).not.toHaveBeenCalled()
  expect(browser.armPresentationCapture).not.toHaveBeenCalled()

  expect(await render(1)).toBe(stage)
  expect(stage.closest('#outer')).not.toBeNull()
  expect(browser.activatePresentation.mock.calls).toEqual([['lease', { kind: 'select', focus: 'preserve' }]])
  expect(browser.armPresentationCapture).toHaveBeenCalledOnce()
  // The capture owner has not revoked the shared stream. Only this receiver departs.
  const receiver = stage.querySelector('video')!
  expect(receiver.srcObject).toBe(preview.stream)
  expect(await render()).toBe(stage)
  expect(browser.updatePresentation).toHaveBeenLastCalledWith('lease', { visible: false })
  expect(receiver.srcObject).toBeNull()
  expect(preview.track.stop).not.toHaveBeenCalled()

  y += 12
  expect(await render(2)).toBe(stage)
  expect(stage.querySelector('video')?.srcObject).toBe(preview.stream)
  expect(browser.armPresentationCapture).toHaveBeenCalledOnce()
  expect(browser.updatePresentation).toHaveBeenLastCalledWith('lease', { visible: true, bounds: { x: 10, y, width: 640, height: 320 } })
  expect(browser.registerPresentation).toHaveBeenCalledOnce()
  expect(browser.removePresentation).not.toHaveBeenCalled()
})

it('moves native geometry observation to the replacement scroll parent even when its address and size stay unchanged', async () => {
  const stage = await render(1)
  const first = stage.closest('#outer')!
  async function scroll(parent: Element) {
    browser.updatePresentation.mockClear()
    y += 12
    await act(async () => { parent.dispatchEvent(new Event('scroll')) })
  }
  await scroll(first)
  expect(browser.updatePresentation).toHaveBeenCalledOnce()
  expect(await render(2)).toBe(stage)
  const second = stage.closest('#outer')!
  expect(second).not.toBe(first)
  expect(first.isConnected).toBe(false)
  await scroll(second)
  expect(browser.updatePresentation.mock.calls).toEqual([['lease', { visible: true, bounds: { x: 10, y, width: 640, height: 320 } }]])
  const measure = vi.spyOn(stage, 'getBoundingClientRect')
  await scroll(first)
  expect(browser.updatePresentation).not.toHaveBeenCalled()
  expect(measure).not.toHaveBeenCalled()
  expect(browser.registerPresentation).toHaveBeenCalledOnce()
  expect(browser.activatePresentation).toHaveBeenCalledOnce()
  expect(browser.removePresentation).not.toHaveBeenCalled()
})

it('does no page measurement or listener work when sibling workspaces replace their slots', async () => {
  const siblings = (generation: number) => Array.from({ length: 32 }, (_, index) => {
    const id = 'peer-' + index
    return <div key={id}>
      <WorkbenchSlot id={id} generation={generation} />
      <StableWorkbenchView homeId={id} targetId={null} active visible retainedRegionId={null}>
        <span data-peer={id} />
      </StableWorkbenchView>
    </div>
  })
  const stage = await render(1, siblings(1))
  const peers = [...container.querySelectorAll('[data-peer]')]
  expect(peers).toHaveLength(32)
  const slots = peers.map(peer => peer.closest('#' + peer.getAttribute('data-peer'))!)
  const measure = vi.spyOn(stage, 'getBoundingClientRect')
  const attach = vi.spyOn(stage.closest('#outer')!, 'addEventListener')
  browser.updatePresentation.mockClear()
  expect(await render(1, siblings(2))).toBe(stage)
  for (const [i, slot] of slots.entries()) {
    expect(slot.isConnected).toBe(false)
    expect(container.querySelector('#' + slot.id)?.contains(peers[i]!)).toBe(true)
  }
  expect(measure).not.toHaveBeenCalled()
  expect(attach).not.toHaveBeenCalled()
  expect(browser.updatePresentation).not.toHaveBeenCalled()
  expect(browser.registerPresentation).toHaveBeenCalledOnce()
  expect(browser.activatePresentation).toHaveBeenCalledOnce()
})

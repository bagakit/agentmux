import { showCaptureNotice } from './app-capture-notice.js'
import { nativeImage, type BrowserWindow, type WebContentsView } from 'electron'
import { AgentMuxError, APP_CAPTURE_LIMITS, isDesktopSurface, requiresAppPagePermission, parseAppScrollRequest, parseAppCaptureFrame, parseAppCaptureTarget,
  type AppScrollRequest, type AppScrollResult, type AppCaptureContext, type AppCaptureFrame, type AppCaptureRect, type AppCaptureTarget } from '@agentmux/core/control'
import { measurePage, presentationCode, type Page } from './app-page-content.js'
import { appScrollCode } from './app-page-scroll.js'
import type { NotificationDelivery } from './agent-notifier.js'
import type { WorkbenchWindows } from './workbench-windows.js'
import type { BrowserViewManager } from './browser-view-manager.js'

type Layer = { view: WebContentsView; bounds: AppCaptureRect; browserId: string | null; navigationId?: string }
type Settings = { personal: boolean; epoch: number }
type Announce = (notice: { title: string; body: string }) => Promise<NotificationDelivery>
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
const intersects = (a: AppCaptureRect, b: AppCaptureRect) => a.x < b.x + b.width && a.y < b.y + b.height && a.x + a.width > b.x && a.y + a.height > b.y
function unavailable(message: string): never { throw new AgentMuxError(message + ' Original workfaces, input and Agents remain available.', 'APP_CAPTURE_UNAVAILABLE') }
function frameChanged(message: string): never { throw new AgentMuxError(message + ' This frame was discarded; the original document remains available for a new observation.', 'APP_CAPTURE_FRAME_CHANGED') }

/** Owns page presentation checks. Pixel reads and relative scrolls keep focus and input. */
export class AppCaptureSource {
  constructor(private readonly windows: Pick<WorkbenchWindows, 'windowForDocument'>,
    private readonly browsers: Pick<BrowserViewManager, 'captureWorkbenchViews'>,
    private readonly announce: Announce) {}

  private layers(window: BrowserWindow): Layer[] {
    const browsers = new Map(this.browsers.captureWorkbenchViews(window).map(entry => [entry.view, entry]))
    // The Browser's own input barrier is a hit-test surface, not a page.
    // It may have no composited frame. Keep it attached and exclude only its exact native identity.
    const shields = new Set([...browsers.values()].flatMap(entry => entry.inputShield ? [entry.inputShield] : []))
    return window.contentView.children.flatMap(child => {
      const view = child as WebContentsView
      if (shields.has(view) || !('webContents' in view) || view.webContents === window.webContents || view.webContents.isDestroyed() || !view.getVisible()) return []
      const bounds = view.getBounds()
      if (bounds.width <= 0 || bounds.height <= 0) return []
      const browser = browsers.get(view)
      return [{ view, bounds, browserId: browser?.browserId ?? null, ...(browser ? { navigationId: browser.navigationId } : {}) }]
    })
  }

  private async crop(window: BrowserWindow, target: AppCaptureTarget): Promise<AppCaptureRect> {
    const [width, height] = window.getContentSize()
    if (!target.region) return { x: 0, y: 0, width: width!, height: height! }
    const r = target.region, reference = `primary:${JSON.stringify([r.displayWorkspaceId, r.groupId, r.tabId, r.regionId])}`
    // StableWorkbenchView publishes this exact original occurrence identity. No display
    // prose, selectors supplied by a caller, or screen coordinates establish a target.
    const code = `(() => {
      const matches = [...document.querySelectorAll('[data-workbench-region-reference]')]
        .filter(e => e.dataset.workbenchRegionReference === ${JSON.stringify(reference)} &&
          !e.closest('[hidden], [inert]') && e.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}));
      if (matches.length !== 1) return null;
      const r = matches[0].getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0 || r.left < 0 || r.top < 0 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1) return null;
      return {x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height)};
    })()`
    const crop = await window.webContents.executeJavaScriptInIsolatedWorld(998, [{ code }]) as AppCaptureRect | null
    if (!crop || crop.width <= 0 || crop.height <= 0 || crop.x + crop.width > width! || crop.y + crop.height > height!) {
      unavailable('The exact Region occurrence is not currently presented in this document; navigate it explicitly, then capture again.')
    }
    return crop
  }

  private async presentation(window: BrowserWindow, target: AppCaptureTarget, context: AppCaptureContext,
    action: 'capture' | 'scroll' = 'capture'): Promise<[Page | null, Settings | null]> {
    if (this.windows.windowForDocument(target) !== window || window.isDestroyed() || window.webContents.isDestroyed() ||
        window.isMinimized() || !window.isVisible()) {
      unavailable('The original window is hidden, minimized or unavailable; its current pixels are unconfirmed.')
    }
    const code = presentationCode(action === 'scroll' || !!context.authorizedPage)
    const receipt = await window.webContents.executeJavaScriptInIsolatedWorld(998, [{ code }]) as [Page | null, Settings | null] | 'painting'
    if (receipt === 'painting') frameChanged('The page is still being presented.')
    if (!Array.isArray(receipt) || receipt.length !== 2) unavailable('The page receipt is unconfirmed.')
    const [page, settings] = receipt
    if (page !== null && (!page || !isDesktopSurface(page.surface) || typeof page.ready !== 'boolean' ||
          typeof page.settings !== 'boolean' || !Number.isSafeInteger(page.epoch) || page.epoch <= 0) ||
        settings !== null && (!settings || typeof settings.personal !== 'boolean' || !Number.isSafeInteger(settings.epoch) || settings.epoch <= 0)) {
      unavailable('The page identity or its access boundary is unconfirmed.')
    }
    if (target.surface && (!page?.ready || page.surface !== target.surface)) {
      unavailable('The requested surface is not presented here. Check app inspect or navigate explicitly before retrying.')
    }
    if (target.region && page && !page.ready) {
      unavailable('The original Region is covered or not ready. Check app inspect before retrying.')
    }
    // Detached Tab/Region, Survey and Recall windows do not mount the main App or its personal Settings.
    if ((this.windows.windowForDocument() === window && !page) ||
        Boolean(page?.settings) !== Boolean(settings) || (page?.settings && page.ready)) {
      unavailable('The main page is not confirmed. Check app inspect before retrying.')
    }
    const grant = context.authorizedPage
    if (grant && (grant.action !== action || context.actor.kind !== 'agent' || context.actor.id !== grant.agentSessionId || !context.assertCurrent ||
        grant.windowId !== target.windowId || grant.documentGeneration !== target.documentGeneration ||
        grant.surface !== target.surface || !page?.ready || page.surface !== grant.surface || settings ||
        this.windows.windowForDocument() !== window || this.layers(window).length)) {
      throw new AgentMuxError('The requested page is covered, changed or unconfirmed. No private frame was retained.', 'CONTROL_PERMISSION_DENIED')
    }
    if ((action === 'scroll' || requiresAppPagePermission(page?.surface) || settings?.personal) && !grant &&
        (context.actor.kind !== 'user' || !context.originalLocalUser)) {
      throw new AgentMuxError('Use the exact page surface, window and document for a page action. Only the original local user can capture personal settings or the whole private window. No private frame was retained.', 'CONTROL_PERMISSION_DENIED')
    }
    await context.assertCurrent?.()
    if (this.windows.windowForDocument(target) !== window) unavailable('The observed window document changed.')
    return [page, settings]
  }

  async scroll(raw: AppScrollRequest, context: AppCaptureContext): Promise<AppScrollResult> {
    const input = parseAppScrollRequest(raw)
    const { windowId, documentGeneration, surface } = input
    const target = { windowId, documentGeneration, surface }
    context.signal?.throwIfAborted()
    const window = this.windows.windowForDocument(target)
    const [page, settings] = await this.presentation(window, target, context, 'scroll')
    context.signal?.throwIfAborted()
    if (!page?.ready || settings || window !== this.windows.windowForDocument() ||
        window.isMinimized() || !window.isVisible() || this.layers(window).length) {
      throw new AgentMuxError('The original main page is hidden or covered. Show it before scrolling.', 'APP_SCROLL_UNAVAILABLE')
    }
    const outcome: unknown = await window.webContents.executeJavaScriptInIsolatedWorld(998, [{ code: appScrollCode(input, page) }])
    if (outcome === null) throw new AgentMuxError('The page changed or the registered reading area is hidden, covered or ambiguous. No scroll was applied.', 'APP_SCROLL_UNAVAILABLE')
    if (outcome !== 'moved' && outcome !== 'boundary' || this.windows.windowForDocument(target) !== window) {
      throw new AgentMuxError('The original page movement is unconfirmed. Inspect the page before scrolling again.', 'APP_SCROLL_UNCONFIRMED')
    }
    return { ...input, outcome }
  }

  async capture(raw: AppCaptureTarget, context: AppCaptureContext): Promise<AppCaptureFrame> {
    const read = await this.prepare(raw, context)
    return read()
  }

  /** One admission per operation. The returned reader is private to this screenshot or recording. */
  async prepare(raw: AppCaptureTarget, context: AppCaptureContext, durationMs?: number) {
    if (durationMs !== undefined && context.authorizedPage) {
      throw new AgentMuxError('Screenshot access does not include recording.', 'CONTROL_PERMISSION_DENIED')
    }
    const target = parseAppCaptureTarget(raw), window = this.windows.windowForDocument(target)
    context.signal?.throwIfAborted()
    const original = await this.presentation(window, target, context)
    context.signal?.throwIfAborted()
    const page = context.authorizedPage ? original[0] : null
    const area = page ? await measurePage(window, page) : null
    if (context.authorizedPage && !area) unavailable('The requested page is covered or its visible bounds are unknown. Uncover it and request a new screenshot.')
    if (target.region) await this.crop(window, target)
    context.signal?.throwIfAborted()
    const delivery = await this.announce(durationMs === undefined
      ? { title: 'AgentMux · 截图', body: context.authorizedPage
        ? `Agent ${context.actor.id} 即将截取 ${context.authorizedPage.surface} 页面。` : '即将截取指定的应用画面。' }
      : { title: 'AgentMux · 录制', body: `即将录制指定的应用画面，最长 ${durationMs / 1000} 秒。` })
    context.signal?.throwIfAborted()
    if (delivery.status !== 'shown' && (durationMs !== undefined ||
        this.windows.windowForDocument(target) !== window ||
        !await showCaptureNotice(window, context.actor.kind === 'agent', context.signal))) {
      throw new AgentMuxError('Capture notice could not be shown. No pixels were read. Show the original window or check system notifications and retry.', 'APP_CAPTURE_NOTIFICATION_UNCONFIRMED')
    }
    context.signal?.throwIfAborted()
    if (!equal(original, await this.presentation(window, target, context))) unavailable('The active page changed during the notification.')
    context.signal?.throwIfAborted()
    // The reader may end independently of the original actor's current authority.
    const authority: AppCaptureContext = durationMs === undefined ? context
      : { actor: { ...context.actor }, ...(context.originalLocalUser ? { originalLocalUser: true } : {}),
        ...(context.assertCurrent ? { assertCurrent: context.assertCurrent } : {}) }
    return async (signal = authority.signal) => {
      signal?.throwIfAborted()
      const before = await this.presentation(window, target, authority)
      if ((target.surface || durationMs === undefined) && !equal(before, original)) unavailable('The requested page changed before capture.')
      signal?.throwIfAborted()
      if (page && !equal(area, await measurePage(window, page))) frameChanged('The requested page changed or became covered before capture.')
      return this.frame(window, target, signal, area, async () => {
        if (page && !equal(area, await measurePage(window, page))) frameChanged('The requested page changed or became covered during capture.')
        if (!equal(before, await this.presentation(window, target, authority))) frameChanged('The active page changed during capture.')
      })
    }
  }

  private async frame(window: BrowserWindow, target: AppCaptureTarget, signal: AbortSignal | undefined,
    area: Awaited<ReturnType<typeof measurePage>>, recheck: () => Promise<void>): Promise<AppCaptureFrame> {
    const startedAt = Date.now()
    const contents = window.webContents, crop = area?.crop ?? await this.crop(window, target), size = window.getContentSize()
    const width = crop.width, height = crop.height
    if (width <= 0 || height <= 0 || width * height > APP_CAPTURE_LIMITS.maxPixels) unavailable('This window exceeds the capture pixel memory budget.')
    const layers = this.layers(window).filter(layer => intersects(layer.bounds, crop))
    const verify = () => {
      signal?.throwIfAborted()
      if (this.windows.windowForDocument(target) !== window || window.isDestroyed() || contents.isDestroyed() ||
        !window.isVisible() || window.isMinimized()) unavailable('The original capture document is no longer presented during observation.')
      if (!equal(size, window.getContentSize())) frameChanged('The original window resized during this frame.')
      const all = this.layers(window)
      if (area && (contents.getZoomFactor() !== area.zoom || all.length)) frameChanged('The requested page zoom or native layers changed.')
      const current = all.filter(layer => intersects(layer.bounds, crop))
      if (current.length !== layers.length || layers.some((layer, i) => layer.view !== current[i]?.view ||
        layer.navigationId !== current[i]?.navigationId || !equal(layer.bounds, current[i]?.bounds))) frameChanged('The native capture layers changed during observation.')
    }
    verify()
    const image = await contents.capturePage(crop, { stayHidden: true, stayAwake: true }); verify()
    const base = image.resize({ width, height }).toBitmap({ scaleFactor: 1 })
    if (base.length !== width * height * 4) unavailable('The original Renderer returned unexpected pixel dimensions.')
    for (const layer of layers) {
      const b = layer.bounds
      const left = Math.max(crop.x, b.x), right = Math.min(crop.x + width, b.x + b.width)
      const top = Math.max(crop.y, b.y), bottom = Math.min(crop.y + height, b.y + b.height)
      const clip = { x: left - b.x, y: top - b.y, width: right - left, height: bottom - top }
      const pixels = await layer.view.webContents.capturePage(clip, { stayHidden: true, stayAwake: true }); verify()
      const source = pixels.resize({ width: clip.width, height: clip.height }).toBitmap({ scaleFactor: 1 })
      if (source.length !== clip.width * clip.height * 4) unavailable('A native view returned unexpected pixel dimensions.')
      const sourceWords = new Uint32Array(source.buffer, source.byteOffset, source.length / 4)
      const baseWords = new Uint32Array(base.buffer, base.byteOffset, base.length / 4)
      for (let y = top; y < bottom; y++) {
        for (let x = left; x < right; x++) {
          const sourceIndex = (y - top) * clip.width + x - left, baseIndex = (y - crop.y) * width + x - crop.x
          const from = sourceIndex * 4, to = baseIndex * 4, alphaByte = source[from + 3]!
          if (alphaByte === 255) { baseWords[baseIndex] = sourceWords[sourceIndex]!; continue }
          if (alphaByte === 0) continue
          const alpha = alphaByte / 255
          // NativeImage bitmaps use premultiplied BGRA on this Electron platform.
          for (let c = 0; c < 3; c++) base[to + c] = Math.min(255, Math.round(source[from + c]! + base[to + c]! * (1 - alpha)))
          base[to + 3] = Math.min(255, Math.round(source[from + 3]! + base[to + 3]! * (1 - alpha)))
        }
      }
    }
    verify()
    if (!area && !equal(crop, await this.crop(window, target))) frameChanged('The exact Region moved during capture; no stale crop was returned.')
    await recheck()
    verify()
    const captured = nativeImage.createFromBitmap(base, { width, height, scaleFactor: 1 })
    const png = captured.toPNG(), dimensions = captured.getSize()
    return parseAppCaptureFrame({ target, startedAt, observedAt: Date.now(), bounds: crop, image: {
      format: 'png', data: png.toString('base64'), ...dimensions, scale: 1 }, layers: [
      { kind: 'renderer', webContentsId: contents.id, browserId: null, bounds: crop },
      ...layers.map(layer => ({ kind: layer.browserId ? 'browser' : 'renderer', webContentsId: layer.view.webContents.id,
        browserId: layer.browserId, bounds: layer.bounds }))] }, target)
  }
}

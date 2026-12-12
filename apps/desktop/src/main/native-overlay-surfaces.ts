import { WebContentsView, type BrowserWindow, type NativeImage } from 'electron'
import { join } from 'node:path'
import type { BrowserBounds } from '../shared/contracts.js'
import { normalizeBrowserBounds } from '../shared/browser-bounds.js'
import { nativeOverlayScrimScript, type NativeScrimExclusion } from './native-overlay-scrim.js'
import { boundsOverlap, NATIVE_OVERLAY_WHEEL_CHANNEL, type NativeOverlayWheel, NATIVE_OVERLAY_LIMIT, NATIVE_OVERLAY_PIXEL_LIMIT, type NativeBrowserInput, type NativeOverlayReceipt, type NativeOverlayRegion } from '../shared/native-overlay.js'
import type { BrowserViewManager, NativeBrowserOwner, NativeBrowserPageInput, NativeBrowserInputBarrier } from './browser-view-manager.js'

const WHEEL_PRELOAD = join(import.meta.dirname, '../preload/native-overlay-wheel.cjs')
const WHEEL_WARNING = 'Wheel scrolling could not load for this panel. Click or use the keyboard, or reopen the panel to retry.'
const CHROME_DOCUMENT = 'data:text/html,' + encodeURIComponent('<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; style-src \'unsafe-inline\'"><style>html,body{margin:0;width:100%;height:100%;overflow:hidden;background:transparent}img,svg{display:block;width:100%;height:100%;pointer-events:none}svg{display:none}</style><img alt="" aria-hidden="true"><svg xmlns="http://www.w3.org/2000/svg"><defs><mask id="chrome-clear" maskUnits="userSpaceOnUse"></mask></defs><path mask="url(#chrome-clear)"/></svg>')
const contains = (outer: BrowserBounds, inner: BrowserBounds): boolean => inner.x >= outer.x && inner.y >= outer.y &&
  inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height
const atPoint = (bounds: BrowserBounds, x: number, y: number): boolean => x >= bounds.x && y >= bounds.y && x < bounds.x + bounds.width && y < bounds.y + bounds.height


interface Projection {
  view: WebContentsView
  ready: Promise<void>
  region: NativeOverlayRegion
  revision: number
  framePixels?: Buffer
  paintStage: string
  interactive: boolean
  wheelUnavailable?: boolean
  throttlingSynchronized: boolean
  pressedButtons: Set<'leftbuttondown' | 'middlebuttondown' | 'rightbuttondown'>
}

interface SourceFrame {
  image: NativeImage
  subscription: object
  width: number
  height: number
  zoom: number
}

interface FrameRead {
  current(): boolean
  bounds: BrowserBounds
  pixels?: Buffer
}

function projectionImage(frame: SourceFrame, bounds: BrowserBounds): NativeImage {
  if (frame.image.isEmpty()) throw new Error('Empty original Renderer frame')
  const size = frame.image.getSize()
  // Region bounds are already zoomed window DIP. NativeImage is the SDK's
  // source pixel plane, so its size ratio supplies DPR exactly once.
  const x = Math.round(bounds.x * size.width / frame.width), y = Math.round(bounds.y * size.height / frame.height)
  const right = Math.min(size.width, Math.round((bounds.x + bounds.width) * size.width / frame.width))
  const bottom = Math.min(size.height, Math.round((bounds.y + bounds.height) * size.height / frame.height))
  return frame.image.crop({ x, y, width: right - x, height: bottom - y })
}

async function boundedChromePaint(work: Promise<void>, budget = 1500): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([work, new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`Native Chrome frame was not ready within ${budget}ms`)), budget)
    })])
  } finally { clearTimeout(timer) }
}

/** One native Chrome layer; the original Renderer retains every handler, focus target and ARIA node. */
export class NativeOverlaySurfaces {
  private readonly projections = new Map<string, Projection>()
  private disposed = false
  private requested: NativeOverlayRegion[] = []
  private generation = 0
  private preparedGeneration = 0
  private frameSubscription: object | undefined
  private pendingFrame: SourceFrame | undefined
  private reading?: FrameRead
  private frameRunning = false
  private readonly visibilityChanged = (): void => { this.synchronizeFrames() }
  private readonly inputGuards = new Map<WebContentsView, NativeBrowserInputBarrier>()
  constructor(private readonly window: BrowserWindow, private readonly browsers: Pick<BrowserViewManager, 'visibleNativeBounds' | 'nativeOwner' | 'nativeOwnerForView' | 'acquireNativeInputBarrier'>, private readonly onWarning: (warning: string, modalId?: string) => void,
    private readonly onBrowserInput: (input: NativeBrowserInput) => void) {
    window.on('hide', this.visibilityChanged)
    window.on('show', this.visibilityChanged)
    window.on('minimize', this.visibilityChanged)
    window.on('restore', this.visibilityChanged)
  }

  forwardBrowserInput(owner: NativeBrowserOwner, input: NativeBrowserPageInput): boolean {
    if (!this.requested.length || this.disposed || this.window.webContents.isDestroyed() || this.browsers.nativeOwner(owner.browserId)?.view !== owner.view) return false
    // An observed background page cannot dismiss a lower floating owner through Escape
    // while another modal owns the foreground. Its native before-event guard owns input.
    if (this.modalBlocks(owner.view, owner.browserId)) return input.type === 'escape'
    const projection = [...this.projections.values()].reverse().find(candidate => this.current(candidate) &&
      candidate.region.browserStages?.some(stage => this.containedOwner(candidate, stage)?.view === owner.view))
    try {
      if (input.type === 'escape') {
        if (!projection) return false
        this.onBrowserInput({ type: 'escape', browserId: owner.browserId, overlayId: projection.region.id })
        return true
      }
      const pointer = input.event
      if (!Number.isFinite(pointer.x) || !Number.isFinite(pointer.y)) return false
      const x = owner.bounds.x + pointer.x, y = owner.bounds.y + pointer.y
      if (pointer.type !== 'mouseLeave') {
        if (!atPoint(owner.bounds, x, y)) return false
        // CDP and other native producers also emit input-event. Never relay an action from a
        // page covered by another actual native owner, even when the source Browser is alive.
        const topmost = this.hitTest(x, y)
        if (topmost !== owner.view && topmost !== owner.inputShield) return false
      }
      const zoom = this.window.webContents.getZoomFactor()
      this.onBrowserInput({ type: pointer.type === 'mouseDown' ? 'pointerDown' : pointer.type === 'mouseLeave' ? 'pointerLeave' : 'pointerMove',
        browserId: owner.browserId, ...(projection ? { overlayId: projection.region.id } : {}),
        x: x / zoom, y: y / zoom, button: pointer.button === 'right' ? 2 : pointer.button === 'middle' ? 1 : 0 })
      return false
    } catch {
      this.onWarning('The native page input reached the Browser, but its floating-panel notice could not reach the original owner. The Browser remains available; close the panel with Escape or its original control.')
      return false
    }
  }

  async update(input: NativeOverlayRegion[]): Promise<NativeOverlayReceipt> {
    if (this.disposed) return { projected: 0, capturedPixels: 0 }
    if (!Array.isArray(input) || input.length > NATIVE_OVERLAY_LIMIT && !input.some(region => region.modal)) throw new Error('Invalid native chrome region budget')
    if (!input.length) {
      ++this.generation
      this.stopFrames()
      this.requested = []
      void this.synchronizeInputGuards().catch(() => {})
      for (const [id, projection] of this.projections) this.remove(id, projection)
      return { projected: 0, capturedPixels: 0 }
    }
    const { width, height } = this.window.getContentBounds()
    const browsers = this.browsers.visibleNativeBounds()
    const regions: NativeOverlayRegion[] = []
    const failures: NonNullable<NativeOverlayReceipt['failures']> = []
    const failed = new Set<string>()
    const omitted = new Set<string>()
    const warnings: string[] = []
    const fail = (modalId: string, message: string): void => {
      if (failed.has(modalId)) return
      failed.add(modalId)
      failures.push({ modalId, message })
      this.removeModal(modalId)
      this.onWarning(message, modalId)
    }
    let capturedPixels = 0
    for (const region of input) {
      const bounds = normalizeBrowserBounds(region.bounds)
      if (!bounds || !/^chrome-\d+$/.test(region.id) || !Number.isFinite(region.radius) || region.radius < 0) throw new Error('Invalid native chrome geometry')
      if (region.modal && (typeof region.modal.id !== 'string' || !region.modal.id.trim() || !['scrim', 'content'].includes(region.modal.part))) throw new Error('Invalid native modal declaration')
      bounds.width = Math.min(bounds.width, width - bounds.x)
      bounds.height = Math.min(bounds.height, height - bounds.y)
      if (bounds.width <= 0 || bounds.height <= 0 || !browsers.some(browser => boundsOverlap(browser, bounds))) continue
      if (region.scrim !== undefined && (typeof region.scrim !== 'string' || !region.scrim.trim() || region.scrim.length > 256)) throw new Error('Invalid native chrome scrim')
      if (region.browserStages !== undefined && (!Array.isArray(region.browserStages) || region.browserStages.some(stage =>
        typeof stage.browserId !== 'string' || !stage.browserId.trim() || !normalizeBrowserBounds(stage.bounds)))) throw new Error('Invalid native Browser stage declaration')
      regions.push({ ...region, bounds })
    }
    // Invalid geometry cannot cancel a previously accepted foreground preparation.
    const generation = ++this.generation
    this.stopFrames()
    this.requested = input.map(region => ({ ...region, bounds: { ...region.bounds } }))
    const units: NativeOverlayRegion[][] = []
    const modals = new Map<string, NativeOverlayRegion[]>()
    for (const region of regions) {
      if (!region.modal) { units.push([region]); continue }
      let unit = modals.get(region.modal.id)
      if (!unit) { unit = []; modals.set(region.modal.id, unit); units.push(unit) }
      unit.push(region)
    }
    let admitted = 0
    for (const unit of units) {
      const modalId = unit[0]!.modal?.id
      const declared = modalId ? input.filter(region => region.modal?.id === modalId) : []
      const cost = unit.reduce((sum, region) => sum + (region.scrim === undefined ? region.bounds.width * region.bounds.height : 0), 0)
      if (modalId && (declared.filter(region => region.modal?.part === 'content' && region.scrim === undefined).length !== 1 ||
        declared.filter(region => region.modal?.part === 'scrim' && region.scrim !== undefined).length !== 1)) {
        fail(modalId, 'The complete modal content and scrim were not available. Original Browser and pending action remain; reopen the confirmation.')
      } else if (admitted + unit.length > NATIVE_OVERLAY_LIMIT || capturedPixels + cost > NATIVE_OVERLAY_PIXEL_LIMIT) {
        if (modalId) fail(modalId, 'The modal exceeds the native chrome budget. Original Browser and pending action remain; reopen the confirmation in a smaller window.')
        else {
          omitted.add(unit[0]!.id)
          warnings.push('Floating content exceeds the native chrome budget. The Browser and original modal remain available; close an unused floating panel.')
        }
      } else { admitted += unit.length; capturedPixels += cost }
    }
    this.requested = this.requested.filter(region => !omitted.has(region.id) && (!region.modal || !failed.has(region.modal.id)))
    const current = new Set(regions.filter(region => !omitted.has(region.id) && (!region.modal || !failed.has(region.modal.id))).map(region => region.id))
    for (const [id, projection] of this.projections) if (!current.has(id)) this.remove(id, projection)
    // The original modal declaration is the input fact. Only its actual native Browser
    // attachments yield, including while the first foreground frame is being prepared.
    try {
      const ready = this.synchronizeInputGuards()
      if (this.inputGuards.size) await boundedChromePaint(ready)
    } catch {
      if (generation === this.generation && !this.disposed) {
        for (const modalId of modals.keys()) fail(modalId, 'The modal background input barrier could not be prepared. Original Browser and pending action remain; reopen the confirmation.')
      }
    }
    for (const unit of units) {
      if (generation !== this.generation || this.disposed) break
      const modalId = unit[0]!.modal?.id
      if (omitted.has(unit[0]!.id) || modalId && failed.has(modalId)) continue
      const prepared: Projection[] = []
      try {
        for (const region of unit) {
          if (generation !== this.generation || this.disposed) break
          let projection = this.projections.get(region.id)
          const cold = projection === undefined
          if (!projection) {
            // Loading a projection must not claim the original input's focus.
            const view = new WebContentsView({ webPreferences: {
              preload: WHEEL_PRELOAD, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, focusOnNavigation: false } })
            view.setBackgroundColor('#00000000')
            view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
            view.webContents.on('will-navigate', event => event.preventDefault())
            view.setBounds(region.bounds)
            view.setVisible(true)
            // Cold Renderer startup has its own bounded preparation phase.
            projection = { view, region, ready: boundedChromePaint(view.webContents.loadURL(CHROME_DOCUMENT), 5000), revision: 0, paintStage: 'Chrome document', interactive: false, throttlingSynchronized: false, pressedButtons: new Set() }
            this.projections.set(region.id, projection)
            const owner = projection
            view.webContents.on('preload-error', (_event, path) => {
              if (path !== WHEEL_PRELOAD || !this.current(owner) || owner.wheelUnavailable) return
              // This preload only carries wheel input. Keep the projection and
              // the original mouse/keyboard routes, including inside a modal.
              owner.wheelUnavailable = true
              this.onWarning(WHEEL_WARNING)
            })
            // Electron's input-event omits wheel coordinates and deltas. Only this
            // private document can relay the original trusted DOM wheel instead.
            view.webContents.on('input-event', (_event, input) => {
              if (input.type !== 'mouseWheel') this.forward(owner, input)
            })
            view.webContents.on('ipc-message', (event, channel, wheel: NativeOverlayWheel) => {
              if (channel !== NATIVE_OVERLAY_WHEEL_CHANNEL || !this.current(owner) || !owner.interactive ||
                event.senderFrame?.url !== CHROME_DOCUMENT || event.senderFrame !== view.webContents.mainFrame) return
              this.forwardWheel(owner, wheel)
            })
          }
          projection.region = region
          prepared.push(projection)
          const paintedBounds = projection.interactive ? projection.view.getBounds() : region.bounds
          // Repainting the same frame retains confirmed input. A moved frame waits
          // for paint, comparing actual geometry rather than an in-flight request.
          projection.interactive = projection.interactive && paintedBounds.x === region.bounds.x &&
            paintedBounds.y === region.bounds.y && paintedBounds.width === region.bounds.width && paintedBounds.height === region.bounds.height
          projection.paintStage = 'Chrome geometry'
          projection.view.setBorderRadius(Math.round(region.radius))
          // The original Renderer can capture a nonmodal surface while its
          // sibling native document loads. Neither owner covers the page yet.
          const firstFrame = cold && !modalId && region.scrim === undefined
            ? this.window.webContents.capturePage(region.bounds) : undefined
          void firstFrame?.catch(() => {})
          await projection.ready
          if (generation !== this.generation || !this.current(projection)) break
          try {
            await boundedChromePaint(this.paint(projection, Boolean(modalId), undefined, firstFrame))
          } catch (error) {
            if (!firstFrame || !projection.throttlingSynchronized || generation !== this.generation || !this.current(projection)) throw error
            // Retry the same current nonmodal frame once. A late decoder from
            // the first attempt is revoked by the next paint revision.
            await boundedChromePaint(this.paint(projection))
          }
        }
        if (generation !== this.generation || this.disposed) continue
        // A required pair enters in one synchronous compositor commit. Cold members
        // stay offscreen and moved frames stay noninteractive until all are ready.
        for (const projection of prepared) if (this.current(projection)) {
          if (modalId) this.finishLoadedPaint(projection, projection.revision, false)
          projection.interactive = true
        }
        if (modalId) this.arrangeLayers()
      } catch (error) {
        if (generation !== this.generation || this.disposed) continue
        const cause = error instanceof Error ? error.message.slice(0, 160) : 'Unknown native frame failure'
        const message = `Native floating content could not be painted (${prepared.at(-1)?.paintStage ?? 'Chrome preparation'}: ${cause}). The Browser remains available; close and reopen the floating panel.`
        warnings.push(message)
        if (modalId) fail(modalId, message)
        else for (const projection of prepared) this.remove(projection.region.id, projection)
      }
    }
    if (generation === this.generation) {
      this.preparedGeneration = generation
      this.synchronizeFrames()
    }
    if ([...this.projections.values()].some(projection => projection.wheelUnavailable)) warnings.push(WHEEL_WARNING)
    return { projected: this.projections.size, capturedPixels, ...(warnings.length ? { warning: warnings[0] } : {}), ...(failures.length ? { failures } : {}) }
  }

  async refresh(): Promise<NativeOverlayReceipt> {
    // Geometry changes while no portal exists do zero capture/native allocation work.
    if (!this.requested.length) return { projected: 0, capturedPixels: 0 }
    return await this.update(this.requested)
  }

  dispose(): void {
    this.disposed = true
    this.stopFrames()
    this.window.off('hide', this.visibilityChanged)
    this.window.off('show', this.visibilityChanged)
    this.window.off('minimize', this.visibilityChanged)
    this.window.off('restore', this.visibilityChanged)
    this.requested = []
    void this.synchronizeInputGuards().catch(() => {})
    ++this.generation
    for (const [id, projection] of this.projections) this.remove(id, projection)
  }

  resourceProcessIds(): number[] {
    return [...new Set([...this.projections.values()].filter(projection => !projection.view.webContents.isDestroyed())
      .map(projection => projection.view.webContents.getOSProcessId()).filter(pid => pid > 0))]
  }

  // Native document blur precedes the sibling WebContents focus event. The containing
  // window owns departure; a current attached projection owns the original menu route.
  // Paint readiness gates forwarded input, not membership in that same native window.
  hasProjectionInFocusedWindow(): boolean {
    return !this.disposed && !this.window.isDestroyed() && this.window.isFocused() &&
      [...this.projections.values()].some(projection => this.current(projection) && projection.view.getVisible() &&
        this.window.contentView.children.includes(projection.view))
  }

  private async paint(projection: Projection, deferCommit = false, source?: FrameRead, firstFrame?: Promise<NativeImage>): Promise<void> {
    const revision = ++projection.revision
    if (!source) delete projection.framePixels
    projection.paintStage = 'Chrome document'
    await projection.ready
    if (!this.current(projection) || revision !== projection.revision || source && !source.current()) return
    if (!this.window.contentView.children.includes(projection.view)) {
      projection.paintStage = 'Chrome attachment'
      // Initialize the drawable without covering or intercepting the original workface.
      // Only a prepared image is moved into its actual menu rectangle below.
      projection.view.setBounds({ ...projection.region.bounds, x: -projection.region.bounds.width, y: -projection.region.bounds.height })
      this.window.contentView.addChildView(projection.view)
    }
    // Reapply the current rectangle for any pending native layout. Equal bounds do not
    // guarantee compositor invalidation or prove that the first frame is available.
    projection.view.setBounds(projection.view.getBounds())
    // Constructor preferences do not synchronize a newly attached native drawable.
    // Its offscreen scheduler must run before image.decode() can complete; waiting
    // until publication would make first-frame readiness depend on itself.
    if (!projection.throttlingSynchronized) {
      projection.paintStage = 'Chrome scheduling'
      projection.view.webContents.setBackgroundThrottling(false)
      projection.throttlingSynchronized = true
    }
    if (projection.region.scrim !== undefined) {
      const bounds = projection.region.bounds
      const exclusions: NativeScrimExclusion[] = []
      for (const region of this.requested) {
        if (region.id === projection.region.id) break
        const lower = this.projections.get(region.id)
        // Chrome capture already contains higher DOM scrims. Exclude its actual
        // opaque native coverage, keeping rounded corners on the Browser dimmed.
        if (lower && region.scrim === undefined && lower.interactive && this.current(lower) &&
          this.window.contentView.children.includes(lower.view)) {
          exclusions.push({ bounds: lower.view.getBounds(), radius: region.radius,
            pages: (region.browserStages ?? []).flatMap(stage => {
              const page = this.containedOwner(lower, stage)
              return page ? [page.bounds] : []
            }) })
        }
      }
      await projection.view.webContents.executeJavaScript(nativeOverlayScrimScript(
        bounds, projection.region.scrim, this.browsers.visibleNativeBounds(), exclusions))
      if (!deferCommit) this.finishLoadedPaint(projection, revision)
      return
    }
    // This is the original Chrome only: WebContents.capturePage excludes its native Browser siblings.
    projection.paintStage = 'Original Chrome frame'
    if (source) {
      this.reading = source
      // A preceding projection may already have let the source advance.
      if (this.pendingFrame) this.checkReadback(this.pendingFrame)
    }
    let image: NativeImage
    try { image = await (firstFrame ?? this.window.webContents.capturePage(projection.region.bounds)) }
    finally { if (source && this.reading === source) delete this.reading }
    if (!this.current(projection) || revision !== projection.revision || source && !source.current()) return
    if (image.isEmpty()) throw new Error('Empty native Chrome frame')
    const png = image.toPNG()
    if (png.length > 8 * 1024 * 1024) throw new Error('Native Chrome frame exceeds byte budget')
    projection.paintStage = 'Chrome image'
    // Each in-flight frame owns its decoder. Replacing one shared img.onload could
    // strand an earlier preparation, and a late image must never replace newer pixels.
    await projection.view.webContents.executeJavaScript(`(async () => {
      const root = document.documentElement, revision = ${JSON.stringify(String(revision))};
      root.dataset.chromeRevision = revision;
      delete root.chromeCandidate;
      const image = new Image(); image.alt = ''; image.setAttribute('aria-hidden', 'true');
      image.src = ${JSON.stringify(`data:image/png;base64,${png.toString('base64')}`)};
      await image.decode();
      if (root.dataset.chromeRevision !== revision) return;
      if (${Boolean(source)}) { root.chromeCandidate = image; return; }
      document.querySelector('svg').style.display = 'none';
      document.querySelector('img').replaceWith(image);
    })()`)
    if (source) {
      // A stopped/hidden/replaced source can finish decoding later. It cannot install
      // itself: the original Main owner must still authorize this exact frame.
      if (!this.current(projection) || revision !== projection.revision || !source.current()) return
      await projection.view.webContents.executeJavaScript(`(() => {
        const root = document.documentElement;
        if (root.dataset.chromeRevision !== ${JSON.stringify(String(revision))} || !root.chromeCandidate) return;
        document.querySelector('svg').style.display = 'none';
        document.querySelector('img').replaceWith(root.chromeCandidate);
        delete root.chromeCandidate;
      })()`)
    }
    if (!deferCommit) this.finishLoadedPaint(projection, revision)
  }

  private finishLoadedPaint(projection: Projection, revision: number, arrange = true): void {
    if (!this.current(projection) || revision !== projection.revision) return
    projection.view.setBounds(projection.region.bounds)
    if (arrange) this.arrangeLayers()
  }

  private containedOwner(projection: Projection, stage: NonNullable<NativeOverlayRegion['browserStages']>[number]): NativeBrowserOwner | undefined {
    const declared = normalizeBrowserBounds(stage.bounds), owner = this.browsers.nativeOwner(stage.browserId)
    if (!declared || !owner || !contains(declared, owner.bounds) || !contains(projection.view.getBounds(), owner.bounds) ||
      !this.window.contentView.children.includes(owner.view)) return
    return owner
  }

  private removeModal(modalId: string): void {
    this.requested = this.requested.filter(region => region.modal?.id !== modalId)
    for (const [id, projection] of this.projections) if (projection.region.modal?.id === modalId) this.remove(id, projection)
    void this.synchronizeInputGuards().catch(() => {})
  }

  /** Modal input is a presentation fact, scoped to the exact attached background page. */
  private modalBlocks(view: WebContentsView, browserId: string): boolean {
    if (this.disposed || this.window.isDestroyed() || !view.getVisible() || !this.window.contentView.children.includes(view)) return false
    if (this.browsers.nativeOwner(browserId)?.view !== view) return false
    const modal = [...this.requested].reverse().find(region => region.modal?.part === 'content')
    const scrim = modal && this.requested.find(region => region.modal?.id === modal.modal!.id && region.modal?.part === 'scrim')
    if (!modal || !scrim || !boundsOverlap(scrim.bounds, view.getBounds())) return false
    // An original page intentionally hosted inside the top modal remains usable.
    return !modal.browserStages?.some(stage => {
      const owner = this.browsers.nativeOwner(stage.browserId)
      return owner?.view === view && contains(stage.bounds, owner.bounds) && contains(modal.bounds, owner.bounds)
    })
  }

  private synchronizeInputGuards(): Promise<void> {
    const chrome = new Set([...this.projections.values()].map(projection => projection.view))
    const pages = new Map<WebContentsView, NativeBrowserOwner>()
    if (!this.disposed && !this.window.isDestroyed() && this.requested.some(region => region.modal)) {
      for (const candidate of this.window.contentView.children) {
        if (chrome.has(candidate as WebContentsView) || !('webContents' in candidate)) continue
        const owner = this.browsers.nativeOwnerForView(candidate as WebContentsView)
        if (owner && this.modalBlocks(owner.view, owner.browserId)) pages.set(owner.view, owner)
      }
    }
    for (const [view, guard] of this.inputGuards) if (!pages.has(view)) {
      this.inputGuards.delete(view)
      try {
        void boundedChromePaint(Promise.resolve(guard.release())).catch(() => {
          this.onWarning('The original Browser input barrier cleanup is unconfirmed. Original page and Agent remain available; close and reopen the floating control to retry its presentation.')
        })
      } catch {
        this.onWarning('The original Browser input barrier cleanup is unconfirmed. Original page and Agent remain available; close and reopen the floating control to retry its presentation.')
      }
    }
    for (const [view, owner] of pages) if (!this.inputGuards.has(view)) {
      let guard: NativeBrowserInputBarrier
      guard = this.browsers.acquireNativeInputBarrier(owner, () => {
        if (this.inputGuards.get(view) !== guard) return
        const message = 'The modal background input barrier became unavailable. Original Browser and pending action remain; reopen the confirmation.'
        const modalIds = new Set(this.requested.flatMap(region => region.modal ? [region.modal.id] : []))
        for (const modalId of modalIds) {
          this.removeModal(modalId)
          this.onWarning(message, modalId)
        }
      })
      this.inputGuards.set(view, guard)
    }
    return Promise.all([...this.inputGuards.values()].map(guard => guard.ready)).then(() => {})
  }

  private arrangeLayers(): void {
    if (this.disposed || this.window.isDestroyed()) return
    const layers = this.requested.flatMap(region => {
      const projection = this.projections.get(region.id)
      if (!projection || !this.current(projection) || !this.window.contentView.children.includes(projection.view)) return []
      const pages = projection.region.browserStages?.flatMap(stage => {
        const owner = this.containedOwner(projection, stage)
        return owner ? [owner.view, ...(owner.inputShield ? [owner.inputShield] : [])] : []
      }) ?? []
      return [{ projection, pages: [...new Set(pages)] }]
    })
    const contained = new Set(layers.flatMap(layer => layer.pages))
    const chrome = new Set([...this.projections.values()].map(projection => projection.view))
    const background = this.window.contentView.children.filter(view => !chrome.has(view as WebContentsView) && !contained.has(view as WebContentsView) && view.getVisible())
    let previous = -1
    for (const { projection, pages } of layers) {
      // Original background pages stay put. Only a layer that is actually below an intersecting
      // page or its preceding float moves. A later popup can still cover an earlier float's page.
      let floor = previous
      for (const view of background) if (boundsOverlap(view.getBounds(), projection.view.getBounds())) floor = Math.max(floor, this.window.contentView.children.indexOf(view))
      if (this.window.contentView.children.indexOf(projection.view) <= floor) this.window.contentView.addChildView(projection.view)
      previous = this.window.contentView.children.indexOf(projection.view)
      for (const view of pages) {
        if (this.window.contentView.children.indexOf(view) <= previous) this.window.contentView.addChildView(view)
        previous = this.window.contentView.children.indexOf(view)
      }
    }
  }

  private hitTest(x: number, y: number) {
    const views = this.window.contentView.children
    for (let index = views.length - 1; index >= 0; --index) {
      const view = views[index]!
      if (view.getVisible() && atPoint(view.getBounds(), x, y)) return view
    }
    return undefined
  }

  private forwardWheel(projection: Projection, wheel: NativeOverlayWheel): void {
    if (!wheel || this.window.isDestroyed() || this.window.webContents.isDestroyed()) return
    const { x, y, deltaX, deltaY } = wheel
    if (![x, y, deltaX, deltaY].every(Number.isFinite) || !deltaX && !deltaY) return
    const bounds = projection.view.getBounds()
    if (x < 0 || x >= bounds.width || y < 0 || y >= bounds.height ||
      this.hitTest(bounds.x + x, bounds.y + y) !== projection.view) return
    const modifiers = (['shift', 'control', 'alt', 'meta'] as const).filter(key => wheel[key] === true)
    this.window.webContents.sendInputEvent({ type: 'mouseWheel', x: bounds.x + x, y: bounds.y + y,
      deltaX, deltaY, modifiers, hasPreciseScrollingDeltas: true })
  }

  private forward(projection: Projection, input: Electron.InputEvent): void {
    if (!this.current(projection) || this.window.webContents.isDestroyed()) return
    let event = input as Electron.MouseInputEvent | Electron.MouseWheelInputEvent | Electron.KeyboardInputEvent
    const button = 'button' in event && event.button === 'left' ? 'leftbuttondown'
      : 'button' in event && event.button === 'middle' ? 'middlebuttondown'
      : 'button' in event && event.button === 'right' ? 'rightbuttondown' : undefined
    const continuingGesture = event.type === 'mouseMove' && projection.pressedButtons.size > 0
      || event.type === 'mouseUp' && button !== undefined && projection.pressedButtons.has(button)
    // A repaint cannot drop the release of a gesture already accepted by this owner.
    if (!projection.interactive && !continuingGesture) return
    if ('x' in event && 'y' in event && Number.isFinite(event.x) && Number.isFinite(event.y)) {
      // Native input-event omits mouse modifiers. Retain this owner's actual
      // button transitions so the next move does not end the original pointer capture.
      if (button && event.type === 'mouseDown') projection.pressedButtons.add(button)
      if (button && event.type === 'mouseUp') projection.pressedButtons.delete(button)
      if (event.type === 'mouseMove' && projection.pressedButtons.size) {
        event = { ...event, modifiers: [...new Set([...(event.modifiers ?? []), ...projection.pressedButtons])] }
      }
      const bounds = projection.view.getBounds()
      this.window.webContents.sendInputEvent({ ...event, x: event.x + bounds.x, y: event.y + bounds.y })
      if (event.type === 'mouseDown') this.window.webContents.focus()
    } else if (event.type === 'keyDown' || event.type === 'rawKeyDown' || event.type === 'keyUp' || event.type === 'char') {
      // Electron observes DOM key names but sendInputEvent requires an Accelerator.
      const { key } = input as Electron.Input
      const { modifiers = [] } = input
      const arrows: Record<string, string> = { ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right' }
      // The real control may close and remove this focused image projection.
      this.window.webContents.focus()
      this.window.webContents.sendInputEvent({ type: event.type, keyCode: arrows[key] ?? key, modifiers })
    } else return
  }

  private frameTargets(): Projection[] {
    if (this.disposed || this.window.isDestroyed() || this.window.webContents.isDestroyed() ||
      !this.window.isVisible() || this.window.isMinimized() || this.preparedGeneration !== this.generation) return []
    // Accepted update/visibilityChanged owns Browser demand. Source frames only
    // consume its current projections, without enumerating unrelated Browsers.
    return [...this.projections.values()].filter(projection => this.current(projection) && projection.interactive &&
      projection.region.scrim === undefined && projection.view.getVisible() && this.window.contentView.children.includes(projection.view))
  }

  private synchronizeFrames(): void {
    if (!this.frameTargets().length) { this.stopFrames(); return }
    if (this.frameSubscription) return
    const subscription = {}
    this.frameSubscription = subscription
    try {
      // Electron 43 returns full-source pixel images even for onlyDirty=true. Keep one
      // subscription for this exact Renderer, and compare only its actual projections.
      // Start after the atomic preparation: a fresh capturer also observes paints made
      // between capturePage and commit, without reusing an earlier subscription's cache.
      this.window.webContents.beginFrameSubscription(false, image => {
        if (this.frameSubscription !== subscription || !this.frameTargets().length) return
        const { width, height } = this.window.getContentBounds()
        this.pendingFrame = { image, subscription, width, height, zoom: this.window.webContents.getZoomFactor() }
        this.checkReadback(this.pendingFrame)
        void this.drainFrames()
      })
    } catch {
      this.stopFrames()
      for (const projection of this.frameTargets()) this.frameFailed(projection)
    }
  }

  // capturePage may sample a different frame from the one that triggered it.
  // Once the region changes, even a return to the same pixels needs a fresh
  // capture. Identical callbacks from the readback itself must stay deduplicated.
  private checkReadback(frame: SourceFrame): void {
    const read = this.reading
    if (!read?.pixels) return
    try {
      if (read.pixels.equals(projectionImage(frame, read.bounds).toBitmap())) return
    } catch { /* The normal drain owns any error on the latest queued frame. */ }
    delete read.pixels
  }

  private stopFrames(): void {
    if (!this.frameSubscription) return
    delete this.reading
    this.frameSubscription = undefined
    this.pendingFrame = undefined
    if (this.window.isDestroyed() || this.window.webContents.isDestroyed()) return
    try { this.window.webContents.endFrameSubscription() } catch {
      this.onWarning('The native Chrome frame subscription could not be released. The Browser and original work remain available; reopen the floating control to refresh its owner.')
    }
  }

  private frameCurrent(frame: SourceFrame): boolean {
    if (this.frameSubscription !== frame.subscription || !this.frameTargets().length) return false
    const bounds = this.window.getContentBounds()
    return bounds.width === frame.width && bounds.height === frame.height && this.window.webContents.getZoomFactor() === frame.zoom
  }

  private async drainFrames(): Promise<void> {
    if (this.frameRunning) return
    this.frameRunning = true
    try {
      while (this.pendingFrame) {
        const frame = this.pendingFrame
        this.pendingFrame = undefined
        if (!this.frameCurrent(frame)) continue
        for (const projection of this.frameTargets()) {
          if (!this.frameCurrent(frame)) break
          let revision = projection.revision
          try {
            const image = projectionImage(frame, projection.region.bounds)
            const pixels = image.toBitmap()
            if (projection.framePixels?.equals(pixels)) continue
            // The SDK image only detects relevant pixel changes. capturePage keeps
            // the source's exact PNG color description; unchanged subscriber pixels
            // skip capture, including callbacks caused by that readback itself.
            const attempts = projection.region.modal ? 1 : 2
            for (let attempt = 1; attempt <= attempts; attempt++) {
              const read: FrameRead = { current: () => this.frameCurrent(frame), bounds: projection.region.bounds, pixels }
              const painting = this.paint(projection, false, read)
              revision = projection.revision
              try {
                await boundedChromePaint(painting)
                if (this.frameCurrent(frame) && this.current(projection) && revision === projection.revision) {
                  if (read.pixels) projection.framePixels = read.pixels
                  else delete projection.framePixels
                }
                break
              } catch (error) {
                if (!this.frameCurrent(frame) || !this.current(projection) || revision !== projection.revision) break
                if (attempt === attempts) throw error
              }
            }
          } catch {
            if (this.frameCurrent(frame) && this.current(projection) && revision === projection.revision) this.frameFailed(projection)
          }
        }
      }
    } finally { delete this.reading; this.frameRunning = false }
  }

  private frameFailed(projection: Projection): void {
    const message = 'Native floating content could not be repainted. The Browser remains available; close and reopen the floating panel.'
    const modalId = projection.region.modal?.id
    if (modalId) this.removeModal(modalId)
    else this.remove(projection.region.id, projection)
    this.onWarning(message, modalId)
    if (!this.frameTargets().length) this.stopFrames()
  }

  private current(projection: Projection): boolean {
    return !this.disposed && this.projections.get(projection.region.id) === projection && !projection.view.webContents.isDestroyed()
  }

  private remove(id: string, projection: Projection): void {
    ++projection.revision
    if (this.projections.get(id) === projection) this.projections.delete(id)
    // Closing this revoked owner can reject a document that geometry failure never awaited.
    // Consume its terminal result without delaying cleanup or changing the original warning.
    void projection.ready.catch(() => {})
    if (!this.window.isDestroyed()) this.window.contentView.removeChildView(projection.view)
    if (!projection.view.webContents.isDestroyed()) projection.view.webContents.close()
  }
}

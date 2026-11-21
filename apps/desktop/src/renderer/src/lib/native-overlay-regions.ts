import type { NativeBrowserInput, NativeBrowserVisibility, NativeOverlayRegion } from '../../../shared/native-overlay'
import { NATIVE_OVERLAY_LIMIT, NATIVE_OVERLAY_PIXEL_LIMIT } from '../../../shared/native-overlay'
import type { RendererOverlayObservation } from '@agentmux/core/control'
import { boundsOverlap } from '../../../shared/native-overlay'
import { rendererCssBoundsToWindowDip } from './browser-bounds-sync'
import { autoUpdate } from '@floating-ui/dom'
import { MODAL_PRESENTATION_FAILURE_EVENT } from '@agentmux/client-ui/components/Modal'
import { compareOverlayPaintOrder, opaqueComputedColor } from './overlay-paint-order'

const OPEN_FLOAT = '[data-state="open"], [role="tooltip"], [role="dialog"], [role="menu"], [role="listbox"]'
// Display frames confirmed unchanged after the last geometry trigger before the frame is released.
// A later relocation without any DOM, resize or scroll event arrives through the position observation.
const STABLE_GEOMETRY_FRAMES = 3

/** Portal scopes exclude the entire terminal/editor tree. IDs belong to actual mounted float elements. */
export function observeNativeOverlayRegions(
  body: HTMLElement,
  zoomFactor: () => number,
  publish: (regions: NativeOverlayRegion[], warning?: string) => void,
  observe?: (reading: RendererOverlayObservation) => void,
  initialDemand?: NativeBrowserVisibility
): { dispose(): void; handleNativeInput(input: NativeBrowserInput): void; setNativeDemand(visibility: NativeBrowserVisibility): void } {
  const ids = new WeakMap<Element, string>()
  let nextId = 0
  let disposed = false
  let frame = 0
  let collectRequested = false
  let nativeDemand: NativeBrowserVisibility | null = initialDemand ?? null
  let watched: Element[] = []
  let geometry: Element[] = []
  let geometryBounds = new Map<Element, DOMRect>()
  let stableFrames = 0
  let releasePositions: Array<() => void> = []
  let hoveredStage: Element | undefined
  let hoveredFloat: Element | undefined
  const topLayers = new Set<Element>()
  const staticSurfaces = new Set<Element>()
  const topLayerSources = new WeakMap<Element, Element>()
  const win = body.ownerDocument.defaultView!
  // Adoption changes ownerDocument while preserving the node's original JS realm.
  const element = (value: EventTarget | null | undefined): value is Element =>
    value != null && (value as Node).nodeType === 1 && (value as Node).ownerDocument === body.ownerDocument
  const html = (value: Element): value is HTMLElement => value.namespaceURI === body.namespaceURI
  const canRead = (): boolean => !disposed && nativeDemand?.bounds.length !== 0 && body.ownerDocument.visibilityState !== 'hidden'
  const ensureFrame = (): void => {
    if (!frame && canRead() && (collectRequested || nativeDemand !== null && geometry.length > 0 && stableFrames < STABLE_GEOMETRY_FRAMES)) frame = win.requestAnimationFrame(tick)
  }
  function tick(): void {
    frame = 0
    if (!canRead()) return
    let changed = false
    if (!collectRequested) for (const [node, previous] of geometryBounds) {
      if (!node.isConnected || node.ownerDocument !== body.ownerDocument) { changed = true; break }
      const current = node.getBoundingClientRect()
      if (current.x !== previous.x || current.y !== previous.y || current.width !== previous.width || current.height !== previous.height) {
        changed = true; break
      }
    }
    if (!collectRequested && !changed) stableFrames++
    if (collectRequested || changed) collect()
    ensureFrame()
  }
  const resize = new win.ResizeObserver(() => schedule('resize'))
  const portals = (): Element[] => Array.from(body.children).filter(node => node.id !== 'root' && !node.hasAttribute('data-workbench-document-root'))
  const releaseMotion = (keep: Set<Element> = new Set()): void => {
    for (const node of staticSurfaces) if (!keep.has(node)) {
      node.removeAttribute('data-native-overlay-motion')
      staticSurfaces.delete(node)
    }
  }
  const collect = (): void => {
    collectRequested = false
    stableFrames = 0
    if (!canRead()) return
    const started = win.performance.now()
    let geometryReadCount = 0
    const styles = new Map<Element, CSSStyleDeclaration>(), rects = new Map<Element, DOMRect>()
    const styleOf = (node: Element): CSSStyleDeclaration => {
      let style = styles.get(node)
      if (!style) { style = win.getComputedStyle(node); styles.set(node, style) }
      return style
    }
    const rectOf = (node: Element): DOMRect => {
      let rect = rects.get(node)
      if (!rect) { rect = node.getBoundingClientRect(); rects.set(node, rect); geometryReadCount++ }
      return rect
    }
    const nodes: Element[] = []
    for (const portal of portals()) {
      const style = styleOf(portal)
      if (portal.hasAttribute('hidden') || style.display === 'none' || style.visibility === 'hidden') continue
      if (portal.matches(OPEN_FLOAT)) nodes.push(portal)
      nodes.push(...portal.querySelectorAll(OPEN_FLOAT))
    }
    for (const node of topLayers) if (node.isConnected) {
      nodes.push(node)
      // A transparent native layer container exposes its actual painted Portal
      // surfaces. The opened container is bounded; #root stays unscanned.
      if (styleOf(node).pointerEvents === 'none') nodes.push(...node.querySelectorAll(OPEN_FLOAT))
    }
    // A menu's checked item also has data-state=open. Capture its mounted Content once.
    // A replacement workface hides this document's Browser stages via the
    // existing geometry lease. Do not project its UI (or attached menus) back
    // over a retiring native view while the visibility acknowledgement arrives.
    const windowWorkface = nodes.some(node => node.matches('[data-overlay-window-workface][data-state="open"]') && !node.closest('[hidden]'))
    const unique = windowWorkface ? [] : [...new Set(nodes)]
    const candidates = unique.filter(node => {
      const style = styleOf(node)
      if (style.display === 'none' || style.visibility === 'hidden' || node.getAttribute('data-state') === 'closed') return false
      // A transparent full-window wrapper is not a float's painted surface. Its children are.
      if (style.backgroundColor === 'rgba(0, 0, 0, 0)' && unique.some(child => child !== node && node.contains(child))) {
        const rect = rectOf(node)
        return rect.width < win.innerWidth || rect.height < win.innerHeight
      }
      return true
    })
    const nativeOwner = (node: Element): Element | null => {
      const owner = node.closest('[popover]')
      return owner && topLayers.has(owner) ? owner : null
    }
    // DOM descendants in another native top layer paint independently of their
    // ancestor. Capturing only the ancestor would crop the child's dialog.
    const nativeOrder = new Map([...topLayers].map((node, index) => [node, index + 1]))
    const floats = candidates.filter(node => !candidates.some(parent => parent !== node && parent.contains(node) && nativeOwner(parent) === nativeOwner(node)))
      .sort((left, right) => compareOverlayPaintOrder(left, right, nativeOrder, styleOf))
    const regions: NativeOverlayRegion[] = []
    const activeFloats: Element[] = []
    const staticFloats = new Set<Element>()
    const stages: Element[] = []
    let warning: string | undefined
    const failedModals = new Map<string, string>()
    const modalParts = new Map<string, Set<string>>()
    for (const node of floats) {
      // A scaled entry can initially miss a Browser that its final box overlaps.
      // Stabilize mounted floats before capture geometry whenever this Window has native content.
      if (nativeDemand) {
        staticFloats.add(node)
        if (!staticSurfaces.has(node)) {
          node.setAttribute('data-native-overlay-motion', 'static')
          staticSurfaces.add(node)
          styles.delete(node); rects.delete(node)
        }
      }
      const style = styleOf(node)
      if (style.display === 'none' || style.visibility === 'hidden' || node.getAttribute('data-state') === 'closed') continue
      const rect = rectOf(node)
      if (rect.width <= 0 || rect.height <= 0) continue
      activeFloats.push(node)
      const modalId = node.getAttribute('data-overlay-modal-id')
      const part = node.getAttribute('data-overlay-modal-part')
      const modal: NativeOverlayRegion['modal'] = modalId && (part === 'scrim' || part === 'content') ? { id: modalId, part } : undefined
      if (modal) {
        const parts = modalParts.get(modal.id) ?? new Set<string>()
        parts.add(modal.part); modalParts.set(modal.id, parts)
      }
      const bounds = rendererCssBoundsToWindowDip(rect, zoomFactor())
      const overlapping = !nativeDemand || nativeDemand.bounds.some(native => boundsOverlap(bounds, native))
      // Main must validate a complete modal even when only its scrim crosses native pixels.
      if (!modal && !overlapping) continue
      const emptyScrim = modal?.part === 'scrim'
      const scrim = emptyScrim ? style.backgroundColor : undefined
      // Chrome capture is composited against the Renderer. Only an opaque content box with
      // uniform native-clippable corners may be projected; never invent alpha by colour removal.
      const solid = opaqueComputedColor(style.backgroundColor) && Number(style.opacity || '1') === 1 &&
        (!style.clipPath || style.clipPath === 'none') && (!style.maskImage || style.maskImage === 'none') &&
        [style.borderTopRightRadius, style.borderBottomLeftRadius, style.borderBottomRightRadius].every(radius => radius === style.borderTopLeftRadius)
      if (!emptyScrim && !solid) {
        warning = 'Floating content has transparency or an unsupported clip. The Browser remains available; close the floating panel. Its transparency has not been replaced with an opaque window background.'
        if (modal) failedModals.set(modal.id, warning)
        continue
      }
      if (!emptyScrim && rect.width >= win.innerWidth && rect.height >= win.innerHeight) {
        warning = 'Full-window floating content cannot be projected as a bitmap. The Browser remains available; close the floating panel.'
        if (modal) failedModals.set(modal.id, warning)
        continue
      }
      let id = ids.get(node)
      if (!id) { id = `chrome-${++nextId}`; ids.set(node, id) }
      const browserStages = Array.from(node.querySelectorAll('[data-native-browser-stage]')).flatMap(stage => {
        const browserId = stage.getAttribute('data-native-browser-stage'), box = rectOf(stage)
        if (!browserId || box.width <= 0 || box.height <= 0) return []
        stages.push(stage)
        return [{ browserId, bounds: rendererCssBoundsToWindowDip(box, zoomFactor()) }]
      })
      regions.push({ id, bounds, radius: (Number.parseFloat(style.borderTopLeftRadius) || 0) * zoomFactor(),
        ...(modal ? { modal } : {}),
        ...(scrim !== undefined ? { scrim } : {}), ...(browserStages.length ? { browserStages } : {}) })
    }
    for (const [id, parts] of modalParts) if (!parts.has('content') || !parts.has('scrim')) {
      failedModals.set(id, 'The complete dialog surface could not be observed. Your original request is kept; retry displaying the dialog.')
    }
    // A rejected required member cannot leave its original scrim projected alone.
    const groups = new Map<string, NativeOverlayRegion[]>()
    for (const region of regions) {
      if (region.modal && failedModals.has(region.modal.id)) continue
      const key = region.modal?.id ?? region.id
      const group = groups.get(key) ?? []
      group.push(region); groups.set(key, group)
    }
    const accepted: NativeOverlayRegion[] = []
    let pixels = 0
    for (const group of groups.values()) {
      const cost = group.reduce((sum, region) => sum + (region.scrim !== undefined || nativeDemand && !nativeDemand.bounds.some(native => boundsOverlap(region.bounds, native))
        ? 0 : Math.ceil(region.bounds.width) * Math.ceil(region.bounds.height)), 0)
      if (accepted.length + group.length > NATIVE_OVERLAY_LIMIT || pixels + cost > NATIVE_OVERLAY_PIXEL_LIMIT) {
        warning = 'Floating content exceeds the native chrome budget. The Browser remains available; close an unused floating panel.'
        const modal = group[0]?.modal
        if (modal) failedModals.set(modal.id, warning)
      } else { accepted.push(...group); pixels += cost }
    }
    // Budget grouping does not change the paint order of independent accessories.
    const acceptedIds = new Set(accepted.map(region => region.id))
    accepted.splice(0, accepted.length, ...regions.filter(region => acceptedIds.has(region.id)))
    releaseMotion(staticFloats)
    const observed = [...new Set([...activeFloats, ...stages])]
    if (geometry.length !== observed.length || geometry.some((node, index) => node !== observed[index])) {
      resize.disconnect()
      for (const release of releasePositions) release()
      releasePositions = []
      for (const node of observed) resize.observe(node)
      if (typeof win.IntersectionObserver === 'function') for (const node of observed) if (html(node)) {
        let initial = true
        const release = autoUpdate(node, node, () => { if (!initial) schedule('resize') }, {
          ancestorScroll: false, ancestorResize: false, elementResize: false, layoutShift: true, animationFrame: false
        })
        initial = false; releasePositions.push(release)
      }
      geometry = observed
    }
    geometryBounds = new Map(observed.map(node => [node, rectOf(node)]))
    watched = activeFloats
    if (hoveredFloat && !watched.includes(hoveredFloat)) { hoveredFloat = undefined; hoveredStage = undefined }
    publish(accepted, warning)
    for (const [modalId, message] of failedModals) {
      const scope = body.ownerDocument.getElementById(modalId)
      if (scope?.getAttribute('data-overlay-modal-scope') === modalId) scope.dispatchEvent(new win.CustomEvent(MODAL_PRESENTATION_FAILURE_EVENT, { detail: { message } }))
    }
    observe?.({ reason: 'collect', scheduled: false, coalesced: false, candidateCount: unique.length,
      geometryReadCount, nativeDemandCount: nativeDemand?.bounds.length ?? null, collectMs: win.performance.now() - started })
    ensureFrame()
  }
  const schedule = (reason: RendererOverlayObservation['reason']): void => {
    if (disposed) return
    const requested = nativeDemand?.bounds.length !== 0
    const coalesced = requested && Boolean(frame)
    collectRequested ||= requested
    ensureFrame()
    observe?.({ reason, scheduled: requested && !coalesced && Boolean(frame), coalesced, nativeDemandCount: nativeDemand?.bounds.length ?? null })
  }
  const observer = new win.MutationObserver(records => {
    if (records.some(record => record.target === body && record.type === 'childList')) bind()
    // Opening/closing/style mutations always refresh. Content below an explicitly
    // hidden scope cannot repaint native chrome; do not lay out another visible float for it.
    const relevant = records.some(record => {
      if (record.target === body || record.type === 'attributes' && ['style', 'class', 'data-state', 'hidden'].includes(record.attributeName ?? '')) return true
      let node = element(record.target) ? record.target : record.target.parentElement
      while (node && node !== body) {
        if (node.hasAttribute('hidden') || node.getAttribute('data-state') === 'closed' || html(node) &&
          (node.style.display === 'none' || node.style.visibility === 'hidden')) return false
        if (topLayers.has(node)) break
        node = node.parentElement
      }
      return true
    })
    if (relevant) schedule('mutation')
  })
  const bind = (): void => {
    observer.disconnect()
    if (nativeDemand?.bounds.length === 0) return
    observer.observe(body, { childList: true })
    for (const portal of portals()) observer.observe(portal, {
      subtree: true, childList: true, characterData: true, attributes: true,
      attributeFilter: ['data-state', 'style', 'class', 'hidden', 'aria-expanded', 'aria-disabled', 'data-native-browser-stage']
    })
    // HTML popovers live in the native DOM top layer, often inside #root. Observe only the opened
    // target named by the toggle event, never terminal/editor content or a whole-document scan.
    for (const node of topLayers) if (node.isConnected) observer.observe(node, {
      subtree: true, childList: true, characterData: true, attributes: true,
      attributeFilter: ['data-state', 'style', 'class', 'hidden', 'aria-expanded', 'aria-disabled', 'data-native-browser-stage']
    })
  }
  // The same mounted float can close and reopen between capture frames. Its original
  // DOM leave/close is authoritative even while its sibling native page still has input.
  const clearHover = (): void => { hoveredFloat = undefined; hoveredStage = undefined }
  const onPointerLeave = (event: Event): void => {
    if (event.target === hoveredFloat || event.target === hoveredStage) clearHover()
  }
  const onBeforeToggle = (event: Event): void => {
    if ((event as ToggleEvent).newState === 'closed' && event.target === hoveredFloat) clearHover()
  }
  const onToggle = (event: Event): void => {
    const target = event.target
    if (!element(target) || !target.hasAttribute('popover')) return
    if ((event as ToggleEvent).newState === 'open') {
      topLayers.delete(target)
      topLayers.add(target)
      // ToggleEvent.source is the actual HTML popover invoker/implicit anchor; never scan #root.
      const source = (event as ToggleEvent & { source?: Element | null }).source
      if (element(source)) topLayerSources.set(target, source)
      else topLayerSources.delete(target)
    } else {
      topLayers.delete(target)
      topLayerSources.delete(target)
      if (target === hoveredFloat) clearHover()
    }
    bind()
    schedule('toggle')
  }
  const onScroll = (event: Event): void => {
    if (watched.length === 0) return
    const target = event.target
    if (target === event.currentTarget || target === body.ownerDocument) { schedule('scroll'); return }
    if (!element(target)) return
    if (watched.some(node => node.contains(target) || target.contains(node) || target.contains(topLayerSources.get(node) ?? null))) schedule('scroll')
  }
  const onResize = (): void => schedule('resize')
  const onFont = (): void => schedule('font')
  const onVisibility = (): void => {
    if (body.ownerDocument.visibilityState === 'hidden') { win.cancelAnimationFrame(frame); frame = 0 }
    else schedule('resize')
  }
  bind()
  collect()
  win.addEventListener('resize', onResize)
  win.addEventListener('scroll', onScroll, true)
  body.addEventListener('toggle', onToggle, true)
  body.addEventListener('beforetoggle', onBeforeToggle, true)
  body.addEventListener('pointerleave', onPointerLeave, true)
  body.ownerDocument.fonts?.addEventListener('loadingdone', onFont)
  body.ownerDocument.addEventListener('visibilitychange', onVisibility)
  return { setNativeDemand(visibility) {
    if (disposed) return
    nativeDemand = visibility
    if (visibility.bounds.length === 0) {
      releaseMotion()
      win.cancelAnimationFrame(frame); frame = 0
      observer.disconnect(); resize.disconnect(); geometry = []; geometryBounds.clear(); watched = []; collectRequested = false
      for (const release of releasePositions) release()
      releasePositions = []
      clearHover(); publish([]); schedule('demand')
    } else { bind(); schedule('demand') }
  }, handleNativeInput(input) {
    if (disposed) return
    const float = input.overlayId ? watched.find(node => ids.get(node) === input.overlayId && node.isConnected && (!node.hasAttribute('popover') || topLayers.has(node)) && node.getAttribute('data-state') !== 'closed' &&
      win.getComputedStyle(node).display !== 'none' && win.getComputedStyle(node).visibility !== 'hidden') : undefined
    const ownedStage = float ? Array.from(float.querySelectorAll('[data-native-browser-stage]')).find(stage =>
      stage.getAttribute('data-native-browser-stage') === input.browserId) : undefined
    if (input.overlayId && !ownedStage) return
    if (input.type === 'escape') {
      if (!float || !ownedStage) return
      const event = new win.KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true })
      ownedStage.dispatchEvent(event)
      if (!event.defaultPrevented && html(float) && (float.popover === 'auto' || float.popover === 'hint') && float.matches(':popover-open')) float.hidePopover()
      return
    }
    if (!Number.isFinite(input.x) || !Number.isFinite(input.y)) return
    const hit = body.ownerDocument.elementFromPoint(input.x, input.y)
    const target = hit?.closest('[data-native-browser-stage]')
    const stage = ownedStage ?? target
    if (!stage || stage.getAttribute('data-native-browser-stage') !== input.browserId) return
    const pointer = (type: string, relatedTarget: EventTarget | null = null): PointerEvent => new win.PointerEvent(type, {
      bubbles: true, composed: true, clientX: input.x, clientY: input.y, relatedTarget,
      button: input.button, pointerType: 'mouse', isPrimary: true
    })
    const floatPointer = (node: Element, type: 'pointerenter' | 'pointerleave', relatedTarget: EventTarget | null): void => {
      node.dispatchEvent(new win.PointerEvent(type, { bubbles: false, clientX: input.x, clientY: input.y,
        relatedTarget, pointerType: 'mouse', isPrimary: true }))
    }
    if (input.type === 'pointerLeave') {
      if (hit && stage.contains(hit)) return
      stage.dispatchEvent(pointer('pointerout', hit))
      if (float && (!hit || !float.contains(hit))) { floatPointer(float, 'pointerleave', hit); if (hoveredFloat === float) hoveredFloat = undefined }
      if (hoveredStage === stage) hoveredStage = undefined
      return
    }
    // A moved/closed original stage cannot route input into a different Chrome control.
    if (target !== stage) return
    // Raw DOM panel owners listen to non-bubbling enter/leave. pointerover/out alone does
    // not make the UA synthesize those events for a notice from a sibling native page.
    if (hoveredFloat !== float) {
      if (hoveredFloat) floatPointer(hoveredFloat, 'pointerleave', stage)
      if (float) floatPointer(float, 'pointerenter', hoveredStage ?? null)
      hoveredFloat = float
    }
    if (hoveredStage !== stage) {
      const previous = hoveredStage
      previous?.dispatchEvent(pointer('pointerout', stage))
      stage.dispatchEvent(pointer('pointerover', previous ?? null))
      hoveredStage = stage
    }
    stage.dispatchEvent(pointer(input.type === 'pointerDown' ? 'pointerdown' : 'pointermove'))
    if (input.type !== 'pointerDown') return
    for (const node of topLayers) {
      if (!html(node) || (node.popover !== 'auto' && node.popover !== 'hint') || !node.matches(':popover-open')) continue
      const rect = node.getBoundingClientRect()
      if (input.x < rect.left || input.x >= rect.right || input.y < rect.top || input.y >= rect.bottom) node.hidePopover()
    }
  }, dispose() {
    disposed = true
    releaseMotion()
    hoveredStage = undefined
    hoveredFloat = undefined
    win.cancelAnimationFrame(frame)
    observer.disconnect()
    resize.disconnect()
    for (const release of releasePositions) release()
    releasePositions = []
    win.removeEventListener('resize', onResize)
    win.removeEventListener('scroll', onScroll, true)
    body.removeEventListener('toggle', onToggle, true)
    body.removeEventListener('beforetoggle', onBeforeToggle, true)
    body.removeEventListener('pointerleave', onPointerLeave, true)
    body.ownerDocument.fonts?.removeEventListener('loadingdone', onFont)
    body.ownerDocument.removeEventListener('visibilitychange', onVisibility)
    publish([])
  } }
}

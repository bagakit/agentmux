import { type ComponentType, type ReactNode } from 'react'
import { useWorkbenchDocument } from '../lib/workbench-document'
import { createPortal } from 'react-dom'
import { ModalPortal, useModalOverlayContainer } from '@agentmux/client-ui/components/Modal'

export const OVERLAY_LAYER_BANDS = {
  windowChrome: 'window-chrome',
  tooltip: 'tooltip',
  popover: 'popover',
  service: 'service',
  dialog: 'dialog'
} as const

export type OverlayLayerBand = (typeof OVERLAY_LAYER_BANDS)[keyof typeof OVERLAY_LAYER_BANDS]

const WINDOW_OVERLAY_HOST_ID = 'agentmux-window-overlay-host'
const dismissedOverlayEvents = new WeakSet<Event>()

/** One input event dismisses one overlay layer; the original input still receives it. */
export function markWindowOverlayDismissal(event: Event): void { dismissedOverlayEvents.add(event) }
export function wasWindowOverlayDismissed(event: Event): boolean { return dismissedOverlayEvents.has(event) }

const interactiveOverlay = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [role="tooltip"], [data-state="open"], [data-state="delayed-open"]'
const interactionHosts = new WeakMap<HTMLElement, HTMLElement>()

function captureNativeInvoker(host: HTMLElement): void {
  const document = host.ownerDocument
  const active = document.activeElement
  const popover = active?.nodeType === 1 ? active.closest<HTMLElement>('[popover]') : null
  if (popover && popover !== host && !host.contains(popover) && popover.matches(':popover-open')) {
    // DOM ancestry is the native auto-popover's light-dismiss ownership. A
    // higher manual layer alone does not preserve that ancestor on pointerup.
    if (host.parentElement !== popover) popover.appendChild(host)
  } else if (host.parentElement?.hasAttribute('popover') && !host.parentElement.matches(':popover-open')) {
    // A closed empty Portal may have followed its former invoker during render.
    // Recover that same host before the next ordinary Dialog's autofocus runs.
    const root = document.getElementById(WINDOW_OVERLAY_HOST_ID)
    if (root) root.appendChild(host)
  }
}

/** Promote only new interactive surfaces; persistent window chrome stays painted. */
function bindWindowOverlayTopLayer(host: HTMLElement): void {
  const document = host.ownerDocument
  host.setAttribute('popover', 'manual')
  const active = new Set<Element>()
  const chromeEntry = (node: Element) => { const chrome = node.closest('[data-overlay-layer="window-chrome"]'); return chrome && host.contains(chrome) }
  const eligible = (node: Element) => { const closed = node.closest('[data-state="closed"]')
    return node.matches(interactiveOverlay) && (!closed || !host.contains(closed)) && !chromeEntry(node) }
  // A native child enters the browser top layer itself. Its descendants belong
  // to that surface, including menus or tooltips added after it opens.
  const nativeSurface = ':popover-open, dialog:modal'
  const withinNativeChild = (node: Element) => {
    const scope = node.closest('[popover], dialog:not([open]), dialog:modal')
    return scope && scope !== host && host.contains(scope)
  }
  function updateHost(opened: boolean) {
    if (!host.isConnected || typeof host.showPopover !== 'function') return
    const shown = host.matches(':popover-open')
    // A native child can open in the same commit as its window surface.
    // Entering the top layer now would put the host above that child.
    if (!opened && ((shown && active.size > 0) || host.querySelector(nativeSurface))) return
    if (active.size === 0) {
      if (shown) host.hidePopover()
      const root = document.getElementById(WINDOW_OVERLAY_HOST_ID)
      if (root && host.parentElement !== root) root.appendChild(host)
    } else if (opened || !shown) {
      if (shown) host.hidePopover()
      host.showPopover()
    }
  }
  host.addEventListener('toggle', event => {
    if (event.target !== host && event.newState === 'closed' && (event.target as Element).matches('[popover], dialog')) updateHost(false)
  }, true)
  const observer = new (document.defaultView?.MutationObserver ?? MutationObserver)(records => {
    let opened = false
    const admit = (node: Element) => {
      if (eligible(node) && !withinNativeChild(node) && !active.has(node)) {
        active.add(node)
        // A focused tooltip and a parent arriving with its already-open native
        // child both keep their existing position in the browser top layer.
        if (node.getAttribute('role') !== 'tooltip' && !node.querySelector(nativeSurface)) opened = true
      }
    }
    function admitSubtree(element: Element) {
      if (chromeEntry(element) || withinNativeChild(element)) return
      admit(element)
      for (const child of element.querySelectorAll(interactiveOverlay)) admit(child)
    }
    for (const record of records) {
      if (record.type === 'childList') {
        for (const node of record.addedNodes) if (node.nodeType === 1) admitSubtree(node as Element)
      } else {
        const target = record.target as Element
        if (record.attributeName === 'popover' || (record.attributeName === 'open' && target.matches('dialog'))) admitSubtree(target)
        else if (record.attributeName !== 'open') admit(target)
      }
    }
    for (const node of active) if (!host.contains(node) || !eligible(node) || withinNativeChild(node)) active.delete(node)
    if (!host.isConnected) { observer.disconnect(); return }
    updateHost(opened)
  })
  observer.observe(host, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-state', 'role', 'popover', 'open'] })
}

/**
 * Internal helper to synchronously and idempotently ensure that the shared
 * window overlay host exists directly under document.body outside #root.
 *
 * This eliminates the race condition where child overlay portals resolve their
 * container during render before <WindowOverlayHost /> commits to the DOM.
 */
function ensureWindowOverlayHost(document: Document = globalThis.document): HTMLElement | null {
  if (typeof document === 'undefined') return null
  // The host is a single window identity. Descendant selectors traverse retained
  // terminal content before reaching this body child on every Portal render.
  let host = document.getElementById(WINDOW_OVERLAY_HOST_ID)
  if (!host) {
    host = document.createElement('div')
    host.id = WINDOW_OVERLAY_HOST_ID
    host.className = 'window-overlay-host'
    host.dataset.overlayHost = ''
    document.body.appendChild(host)
  } else if (!host.classList.contains('window-overlay-host')) {
    host.classList.add('window-overlay-host')
  }
  return host
}

function ensureInteractionHost(document: Document = globalThis.document): HTMLElement | null {
  const root = ensureWindowOverlayHost(document)
  if (!root) return null
  let host = interactionHosts.get(root)
  if (!host?.isConnected) {
    host = document.createElement('div')
    host.id = WINDOW_OVERLAY_HOST_ID + '-interaction'
    host.className = 'window-overlay-host'
    host.dataset.overlayHost = 'interaction'
    root.appendChild(host)
    interactionHosts.set(root, host)
    bindWindowOverlayTopLayer(host)
  }
  captureNativeInvoker(host)
  return host
}

export function getWindowOverlayHost(document: Document = globalThis.document): HTMLElement | null {
  if (typeof document === 'undefined') return null
  return ensureInteractionHost(document)
}

/**
 * Resolves the overlay target container synchronously.
 * Guarantees that the shared host exists in document.body so Radix and other portals
 * never receive undefined or silently fall back to document.body.
 */
export function resolveOverlayContainer(
  container?: HTMLElement | Element | DocumentFragment | null,
  document: Document = globalThis.document
): HTMLElement | Element | DocumentFragment {
  if (container) return container
  const host = ensureInteractionHost(document)
  if (!host) {
    if (typeof document !== 'undefined') {
      throw new Error(
        'WindowOverlayHost is not mounted: overlays require [data-overlay-host] and must not silently fall back to document.body.'
      )
    }
    return undefined as unknown as HTMLElement
  }
  return host
}

export function useWindowOverlayHost(): HTMLElement | null {
  return useModalOverlayContainer(ensureInteractionHost(useWorkbenchDocument()))
}

/**
 * Window-level host component.
 * Idempotently adopts the synchronously created host element in document.body outside #root.
 */
export function WindowOverlayHost({ children }: { children?: ReactNode } = {}) {
  const document = useWorkbenchDocument()
  if (typeof document === 'undefined') return null
  const host = ensureWindowOverlayHost(document)
  if (!host) return null
  return createPortal(children ?? null, host)
}

export interface WindowOverlayPortalProps {
  children: ReactNode
  layer?: OverlayLayerBand
  container?: Element | null
}

export function WindowOverlayPortal({
  children,
  layer = OVERLAY_LAYER_BANDS.popover,
  container
}: WindowOverlayPortalProps) {
  const document = useWorkbenchDocument()
  const host = useWindowOverlayHost()
  const target = container ?? (layer === OVERLAY_LAYER_BANDS.windowChrome ? ensureWindowOverlayHost(document) : host)
  if (!target) return null
  return createPortal(
    <div
      className="window-overlay-host__entry"
      data-overlay-layer={layer}
    >
      {children}
    </div>,
    target
  )
}

/** Keep the maintained Portal's behavior while targeting this original workface's document. */
export function DocumentOverlayPortal({ component: Portal, container, ...props }: {
  component: ComponentType<{ children?: ReactNode; container?: Element | DocumentFragment | null | undefined; forceMount?: true }>
  children?: ReactNode
  container?: Element | DocumentFragment | null | undefined
  forceMount?: true
}) {
  const document = useWorkbenchDocument()
  const root = resolveOverlayContainer(container, document)
  const owned = useModalOverlayContainer(root)
  if (Portal !== ModalPortal && container == null && owned === null) return null
  return <Portal {...props} container={Portal === ModalPortal ? root : container ?? owned} />
}

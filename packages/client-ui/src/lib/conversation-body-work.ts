import { useLayoutEffect, useState, type RefObject } from 'react'
import { useClientUiOwnerDocument } from '../overlay-host.js'
import { observeVisibleWork } from './use-visible-work.js'
import { markProgrammaticReadingScroll } from './reading-scroll.js'
import { conversationRangeIntersects, conversationSelectedRange } from './use-conversation-reading-selection.js'
import { readingAnchorInPlace, restoreReadingOffset, selectedConversationReadingNode, type ReadingOffset } from './conversation-reading-anchor.js'

/** The host owns follow intent. Layout changes apply its current choice. */
export type ConversationReadingGeometry = {
  viewport(): HTMLElement | null
  content?(): HTMLElement | null
  following(): boolean
  /** Return false if the current viewport no longer accepts a pin. */
  pinToBottom(): boolean | void
  /** An explicit local reading action can pause the host’s follow intent. */
  pauseFollowing?(): void
  /** Desktop can retain a terminal segment outside the shared record sequence. */
  captureAnchor?(): void
  restoreAnchor?(cause?: 'resize'): void
  onLayout?(cause: 'resize' | undefined, pinned: boolean): void
}
type Body = { node: HTMLElement; primaryMessageBody: boolean; mount(): void }
type Anchor = ReadingOffset & { node: HTMLElement; viewport: HTMLElement }

/** The host owns the viewport even before its first page overflows. */
export function conversationScrollParent(root: HTMLElement | null, geometry?: ConversationReadingGeometry): HTMLElement | null {
  const viewport = geometry?.viewport()
  return root && viewport?.contains(root) ? viewport : root?.parentElement?.closest<HTMLElement>('[data-workbench-reading-scroll]') ?? null
}
export function conversationReadingNode(node: HTMLElement): HTMLElement | null {
  return node.dataset.conversationProcessKey ? node.querySelector<HTMLElement>('.wf-card--observation > .wf-observation__header > .wf-head') : node
}

export function useConversationBodyWork(root: RefObject<HTMLElement | null>, active: boolean, revision: unknown, geometry?: ConversationReadingGeometry) {
  const [work] = useState(() => new ConversationBodyWork())
  const ownerDocument = useClientUiOwnerDocument()
  useLayoutEffect(() => { work.connect(root.current, active, geometry) })
  const delegated = Boolean(geometry?.captureAnchor)
  useLayoutEffect(() => { work.updateShells() }, [work, revision, active, ownerDocument, delegated])
  useLayoutEffect(() => () => work.disconnect(), [work])
  return work
}

/** One reading position's DOM work. Holds nodes/callbacks, never message bodies or Reader facts. */
export class ConversationBodyWork {
  private root: HTMLElement | null = null
  private owner: Document | null = null
  private viewport: HTMLElement | null = null
  private active = false
  private generation = 0
  private geometry: ConversationReadingGeometry | undefined
  private observer: IntersectionObserver | undefined
  private resize: ResizeObserver | undefined
  private frame: number | undefined
  private mounting: HTMLElement | null = null
  private bodies = new Map<HTMLElement, Body>()
  private shells = new Set<HTMLElement>()
  private near = new Set<HTMLElement>()
  private anchor: Anchor | null = null
  private anchorCaptured = false
  private cleanup: (() => void) | undefined

  connect(root: HTMLElement | null, active: boolean, geometry?: ConversationReadingGeometry): void {
    const changedOwner = Boolean(this.geometry?.captureAnchor) !== Boolean(geometry?.captureAnchor)
    this.geometry = geometry
    const viewport = active && root ? conversationScrollParent(root, geometry) : null
    if (!changedOwner && root === this.root && root?.ownerDocument === this.owner && viewport === this.viewport && active === this.active) return
    this.disconnect()
    if (changedOwner) this.shells.clear()
    this.root = root; this.owner = root?.ownerDocument ?? null; this.viewport = viewport; this.active = active
    if (!root || !active) return
    const owner = root.ownerDocument, view = owner.defaultView, generation = this.generation
    const valid = () => this.generation === generation && this.root === root && this.active && root.ownerDocument === owner
    this.observer = observeVisibleWork(owner, entries => {
        if (!valid()) return
        for (const entry of entries) {
          const node = entry.target as HTMLElement
          if (entry.isIntersecting) this.near.add(node); else this.near.delete(node)
        }
        if (!this.anchorCaptured && this.near.size) this.capture()
        this.schedule()
      }, { root: viewport, rootMargin: '600px 0px' })
    if (this.observer) {
      for (const node of this.bodies.keys()) this.observer.observe(node)
      for (const node of this.shells) this.observer.observe(node)
    }
    const Resize = view?.ResizeObserver
    if (Resize) {
      this.resize = new Resize(() => { if (valid() && owner.visibilityState !== 'hidden') { this.restore('resize'); this.schedule() } })
      this.resize.observe(root)
      const content = geometry?.content?.()
      if (content && content !== root) this.resize.observe(content)
      if (viewport) this.resize.observe(viewport)
    }
    const scroll = () => {
      if (!valid()) return
      if (!this.geometry?.captureAnchor) {
        // A retained selection may be visible before the first observer delivery.
        const known = this.near.size > 0 || this.anchor !== null
        const range = known ? null : conversationSelectedRange(owner.getSelection())
        if (known || range && conversationRangeIntersects(root, range)) this.capture()
      }
      this.schedule()
    }
    const visibility = () => {
      if (!valid()) return
      if (owner.visibilityState === 'hidden') this.cancel()
      else { this.capture(); this.schedule() }
    }
    const focusout = () => { if (valid()) this.schedule() }
    viewport?.addEventListener('scroll', scroll, { passive: true })
    viewport?.addEventListener('focusout', focusout)
    owner.addEventListener('visibilitychange', visibility)
    this.cleanup = () => { viewport?.removeEventListener('scroll', scroll); viewport?.removeEventListener('focusout', focusout); owner.removeEventListener('visibilitychange', visibility) }
    // The initial IntersectionObserver delivery establishes the reading band
    // after layout. Connection itself has no content displacement to preserve.
    this.schedule()
  }
  disconnect(): void {
    this.generation += 1
    this.cancel(); this.observer?.disconnect(); this.resize?.disconnect(); this.cleanup?.()
    this.observer = undefined; this.resize = undefined; this.cleanup = undefined
    this.near.clear(); this.mounting = null; this.anchor = null; this.anchorCaptured = false; this.active = false
  }
  updateShells(): void {
    // A host that captures its own anchor already tracks the rows. The root
    // still supplies the first visible layout, even for a page of short text.
    const next = new Set<HTMLElement>(!this.root ? [] : this.geometry?.captureAnchor
      ? [this.root] : this.root.querySelectorAll<HTMLElement>('[data-conversation-layout-key]'))
    for (const node of this.shells) if (!next.has(node)) { this.observer?.unobserve(node); this.near.delete(node) }
    for (const node of next) if (!this.shells.has(node)) this.observer?.observe(node)
    this.shells = next
  }
  register(node: HTMLElement, mount: () => void, primaryMessageBody = false): () => void {
    this.bodies.set(node, { node, mount, primaryMessageBody }); this.observer?.observe(node)
    const shell = this.observer && !this.geometry?.captureAnchor && node.closest<HTMLElement>('[data-conversation-layout-key]')
    if (shell && !this.shells.has(shell)) { this.shells.add(shell); this.observer?.observe(shell) }
    this.schedule()
    return () => {
      this.bodies.delete(node); this.near.delete(node); this.observer?.unobserve(node)
      if (this.mounting === node) { this.mounting = null; this.schedule() }
    }
  }
  beginReadingAt(control: HTMLElement): void {
    const viewport = this.viewport, pauseFollowing = this.geometry?.pauseFollowing
    if (!viewport || !pauseFollowing || !this.available() || !this.root?.contains(control)) return
    const bounds = viewport.getBoundingClientRect(), rect = control.getBoundingClientRect()
    if (rect.height === 0 || rect.bottom <= bounds.top || rect.top >= bounds.bottom) return
    pauseFollowing()
    this.anchor = { node: control, viewport, offset: rect.top - bounds.top }
    this.anchorCaptured = true
  }
  capture(cold = false): boolean {
    if (!this.available() || this.geometry?.following()) return false
    if (this.geometry?.captureAnchor) { this.geometry.captureAnchor(); this.anchorCaptured = true; return true }
    const viewport = this.viewport
    if (!viewport) return false
    const bounds = viewport.getBoundingClientRect()
    const candidates = this.near.size || !cold ? this.near : this.shells
    const selected = this.root && selectedConversationReadingNode(this.root, '[data-conversation-layout-key]', shell => {
      const rect = conversationReadingNode(shell)?.getBoundingClientRect()
      return Boolean(rect && rect.height > 0 && rect.bottom > bounds.top && rect.top < bounds.bottom)
    }, () => candidates)
    const selectedNode = selected && conversationReadingNode(selected)
    const selectedRect = selectedNode?.getBoundingClientRect()
    if (selectedNode && selectedRect && selectedRect.height > 0 && selectedRect.bottom > bounds.top && selectedRect.top < bounds.bottom) {
      this.anchor = { node: selectedNode, viewport, offset: selectedRect.top - bounds.top }; this.anchorCaptured = true; return true
    }
    const retained = this.anchor
    if (retained?.viewport === viewport && this.root?.contains(retained.node) &&
      readingAnchorInPlace(retained.node, bounds, retained)) return true
    let first: Anchor | null = null
    for (const shell of candidates) {
      if (!this.shells.has(shell)) continue
      const node = conversationReadingNode(shell)
      if (!node) continue
      const rect = node.getBoundingClientRect()
      if (rect.height > 0 && rect.bottom > bounds.top && rect.top < bounds.bottom && (!first || rect.top < first.offset + bounds.top))
        first = { node, viewport, offset: rect.top - bounds.top }
    }
    // A physical scroll can outrun the observer. Do not restore a stale row
    // on resize while waiting for the next visible band.
    this.anchor = first
    this.anchorCaptured = Boolean(first)
    return Boolean(first)
  }
  restore(cause?: 'resize', preserveAnchor = true): void {
    if (!this.available()) return
    let pinned = false
    if (this.geometry?.following()) pinned = this.geometry.pinToBottom() !== false
    else if (preserveAnchor && this.geometry?.restoreAnchor) this.geometry.restoreAnchor(cause)
    else if (preserveAnchor && this.anchor?.node.isConnected && this.root?.contains(this.anchor.node)) {
      const { node, viewport } = this.anchor
      const before = viewport.scrollTop
      this.anchor = restoreReadingOffset(viewport, node, this.anchor)
      if (viewport.scrollTop !== before) markProgrammaticReadingScroll(viewport)
    }
    this.geometry?.onLayout?.(cause, pinned)
  }
  committed(node: HTMLElement, captured: boolean): void {
    this.restore(undefined, captured)
    if (this.mounting === node) { this.mounting = null; this.schedule() }
  }
  private available(): boolean {
    return Boolean(this.active && this.root?.isConnected && this.root.ownerDocument === this.owner && this.owner?.visibilityState !== 'hidden')
  }
  private cancel(): void {
    if (this.frame !== undefined) this.owner?.defaultView?.cancelAnimationFrame(this.frame)
    this.frame = undefined
  }
  private schedule(): void {
    if (!this.available() || !this.observer || this.mounting || this.frame !== undefined || this.bodies.size === 0) return
    const candidates = [...this.near].filter(node => this.bodies.has(node))
    if (!candidates.length) return
    const view = this.owner?.defaultView
    if (!view) return
    const owner = this.owner, generation = this.generation
    this.frame = view.requestAnimationFrame(() => {
      if (owner !== this.owner || generation !== this.generation) return
      this.frame = undefined
      if (!this.available()) return
      const bounds = this.viewport?.getBoundingClientRect() ?? { top: 0, bottom: view.innerHeight }
      const following = this.geometry?.following() === true
      let next: Body | undefined, distance = Infinity
      for (const node of this.near) {
        const body = this.bodies.get(node)
        if (!body || !node.isConnected || node.ownerDocument !== this.owner) continue
        if (node.contains(this.owner?.activeElement ?? null)) continue
        const rect = node.getBoundingClientRect()
        if (rect.height <= 0 || rect.bottom < bounds.top - 600 || rect.top > bounds.bottom + 600) continue
        const gap = rect.bottom <= bounds.top ? bounds.top - rect.bottom + 1 : rect.top >= bounds.bottom ? rect.top - bounds.bottom + 1 : 0
        // Following prioritizes actual on-screen prose at the tail, even when
        // earlier placeholders or a later attachment all have the same gap.
        const preferTail = following && gap === 0 && distance === 0 && next &&
          (body.primaryMessageBody !== next.primaryMessageBody ? body.primaryMessageBody
            : Boolean(next.node.compareDocumentPosition(node) & node.DOCUMENT_POSITION_FOLLOWING))
        if (gap < distance || preferTail) { distance = gap; next = body }
      }
      if (!next) return
      this.bodies.delete(next.node); this.observer?.unobserve(next.node); this.near.delete(next.node)
      this.mounting = next.node
      next.mount()
      // Its before-mutation snapshot captures the current reader before the body commits.
    })
  }
}

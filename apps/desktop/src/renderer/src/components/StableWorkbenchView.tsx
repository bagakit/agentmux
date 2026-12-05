import { returnWorkbenchWindow } from '../lib/workbench-windows'
import { SpatialWindowGrip } from './SpatialWindowGrip'
import { WorkbenchWindowPlaceholder } from './WorkbenchWindowPlaceholder'
import { isMacPlatform } from '../lib/host-platform'
import { DesktopClientUiProvider } from './DesktopClientUiProvider'
import { Component, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { MotePresentationContext } from '../lib/mote-presentation-context'
import { WorkbenchPresentationContext, WorkbenchBrowserTargetsContext, type BrowserControlConfirmation, type WorkbenchViewTarget } from '../lib/workbench-presentation'
import { workbenchReturnContext } from '../lib/workbench-return-context'
import { workbenchReturnLabel, type WorkbenchReturnSelection } from '../../../shared/workbench-windows'
import { workbenchRegionProjectionSlotId } from '../lib/workbench-projection'
import { tabSwitchObservation } from '../lib/tab-switch-observation'
import { WorkbenchDocumentContext, useWorkbenchDocument, useWorkbenchWindowChrome } from '../lib/workbench-document'
import { registerWorkbenchHost, workbenchDocumentIdentity, useWorkbenchDocumentVisibility, useWorkbenchSurfaceDocument, type WorkbenchSurface, type WorkbenchWindowPlacement } from '../lib/workbench-window-registry'
import type { AppWindowTarget } from '@agentmux/core/control'
import { createWorkbenchReadingPlacement } from '../lib/workbench-reading-placement'
import { createWorkbenchHostPlacement } from '../lib/workbench-host-placement'

class OutgoingWorkbenchPlacement extends Component<{
  visible: boolean
  destination: string | HTMLElement
  capture(): void
  children: ReactNode
}> {
  getSnapshotBeforeUpdate(previous: Readonly<typeof this.props>): null {
    if (previous.visible && previous.destination !== this.props.destination) this.props.capture()
    return null
  }

  componentDidUpdate(): void {}

  render(): ReactNode { return this.props.children }
}

/** One React/terminal tree; only its existing DOM host changes spatial parent. */
export function StableWorkbenchView({ homeId, targetId, primaryTabId, nativeRegionId, active, visible = true, retainHiddenPlacement = true, claimedDestinations, retainedRegionId, homeNotice, surface, moteInputIntent, moteContextKey, survey, controlsOpen, onBrowserControlConfirmation, onSelectRegion, projection, reference, returnSelection, windowTarget, windowNoticeProjection, kind = 'tab', children }: {
  homeId: string
  /** Only the unique primary View carries an input-retention identity. */
  primaryTabId?: string | undefined
  /** The original Region leaf supplies its actual identity, not the selected sibling. */
  nativeRegionId?: string | undefined
  kind?: 'tab' | 'region'
  targetId: string | null
  active: boolean
  visible?: boolean
  /** A content-role handoff can require its exact slot even while hidden. Ordinary reading keeps its placement. */
  retainHiddenPlacement?: boolean
  /** Other presentations taking ownership of exact slots for the same original workface. */
  claimedDestinations?: ReadonlySet<string> | undefined
  retainedRegionId: string | null
  surface?: import('../lib/workbench-presentation').WorkbenchViewTarget['surface']
  moteInputIntent?: 'main' | 'member' | undefined
  moteContextKey?: string | undefined
  survey?: boolean | undefined
  controlsOpen?: boolean | undefined
  onBrowserControlConfirmation?: BrowserControlConfirmation | undefined
  onSelectRegion?: ((regionId: string) => void) | undefined
  projection?: import('../lib/workbench-projection').WorkbenchProjection | undefined
  reference?: import('../lib/workbench-projection').WorkbenchProjectionSelection | undefined
  /** The window owner requests this exact occurrence without changing the presentation selection. */
  returnSelection?: WorkbenchReturnSelection | undefined
  windowTarget?: AppWindowTarget | undefined
  /** A projection of content contained in this independent View. */
  windowNoticeProjection?: Pick<WorkbenchViewTarget, 'hostId' | 'surface' | 'active' | 'visible'> | undefined
  /** The existing projection owner describes a borrowed View at its original slot. */
  homeNotice?: ReactNode
  children: ReactNode
}) {
  const parentDocument = useWorkbenchDocument()
  const parentChrome = useWorkbenchWindowChrome()
  const [host] = useState(() => {
    const element = document.createElement('div')
    element.className = kind === 'region' ? 'retained-workbench-region' : 'retained-workbench-view'
    return element
  })
  const [reading] = useState(() => createWorkbenchReadingPlacement(host))
  const [commitSlot] = useState(() => createWorkbenchHostPlacement(host))
  const committedReading = useRef({ active: false, visible: false })
  const retryAttach = useRef<(() => void) | null>(null)
  const wasVisible = useRef(false)
  useLayoutEffect(() => reading.listen(() => {
    if (wasVisible.current) reading.capture(true, true)
    // The replacement may belong to a different React subtree from this View.
    queueMicrotask(() => retryAttach.current?.())
  }), [reading])
  const [placedHostId, setPlacedHostId] = useState(homeId)
  const [placementRequest, setWindowPlacement] = useState<{ placement: WorkbenchWindowPlacement | null; revision: number }>({ placement: null, revision: 0 })
  const windowPlacement = placementRequest.placement
  const noticeProjectionTarget = windowPlacement ? windowNoticeProjection : undefined
  const noticeTargetId = noticeProjectionTarget?.hostId ?? targetId
  const surfaceDocument = useWorkbenchSurfaceDocument(noticeProjectionTarget?.surface ?? surface)
  const placementRevision = useRef(0)
  const [hostDocument, setHostDocument] = useState(host.ownerDocument)
  const placementWaiters = useRef<Array<{ placement: WorkbenchWindowPlacement | null; resolve(): void; reject(error: Error): void }>>([])
  const frozenTarget = useRef<AppWindowTarget | null>(null)
  const originalTarget = useMemo<AppWindowTarget | null>(() => frozenTarget.current ?? windowTarget ?? (reference && (kind === 'region' ? nativeRegionId : primaryTabId)
    ? kind === 'region' ? { kind: 'region', displayWorkspaceId: reference.displayWorkspaceId, groupId: reference.groupId, tabId: reference.tabId, regionId: nativeRegionId! }
      : { kind: 'tab', displayWorkspaceId: reference.displayWorkspaceId, groupId: reference.groupId, tabId: reference.tabId }
    : null), [kind, nativeRegionId, primaryTabId, reference?.displayWorkspaceId, reference?.groupId, reference?.tabId, windowTarget])
  const returnTargets = useContext(WorkbenchBrowserTargetsContext)
  const returnHint = useRef({ surface, survey, projection, reference, returnSelection, returnTargets, windowPlacement })
  useLayoutEffect(() => { returnHint.current = { surface, survey, projection, reference, returnSelection, returnTargets, windowPlacement } })
  useLayoutEffect(() => {
    if (!originalTarget) return
    return registerWorkbenchHost({ target: originalTarget, host, getReturnContext: () => {
      if (originalTarget.kind === 'surface') return null
      const hint = returnHint.current
      if (hint.windowPlacement) return workbenchReturnContext({ ...hint, returnContext: hint.windowPlacement.returnContext ?? null },
        hint.reference && originalTarget.kind === 'region' ? { ...hint.reference, regionId: originalTarget.regionId } : hint.reference)
      // Repeatable Browser content can keep its canonical tree parked in Space.
      // Its unique visible occurrence, rather than that parking owner, is origin.
      const sources = hint.returnTargets.filter(source => source.visible === true && source.reference &&
        source.reference.displayWorkspaceId === originalTarget.displayWorkspaceId && source.reference.groupId === originalTarget.groupId &&
        source.reference.tabId === originalTarget.tabId && (originalTarget.kind === 'tab' || source.projection?.entity.kind !== 'region' ||
          source.projection.entity.regionId === originalTarget.regionId))
      if (sources.length === 1) {
        const source = sources[0]!, reference = source.reference!
        return workbenchReturnContext(source, originalTarget.kind === 'region' ? { ...reference, regionId: originalTarget.regionId } : reference)
      }
      if (hint.returnTargets.length) return null
      return workbenchReturnContext(hint, hint.reference && originalTarget.kind === 'region'
        ? { ...hint.reference, regionId: originalTarget.regionId } : hint.reference)
    }, place: placement => new Promise<void>((resolve, reject) => {
      frozenTarget.current = placement ? originalTarget : null
      placementWaiters.current.push({ placement, resolve, reject })
      // An equal desired value still requires its own physical placement commit.
      setWindowPlacement({ placement, revision: ++placementRevision.current })
    }) })
  }, [originalTarget, host])
  useLayoutEffect(() => () => { for (const waiter of placementWaiters.current.splice(0)) waiter.reject(new Error('Original workface host departed before placement confirmation.')) }, [])
  const documentVisible = useWorkbenchDocumentVisibility(hostDocument)
  const windowActive = windowPlacement !== null
  const presentedActive = (windowActive || active) && documentVisible
  const presentedVisible = (windowActive || visible) && documentVisible
  const chrome = useMemo(() => {
    if (windowPlacement && originalTarget && hostDocument !== document && windowPlacement.destination.ownerDocument === hostDocument) {
      return { identity: windowPlacement.window, target: originalTarget, nativeControls: isMacPlatform(),
        returnLabel: originalTarget.kind === 'surface' ? 'Return to main window' : workbenchReturnLabel(windowPlacement.returnContext),
        onReturn: () => { void returnWorkbenchWindow(windowPlacement.window) } }
    }
    return parentDocument === hostDocument ? parentChrome : null
  }, [hostDocument, originalTarget, parentChrome, parentDocument, windowPlacement])
  const documentContext = useMemo(() => ({ document: hostDocument, window: windowPlacement?.window ?? workbenchDocumentIdentity(hostDocument), chrome }), [hostDocument, windowPlacement, chrome])
  const spatialChrome = windowPlacement && chrome && chrome.target.kind !== 'surface' && chrome.identity === windowPlacement.window ? chrome : null
  const displayReference = useMemo(() => windowPlacement && frozenTarget.current && frozenTarget.current.kind !== 'surface' && reference
    ? { ...reference, displayWorkspaceId: frozenTarget.current.displayWorkspaceId, groupId: frozenTarget.current.groupId, tabId: frozenTarget.current.tabId,
      ...(frozenTarget.current.kind === 'region' ? { regionId: frozenTarget.current.regionId } : {}) } : reference, [windowPlacement, reference])
  const presentation = useMemo(() => ({ active: presentedActive, retainedRegionId, tabHostId: placedHostId, surface, returnSelection, ...(windowPlacement ? { returnContext: windowPlacement.returnContext ?? null } : {}), moteInputIntent, moteContextKey, survey, controlsOpen, onBrowserControlConfirmation, onSelectRegion, projection, reference: displayReference }),
    [presentedActive, retainedRegionId, placedHostId, surface, returnSelection, windowPlacement, moteInputIntent, moteContextKey, survey, controlsOpen, onBrowserControlConfirmation, onSelectRegion, projection, displayReference])
  const parking = useRef<HTMLDivElement>(null)
  const showHomeNotice = Boolean(homeNotice)
  const [noticeHome, setNoticeHome] = useState<HTMLElement | null>(null)
  const [noticeProjection, setNoticeProjection] = useState<HTMLElement | null>(null)
  const switchTarget = useMemo(() => reference ? { ...reference, presentationId: projection?.presentationId ?? surface ?? 'space' } : null,
    [reference?.displayWorkspaceId, reference?.groupId, reference?.tabId, reference?.regionId, projection?.presentationId, surface])
  // Reveal and spatial moves update this owner; cleanup means its exact identity departed.
  const placementFacts = useRef({ visible, destinationId: targetId ?? homeId })
  useLayoutEffect(() => { placementFacts.current = { visible, destinationId: targetId ?? homeId } }, [visible, targetId, homeId])
  useLayoutEffect(() => {
    if (!switchTarget || (kind === 'region') !== (projection?.entity.kind === 'region')) return
    return tabSwitchObservation.registerPlacement(switchTarget, () => placementFacts.current.visible && host.isConnected &&
      host.parentElement?.id === placementFacts.current.destinationId && !host.closest('[hidden], [inert]'))
  }, [switchTarget, kind, projection?.entity.kind, host])
  useLayoutEffect(() => {
    const destinationId = windowPlacement?.destination.id ?? targetId ?? homeId
    const previouslyVisible = committedReading.current.visible
    committedReading.current = { active: presentedActive, visible: presentedVisible }
    if (!presentedVisible) commitSlot(null)
    const attach = () => {
      if (placementRequest.revision !== placementRevision.current) return false
      // A Region's exact home is its sibling slot, including while its parent
      // View is being reparented. It need not wait in inert parking for body lookup.
      const siblingHome = kind === 'region' && targetId === null
        ? Array.from(parking.current?.parentElement?.children ?? []).find(element => element.id === destinationId) : undefined
      const destination = windowPlacement?.destination ?? siblingHome ?? host.ownerDocument.getElementById(destinationId) ?? parentDocument.getElementById(destinationId) ?? surfaceDocument.getElementById(destinationId) ?? document.getElementById(destinationId)
      const displaced = placedHostId !== destinationId && claimedDestinations?.has(placedHostId)
      if (!destination) {
        commitSlot(null)
        // A replacement already owns this slot. Park the same tree while its exact home is restored.
        if (displaced && host.parentElement?.id === placedHostId && parking.current?.isConnected) {
          if (previouslyVisible) reading.capture(true)
          parking.current.moveBefore(host, null)
          reading.moved()
        }
        return false
      }
      if (host.parentElement !== destination) {
        const oldDocument = host.ownerDocument
        const crossDocument = oldDocument !== destination.ownerDocument
        const parent = host.parentElement
        // A live hidden View need not be moved back into an inert home. That
        // browser move destroys its scroll/selection even with moveBefore.
        // Keep the actual placement until reveal; explicit/window and detached
        // placements still run below and keep their original confirmations.
        if (retainHiddenPlacement && !displaced && !presentedVisible && wasVisible.current && !crossDocument && host.isConnected && parent?.isConnected && parent.id === placedHostId &&
          oldDocument.getElementById(placedHostId) === parent &&
          !windowPlacement && placementWaiters.current.length === 0) return true
        const connected = host.isConnected && destination.isConnected
        if (crossDocument || wasVisible.current) {
          // A connected move between visible slots preserves scroll in Chromium.
          // Hidden placement, removal and document adoption can reset it.
          reading.capture(crossDocument || !connected || !presentedVisible || Boolean(destination.closest('[hidden], [inert]')))
        }
        if (crossDocument) { destination.ownerDocument.adoptNode(host); destination.append(host) }
        else if (connected) destination.moveBefore(host, null)
        else destination.append(host)
        reading.moved()
        if (crossDocument) reading.restoreAdoption(presentedActive, presentedVisible)
      }
      reading.restoreAfterPlacement(() => committedReading.current)
      if (kind === 'tab' && displayReference) {
        host.dataset.workbenchViewReference = workbenchRegionProjectionSlotId('view', displayReference)
      } else {
        delete host.dataset.workbenchViewReference
      }
      if (primaryTabId && displayReference?.tabId === primaryTabId) {
        host.dataset.workbenchPrimaryTabId = primaryTabId
        host.dataset.workbenchPrimaryReference = workbenchRegionProjectionSlotId('primary', displayReference)
      } else {
        delete host.dataset.workbenchPrimaryTabId
        delete host.dataset.workbenchPrimaryReference
      }
      if (kind === 'region' && displayReference && nativeRegionId) {
        host.dataset.workbenchRegionReference = workbenchRegionProjectionSlotId('primary', { ...displayReference, regionId: nativeRegionId })
      } else {
        delete host.dataset.workbenchRegionReference
      }
      setHostDocument(host.ownerDocument)
      setPlacedHostId(destinationId)
      if (presentedVisible) commitSlot(destination)
      if (presentedVisible && host.isConnected && host.parentElement === destination) wasVisible.current = true
      if (placementWaiters.current.length && hostDocument === host.ownerDocument && placedHostId === destinationId) {
        // A committed DOM placement is applied even when its document cannot paint.
        queueMicrotask(() => {
          if (placementRequest.revision !== placementRevision.current || host.parentElement !== destination || host.ownerDocument !== hostDocument) return
          for (const waiter of placementWaiters.current.splice(0)) {
            if (waiter.placement?.destination === windowPlacement?.destination &&
              waiter.placement?.window.windowId === windowPlacement?.window.windowId &&
              waiter.placement?.window.documentGeneration === windowPlacement?.window.documentGeneration) waiter.resolve()
            else waiter.reject(new Error('A later placement replaced this original workface placement before confirmation.'))
          }
        })
      }
      // Confirm the actual placement before describing it. Pending targets retain
      // the original View; a destination hint alone does not prove it moved.
      setNoticeHome(windowPlacement || showHomeNotice && targetId !== null
        ? parentDocument.getElementById(homeId) ?? document.getElementById(homeId) : null)
      const projectionNotice = windowPlacement && noticeTargetId !== null && noticeTargetId !== homeId
      const projectionSlot = projectionNotice
        ? surfaceDocument.getElementById(noticeTargetId) ?? parentDocument.getElementById(noticeTargetId) ?? document.getElementById(noticeTargetId)
        : null
      setNoticeProjection(projectionSlot)
      if (switchTarget) tabSwitchObservation.observe(switchTarget)
      return !projectionNotice || projectionSlot !== null ||
        !(noticeProjectionTarget?.active ?? active) || !(noticeProjectionTarget?.visible ?? visible)
    }
    // Keep the already-mounted view in its last host while a Focus slot arrives.
    // Initial restoration has a private parking host, never a second view tree.
    if (!host.isConnected && parking.current) parking.current.append(host)
    let observer: MutationObserver | null = null
    const resolveAttachment = () => {
      if (attach()) {
        observer?.disconnect()
        observer = null
      } else if (!observer) {
        observer = new MutationObserver(resolveAttachment)
        for (const doc of new Set([document, parentDocument, surfaceDocument, host.ownerDocument])) {
          observer.observe(doc.body, { childList: true, subtree: true })
        }
      }
    }
    retryAttach.current = resolveAttachment
    resolveAttachment()
    return () => { retryAttach.current = null; observer?.disconnect() }
  }) // The original layout can replace a slot without changing its exact address.
  useLayoutEffect(() => () => { commitSlot(null); host.remove() }, [commitSlot, host])
  const windowNotice = windowPlacement && originalTarget ? <WorkbenchWindowPlaceholder target={originalTarget} placement={windowPlacement} /> : null
  // Only the home workbench and its Space view belong to the surrounding Mote.
  // Other destinations own their context, even when they reuse this exact Session.
  const inheritWorkspaceMote = surface === undefined || surface === 'space'
  const content = <WorkbenchDocumentContext.Provider value={documentContext}><WorkbenchPresentationContext.Provider value={presentation}>
    <div ref={parking} className="retained-workbench-parking" aria-hidden="true" inert />{createPortal(<DesktopClientUiProvider document={hostDocument}>
      <MotePresentationContext contextKey={moteContextKey} isolated={!inheritWorkspaceMote}>
        {spatialChrome ? <SpatialWindowGrip chrome={spatialChrome} /> : null}{children}
      </MotePresentationContext>
    </DesktopClientUiProvider>, host)}
    {noticeHome && (windowNotice ? createPortal(windowNotice, noticeHome)
      : targetId !== null && homeNotice ? createPortal(homeNotice, noticeHome) : null)}
    {windowNotice && noticeProjection && noticeProjection !== noticeHome ? createPortal(windowNotice, noticeProjection) : null}
  </WorkbenchPresentationContext.Provider></WorkbenchDocumentContext.Provider>
  return <OutgoingWorkbenchPlacement visible={presentedVisible} destination={windowPlacement?.destination ?? targetId ?? homeId}
    capture={() => reading.capture(!presentedVisible)}>{content}</OutgoingWorkbenchPlacement>
}

/** A knowledge surface keeps its mounted directory, editor and navigation owners across native windows. */
export function WorkbenchSurfaceHost({ surface, homeId, visible, children }: {
  surface: WorkbenchSurface; homeId: string; visible: boolean; children: ReactNode
}) {
  const target = useMemo(() => ({ kind: 'surface' as const, surface }), [surface])
  return <StableWorkbenchView homeId={homeId} targetId={null} active={visible} visible={visible} retainedRegionId={null}
    surface={surface} windowTarget={target}>{children}</StableWorkbenchView>
}

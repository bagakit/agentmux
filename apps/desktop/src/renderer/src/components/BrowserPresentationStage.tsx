import { Button } from '@agentmux/client-ui/components/Button'
import { useWorkbenchDocument, useWorkbenchWindowDocument } from '../lib/workbench-document'
import { observeWorkbenchHostPlacement } from '../lib/workbench-host-placement'
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type ReactNode, type Ref, type PointerEvent } from 'react'
import { createPortal } from 'react-dom'
import type { BrowserPresentationOccurrence, BrowserPresentationLease, BrowserPresentationCapture, BrowserPresentationGeometry, BrowserPresentationActivationReceipt, BrowserPresentationMouseModifier, BrowserPresentationEvent, BrowserBounds } from '../../../shared/contracts'
import { api } from '../lib/api'
import { LatestBrowserBoundsSynchronizer, focusRingYieldOf, hasPositiveBrowserStageGeometry, nativeBoundsClearOfFocusRing, regionAncestorOf, rendererCssBoundsToWindowDip } from '../lib/browser-bounds-sync'
import { browserStageInputVisible, observeBrowserStageGeometry } from '../lib/browser-stage-geometry'
import { ServiceNoticeDisclosure } from './ServiceNoticeDisclosure'
import type { WorkbenchViewTarget } from '../lib/workbench-presentation'
import type { AgentMuxBrowserControl } from '@agentmux/core'
import type { BrowserAgentControlPreferences } from '../../../shared/browser-agent-control'
import type { BrowserPageShortcutAction } from '../../../shared/browser-page-shortcuts'
import { BrowserControlBoundary } from './BrowserControlBoundary'

export type BrowserStagePresentation = {
  occurrence: BrowserPresentationOccurrence
  stageHostId: string
  visible: boolean
  active: boolean
  yieldToFocusRing: boolean
  clipToScrollport?: boolean
  target: WorkbenchViewTarget
}
export type WorkbenchBrowserPresentation = Omit<BrowserStagePresentation, 'occurrence'> & {
  occurrence: Omit<BrowserPresentationOccurrence, 'location'> & { location: Exclude<BrowserPresentationOccurrence['location'], { kind: 'inline' }> }
}

function captureTrackIds(stream: MediaStream): readonly [string, ...string[]] {
  const ids = stream.getTracks().map(track => track.id)
  const first = ids[0]
  if (!first) throw new Error('The page capture has no live media track')
  return [first, ...ids.slice(1)]
}

// Main grants one display-media source at a time to this App document. Keep
// arm, acquisition and acknowledgement together before another Pane arms it.
let captureTurn: Promise<void> = Promise.resolve()
function scheduleCapture(read: () => Promise<void>): Promise<void> {
  const operation = captureTurn.then(read, read)
  captureTurn = operation.catch(() => {})
  return operation
}

// Only an explicit release or a confirmed replacement retires Main's resources.
// A missing owner on a cold description says nothing about an existing lease.
function ownerRetired(previous: string | null | undefined, next: string | null | undefined) {
  return next === null || previous !== undefined && next !== undefined && previous !== next
}

/** One media owner per original BrowserPane; stage mounts only hold their own leases. */
export function useBrowserPresentationCapture(browserId: string, presentationOwnerId?: string | null) {
  const [stream, setStream] = useState<MediaStream | null>(null)
  const [captureId, setCaptureId] = useState<string | null>(null)
  const [nativeCoverage, setNativeCoverage] = useState<Extract<BrowserPresentationEvent, { type: 'native-coverage-changed' }>['coverage']>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [capturePhase, setCapturePhase] = useState<'idle' | 'arming' | 'acquiring' | 'confirming' | 'ready' | 'failed'>('idle')
  const media = useRef<{ capture: BrowserPresentationCapture; stream: MediaStream; detach: () => void;
    received: boolean; presented: boolean; confirming: Promise<void> | null } | null>(null)
  const captureRequest = useRef<BrowserPresentationCapture | null>(null)
  // An original Main revocation may arrive before its arm RPC response. Retain
  // it only for that in-flight arm, then match the returned capture identity.
  const armingRevocations = useRef<Map<string, Extract<BrowserPresentationEvent, { type: 'capture-revoked' }>['reason']> | null>(null)
  const confirmReceivedFrame = useCallback((held: NonNullable<typeof media.current>): Promise<void> => {
    if (media.current !== held || !held.received || held.presented) return Promise.resolve()
    if (held.confirming) return held.confirming
    const operation = api.browser.ackPresentationCapture(held.capture.captureId,
      { outcome: 'presented', trackIds: captureTrackIds(held.stream) }).then(() => {
      if (media.current === held) { held.presented = true; setNotice(null) }
    }).catch(error => {
      if (media.current === held) setNotice(`The preview frame could not be confirmed. ${error instanceof Error ? error.message : String(error)}`)
    }).finally(() => { if (held.confirming === operation) held.confirming = null })
    held.confirming = operation
    return operation
  }, [])
  const receivedFrame = useCallback((captureId: string) => {
    const held = media.current
    if (held?.capture.captureId !== captureId) return
    held.received = true
    void confirmReceivedFrame(held)
  }, [confirmReceivedFrame])
  const pending = useRef<Promise<void> | null>(null)
  const captureFailed = useRef(false)
  const generation = useRef(0)
  const inputChosen = useRef<string | null>(null)
  const ownerRevision = useRef(0)
  const [ownerClearedRevision, setOwnerClearedRevision] = useState(0)
  const inputIntentRevision = useRef(0)
  const inputSelectionLease = useRef<string | null>(null)
  const readInputIntentRevision = useCallback(() => inputIntentRevision.current, [])
  const inputSelection = useRef<Promise<void> | null>(null)
  const retireCapture = useCallback((reason: string | null) => {
    generation.current += 1
    pending.current = null
    captureRequest.current = null
    captureFailed.current = reason !== null
    const held = media.current
    media.current = null
    held?.detach()
    held?.stream.getTracks().forEach(track => track.stop())
    setStream(null); setCaptureId(null); setNotice(reason); setCapturePhase(reason ? 'failed' : 'idle')
  }, [])
  const ensureCapture = useCallback(function requestCapture(lease: BrowserPresentationLease, visibleCurrent: () => boolean): Promise<void> {
    if (media.current) return Promise.resolve()
    if (pending.current) {
      const current = generation.current
      return pending.current.then(() => {
        if (current === generation.current && visibleCurrent()) return requestCapture(lease, visibleCurrent)
      })
    }
    if (captureFailed.current) return Promise.resolve()
    const current = generation.current
    let retryRevokedArm = false
    setCapturePhase('arming')
    const read = async () => {
      if (current !== generation.current || !visibleCurrent()) {
        if (current === generation.current) setCapturePhase('idle')
        return
      }
      let capture: BrowserPresentationCapture | null = null
      let acquired: MediaStream | null = null
      try {
        const revoked = new Map<string, Extract<BrowserPresentationEvent, { type: 'capture-revoked' }>['reason']>()
        armingRevocations.current = revoked
        try { capture = await api.browser.armPresentationCapture(lease.leaseId) }
        finally { if (armingRevocations.current === revoked) armingRevocations.current = null }
        const revocation = revoked.get(capture.captureId)
        if (revocation === 'no-visible-presentations' && current === generation.current) {
          // This capture ended with its former reader, not with a page failure.
          // Retire its exact receipt before starting a new visible acquisition.
          await api.browser.ackPresentationCapture(capture.captureId, { outcome: 'failed', message: 'The original preview was hidden before its arm response arrived' }).catch(() => {})
          retryRevokedArm = true
          setCapturePhase('idle')
          return
        }
        if (current !== generation.current) {
          await api.browser.ackPresentationCapture(capture.captureId, { outcome: 'failed', message: 'The page preview request is no longer current' }).catch(() => {})
          return
        }
        captureRequest.current = capture
        setCapturePhase('acquiring')
        acquired = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false })
        if (current !== generation.current) {
          const trackIds = captureTrackIds(acquired)
          acquired.getTracks().forEach(track => track.stop())
          await api.browser.ackPresentationCapture(capture.captureId, { outcome: 'stopped', trackIds })
          return
        }
        setCapturePhase('confirming')
        const tracks = acquired.getTracks()
        await api.browser.ackPresentationCapture(capture.captureId, { outcome: 'ready', trackIds: captureTrackIds(acquired) })
        // The owner may have unmounted while the acknowledgement was in flight.
        if (current !== generation.current) {
          const trackIds = captureTrackIds(acquired)
          acquired.getTracks().forEach(track => track.stop())
          await api.browser.ackPresentationCapture(capture.captureId, { outcome: 'stopped', trackIds })
          return
        }
        const held = { capture, stream: acquired, received: false, presented: false, confirming: null as Promise<void> | null, detach: () => tracks.forEach(track => track.removeEventListener('ended', ended)) }
        const ended = () => {
          if (current !== generation.current || media.current !== held) return
          const trackIds = captureTrackIds(held.stream)
          retireCapture('The live preview ended.')
          void api.browser.ackPresentationCapture(held.capture.captureId, { outcome: 'stopped', trackIds }).catch(() => {})
        }
        media.current = held
        tracks.forEach(track => track.addEventListener('ended', ended))
        if (tracks.some(track => track.readyState === 'ended')) { ended(); return }
        setStream(acquired); setCaptureId(capture.captureId); setNotice(null); setCapturePhase('ready')
      } catch (error) {
        acquired?.getTracks().forEach(track => track.stop())
        if (current === generation.current) {
          captureFailed.current = true
          setStream(null); setCaptureId(null)
          setNotice(`Live page preview is unconfirmed. ${error instanceof Error ? error.message : String(error)}`)
          setCapturePhase('failed')
        }
        if (capture) await api.browser.ackPresentationCapture(capture.captureId, { outcome: 'failed', message: error instanceof Error ? error.message : String(error) }).catch(() => {})
      }
    }
    const operation = scheduleCapture(read).finally(() => {
      if (pending.current === operation) pending.current = null
      // Queue after the former capture turn settles; never await a successor
      // inside the same serialized media-admission turn.
      if (retryRevokedArm && current === generation.current && visibleCurrent()) void requestCapture(lease, visibleCurrent)
    })
    pending.current = operation
    return operation
  }, [retireCapture])
  const retryCapture = useCallback((lease: BrowserPresentationLease, visibleCurrent: () => boolean) => {
    if (media.current) return confirmReceivedFrame(media.current)
    if (pending.current) return pending.current
    captureFailed.current = false
    return ensureCapture(lease, visibleCurrent)
  }, [ensureCapture, confirmReceivedFrame])
  const registered = useCallback(async (lease: BrowserPresentationLease, initialInputOwner: boolean, visible: boolean,
    inputCurrent: () => boolean, intentRevision: number | null, visibleCurrent: () => boolean) => {
    const current = generation.current
    if (visible && initialInputOwner && inputCurrent()) {
      // Await only real in-flight selections; another lease's receipt cannot select this one.
      while (inputSelection.current) {
        await inputSelection.current.catch(() => {})
        if (current !== generation.current || !inputCurrent()) return
      }
      if (inputChosen.current !== lease.leaseId && (inputChosen.current === null || intentRevision === inputIntentRevision.current)) {
        if (current !== generation.current || !inputCurrent()) return
        const selectedAt = ownerRevision.current
        inputSelectionLease.current = lease.leaseId
        const selection = api.browser.activatePresentation(lease.leaseId, { kind: 'select', focus: 'preserve' }).then(receipt => {
          if (current !== generation.current || !inputCurrent()) return
          // Viewing the page does not transfer its Agent-held native input owner.
          // Keep that refusal distinct from capture health and from a selected lease.
          if (receipt.outcome === 'input-unconfirmed' && receipt.reason === 'agent-control-active') return
          if (receipt.outcome !== 'selected') throw new Error(receipt.outcome === 'input-unconfirmed'
            ? receipt.message : 'The Browser presentation input owner could not be confirmed')
          if (ownerRevision.current === selectedAt) inputChosen.current = lease.leaseId
        }).finally(() => { if (inputSelection.current === selection) { inputSelection.current = null; inputSelectionLease.current = null } })
        inputSelection.current = selection
        await selection
      }
    }
    if (visible && current === generation.current && (!initialInputOwner || inputCurrent())) await ensureCapture(lease, visibleCurrent)
  }, [ensureCapture])
  const captureRetired = useEffectEvent((id: string, owner: typeof presentationOwnerId) =>
    id === browserId && ownerRetired(owner, presentationOwnerId))
  // Reset the shared media and any pending selection before a retained Stage
  // can register with a replacement owner, even if no capture was armed.
  useLayoutEffect(() => {
    const stop = api.browser.onPresentationEvent(event => {
      if (event.browserId !== browserId) return
      if (event.type === 'native-coverage-changed') {
        // Ready ACK can publish before its promise resolves; retain the fact and
        // match its capture generation at the consuming Stage.
        setNativeCoverage(current => current?.leaseId === event.coverage?.leaseId &&
          current?.captureId === event.coverage?.captureId ? current : event.coverage)
        return
      }
      if (event.type === 'input-owner-changed') {
        ownerRevision.current += 1
        // The expected pending selection confirms its own lease; it does not retire a newer queued UI intent.
        if (event.leaseId !== inputSelectionLease.current || event.leaseId === null) inputIntentRevision.current += 1
        inputChosen.current = event.leaseId
        if (event.leaseId === null) setOwnerClearedRevision(ownerRevision.current)
        return
      }
      if (event.type !== 'capture-revoked') return
      armingRevocations.current?.set(event.captureId, event.reason)
      const held = media.current
      if (held?.capture.captureId !== event.captureId && captureRequest.current?.captureId !== event.captureId) return
      // Main drops captures outright on release. Other revocations still await
      // the exact stopped tracks before the resources can be forgotten.
      const trackIds = held && event.reason !== 'source-released' ? captureTrackIds(held.stream) : null
      retireCapture(event.reason === 'no-visible-presentations' ? null : event.reason === 'source-replaced'
        ? 'The live preview source changed.'
        : `Live preview stopped (${event.reason}).`)
      if (held && trackIds) void api.browser.ackPresentationCapture(held.capture.captureId, { outcome: 'stopped', trackIds }).catch(() => {})
    })
    return () => {
      stop()
      inputChosen.current = null; inputSelection.current = null; inputSelectionLease.current = null
      setNativeCoverage(null)
      const held = media.current
      const trackIds = held && !captureRetired(browserId, presentationOwnerId) && captureTrackIds(held.stream)
      retireCapture(null)
      if (held && trackIds) void api.browser.ackPresentationCapture(held.capture.captureId, { outcome: 'stopped', trackIds }).catch(() => {})
    }
  }, [browserId, presentationOwnerId, retireCapture])
  return { presentationOwnerId, stream, captureId, nativeCoverage, notice, capturePhase, registered, ensureCapture, retryCapture, receivedFrame, ownerClearedRevision, readInputIntentRevision }
}

type MediaOwner = ReturnType<typeof useBrowserPresentationCapture>
/** A presentation owns geometry/lease/gesture only; page and Browser UI state stay in BrowserPane. */
export function BrowserPresentationStage({ browserId, navigationId, presentation, inputSelected, blocked, media, stageRef, noticeHost, onInputSelected, onPresentationRemoved, onPageKey, control, preferences, children }: {
  browserId: string; navigationId: string; presentation: BrowserStagePresentation; inputSelected: boolean; blocked: boolean
  control?: AgentMuxBrowserControl | undefined; preferences?: BrowserAgentControlPreferences | undefined
  media: MediaOwner; stageRef?: Ref<HTMLDivElement> | undefined; onInputSelected?: (() => void) | undefined; children?: ReactNode
  noticeHost?: HTMLElement | null
  onPresentationRemoved?: (() => void) | undefined
  /** A reserved chord pressed in the page while this presentation's lease holds it. */
  onPageKey?: ((action: BrowserPageShortcutAction) => void) | undefined
}) {
  const removed = useRef(onPresentationRemoved)
  removed.current = onPresentationRemoved
  const pageKey = useRef(onPageKey)
  pageKey.current = onPageKey
  const pageKeys = onPageKey !== undefined
  const occurrenceLocationKey = JSON.stringify(presentation.occurrence.location)
  const surface = presentation.target.surface
  const knowledgeSurface = surface === 'survey' || surface === 'recall' ? surface : undefined
  const windowDocument = useWorkbenchWindowDocument()
  const hostDocument = useWorkbenchDocument()
  const placed = useRef(false)
  const [hostVisible, setHostVisible] = useState(false)
  const element = useRef<HTMLDivElement | null>(null)
  const video = useRef<HTMLVideoElement>(null)
  const still = useRef<HTMLCanvasElement>(null)
  const [frameSize, setFrameSize] = useState<{ stream: MediaStream; width: number; height: number } | null>(null)
  const retainedFrame = useRef<MediaStream | null>(null)
  const lease = useRef<BrowserPresentationLease | null>(null)
  const press = useRef<Promise<BrowserPresentationActivationReceipt> | null>(null)
  const [retrying, setRetrying] = useState(false)
  useEffect(() => pageKeys ? api.browser.onPageKey(key => {
    if (key.browserId === browserId && key.leaseId === lease.current?.leaseId) pageKey.current?.(key.action)
  }) : undefined, [browserId, pageKeys])
  const [notice, setNotice] = useState<{ source: 'registration' | 'presentation' | 'input'; message: string } | null>(null)
  const [registrationPending, setRegistrationPending] = useState(true)
  const { presentationOwnerId } = media
  const latest = useRef({ browserId, presentationOwnerId, presentation, blocked, navigationId, inputSelected })
  latest.current = { browserId, presentationOwnerId, presentation, blocked, navigationId, inputSelected }
  const lastInputSelected = useRef(inputSelected)
  const selectionIntent = useRef<number | null>(inputSelected ? media.readInputIntentRevision() : null)
  if (lastInputSelected.current !== inputSelected) {
    lastInputSelected.current = inputSelected
    selectionIntent.current = inputSelected ? media.readInputIntentRevision() : null
  }
  const registrationRetry = useRef<((explicit?: boolean) => void) | null>(null)
  // A missing measurement leaves the last applied rectangle intact. Only an actual exit hides it.
  const geometry = useCallback((): BrowserPresentationGeometry | null => {
    const stage = element.current, facts = latest.current
    if (!stage?.isConnected || !placed.current || !facts.presentation.visible || facts.blocked) return { visible: false }
    const rect = stage.getBoundingClientRect()
    if (!hasPositiveBrowserStageGeometry(rect)) return null
    const bounds = { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
    const region = regionAncestorOf(stage), parent = region?.getBoundingClientRect()
    return { visible: true, ...(facts.presentation.clipToScrollport && !browserStageInputVisible(stage) ? { inputVisible: false } : {}), bounds: rendererCssBoundsToWindowDip(parent ? nativeBoundsClearOfFocusRing(bounds,
      { x: parent.x, y: parent.y, width: parent.width, height: parent.height }, focusRingYieldOf(region!, facts.presentation.yieldToFocusRing)) : bounds, api.ui.getZoomFactor()) }
  }, [])
  const synchronizer = useRef<LatestBrowserBoundsSynchronizer | null>(null)
  const visibleCurrent = useCallback((registered: BrowserPresentationLease) =>
    lease.current === registered && geometry()?.visible === true, [geometry])
  const inputCurrent = useCallback((registered: BrowserPresentationLease) =>
    latest.current.inputSelected && visibleCurrent(registered), [visibleCurrent])
  const stopGeometry = useRef<() => void>(() => {})
  const observe = useCallback(() => {
    stopGeometry.current()
    const update = () => {
      const next = geometry()
      if (!next) return
      if (!lease.current && next.visible) registrationRetry.current?.()
      synchronizer.current?.observe(next.visible ? next.bounds : null, next.visible ? next.inputVisible : undefined)
    }
    const stage = element.current
    stopGeometry.current = stage ? observeBrowserStageGeometry(stage, update,
      placed.current && latest.current.presentation.visible && !latest.current.blocked) : () => {}
    update()
  }, [geometry])
  const returnContextKey = JSON.stringify(presentation.occurrence.returnContext ?? null)
  useLayoutEffect(() => {
    let cancelled = false
    let registering = false
    const retired = () => latest.current.browserId === browserId && ownerRetired(presentationOwnerId, latest.current.presentationOwnerId)
    let failedRegistration: { navigationId: string; stageHostId: string } | null = null
    const failure = (error: unknown, source: 'registration' | 'presentation' = 'presentation') => {
      if (!cancelled) setNotice({ source, message: error instanceof Error ? error.message : String(error) })
    }
    const retry = (explicit = false) => {
      if (cancelled || registering || lease.current) return
      if (!explicit && failedRegistration?.navigationId === latest.current.navigationId &&
        failedRegistration.stageHostId === latest.current.presentation.stageHostId) return
      void mount().catch(failure)
    }
    const mount = async () => {
      if (presentationOwnerId === null || cancelled || registering || lease.current) return
      const initialGeometry = geometry()
      if (!initialGeometry?.visible) return
      registering = true
      failedRegistration = null
      setRegistrationPending(true)
      const { navigationId, presentation: { stageHostId } } = latest.current
      let registered: BrowserPresentationLease
      try {
        registered = await api.browser.registerPresentation({ ...(windowDocument ? { window: windowDocument } : {}), browserId,
          ...(presentationOwnerId !== undefined ? { presentationOwnerId } : {}),
          occurrence: knowledgeSurface ? { ...presentation.occurrence, surface: knowledgeSurface } : presentation.occurrence, geometry: initialGeometry })
      } catch (error) {
        failedRegistration = { navigationId, stageHostId }
        if (cancelled) removed.current?.()
        else failure(error, 'registration')
        return
      } finally {
        registering = false
        if (!cancelled) setRegistrationPending(false)
        // A new navigation or host can recover a failed registration. A successful
        // request already owns this occurrence, even before we publish its lease.
        if (failedRegistration && !cancelled) retry()
      }
      if (cancelled) { try { if (!retired()) await api.browser.removePresentation(registered.leaseId) } finally { removed.current?.() }; return }
      lease.current = registered
      setNotice(null) // A real lease confirms this registration.
      const writeGeometry = async (bounds: BrowserBounds | null, inputVisible?: boolean) => {
        const currentGeometry = geometry()
        const visibleInput = inputVisible ?? (currentGeometry === null || currentGeometry.visible && currentGeometry.inputVisible !== false)
        await api.browser.updatePresentation(registered.leaseId, bounds ? { visible: true, bounds, ...(visibleInput === false ? { inputVisible: false } : {}) } : { visible: false })
      }
      synchronizer.current = new LatestBrowserBoundsSynchronizer(writeGeometry, failure, () => {
        void media.registered(registered, latest.current.inputSelected, true, () => !cancelled && inputCurrent(registered), null,
          () => !cancelled && visibleCurrent(registered)).then(() => {
          if (!cancelled) setNotice(current => current?.source === 'presentation' ? null : current)
        }).catch(failure)
      })
      observe() // Native geometry stays current while preview capture is pending.
      await media.registered(registered, latest.current.inputSelected, visibleCurrent(registered), () => !cancelled && inputCurrent(registered), selectionIntent.current,
        () => !cancelled && visibleCurrent(registered))
    }
    registrationRetry.current = retry
    setRetrying(false)
    // Observe before registration: a retained or zero-size stage can become
    // consumable later without recreating its DOM or waking a cold page early.
    const mountTask = setTimeout(() => { if (!cancelled) observe() }, 0)
    return () => { cancelled = true; clearTimeout(mountTask); if (registrationRetry.current === retry) registrationRetry.current = null
      stopGeometry.current(); synchronizer.current?.dispose(); synchronizer.current = null
      press.current = null
      const current = lease.current; lease.current = null
      if (current && !retired()) void api.browser.removePresentation(current.leaseId).then(() => removed.current?.(), () => removed.current?.())
      else if (!registering) removed.current?.() }
  }, [browserId, presentationOwnerId, windowDocument?.windowId, windowDocument?.documentGeneration, presentation.occurrence.presentationId, occurrenceLocationKey, returnContextKey, knowledgeSurface, geometry, observe, inputCurrent, media.registered, media.ensureCapture])
  useLayoutEffect(() => { registrationRetry.current?.() }, [navigationId, presentationOwnerId])
  useLayoutEffect(() => {
    const stage = element.current
    const refresh = (mounted: boolean) => {
      // Adoption can precede this occurrence's new window document and lease.
      const visible = mounted && stage?.ownerDocument === hostDocument
      // Geometry follows every move immediately. Only a visibility change
      // needs a render to release or resume this Stage's video receiver.
      if (placed.current !== visible) {
        placed.current = visible
        setHostVisible(visible)
      }
      observe()
    }
    if (!stage || !presentation.visible || blocked) {
      refresh(false)
      return
    }
    return observeWorkbenchHostPlacement(stage, refresh)
  }, [presentation.visible, presentation.yieldToFocusRing, presentation.stageHostId, blocked, hostDocument, observe])
  // Returning to a workface can restore its connection. Ring and overlay
  // changes only refresh geometry, without replaying a failed registration.
  useLayoutEffect(() => { if (presentation.visible) registrationRetry.current?.(true) }, [presentation.visible])
  useLayoutEffect(() => {
    const current = lease.current
    if (!inputSelected || !current) return
    const next = geometry()
    if (!next?.visible) return
    // Selection confirms the latest geometry ACK before reusing this exact input intent.
    const writer = synchronizer.current, intent = selectionIntent.current
    if (!writer) return
    void writer.confirm(next.bounds, next.inputVisible).then(() => media.registered(current, latest.current.inputSelected, visibleCurrent(current),
      () => lease.current === current && inputCurrent(current), intent, () => lease.current === current && visibleCurrent(current))).catch(error => {
      if (lease.current === current && latest.current.inputSelected) setNotice({ source: 'presentation', message: String(error) })
    })
  }, [inputSelected, control?.owner, media.ownerClearedRevision, media.registered, geometry, inputCurrent, visibleCurrent])
  useLayoutEffect(() => {
    const current = lease.current
    if (media.capturePhase !== 'idle' || !current || !visibleCurrent(current)) return
    void media.ensureCapture(current, () => visibleCurrent(current))
  }, [media.capturePhase, media.ensureCapture, visibleCurrent])
  const [playbackRevision, setPlaybackRevision] = useState(0)
  const [playback, setPlayback] = useState<{ stream: MediaStream | null; phase: 'idle' | 'starting' | 'first-frame' | 'ready' | 'failed'; message?: string; retentionFailed?: true }>({ stream: null, phase: 'idle' })
  const nativeCovered = media.nativeCoverage !== null && media.nativeCoverage.captureId === media.captureId &&
    media.nativeCoverage.leaseId === lease.current?.leaseId
  // Hiding a workface can also detach its host in the next commit. Both
  // describe one receiver transition and must not silently retry a failed draw.
  const receiveFrames = !nativeCovered && hostVisible && presentation.visible && !blocked
  useLayoutEffect(() => {
    const node = video.current, canvas = still.current, stream = media.stream
    return () => {
      if (node?.srcObject === stream) node.srcObject = null
      if (canvas) { canvas.hidden = true; canvas.width = 0; canvas.height = 0 }
      retainedFrame.current = null
    }
  }, [media.stream])
  useLayoutEffect(() => {
    const node = video.current, canvas = still.current, stream = media.stream
    if (!node || !stream) { setPlayback({ stream: null, phase: 'idle' }); return }
    let cancelled = false, playing = false, frameDelivered = false
    let frameRequest: number | null = null
    const sizeChanged = () => {
      if (cancelled || node.srcObject !== stream || node.videoWidth <= 0 || node.videoHeight <= 0) return
      setFrameSize(current => current?.stream === stream && current.width === node.videoWidth && current.height === node.videoHeight
        ? current : { stream, width: node.videoWidth, height: node.videoHeight })
    }
    if (!receiveFrames) {
      // A paused MediaStream video can still receive and convert every frame.
      // Retain one local frame, then release only this redundant receiver.
      if (node.srcObject === stream && node.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && node.videoWidth > 0 && node.videoHeight > 0) {
        try {
          const context = canvas?.getContext('2d')
          if (!canvas || !context) throw new Error('The preview frame could not be retained.')
          canvas.width = node.videoWidth; canvas.height = node.videoHeight
          context.drawImage(node, 0, 0)
          canvas.hidden = false; retainedFrame.current = stream
        } catch (error) {
          if (canvas) { canvas.hidden = true; canvas.width = 0; canvas.height = 0 }
          retainedFrame.current = null
          setPlayback({ stream, phase: 'failed', retentionFailed: true, message: error instanceof Error ? error.message : String(error) })
          return // Keep the original receiver and page available for local retry.
        }
      }
      node.pause()
      node.srcObject = null
      setPlayback(current => current.stream === stream && (current.phase === 'ready' || current.phase === 'failed' && !current.retentionFailed)
        ? current : { stream, phase: 'idle' })
      return
    }
    if (node.srcObject !== stream) node.srcObject = stream
    setPlayback({ stream, phase: 'starting' })
    const ready = () => {
      if (cancelled || node.srcObject !== stream || !playing) return
      sizeChanged()
      if (media.captureId) media.receivedFrame(media.captureId)
      if (canvas) canvas.hidden = true
      retainedFrame.current = null
      setPlayback({ stream, phase: 'ready' })
    }
    const frame = () => {
      if (cancelled || node.srcObject !== stream || !playing) return
      if (node.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || node.videoWidth <= 0 || node.videoHeight <= 0) return
      if (retainedFrame.current !== stream || frameDelivered) ready()
    }
    // Register before play can present a static source's only fresh frame.
    // Remember an early delivery until the same play request is confirmed.
    if (retainedFrame.current === stream) frameRequest = node.requestVideoFrameCallback(() => {
      frameRequest = null; frameDelivered = true; ready()
    })
    node.addEventListener('loadeddata', frame); node.addEventListener('playing', frame); node.addEventListener('resize', sizeChanged)
    void node.play().then(() => {
      if (cancelled || node.srcObject !== stream) return
      playing = true; setPlayback({ stream, phase: 'first-frame' }); frame()
    }).catch(error => {
      if (!cancelled && node.srcObject === stream) {
        const message = error instanceof Error ? error.message : String(error)
        setPlayback({ stream, phase: 'failed', message })
      }
    })
    return () => { cancelled = true; node.removeEventListener('loadeddata', frame); node.removeEventListener('playing', frame); node.removeEventListener('resize', sizeChanged)
      if (frameRequest !== null) node.cancelVideoFrameCallback(frameRequest) }
  }, [media.stream, playbackRevision, receiveFrames])
  const point = (event: PointerEvent<HTMLDivElement>) => {
    const stage = element.current, frame = video.current
    if (!stage || !frame || !frame.videoWidth || !frame.videoHeight) return null
    const rect = stage.getBoundingClientRect()
    const scale = Math.min(rect.width / frame.videoWidth, rect.height / frame.videoHeight)
    const width = frame.videoWidth * scale, height = frame.videoHeight * scale
    const x = (event.clientX - rect.x - (rect.width - width) / 2) / width
    const y = (event.clientY - rect.y - (rect.height - height) / 2) / height
    return x >= 0 && x < 1 && y >= 0 && y < 1 ? { x, y } : null
  }
  const modifiers = (event: PointerEvent<HTMLDivElement>): BrowserPresentationMouseModifier[] => [
    ...(event.shiftKey ? ['shift' as const] : []), ...(event.ctrlKey ? ['control' as const] : []),
    ...(event.altKey ? ['alt' as const] : []), ...(event.metaKey ? ['meta' as const] : [])
  ]
  const down = (event: PointerEvent<HTMLDivElement>) => {
    if (playback.stream !== media.stream || playback.phase !== 'ready') return
    const current = lease.current, captureId = media.captureId, coordinates = point(event)
    if (blocked || !current || !captureId || !coordinates || event.pointerType !== 'mouse' || !event.isTrusted) return
    event.preventDefault(); event.stopPropagation()
    event.currentTarget.setPointerCapture(event.pointerId)
    const prepared = api.browser.activatePresentation(current.leaseId, { kind: 'prepare-first-press', navigationId, captureId,
      down: coordinates, button: event.button === 1 ? 'middle' : event.button === 2 ? 'right' : 'left', clickCount: 1, modifiers: modifiers(event) })
    press.current = prepared
    void prepared.then(result => { if (lease.current === current && result.outcome === 'input-unconfirmed') setNotice({ source: 'input', message: result.message }) })
      .catch(error => { if (lease.current === current) setNotice({ source: 'input', message: String(error) }) })
  }
  const up = async (event: PointerEvent<HTMLDivElement>, cancelled = false) => {
    const prepared = press.current, current = lease.current, coordinates = point(event), keys = modifiers(event)
    press.current = null
    if (!prepared || !current) return
    event.preventDefault(); event.stopPropagation()
    try {
      const result = await prepared
      if (lease.current !== current || result.outcome !== 'prepared') return
      const committed = await api.browser.activatePresentation(current.leaseId, coordinates && !blocked && !cancelled
        ? { kind: 'commit-first-press', inputScopeId: result.inputScopeId, up: coordinates, modifiers: keys }
        : { kind: 'cancel-first-press', inputScopeId: result.inputScopeId })
      if (lease.current !== current) return
      if (committed.outcome === 'input-unconfirmed') setNotice({ source: 'input', message: committed.message })
      else if (committed.outcome === 'input-dispatched') { setNotice(null); onInputSelected?.() }
    } catch (error) { if (lease.current === current) setNotice({ source: 'input', message: String(error) }) }
  }
  const retry = async () => {
    if (retrying) return
    if (playback.stream === media.stream && (playback.phase === 'failed' || playback.phase === 'first-frame')) { setPlaybackRevision(value => value + 1); return }
    const current = lease.current
    if (!current) { registrationRetry.current?.(true); return }
    setRetrying(true)
    try {
      const next = geometry()
      const writer = synchronizer.current
      if (!next || !writer) return
      await writer.confirm(next.visible ? next.bounds : null, next.visible ? next.inputVisible : undefined)
      if (lease.current !== current) return
      await media.registered(current, latest.current.inputSelected, next.visible, () => inputCurrent(current), null, () => visibleCurrent(current))
      if (lease.current === current && next.visible) await media.retryCapture(current, () => visibleCurrent(current))
      if (lease.current === current) setNotice(null)
    } catch (error) { if (lease.current === current) setNotice({ source: 'presentation', message: error instanceof Error ? error.message : String(error) }) }
    finally { if (lease.current === current) setRetrying(false) }
  }
  const playbackCurrent = playback.stream === media.stream ? playback : null
  const capturePending = media.capturePhase === 'arming' || media.capturePhase === 'acquiring' || media.capturePhase === 'confirming'
  const waiting = registrationPending ? 'Connecting page preview' : media.capturePhase === 'arming' ? 'Connecting live preview'
    : media.capturePhase === 'acquiring' ? 'Waiting for live preview' : media.capturePhase === 'confirming' ? 'Confirming live preview'
      : playbackCurrent?.phase === 'starting' ? 'Starting preview playback' : playbackCurrent?.phase === 'first-frame' ? 'Waiting for the first preview frame' : null
  const playbackError = playbackCurrent?.phase === 'failed' ? playbackCurrent.message : null
  const failure = notice?.message ?? media.notice ?? playbackError
  const presentationNotice = failure ?? waiting
  const previewTitle = failure ? notice?.source === 'registration' ? 'Page connection needs attention' : 'Page preview needs attention' : waiting
  const retryPending = retrying || registrationPending || capturePending || playbackCurrent?.phase === 'starting'
  const previewNotice = presentationNotice && previewTitle ?
    <ServiceNoticeDisclosure compact className="browser-presentation-notice" scope={`browser-presentation:${presentation.occurrence.presentationId}`}
      visible={presentation.visible} detailsTitle={previewTitle}
      notices={[{ id: 'live-preview', occurrence: navigationId, cause: presentationNotice, notice: {
        kind: failure ? 'process-degraded' : 'indeterminate',
        notice: { step: previewTitle, mode: presentationNotice, restore: 'The original page is kept.' }
      } }]}
      actions={<Button type="button" disabled={retryPending || !presentation.visible || blocked} title={!presentation.visible || blocked ? 'Return to this preview to retry' : undefined} onClick={() => void retry()}>
        {retryPending ? 'Waiting…' : notice?.source === 'registration' ? 'Retry connection' : playbackError || playbackCurrent?.phase === 'first-frame' ? 'Retry playback' : 'Retry preview'}
      </Button>}>
      <p role="status">{failure ? `${failure} The original page is kept.` : 'The original page remains available.'}</p>
    </ServiceNoticeDisclosure> : null
  return <div className="browser-presentation">
    {noticeHost && previewNotice ? createPortal(previewNotice, noticeHost) : previewNotice}
    <div className="browser-stage" data-native-browser-stage={browserId} data-browser-presentation-id={presentation.occurrence.presentationId}
      ref={node => { element.current = node; if (typeof stageRef === 'function') stageRef(node); else if (stageRef) stageRef.current = node }}
      onPointerDown={down} onPointerUp={event => void up(event)} onPointerCancel={event => void up(event, true)}>
      {media.stream ? <video ref={video} muted playsInline style={{ width: '100%', height: '100%', objectFit: 'contain', pointerEvents: 'none' }} /> : null}
      {media.stream ? <canvas ref={still} hidden aria-hidden="true" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'contain', pointerEvents: 'none' }} /> : null}
      {control?.owner === 'agent' && preferences && !nativeCovered && frameSize?.stream === media.stream && frameSize
        ? <BrowserControlBoundary preferences={preferences} viewport={frameSize} /> : null}
      {children}
    </div>
  </div>
}

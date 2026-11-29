import { isImeOwnedKeyboardEvent } from '@agentmux/client-ui/ime-keyboard-event'
import { IconButton } from '@agentmux/client-ui/components/IconButton'
import { useWorkbenchDocument } from '../lib/workbench-document'
import { createContext, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { ModalAttachmentDismissal } from '@agentmux/client-ui/components/Modal'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { autoUpdate, computePosition, offset, shift, size as floatingSize, type VirtualElement } from '@floating-ui/dom'
import type { AgentDisplayState, AgentProviderId } from '@agentmux/core'
import type { AgentAvatarAppearance, AppConfig } from '../../../shared/contracts'
import { useShallow } from 'zustand/react/shallow'
import { useObservedAppStore } from '../lib/use-observed-app-store'
import { sessionPresentationById } from '../lib/session-presentation'
import { observeAgentSession } from '../lib/agent-observation'
import { attentionAccentFor } from '../lib/attention-event'
import { PRESENCE_MARK_CORNERS } from '@agentmux/client-ui/presence-mark-corner'
import { AgentAvatarFace as AgentAvatarArtwork } from '@agentmux/client-ui/components/AgentAvatarFace'
import { agentProviderLabel } from '@agentmux/client-ui/components/AgentProviderIcon'
import { SettingsNavigation } from './SettingsNavigation'
import { SemanticIcon } from './semantic-icons'
import { describeAgentDisplayState } from '../../../shared/agent-state-presentation'
import { useWindowOverlayHost } from './WindowOverlayHost'

const ThemeObjectSettingsIcon = semanticIconComponent('object.settings')
const ThemeActionCloseIcon = semanticIconComponent('action.close')

type AvatarTimerRef = RefObject<ReturnType<typeof setTimeout> | undefined>

// Long-lived registrations own only DOM/timer refs and the latest committed close,
// never the render scope containing a caller's onOpen and its retained Session.
function avatarTimerCleanup(closeTimer: AvatarTimerRef, openTimer: AvatarTimerRef) {
  return () => {
    clearTimeout(closeTimer.current)
    clearTimeout(openTimer.current)
  }
}

function listenForAvatarDisclosureDismissal(document: Document, trigger: RefObject<HTMLElement | null>,
  panel: RefObject<HTMLElement | null>, close: RefObject<() => void>, closeTimer: AvatarTimerRef, openTimer: AvatarTimerRef) {
  const dismiss = (event: Event) => {
    if (event.type === 'visibilitychange' && document.visibilityState !== 'hidden') return
    if (event.type === 'pointerdown' && (trigger.current?.contains(event.target as Node) || panel.current?.contains(event.target as Node))) return
    close.current()
  }
  const escape = (event: KeyboardEvent) => { if (event.key === 'Escape' && !event.defaultPrevented) close.current() }
  const clearTimers = avatarTimerCleanup(closeTimer, openTimer)
  document.addEventListener('visibilitychange', dismiss)
  document.addEventListener('pointerdown', dismiss)
  document.addEventListener('keydown', escape)
  return () => {
    clearTimers()
    document.removeEventListener('visibilitychange', dismiss)
    document.removeEventListener('pointerdown', dismiss)
    document.removeEventListener('keydown', escape)
  }
}


/** Desktop presentation only; Core continues to own the Session and Provider facts. */
export const ExecutorIdentityContext = createContext<{
  config: AppConfig | null
}>({ config: null })

export function executorAvatarAppearance(config: AppConfig | null, executorId: string | undefined) {
  return executorId ? config?.executors[executorId]?.avatar ?? config?.appearance.agentAvatars?.[executorId] : undefined
}

/** The same face for an already resolved, read-only identity; no Store reader or disclosure. */
export function ResolvedAgentAvatar({ label, providerId, state, appearance, executorId, size = 18, tintMark = true }: {
  label: string; providerId?: AgentProviderId | undefined; state?: AgentDisplayState | undefined
  appearance?: AgentAvatarAppearance | undefined; executorId?: string | undefined; size?: number
  /** Monochrome hosts drop the per-face enamel filter they would immediately desaturate. */
  tintMark?: boolean
}) {
  const attention = state ? attentionAccentFor(state) : null
  return <span className={`agent-avatar${state ? ` status status--${state}` : ''}`} role="img" aria-label={label}
    data-executor-id={executorId} style={{ '--agent-avatar-size': `${size}px` } as CSSProperties}
    {...(attention ? { 'data-attention': attention } : {})}>
    <AgentAvatarFace provider={providerId} displayState={state} avatar={appearance} size={size} tintMark={tintMark} />
  </span>
}

function AgentAvatarFace({ provider, displayState, avatar, count, size, mark, tintMark = true, active = false }: {
  provider?: AgentProviderId | undefined; displayState?: AgentDisplayState | undefined
  avatar?: AgentAvatarAppearance | undefined; count?: number | undefined; size: number; mark?: ReactNode; tintMark?: boolean; active?: boolean
}) {
  const attention = displayState ? attentionAccentFor(displayState) : null
  return <>
    <AgentAvatarArtwork providerId={provider} appearance={avatar} size={size} mark={mark} tintMark={tintMark} />
    {displayState === 'working'
      ? <span className="agent-avatar__status agent-avatar__status--working" data-corner={PRESENCE_MARK_CORNERS.status} aria-label="Working" role="img"><SemanticIcon name="status.working" animation={active ? 'work' : 'none'} size={10} strokeWidth={2.4} /></span>
      : attention !== null || displayState === 'disconnected' ? <span className="agent-avatar__status status__dot" data-corner={PRESENCE_MARK_CORNERS.status} aria-hidden="true" /> : null}
    {count && count > 1 ? <span className="agent-avatar__count" data-corner={PRESENCE_MARK_CORNERS.count} aria-hidden="true">{count}</span> : null}
  </>
}

/** Every Executor surface shares its artwork, state marker and hover/focus disclosure here. */
export function AgentAvatar({ label, onOpen, providerId, state, appearance, count, executorId, sessionId, size = 18, detail, actionDisclosure, disclosure, visible = true, animateWork = true, inlineLabel, details, mark: identityMark }: {
  label?: string | undefined
  /** A single inline link trigger shares the existing artwork, status and disclosure. */
  inlineLabel?: string | undefined
  /** Supplementary host facts mount only while this same disclosure is open. */
  details?: ReactNode
  /** A host-resolved identity (for example a Mote) shares this trigger and status face. */
  mark?: ReactNode
  onOpen?: (() => void) | undefined
  providerId?: AgentProviderId | undefined
  state?: AgentDisplayState | undefined
  appearance?: AgentAvatarAppearance | undefined
  count?: number | undefined
  executorId?: string | undefined
  sessionId?: string | undefined
  size?: number
  detail?: string | undefined
  /** Composer alone opts into this same face as an explicit, pinnable action disclosure. */
  actionDisclosure?: ((controls: { close(restoreInput?: boolean): void }) => ReactNode) | undefined
  /** Existing Focus surfaces provide context content without changing onOpen navigation. */
  disclosure?: { label: string; scope: string; content: ReactNode; reference(): VirtualElement; mark?: ReactNode } | undefined
  visible?: boolean
  animateWork?: boolean
}) {
  const document = useWorkbenchDocument()
  const window = document.defaultView!
  const overlayHost = useWindowOverlayHost()
  const identity = useContext(ExecutorIdentityContext)
  const consumerScope = useMemo(() => ({ sessionIds: sessionId ? [sessionId] : [], navigation: false, liveSessionDisplay: visible }), [sessionId, visible])
  const session = useObservedAppStore('avatar', visible, consumerScope, useShallow((store) => {
    const entry = sessionId ? sessionPresentationById(store.sessions).get(sessionId) : undefined
    return entry?.kind === 'agent' ? {
      executorId: entry.executorId, providerId: entry.providerId, label: entry.label,
      state: entry.status.state, detail: visible ? entry.status.detail : undefined,
      active: animateWork && visible && observeAgentSession(entry, Date.now()).semantic === 'active'
    } : null
  }))
  const resolvedExecutorId = executorId ?? session?.executorId
  const executor = resolvedExecutorId ? identity.config?.executors[resolvedExecutorId] : undefined
  const provider = providerId ?? executor?.providerId ?? session?.providerId
  // Keep the persisted appearance while a user has not yet opened the Executor
  // template. New edits win immediately; the old entry is read-only until then.
  const avatar = appearance ?? executorAvatarAppearance(identity.config, resolvedExecutorId)
  const displayState = state ?? session?.state
  const name = label ?? session?.label ?? executor?.label ?? agentProviderLabel(provider ?? '')
  const statusDetail = detail ?? session?.detail
  const panelId = useId()
  const navigation = useContext(SettingsNavigation)
  const trigger = useRef<HTMLButtonElement & HTMLSpanElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const openTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const controlledReference = useRef<VirtualElement | undefined>(undefined)
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null)
  const attention = displayState ? attentionAccentFor(displayState) : null
  const Element = onOpen || actionDisclosure ? 'button' : 'span'
  const pinned = useRef(false)
  const suppressFocusPreview = useRef(false)
  const previousFocus = useRef<HTMLElement | null>(null)
  const statusLabel = actionDisclosure && displayState ? describeAgentDisplayState(displayState).label : displayState === 'running' ? 'Status unknown' : displayState === 'exited' ? 'Stopped' : displayState
  const accessibleName = [name, statusLabel, count && count > 1 ? `${count} Agents` : null].filter(Boolean).join(' · ')

  function keepOpen() { clearTimeout(closeTimer.current) }
  function closeNow(restoreInput = false) {
    keepOpen()
    clearTimeout(openTimer.current)
    pinned.current = false
    const active = document.activeElement
    const ownsFocus = active === trigger.current || panel.current?.contains(active)
    const target = restoreInput && ownsFocus ? previousFocus.current : null
    setPosition(null)
    if (target?.isConnected) target.focus({ preventScroll: true })
  }
  const latestClose = useRef(closeNow)
  useLayoutEffect(() => { latestClose.current = closeNow })
  function closeToTrigger() {
    closeNow()
    suppressFocusPreview.current = true
    trigger.current?.focus({ preventScroll: true })
    suppressFocusPreview.current = false
  }
  function show() {
    keepOpen()
    clearTimeout(openTimer.current)
    if (disclosure && (!trigger.current?.isConnected || trigger.current.closest('[inert]') || document.visibilityState === 'hidden')) return
    if (!visible || actionDisclosure && position) return
    if (!position && document.activeElement?.nodeType === 1 && document.activeElement !== trigger.current) previousFocus.current = document.activeElement as HTMLElement
    const bounds = trigger.current?.getBoundingClientRect()
    if (bounds) {
      controlledReference.current = disclosure?.reference()
      setPosition({
        left: Math.min(Math.max(8, bounds.left), Math.max(8, window.innerWidth - 256)),
        top: bounds.bottom + 6
      })
    }
  }
  function showSoon() {
    keepOpen()
    clearTimeout(openTimer.current)
    openTimer.current = setTimeout(show, 180)
  }
  function hideSoon() {
    keepOpen()
    clearTimeout(openTimer.current)
    if (pinned.current) return
    closeTimer.current = setTimeout(closeNow, 160)
  }
  useLayoutEffect(() => { if (actionDisclosure || inlineLabel !== undefined) closeNow() }, [sessionId, visible])
  useEffect(() => {
    if (!position || !actionDisclosure) return
    const outside = (event: PointerEvent) => {
      if (!panel.current?.contains(event.target as Node) && !trigger.current?.contains(event.target as Node)) closeNow()
    }
    document.addEventListener('pointerdown', outside, true)
    return () => document.removeEventListener('pointerdown', outside, true)
  }, [Boolean(position), Boolean(actionDisclosure), document])
  useEffect(() => avatarTimerCleanup(closeTimer, openTimer), [])
  useEffect(() => {
    if (!disclosure) return
    closeNow()
    return listenForAvatarDisclosureDismissal(document, trigger, panel, latestClose, closeTimer, openTimer)
  }, [disclosure?.scope, document])
  useEffect(() => {
    if (!position || actionDisclosure) return
    // A fixed portal becomes stale when the dock or page scrolls. Dismiss it so the
    // next hover/focus computes a fresh anchor instead of leaving a panel detached
    // from its identity mark (especially important beside native Browser surfaces).
    const dismiss = (event: Event) => {
      if (controlledReference.current && event.type === 'resize') return
      // Scrolling the panel itself must remain possible for long executor details;
      // a scroll of the trigger's ancestor invalidates the fixed anchor.
      if (panel.current?.contains(event.target as Node)) return
      if (inlineLabel !== undefined &&
        (document.activeElement === trigger.current || panel.current?.contains(document.activeElement))) show()
      else closeNow()
    }
    window.addEventListener('resize', dismiss)
    window.addEventListener('scroll', dismiss, true)
    return () => {
      window.removeEventListener('resize', dismiss)
      window.removeEventListener('scroll', dismiss, true)
    }
  }, [position, Boolean(actionDisclosure), document, overlayHost])
  useLayoutEffect(() => {
    const reference = controlledReference.current, surface = panel.current
    if (!position || !reference || !surface) return
    let disposed = false
    const update = async () => {
      const { x, y } = await computePosition(reference, surface, {
        strategy: 'fixed', placement: 'top', middleware: [offset(6), shift({ padding: 8 }), floatingSize({ padding: 8,
          apply({ availableWidth, availableHeight }) {
            if (disposed) return
            surface.style.width = `${Math.max(0, Math.min(320, availableWidth))}px`
            surface.style.maxHeight = `${Math.max(0, Math.min(440, window.innerHeight * .6, availableHeight))}px`
          }
        })]
      })
      if (disposed) return
      Object.assign(surface.style, { left: `${x}px`, top: `${y}px`, visibility: 'visible' })
    }
    const stop = autoUpdate(reference, surface, () => { void update() })
    return () => { disposed = true; stop() }
  }, [position, document, overlayHost])
  useLayoutEffect(() => {
    if (!position || !panel.current || controlledReference.current || actionDisclosure) return
    const bounds = panel.current.getBoundingClientRect()
    const triggerBounds = trigger.current?.getBoundingClientRect()
    const region = trigger.current?.closest('.workbench-region')?.getBoundingClientRect()
    const regionCanContainPanel = region && region.width >= bounds.width + 16
    const minLeft = regionCanContainPanel ? region.left + 8 : 8
    const maxLeft = regionCanContainPanel ? region.right - bounds.width - 8 : Math.max(8, window.innerWidth - bounds.width - 8)
    const left = Math.min(Math.max(minLeft, position.left), maxLeft)
    let top = Math.min(Math.max(8, position.top), Math.max(8, window.innerHeight - bounds.height - 8))
    if (bounds.bottom > window.innerHeight - 8 && triggerBounds) top = Math.max(8, triggerBounds.top - bounds.height - 6)
    if (top + bounds.height > window.innerHeight - 8) top = Math.max(8, window.innerHeight - bounds.height - 8)
    if (left !== position.left || top !== position.top) setPosition({ left, top })
  }, [position, Boolean(actionDisclosure), document, overlayHost])
  useLayoutEffect(() => {
    const anchor = trigger.current, face = panel.current
    if (!position || !actionDisclosure || !anchor || !face) return
    const surface = anchor.closest('.agent-surface')
    const region = anchor.closest('[data-workbench-region-id]')
    const composer = anchor.closest('.composer')
    const terminal = surface?.querySelector('.terminal-view__xterm')
    const maxHeight = 400
    let frame = 0
    const place = () => {
      frame = 0
      const triggerBounds = anchor.getBoundingClientRect(), regionBounds = region?.getBoundingClientRect()
      const terminalBounds = terminal?.getBoundingClientRect()
      const terminalBottom = terminalBounds && terminalBounds.height > 0 ? terminalBounds.bottom : undefined
      const regionTop = Math.max(8, (regionBounds?.top ?? 0) + 8)
      const composerEdge = Math.min(window.innerHeight - 8, composer?.getBoundingClientRect().top ?? triggerBounds.top) - 6
      const near = terminalBottom === undefined ? undefined : { top: Math.max(regionTop, terminalBottom + 6), bottom: composerEdge }
      const farBottom = terminalBottom === undefined ? composerEdge : Math.min(composerEdge, terminalBottom - 32 - 6)
      const minLeft = Math.max(8, (regionBounds?.left ?? 0) + 8)
      const maxRight = Math.min(window.innerWidth - 8, (regionBounds?.right ?? window.innerWidth) - 8)
      const width = Math.min(296, Math.max(0, maxRight - minLeft))
      face.style.width = `${width}px`
      face.style.maxHeight = `${maxHeight}px`
      delete face.dataset.compact
      const naturalHeight = face.getBoundingClientRect().height
      // Prefer the slot adjacent to the Composer if it fits. Short lower Regions may borrow room above.
      const farTop = farBottom - regionTop < naturalHeight ? 8 : regionTop
      const far = { top: farTop, bottom: farBottom }
      const slot = near && (near.bottom - near.top >= naturalHeight || near.bottom - near.top > far.bottom - far.top) ? near : far
      const availableHeight = Math.max(0, slot.bottom - slot.top)
      face.style.maxHeight = `${Math.min(maxHeight, availableHeight)}px`
      face.dataset.compact = String(availableHeight < 160)
      const bounds = face.getBoundingClientRect()
      face.style.left = `${Math.min(Math.max(minLeft, triggerBounds.right - bounds.width), maxRight - bounds.width)}px`
      face.style.top = `${Math.max(slot.top, slot.bottom - bounds.height)}px`
      face.style.visibility = 'visible'
    }
    const schedule = () => { if (!frame) frame = window.requestAnimationFrame(place) }
    place()
    const observer = new window.ResizeObserver(schedule)
    for (const element of [anchor, face, composer, terminal, region]) if (element) observer.observe(element)
    const scroll = (event: Event) => {
      const target = event.target
      if (target === document || target === window || target instanceof window.Node && target.contains(anchor)) schedule()
    }
    window.addEventListener('resize', schedule)
    window.addEventListener('scroll', scroll, true)
    return () => {
      observer.disconnect()
      if (frame) window.cancelAnimationFrame(frame)
      window.removeEventListener('resize', schedule)
      window.removeEventListener('scroll', scroll, true)
    }
  }, [Boolean(position), Boolean(actionDisclosure), document, overlayHost])

  const face = <AgentAvatarFace provider={provider} displayState={displayState} avatar={avatar} count={count} size={size} mark={identityMark ?? disclosure?.mark} tintMark={identityMark === undefined} active={visible && session?.active === true} />
  return <>
    <Element ref={trigger} className={`agent-avatar${inlineLabel !== undefined ? ' agent-avatar--inline' : ''}${displayState ? ` status status--${displayState}` : ''}`}
      style={{ '--agent-avatar-size': `${size}px` } as CSSProperties}
      type={onOpen || actionDisclosure ? 'button' : undefined} tabIndex={0} role={onOpen || actionDisclosure ? undefined : 'img'} aria-label={actionDisclosure ? `${accessibleName} · Agent status and actions` : accessibleName}
      aria-describedby={position ? panelId : undefined} aria-expanded={actionDisclosure ? Boolean(position) : undefined} aria-controls={actionDisclosure ? panelId : undefined} data-executor-id={resolvedExecutorId}
      {...(attention ? { 'data-attention': attention } : {})}
      onPointerEnter={disclosure ? showSoon : show} onPointerLeave={hideSoon}
      onPointerDown={() => { if (document.activeElement?.nodeType === 1 && document.activeElement !== trigger.current) previousFocus.current = document.activeElement as HTMLElement }}
      onFocus={(event) => {
        if (suppressFocusPreview.current) return
        if (!position && event.relatedTarget && (event.relatedTarget as Node).nodeType === 1) previousFocus.current = event.relatedTarget as HTMLElement
        show()
      }}
      onBlur={(event) => { if (!panel.current?.contains(event.relatedTarget as Node)) hideSoon() }}
      onKeyDownCapture={(event) => {
        // The avatar is the disclosure control. Keep the first Tab in the
        // disclosure so keyboard users can reach the settings action.
        if (event.key !== 'Tab' || event.shiftKey || !panel.current) return
        const firstAction = panel.current.querySelector<HTMLElement>('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')
        if (!firstAction) return
        event.preventDefault()
        firstAction.focus({ preventScroll: true })
      }}
      onKeyDown={(event) => { if (event.key === 'Escape' && !isImeOwnedKeyboardEvent(event)) { closeToTrigger(); event.stopPropagation() } }}
      onClick={actionDisclosure ? (event) => {
        event.stopPropagation()
        if (pinned.current) closeToTrigger()
        else { show(); pinned.current = true }
      } : onOpen ? (event) => { event.stopPropagation(); if (disclosure || inlineLabel !== undefined) closeNow(); onOpen() } : undefined}>
      {inlineLabel === undefined ? face : <><span className="agent-avatar__face">{face}</span><span className="agent-avatar__label">{inlineLabel}</span></>}
    </Element>
    {position && overlayHost ? createPortal(<div ref={panel} id={panelId} className={`agent-identity-popover${actionDisclosure ? ' agent-identity-popover--actions' : disclosure ? ' recent-focus__context-preview' : ''}`} role={disclosure ? 'tooltip' : 'dialog'} aria-label={actionDisclosure ? 'Agent status and actions' : disclosure?.label ?? (inlineLabel === undefined ? 'Executor details' : 'Linked Agent details')}
      style={actionDisclosure ? { visibility: 'hidden' } : { ...position, ...(disclosure ? { visibility: 'hidden' } : {}) }} onPointerEnter={keepOpen} onPointerLeave={hideSoon} onFocus={keepOpen}
      onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node)) hideSoon() }}
      onKeyDown={(event) => { if (event.key === 'Escape' && !isImeOwnedKeyboardEvent(event)) { closeToTrigger(); event.stopPropagation() } }}
      onPointerDown={() => { if (actionDisclosure) pinned.current = true }}
      onClick={(event) => event.stopPropagation()}>
      {disclosure ? disclosure.content : <><header><strong>{name}</strong><span className="agent-identity-popover__controls">{navigation && resolvedExecutorId ? <IconButton type="button" aria-label={`Edit ${executor?.label ?? name} executor`} title="Executor settings"
        onClick={() => { closeNow(); navigation.open('agents', resolvedExecutorId) }}><ThemeObjectSettingsIcon size={13} /></IconButton> : null}{actionDisclosure ? <button type="button" className="icon-button" aria-label="Close Agent status" onClick={closeToTrigger}><ThemeActionCloseIcon size={13} /></button> : null}</span></header>
      {actionDisclosure ? actionDisclosure({ close: closeNow }) : <><dl><dt>Provider</dt><dd>{agentProviderLabel(provider ?? '')}</dd>
        {resolvedExecutorId ? <><dt>Executor</dt><dd>{executor?.label ?? resolvedExecutorId} · {resolvedExecutorId}</dd></> : null}
        {statusLabel ? <><dt>Status</dt><dd>{statusLabel}</dd></> : null}</dl>
      {statusDetail ? <p>{statusDetail}</p> : null}{details}</>}</>}
    </div>, overlayHost) : null}
    <ModalAttachmentDismissal active={Boolean(position && overlayHost?.hasAttribute('data-overlay-modal-slot'))} targetRef={panel}
      onOwnerRemoved={closeNow}
      onEscapeKeyDown={event => { if (event.defaultPrevented) return; event.preventDefault(); closeToTrigger() }} />
  </>
}

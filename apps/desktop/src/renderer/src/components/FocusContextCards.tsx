import type { AgentMuxFocusContextReference } from '@agentmux/core/focus-control'
import { workfaceClickTiming, type WorkfaceClickTiming } from '../lib/renderer-event-clock'
import { AgentWorkModeBadge } from './AgentWorkModeBadge'
import { createContext, Fragment, memo, use, useCallback, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type Dispatch, type SetStateAction, type CSSProperties, type ReactNode, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import type { FocusContext } from '../lib/focus-context'
import type { FocusAgentPinGroup, FocusLanePinEntry } from '../lib/focus-agent-pins'
import { focusContextIdentityKey, type FocusCardLookup } from '../lib/focus-context-identity'
import { focusGoalCardKey, type FocusGoalLinks } from '../lib/focus-goal-links'
import { AgentContextAvatar, FocusShortcutHeading } from './AgentContextContent'
import { FocusContextCardBody } from './FocusContextCardBody'
import type { FocusReplyLines } from '../../../shared/focus-preferences'
import type { FocusAgentReveal } from '../lib/focus-agent-navigation'
import { desktopPresentationCommitted } from '../lib/desktop-presentation'
import { focusCardTrackHeight } from '../lib/focus-lane-layout'
import { focusContextHeat, focusContextVisit } from '../lib/focus-attention'
import type { FocusGroupChange } from '../lib/use-focus-card-order'
import type { FocusTopicHeading } from '../lib/focus-collection-lanes'
import { FocusTopicLabel } from './FocusTopicLabel'
import { FocusZoneFooter } from './FocusZoneFooter'
import { FocusPlacementCard } from './FocusPlacementCard'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import type { FocusAgentCreations, FocusCreationPort, FocusCreationRow, focusSelectedCreations } from '../lib/focus-agent-creations'
import { FocusContextStatus } from './FocusContextState'
import { FocusCreationBranch, focusCreationRowAttributes } from './FocusCreationBranch'
import { FocusCreationMarks } from './FocusCardConnections'
import { FocusCardAge } from './FocusInteractionAge'
import { FocusTaskListContent, focusTaskListDescription } from './FocusTaskListContent'

const SelectedIcon = semanticIconComponent('control.checkbox-checked')
const contextKey = (context: FocusContext) => focusContextIdentityKey(context.hostId, context.id)
const CardIdentities = createContext<FocusCardLookup>(new Map())

type CardState = 'pending' | 'unmeasured' | 'retained' | 'active'
type CardSlot = { key: string; node: HTMLDivElement; setState: Dispatch<SetStateAction<CardState>> }
const leave = (state: CardState) => state === 'pending' ? state : 'retained'
type CardIntersection = { observedAt: number; slot: CardSlot }
type ViewportObservation = { observer: IntersectionObserver; targets: Map<Element, CardIntersection> }

/** A Focus surface shares the browser's observation for slots in the same scrollport. */
export function createFocusCardViewport() {
  const roots = new Map<HTMLElement, ViewportObservation>()
  return {
    observe(root: HTMLElement, slot: CardSlot) {
      const window = root.ownerDocument.defaultView!
      const target = slot.node
      let observation = roots.get(root)
      if (!observation) {
        const targets = new Map<Element, CardIntersection>()
        // Request the transition from edge contact at a zero-area root to a visible intersection.
        const observer = new window.IntersectionObserver(entries => {
          const updates = new Map<CardSlot, boolean>()
          for (const entry of entries) {
            const current = targets.get(entry.target)
            // A slot can be hidden and observed again before its old record is delivered.
            if (current && entry.time >= current.observedAt) {
              const bounds = entry.rootBounds
              updates.set(current.slot, entry.isIntersecting && (!bounds || (bounds.width > 0 && bounds.height > 0)))
            }
          }
          if (updates.size) flushSync(() => {
            for (const [slot, active] of updates) slot.setState(active ? 'active' : leave)
          })
        }, { root, threshold: Number.EPSILON })
        roots.set(root, observation = { observer, targets })
      }
      const { targets, observer } = observation
      const current = { observedAt: window.performance.now(), slot }
      targets.set(target, current)
      observer.observe(target)
      return () => {
        if (targets.get(target) !== current) return
        targets.delete(target)
        observer.unobserve(target)
        if (!targets.size) {
          observer.disconnect()
          roots.delete(root)
        }
      }
    }
  }
}

type RegisterCardSlot = (slot: CardSlot) => () => void

function cardScrollport(scrollRef: RefObject<HTMLDivElement | null>, element: HTMLDivElement) {
  // On first mount the ancestor ref attaches after its children's layout effects.
  return scrollRef.current?.contains(element) ? scrollRef.current
    : element.closest<HTMLDivElement>('.focus-project-lanes__rows, [data-focus-reveal-scroll]')
}

const emptyGroupChangeSlot = <span className="focus-context__group-change-slot" aria-hidden="true" />

type PinActions = {
  renderPin(mode: FocusLanePinEntry['mode'], context: FocusContext): ReactNode
  onOpen(context: FocusContext, click?: WorkfaceClickTiming): void
  onUnpin(origin: HTMLElement): void
}

export function FocusContextCards({ identities, ...grid }: Omit<ComponentProps<typeof FocusCardGrid>, 'lookup'> & { identities: FocusCardLookup }) {
  // Keyboard focus can precede an intersection. Read the committed snapshot
  // at that intent without waking the rest of the retained grid.
  const current = useRef(identities)
  useLayoutEffect(() => { current.current = identities }, [identities])
  const lookup = useCallback((key: string) => current.current.get(key), [])
  return <CardIdentities value={identities}><FocusCardGrid {...grid} lookup={lookup} /></CardIdentities>
}

const FocusCardGrid = memo(function FocusCardGrid({ lookup, contexts, viewport, scrollRef, visible, list = false, pinGroup, pinPlacement, layoutReady = true, replyLines = 2, selectedId, selectedKey, activeSearchKey, activeSearchId, revealRequest, onRevealed, goalLinks, onSelect, topics, sections, visits, interactionTimes,
  creation, selectedCreations, creationRows, onToggleCreation, onOpenRelated, deriveSelection, onToggleDerive, groupChanges }: {
  lookup: FocusCardLookup['get']
  groupChanges?: { forCard(context: FocusContext): FocusGroupChange | undefined; acknowledge(change: FocusGroupChange): void }
  deriveSelection?: ReadonlyMap<string, AgentMuxFocusContextReference>
  onToggleDerive?: (context: FocusContext, range?: readonly FocusContext[]) => void
  creation?: FocusAgentCreations | undefined
  selectedCreations?: ReturnType<typeof focusSelectedCreations> | undefined
  creationRows?: ReadonlyMap<string, FocusCreationRow> | undefined
  onToggleCreation?: ((key: string) => void) | undefined
  onOpenRelated?: ((context: FocusContext) => void) | undefined
  interactionTimes?: ReadonlyMap<string, number> | undefined
  visits?: ReadonlyMap<string, number>
  contexts: readonly FocusContext[]; viewport: ReturnType<typeof createFocusCardViewport>; scrollRef: RefObject<HTMLDivElement | null>; visible: boolean
  list?: boolean
  pinGroup?: FocusAgentPinGroup | undefined
  pinPlacement?: PinActions & { entries: readonly FocusLanePinEntry[] }
  layoutReady?: boolean
  replyLines?: FocusReplyLines
  selectedKey?: string | undefined
  activeSearchKey?: string | null | undefined
  activeSearchId?: string | undefined
  revealRequest?: FocusAgentReveal | null | undefined
  onRevealed?: ((requestId: string) => void) | undefined
  selectedId: string | null; goalLinks: ReadonlyMap<string, FocusGoalLinks>
  onSelect(id: string, click?: WorkfaceClickTiming): void
  topics?: ReadonlyMap<string, FocusTopicHeading> | undefined
  sections?: ReadonlyMap<string, FocusTopicHeading> | undefined
}) {
  const grid = useRef<HTMLDivElement>(null)
  const anchor = useRef<string | null>(null)
  const selectionInputs = useRef({ contexts, deriveSelection, onToggleDerive, pinPlacement })
  useLayoutEffect(() => {
    selectionInputs.current = { contexts, deriveSelection, onToggleDerive, pinPlacement }
    if (!deriveSelection?.size) anchor.current = null
  }, [contexts, deriveSelection, onToggleDerive, pinPlacement])
  const toggleRow = useCallback((context: FocusContext, extend: boolean) => {
    const { contexts, deriveSelection, onToggleDerive, pinPlacement } = selectionInputs.current
    const key = contextKey(context)
    if (extend && anchor.current && deriveSelection?.has(anchor.current)) {
      // Use the order of this grid, including its active sort and collapsed branches.
      const rows = pinPlacement ? pinPlacement.entries.filter(entry => entry.mode !== 'both').map(entry => entry.context) : contexts
      const from = rows.findIndex(row => contextKey(row) === anchor.current)
      const to = rows.findIndex(row => contextKey(row) === key)
      if (from >= 0 && to >= 0 && from !== to) {
        onToggleDerive?.(context, rows.slice(Math.min(from, to), Math.max(from, to) + 1))
        return
      }
    }
    anchor.current = key
    onToggleDerive?.(context)
  }, [])
  const cardHeight = list ? 34 : focusCardTrackHeight(replyLines), viewportMargin = cardHeight * 2
  const slots = useRef(new Map<string, CardSlot>())
  const added = useRef(new Set<CardSlot>())
  const watching = useRef(new Map<CardSlot, () => void>())
  const observation = useRef<{ viewport: typeof viewport; rows: HTMLDivElement | null; ready: boolean } | null>(null)
  const unwatch = useCallback((slot: CardSlot) => {
    watching.current.get(slot)?.()
    watching.current.delete(slot)
  }, [])
  const register = useCallback<RegisterCardSlot>(slot => {
    slots.current.set(slot.key, slot)
    added.current.add(slot)
    return () => {
      unwatch(slot)
      added.current.delete(slot)
      slots.current.delete(slot.key)
    }
  }, [unwatch])
  function stopObserving() {
    for (const release of watching.current.values()) release()
    watching.current.clear()
    for (const slot of slots.current.values()) slot.setState(leave)
  }

  useLayoutEffect(() => {
    const element = grid.current
    const previous = observation.current
    if (!element) return
    if (!visible) {
      if (previous) {
        stopObserving()
        observation.current = null
      }
      return
    }
    const rows = cardScrollport(scrollRef, element)
    const changedViewport = !previous || previous.rows !== rows || previous.viewport !== viewport ||
      previous.ready !== layoutReady
    if (!changedViewport && !added.current.size) return
    const candidates: CardSlot[] = []
    if (changedViewport) {
      if (previous) stopObserving()
      // The same order renders the CSS grid. It includes previously attached
      // cards after a real scrollport change, without a DOM query or sort.
      for (const context of contexts) {
        const key = contextKey(context), slot = slots.current.get(key)
        if (slot) candidates.push(slot)
      }
    } else {
      candidates.push(...added.current)
    }
    if (!candidates.length) {
      observation.current = { viewport, rows, ready: layoutReady }
      return
    }
    const window = rows?.ownerDocument.defaultView
    const canObserve = rows && typeof window?.IntersectionObserver !== 'undefined'
    const observable = canObserve && rows.clientWidth > 0 && rows.clientHeight > 0
    // The lane owner measures real columns in this same phase. Without a
    // physical observation, the original full bodies remain usable.
    if (!layoutReady && observable && typeof window?.ResizeObserver !== 'undefined') {
      observation.current = null
      return
    }
    observation.current = { viewport, rows, ready: layoutReady }
    added.current.clear()
    const view = layoutReady && observable ? rows.getBoundingClientRect() : null
    const bounds = view ? element.getBoundingClientRect() : null
    if (!view || !bounds || (bounds.bottom >= view.top - viewportMargin && bounds.top <= view.bottom + viewportMargin
      && bounds.right >= view.left && bounds.left <= view.right)) {
      // First presentation and newly attached slots are complete before paint.
      // Existing slots that merely move are already watched by the browser.
      if (view && !changedViewport) candidates.sort((left, right) =>
        left.node.compareDocumentPosition(right.node) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1)
      for (const slot of candidates) {
        const rect = view ? slot.node.getBoundingClientRect() : null
        if (view && rect && rect.top > view.bottom + viewportMargin) break
        if (!view || !rect || (rect.bottom >= view.top - viewportMargin && rect.right >= view.left && rect.left <= view.right)) {
          // Keep the initial two-row head start for DOM only. Summary readers
          // follow the physical scrollport, including subsequent exits.
          const active = !canObserve || Boolean(view && rect && rect.bottom >= view.top && rect.top <= view.bottom)
          slot.setState(active ? 'active' : view ? 'retained' : 'unmeasured')
        }
      }
    }
    if (canObserve) {
      for (const slot of candidates) watching.current.set(slot, viewport.observe(rows, slot))
    }
  })

  const revealed = useRef<string | null>(null)
  useLayoutEffect(() => {
    if (!visible || !layoutReady || !revealRequest?.pending || revealed.current === revealRequest.requestId) return
    const candidates = pinPlacement ? pinPlacement.entries.flatMap(entry => entry.mode === 'pinned-only' && entry.context ? [entry.context] : []) : contexts
    const target = candidates.find(context => (context.control?.hostId ?? context.hostId) === revealRequest.hostId &&
      (context.control?.agentSessionId ?? context.id) === revealRequest.agentSessionId &&
      (revealRequest.presentationSessionId === undefined || context.id === revealRequest.presentationSessionId))
    if (!target) return
    const slot = slots.current.get(contextKey(target))?.node, element = grid.current
    const rows = element && cardScrollport(scrollRef, element)
    if (!slot || !rows || !slot.querySelector('button.focus-context')) return
    const box = slot.getBoundingClientRect(), viewport = rows.getBoundingClientRect()
    if (box.width <= 0 || box.height <= 0 || viewport.width <= 0 || viewport.height <= 0) return
    const dy = box.top < viewport.top ? box.top - viewport.top : box.bottom > viewport.bottom ? box.bottom - viewport.bottom : 0
    const dx = box.left < viewport.left ? box.left - viewport.left : box.right > viewport.right ? box.right - viewport.right : 0
    if (dy || dx) rows.scrollBy({ top: dy, left: dx, behavior: 'instant' })
    // A second reveal can overtake the scroll before any intersection.
    // Keep the body, but let the observer own activity after acknowledgement.
    slots.current.get(contextKey(target))?.setState(state => state === 'pending' ? 'retained' : state)
    revealed.current = revealRequest.requestId
    onRevealed?.(revealRequest.requestId)
    desktopPresentationCommitted()
  }, [visible, layoutReady, revealRequest, contexts, pinPlacement, onRevealed, scrollRef])
  const hasTree = list && contexts.some(context => {
    const row = creationRows?.get(contextKey(context))
    return row && (row.depth > 0 || row.childCount > 0)
  })
  return <div ref={grid} className="focus-context-group__cards" data-focus-card-layout={list ? 'list' : 'cards'} data-focus-creation-tree={hasTree || undefined}>{(pinPlacement?.entries ?? contexts).map(item => {
    const pin = 'mode' in item ? item : undefined
    const context = 'mode' in item ? item.context : item
    const shortcut = pin?.mode === 'both'
    const primary = !shortcut
    const change = groupChanges?.forCard(context)
    const key = contextKey(context)
    const requested = primary && revealRequest?.pending && (context.control?.hostId ?? context.hostId) === revealRequest.hostId && (context.control?.agentSessionId ?? context.id) === revealRequest.agentSessionId &&
      (revealRequest.presentationSessionId === undefined || revealRequest.presentationSessionId === context.id)
    const goals = goalLinks.get(focusGoalCardKey(context.hostId, context.id))
    const selected = selectedKey === undefined ? selectedId === context.id : selectedKey === key
    const topic = topics?.get(key), heading = sections?.get(key)
    const isSearchActive = Boolean(primary && activeSearchKey && activeSearchKey === key)
    const interactionAt = interactionTimes?.get(key)
    const branch = creationRows?.get(key)
    const creationRelatedKeys = selectedCreations?.relatedKeys
    const children = creation?.children.get(key)
    const incoming = selectedCreations?.incomingPaths.get(key) ?? creation?.parents.get(key)?.incoming
    const createdAgents = children?.length
      ? children.every(child => child.kind === 'spawn')
        ? `Created ${children.length} ${children.length === 1 ? 'Agent' : 'Agents'}`
        : `${children.length} child ${children.length === 1 ? 'Agent' : 'Agents'}`
      : undefined
    const listCreationPorts = list && Boolean(creationRelatedKeys?.has(key) || (selected && creationRelatedKeys?.size))
    const listCreationMark = listCreationPorts || Boolean(incoming && !branch?.depth && !branch?.childCount)
    return <Fragment key={key}>{heading ? <div className="focus-topic-section" data-focus-topic-section={heading.kind === 'worktree' ? undefined : heading.id} aria-label={`${heading.kind === 'worktree' ? 'Zone' : 'Topic'} · ${heading.name}`} data-focus-zone-section={heading.kind === 'worktree' ? heading.id : undefined}>{heading.content ?? <FocusTopicLabel topic={heading} />}</div> : null}
    <FocusCardSlot cardKey={key} lookup={lookup} register={register} requested={Boolean(requested)} visible={visible}
      context={context} list={list} pinGroup={pinGroup} pinKey={pin?.key} pinMode={pin?.mode}
      renderPin={pinPlacement?.renderPin} onOpenPin={pinPlacement?.onOpen} onUnpin={pinPlacement?.onUnpin}
      cardHeight={cardHeight} heat={focusContextHeat(context, visits ? focusContextVisit(context, visits) : undefined, Date.now())}
      selected={selected} searchActive={isSearchActive} searchOptionId={isSearchActive ? activeSearchId : undefined}
      topic={topic} goalLinks={goals} interactionAt={interactionAt}
      incomingKind={incoming?.kind} incomingTitle={incoming?.title} createdAgents={createdAgents} listCreationMark={listCreationMark} listCreationPorts={listCreationPorts}
      branch={branch} hasTree={hasTree} related={!selected && Boolean(creationRelatedKeys?.has(key))}
      onToggleCreation={branch ? onToggleCreation : undefined} onOpenRelated={branch ? onOpenRelated : undefined}
      checked={deriveSelection?.has(key)} onToggleDerive={onToggleDerive ? toggleRow : undefined}
      menuSelection={deriveSelection && deriveSelection.size > 1 && deriveSelection.has(key) ? deriveSelection : undefined}
      change={change} onAcknowledge={groupChanges?.acknowledge} onSelect={onSelect} /></Fragment>
  })}</div>
})

type CardProps = Pick<ComponentProps<typeof FocusContextCardBody>,
  'context' | 'selected' | 'searchActive' | 'searchOptionId' | 'list' | 'pinGroup' | 'onUnpin' |
  'topic' | 'goalLinks' | 'interactionAt' | 'createdAgents' | 'listCreationMark' |
  'listCreationPorts' | 'menuSelection' | 'onSelect'> & {
  incomingKind: FocusCreationPort['kind'] | undefined
  incomingTitle: string | undefined
  cardKey: string
  lookup: FocusCardLookup['get']
  register: RegisterCardSlot
  requested: boolean
  visible: boolean
  pinKey: string | undefined
  pinMode: FocusLanePinEntry['mode'] | undefined
  renderPin: PinActions['renderPin'] | undefined
  onOpenPin: PinActions['onOpen'] | undefined
  cardHeight: number
  heat: ReturnType<typeof focusContextHeat>
  branch: FocusCreationRow | undefined
  hasTree: boolean
  related: boolean
  checked: boolean | undefined
  change: FocusGroupChange | undefined
  onAcknowledge: ((change: FocusGroupChange) => void) | undefined
  onToggleCreation: ((key: string) => void) | undefined
  onOpenRelated: ((context: FocusContext) => void) | undefined
  onToggleDerive: ((context: FocusContext, extend: boolean) => void) | undefined
}

/** Keep placement, placeholder and viewport state local to one card. Passing the
 * whole lane or a fresh pin element here would wake every slot on a single change. */
const FocusCardSlot = memo(function FocusCardSlot({
  cardKey, lookup, register, requested, visible, pinKey, pinMode, renderPin, onOpenPin, cardHeight, heat, branch, hasTree, related, checked,
  change, onAcknowledge, onToggleCreation, onOpenRelated, onToggleDerive, incomingKind, incomingTitle, ...body
}: CardProps) {
  const { context, selected, searchActive: isSearchActive, searchOptionId: activeSearchId, list,
    topic, goalLinks: goals, interactionAt, createdAgents, listCreationMark, onSelect } = body
  const incoming = incomingKind && incomingTitle ? { kind: incomingKind, title: incomingTitle } : undefined
  const pinControl = pinMode && renderPin?.(pinMode, context)
  const select = onOpenPin ? (_id: string, click?: WorkfaceClickTiming) => onOpenPin(context, click)
    : change ? (id: string, click?: WorkfaceClickTiming) => {
      onAcknowledge?.(change)
      onSelect(id, click)
    } : onSelect
  const shortcut = pinMode === 'both'
  const primary = !shortcut
  // React reassigns native name/type on every input commit. Keep the control
  // stable across card updates, but never dispatch a click against an old row.
  const current = useRef(context)
  useLayoutEffect(() => { current.current = context }, [context])
  const toggleSelection = primary && context.kind === 'agent' && checked !== undefined ? onToggleDerive : undefined
  const selectionInput = useMemo(() => toggleSelection && <input type="checkbox" aria-label={`Select ${context.name}`} checked={checked}
    onChange={event => toggleSelection(current.current, (event.nativeEvent as MouseEvent).shiftKey)} />, [toggleSelection, context.name, checked])
  const [state, setState] = useState<CardState>('pending')
  const ref = useCallback((node: HTMLDivElement | null) => {
    if (node) return register({ key: cardKey, node, setState })
  }, [cardKey, register])
  const full = state !== 'pending' || requested
  const active = visible && (state === 'active' || requested)
  // Keep position information available until the first physical observation.
  const showPosition = active || (visible && state === 'unmeasured')
  const identity = showPosition ? use(CardIdentities).get(cardKey) : undefined
  function reveal(slot: HTMLDivElement) {
    flushSync(() => setState('retained'))
    const button = slot.querySelector<HTMLButtonElement>('button.focus-context[data-session-id]')
    slot.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    button?.focus({ preventScroll: true })
    return button
  }
  const changedGroup = change ? 'Moved to this group' : undefined
  const groupChangeSlot = change
    ? <span className="focus-context__group-change-slot" aria-hidden="true">
      <span key={change.order} className="focus-context__group-change" ref={marker => {
        if (marker && full && !change.presented) {
          if (marker.ownerDocument.defaultView?.matchMedia('(prefers-reduced-motion: reduce)').matches) change.presented = true
          else marker.dataset.entering = 'true'
        }
      }} onAnimationStart={() => { change.presented = true }} />
    </span>
    : onAcknowledge ? emptyGroupChangeSlot : null
  const { style: placement, ...branchAttributes } = focusCreationRowAttributes(branch)
  const branchStyle = list ? { ...placement, minHeight: cardHeight }
    : { display: 'flex', flexDirection: 'column', minHeight: `var(--focus-card-min-height, ${cardHeight}px)` } as CSSProperties
  return <FocusPlacementCard ref={ref} cardKey={cardKey} data-focus-card-body={full ? 'mounted' : 'pending'}
    className={selected ? 'focus-context-card is-selected' : 'focus-context-card'} style={shortcut ? undefined : branchStyle}
    data-focus-agent-pin={pinKey} data-pin-mode={pinMode} data-search-active={isSearchActive || undefined}
    {...branchAttributes}
    data-focus-heat={heat}
    data-focus-agent-host={context.control?.hostId ?? context.hostId} data-focus-agent-session={context.control?.agentSessionId ?? context.id}
    data-focus-presentation-session={context.id} data-focus-agent-selected={primary && selected ? 'true' : undefined}
    data-focus-creation-related={related || undefined}>
    {selectionInput ? <label className="focus-derive-selection"
      title="Shift-click to select a range in this group" onContextMenu={event => {
        event.preventDefault()
        event.stopPropagation()
        const button = reveal(event.currentTarget.parentElement as HTMLDivElement)
        button?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: event.clientX, clientY: event.clientY }))
      }}>
      {selectionInput}
      <span className="focus-derive-selection__mark" aria-hidden="true"><SelectedIcon size={11} /></span>
    </label> : null}
    {full ? <FocusContextCardBody {...body} identity={identity} resolveIdentity={showPosition ? undefined : () => lookup(cardKey)} incoming={incoming} onSelect={select} pinControl={pinControl} compact={shortcut} summaryActive={active}
      changedGroup={changedGroup} groupChangeSlot={groupChangeSlot} />
      : <button type="button" id={isSearchActive ? activeSearchId : undefined} data-search-active={isSearchActive || undefined} className={`focus-context focus-context--card${shortcut ? ' focus-context--compact' : ''}${list ? ' focus-context--list' : ''}${selected ? ' is-selected' : ''}`}
        data-session-id={context.id} data-state={context.state} data-bucket={context.bucket} data-activity={context.activitySemantic} data-focus-scan-card={!list || undefined}
        data-focus-list-goal={list && Boolean(goals) || undefined} aria-pressed={selected} aria-label={`${context.name} · ${context.stateLabel}${!list && context.detailKind === 'service' ? ` · ${context.detail}` : ''}${topic ? ` · ${topic.kind === 'worktree' ? 'Zone' : 'Topic'} · ${topic.name}` : ''}`} aria-description={[list ? focusTaskListDescription(context) : context.originAddress, changedGroup, incoming?.title, createdAgents].filter(Boolean).join(' · ') || undefined}
        onMouseDown={event => { if (event.button === 0) event.preventDefault() }}
        onClick={event => select(context.id, workfaceClickTiming(event.nativeEvent))}
        onFocus={event => { reveal(event.currentTarget.parentElement as HTMLDivElement) }}
        onContextMenu={event => {
          event.preventDefault(); event.stopPropagation()
          const button = reveal(event.currentTarget.parentElement as HTMLDivElement)
          button?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: event.clientX, clientY: event.clientY }))
        }}>
          {shortcut ? <FocusShortcutHeading context={context} /> : list ? <FocusTaskListContent context={context} interactionAt={interactionAt} visible={false} placeholder
            incoming={listCreationMark ? incoming : undefined} createdAgents={body.listCreationPorts ? createdAgents : undefined} groupChangeSlot={groupChangeSlot} /> : <span className="focus-context__copy">
              <span className="focus-context__pending-heading"><AgentContextAvatar context={context} placeholder /><strong title={context.name}>{context.name}</strong>
                <span className="focus-context__scan-meta"><FocusCardAge activityAt={context.lastActivityAt} interactionAt={interactionAt} active={false} />{groupChangeSlot}</span>
              </span>
            </span>}
        </button>}
    {branch ? <FocusCreationBranch branch={branch} name={context.name} guides={hasTree}
      onToggle={onToggleCreation ? () => onToggleCreation(cardKey) : undefined} onOpenRelated={onOpenRelated} /> : null}
    {!shortcut && topic?.notice ? <div className="focus-zone-notices" data-focus-zone-notices="" role="status">{topic.notice}</div> : null}
    {shortcut ? <>{pinControl}<FocusCreationMarks incoming={incoming} createdAgents={createdAgents} /></> : list || !full ? <FocusZoneFooter zone={topic} card={!list}
      status={!list ? <FocusContextStatus context={context} /> : null}
      metadata={!list && context.kind === 'agent' ? <AgentWorkModeBadge source={context} embedded /> : null}
      actions={!list && (pinControl || incoming || createdAgents) ? <>{pinControl}<FocusCreationMarks incoming={incoming} createdAgents={createdAgents} /></> : null} /> : null}
  </FocusPlacementCard>
})

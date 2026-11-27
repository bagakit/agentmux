import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type RefObject } from 'react'
import { IconButton } from '@agentmux/client-ui/components/IconButton'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { focusAgentPinKey, focusAgentPinLabel, setFocusAgentPinned, type FocusAgentPin, type FocusAgentPinGroup } from '../lib/focus-agent-pins'
import type { FocusContext } from '../lib/focus-context'
import type { FocusAgentReveal } from '../lib/focus-agent-navigation'
import type { FocusAgentCreations } from '../lib/focus-agent-creations'
import { focusContextIdentityKey } from '../lib/focus-context-identity'
import { desktopPresentationCommitted } from '../lib/desktop-presentation'
import { FocusContextCardBody } from './FocusContextCardBody'
import type { FocusContextCards } from './FocusContextCards'
import { focusListActivityKey } from '../lib/focus-list-activity'
import { focusAgentRenameDraft } from '../lib/focus-name-edit'
import { useWorkbenchPresentationActive } from '../lib/workbench-presentation'
import { FocusAgentNameEdit } from './FocusAgentNameEdit'
import { FocusContextMenu } from './FocusContextMenu'
import { FocusContextStateMark, FocusGroupLabel } from './FocusContextState'
import { FocusPinCardContent } from './FocusPinCardContent'
import { FocusAgentPinMark, focusAgentPinLabels } from './FocusAgentPinMark'

const Unpin = semanticIconComponent('action.unpin')
const Pin = semanticIconComponent('action.pin')
const Unavailable = semanticIconComponent('status.warning')

type PinEntry = FocusAgentPin & { context: FocusContext | undefined }

/** Only a unique observed shortcut can take the place of its ordinary row in this group. */
export function focusLanePinEntries(pins: readonly FocusAgentPin[], contexts: readonly FocusContext[], filtering: boolean) {
  const entries: PinEntry[] = []
  if (!pins.length) return { entries, ordinary: contexts }
  const observed = new Map<string, FocusContext | null | undefined>(pins.map(({ key }) => [key, undefined]))
  for (const context of contexts) {
    const key = focusAgentPinKey(context)
    if (key && observed.has(key)) observed.set(key, observed.get(key) === undefined ? context : null)
  }
  const only = new Set<FocusContext>()
  for (const pin of pins) {
    const context = observed.get(pin.key) ?? undefined
    if (context || !filtering) entries.push({ ...pin, context })
    if (context && pin.mode === 'pinned-only') only.add(context)
  }
  return { entries, ordinary: only.size ? contexts.filter(context => !only.has(context)) : contexts }
}

type PinPresentation = Pick<ComponentProps<typeof FocusContextCards>, 'identities' | 'viewport' | 'visible' | 'goalLinks' | 'activity' | 'interactionTimes'> & {
  selectedKey?: string | undefined
  selectedId: string | null
  activeSearchKey?: string | null | undefined
  activeSearchId?: string | undefined
  creation: FocusAgentCreations
  relatedKeys?: ReadonlySet<string> | undefined
  revealRequest?: FocusAgentReveal | null | undefined
  onRevealed(id: string): void
}

function CompactPin({ context, group, onOpen, restoreAfterRemoval }: {
  context: FocusContext; group: FocusAgentPinGroup; onOpen(context: FocusContext): void; restoreAfterRemoval(origin: HTMLElement): void
}) {
  const active = useWorkbenchPresentationActive()
  const [menuOpen, setMenuOpen] = useState(false)
  const [rename, setRename] = useState<ReturnType<typeof focusAgentRenameDraft>>(null)
  const anchor = useRef<HTMLButtonElement>(null)
  const restoreRenameFocus = useRef(false)
  const restoreFocus = () => anchor.current?.focus({ preventScroll: true })
  useEffect(() => { if (!active) setMenuOpen(false) }, [active])
  useEffect(() => {
    if (!active || rename || !restoreRenameFocus.current) return
    restoreRenameFocus.current = false
    anchor.current?.focus({ preventScroll: true })
  }, [active, rename])

  if (rename) return <FocusAgentNameEdit {...rename} sessionId={context.id} className="focus-agent-pin__open focus-agent-pin__compact" onClose={restore => {
    restoreRenameFocus.current = restore
    setRename(null)
  }}>{title => <FocusPinCardContent mark={<FocusContextStateMark context={context} />} title={title} />}</FocusAgentNameEdit>
  const description = `${context.name} · ${context.workspaceName} · ${context.stateLabel}`
  return <FocusContextMenu context={context} pinGroup={group} open={active && menuOpen} onOpenChange={setMenuOpen}
    onRename={() => setRename(focusAgentRenameDraft(context))} onRestoreFocus={restoreFocus}
    onUnpin={() => { if (anchor.current) restoreAfterRemoval(anchor.current) }}>
    <button ref={anchor} type="button" className="focus-agent-pin__open focus-agent-pin__compact" title={description}
      aria-label={`Open ${description}`} aria-haspopup="menu" aria-keyshortcuts="Shift+F10" onClick={() => onOpen(context)}>
      <FocusPinCardContent mark={<FocusContextStateMark context={context} />} title={context.name} />
    </button>
  </FocusContextMenu>
}

/** Both board layouts use the same reader, original Source and card actions. */
function PriorityPin({ context, group, onOpen, restoreAfterRemoval, presentation }: {
  context: FocusContext; group: FocusAgentPinGroup; onOpen(context: FocusContext): void
  restoreAfterRemoval(origin: HTMLElement): void; presentation: PinPresentation
}) {
  const slot = useRef<HTMLDivElement>(null)
  const [visited, setVisited] = useState(false)
  const { viewport, visible, selectedKey, selectedId, activeSearchKey, activeSearchId, creation, relatedKeys, revealRequest, onRevealed } = presentation
  const key = focusContextIdentityKey(context.hostId, context.id)
  const selected = selectedKey === undefined ? selectedId === context.id : selectedKey === key
  const searchActive = activeSearchKey === key
  const host = context.control?.hostId ?? context.hostId, session = context.control?.agentSessionId ?? context.id
  useLayoutEffect(() => {
    const node = slot.current, root = node?.closest<HTMLElement>('.focus-project-lanes__rows')
    if (!visible || visited || !node) return
    if (!root || !node.ownerDocument.defaultView?.IntersectionObserver) { setVisited(true); return }
    return viewport.observe(root, 0, node, () => setVisited(true))
  }, [viewport, visible, visited])
  useLayoutEffect(() => {
    const button = slot.current?.querySelector<HTMLButtonElement>('button.focus-agent-pin__open')
    if (!visible || !selected || !revealRequest?.pending || !button || host !== revealRequest.hostId || session !== revealRequest.agentSessionId ||
      (revealRequest.presentationSessionId !== undefined && context.id !== revealRequest.presentationSessionId)) return
    const rect = button.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return
    button.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
    onRevealed(revealRequest.requestId)
    desktopPresentationCommitted()
  }, [visible, selected, revealRequest, host, session, context.id, onRevealed])

  const parent = creation.parents.get(key), created = creation.children.get(key)?.length
  return <div ref={slot} className="focus-agent-pin__body" data-focus-card-body="mounted" data-focus-agent-selected={selected || undefined}
    data-focus-agent-host={host} data-focus-agent-session={session} data-focus-presentation-session={context.id}
    data-focus-creation-related={!selected && relatedKeys?.has(key) || undefined}>
    <FocusContextCardBody list context={context} pinGroup={group} selected={selected} searchActive={searchActive}
      searchOptionId={searchActive ? activeSearchId : undefined} summaryActive={visible && (visited || searchActive || selected)}
      identity={presentation.identities.get(key)} goalLinks={presentation.goalLinks.get(key)}
      interactionAt={presentation.interactionTimes?.get(key)} activity={presentation.activity?.get(focusListActivityKey(context))}
      createdBy={parent ? `Created by ${parent.creatorName}` : undefined} listCreationMark
      createdAgents={created ? `Created ${created} ${created === 1 ? 'Agent' : 'Agents'}` : undefined}
      onSelect={() => onOpen(context)} pinnedOnly={{ onUnpin() { if (slot.current) restoreAfterRemoval(slot.current) } }} />
  </div>
}

export function FocusPinnedAgents({ group, name, entries, onOpen, searchRef, presentation }: {
  group: FocusAgentPinGroup; name: string; entries: readonly PinEntry[]; presentation: PinPresentation
  onOpen(context: FocusContext): void; searchRef: RefObject<HTMLInputElement | null>
}) {
  const region = useRef<HTMLElement>(null)
  function restoreAfterRemoval(origin: HTMLElement) {
    const document = origin.ownerDocument
    const heading = region.current?.closest('.focus-project-lanes__track')?.querySelector<HTMLButtonElement>('[data-focus-project-scope-control]')
    document.defaultView?.requestAnimationFrame(() => {
      if (origin.isConnected || document.activeElement !== document.body) return
      const target = region.current?.querySelector<HTMLButtonElement>('button.focus-agent-pin__open') ?? heading ?? searchRef.current
      target?.focus({ preventScroll: true })
    })
  }
  function renderEntry({ key, context, mode }: PinEntry) {
    const label = context?.name ?? focusAgentPinLabel(key)
    return <li key={key} data-focus-agent-pin={key} data-pin-mode={mode} data-focus-card-key={mode === 'pinned-only' && context ? focusContextIdentityKey(context.hostId, context.id) : undefined}>
      {context ? mode === 'pinned-only'
        ? <PriorityPin context={context} group={group} onOpen={onOpen} presentation={presentation} restoreAfterRemoval={restoreAfterRemoval} />
        : <CompactPin context={context} group={group} onOpen={onOpen} restoreAfterRemoval={restoreAfterRemoval} />
        : <div className="focus-agent-pin__open focus-agent-pin__compact" title={label}><FocusPinCardContent mark={<Unavailable size={13} aria-hidden="true" />} title={label} metadata={<small>Unavailable</small>} /></div>}
      <IconButton type="button" className="focus-agent-pin__remove" aria-label={`Unpin ${label} from ${name}`} aria-description={focusAgentPinLabels[mode]} title={`${focusAgentPinLabels[mode]} · Unpin from group`}
        onClick={event => {
          const origin = event.currentTarget
          if (origin.ownerDocument.activeElement === origin) restoreAfterRemoval(origin)
          setFocusAgentPinned(group, key, false)
        }}>
        <FocusAgentPinMark mode={mode} /><Unpin size={14} aria-hidden="true" />
      </IconButton>
    </li>
  }
  const priority = entries.filter(entry => entry.mode === 'pinned-only')
  const shortcuts = entries.filter(entry => entry.mode === 'both')
  return <section ref={region} className="focus-agent-pins" aria-label={`Pinned Agents · ${name}`} data-focus-pin-group={group.scope}>
    <h3 className="focus-context-group__header"><FocusGroupLabel icon={Pin} label="Pinned" count={entries.length} /></h3>
    <ul>{priority.map(renderEntry)}{shortcuts.map(renderEntry)}</ul>
  </section>
}

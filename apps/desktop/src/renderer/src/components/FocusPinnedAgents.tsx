import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { IconButton } from '@agentmux/client-ui/components/IconButton'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { focusAgentPinKey, focusAgentPinLabel, setFocusAgentPinned, type FocusAgentPin, type FocusAgentPinGroup } from '../lib/focus-agent-pins'
import type { FocusContext } from '../lib/focus-context'
import type { FocusAgentReveal } from '../lib/focus-agent-navigation'
import type { FocusAgentCreations } from '../lib/focus-agent-creations'
import { focusContextIdentityKey } from '../lib/focus-context-identity'
import { desktopPresentationCommitted } from '../lib/desktop-presentation'
import { mandatoryAgentContextDetails } from './AgentContextContent'
import { FocusCreationMarks } from './FocusCreationConnections'
import { focusAgentRenameDraft } from '../lib/focus-name-edit'
import { useWorkbenchPresentationActive } from '../lib/workbench-presentation'
import { FocusAgentNameEdit } from './FocusAgentNameEdit'
import { FocusContextMenu } from './FocusContextMenu'
import { FocusContextStateMark } from './FocusContextState'
import { FocusAgentPinMark, focusAgentPinLabels } from './FocusAgentPinMark'

const Unpin = semanticIconComponent('action.unpin')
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

type PinPresentation = {
  list: boolean
  selectedKey?: string | undefined
  selectedId: string | null
  activeSearchKey?: string | null | undefined
  activeSearchId?: string | undefined
  creation: FocusAgentCreations
  relatedKeys?: ReadonlySet<string> | undefined
  revealRequest?: FocusAgentReveal | null | undefined
  onRevealed(id: string): void
}

function PinnedAgentButton({ context, group, onOpen, restoreAfterRemoval, only, presentation }: {
  context: FocusContext; group: FocusAgentPinGroup; onOpen(context: FocusContext): void; restoreAfterRemoval(origin: HTMLElement): void
  only: boolean; presentation: PinPresentation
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

  const key = focusContextIdentityKey(context.hostId, context.id)
  const { list, selectedKey, selectedId, activeSearchKey, activeSearchId, creation, relatedKeys, revealRequest, onRevealed } = presentation
  const selected = only && (selectedKey === undefined ? selectedId === context.id : selectedKey === key)
  const searchActive = only && activeSearchKey === key
  const host = context.control?.hostId ?? context.hostId, session = context.control?.agentSessionId ?? context.id
  useLayoutEffect(() => {
    const button = anchor.current
    if (!active || !selected || !revealRequest?.pending || !button || host !== revealRequest.hostId || session !== revealRequest.agentSessionId ||
      (revealRequest.presentationSessionId !== undefined && context.id !== revealRequest.presentationSessionId)) return
    const rect = button.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return
    button.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
    onRevealed(revealRequest.requestId)
    desktopPresentationCommitted()
  }, [active, selected, revealRequest, host, session, context.id, onRevealed, rename])

  if (rename) return <FocusAgentNameEdit {...rename} sessionId={context.id} className="focus-context focus-context--card" onClose={restore => {
    restoreRenameFocus.current = restore
    setRename(null)
  }} />
  const needsDetail = only && mandatoryAgentContextDetails(context, 'card')
  const serviceReason = needsDetail && !context.detailIsRecap ? context.detail : undefined
  const detail = needsDetail && (context.bucket === 'attention' || context.detailKind === 'service' ? serviceReason || context.stateLabel : context.sourceIssueLabel ?? context.stateLabel)
  const subagents = only && list && context.nativeSubagents ? `Subagents · ${context.nativeSubagents.summary}` : undefined
  const parent = only && creation.parents.get(key), created = only && creation.children.get(key)?.length
  const createdBy = parent ? `Created by ${parent.creatorName}` : undefined
  const createdAgents = created ? `Created ${created} ${created === 1 ? 'Agent' : 'Agents'}` : undefined
  const description = `${context.name} · ${context.workspaceName} · ${context.stateLabel}`
  const information = [serviceReason, subagents, createdBy, createdAgents].filter(Boolean).join(' · ') || undefined
  return <FocusContextMenu context={context} pinGroup={group} open={active && menuOpen} onOpenChange={setMenuOpen}
    onRename={() => setRename(focusAgentRenameDraft(context))} onRestoreFocus={restoreFocus}
    onUnpin={() => { if (anchor.current) restoreAfterRemoval(anchor.current) }}>
    <button ref={anchor} type="button" className="focus-agent-pin__open" title={information ? `${description} · ${information}` : description}
      id={searchActive ? activeSearchId : undefined} data-search-active={searchActive || undefined}
      aria-pressed={only ? selected : undefined} aria-description={information}
      data-focus-agent-selected={selected || undefined} data-focus-card-body={only ? 'mounted' : undefined}
      data-focus-agent-host={only ? host : undefined} data-focus-agent-session={only ? session : undefined}
      data-focus-presentation-session={only ? context.id : undefined} data-focus-creation-related={only && !selected && relatedKeys?.has(key) || undefined}
      aria-label={`Open ${description}`} aria-haspopup="menu" aria-keyshortcuts="Shift+F10" onClick={() => onOpen(context)}>
      <FocusContextStateMark context={context} />{detail || subagents ? <span className="focus-agent-pin__copy"><strong>{context.name}</strong>
        {detail ? <small>{detail}</small> : null}{subagents ? <small>{subagents}</small> : null}</span> : <strong>{context.name}</strong>}
      {createdBy || createdAgents ? <span data-focus-card-footer=""><FocusCreationMarks createdBy={createdBy} createdAgents={createdAgents} /></span> : null}
    </button>
  </FocusContextMenu>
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
  return <section ref={region} className="focus-agent-pins" aria-label={`Pinned Agents · ${name}`} data-focus-pin-group={group.scope}>
    <ul>
      {entries.map(({ key, context, mode }) => {
        const label = context?.name ?? focusAgentPinLabel(key)
        const only = mode === 'pinned-only'
        return <li key={key} data-focus-agent-pin={key} data-focus-card-key={only && context ? focusContextIdentityKey(context.hostId, context.id) : undefined}>
          {context ? <PinnedAgentButton context={context} group={group} only={only} presentation={presentation} onOpen={onOpen} restoreAfterRemoval={restoreAfterRemoval} />
            : <div className="focus-agent-pin__open" title={label}><Unavailable size={13} aria-hidden="true" /><strong>{label}</strong><span>Unavailable</span></div>}
          <IconButton type="button" className="focus-agent-pin__remove" aria-label={`Unpin ${label} from ${name}`} aria-description={focusAgentPinLabels[mode]} title={`${focusAgentPinLabels[mode]} · Unpin from group`}
            onClick={event => {
              const origin = event.currentTarget
              if (origin.ownerDocument.activeElement === origin) restoreAfterRemoval(origin)
              setFocusAgentPinned(group, key, false)
            }}>
            <FocusAgentPinMark mode={mode} /><Unpin size={14} aria-hidden="true" />
          </IconButton>
        </li>
      })}
    </ul>
  </section>
}

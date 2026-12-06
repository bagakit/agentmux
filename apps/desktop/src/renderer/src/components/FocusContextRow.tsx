import type { AgentMuxFocusContextReference } from '@agentmux/core/focus-control'
import { FocusTakeoverFeedback } from './FocusTakeoverRecipients'
import { FocusCommunicationFeedback } from './FocusCommunicationFeedback'
import { focusListActivityKey } from '../lib/focus-list-activity'
import { memo, useCallback, useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { workfaceClickTiming, type WorkfaceClickTiming } from '../lib/renderer-event-clock'
import type { FocusContext } from '../lib/focus-context'
import type { FocusAgentPinGroup } from '../lib/focus-agent-pins'
import { FocusContextMenu } from './FocusContextMenu'
import type { FocusCreationPort } from '../lib/focus-agent-creations'
import { FocusCreationMarks } from './FocusCardConnections'
import { FocusCardAge } from './FocusInteractionAge'
import { FocusTaskListContent, focusTaskListDescription } from './FocusTaskListContent'
import { useAgentInformationPreview } from './AgentInformationPreview'
import { focusAgentRenameDraft } from '../lib/focus-name-edit'
import { FocusAgentNameEdit } from './FocusAgentNameEdit'
import { AgentContextContent, FocusShortcutHeading, mandatoryAgentContextDetails } from './AgentContextContent'
import type { FocusContextIdentity } from '../lib/focus-context-identity'
import { useWorkbenchPresentationActive } from '../lib/workbench-presentation'
import { FocusDecision, FocusGoalLinks } from './FocusGoalLinks'
import { FocusContextStatus, FocusRecoveryMark } from './FocusContextState'
import type { FocusGoalLinks as GoalLinks } from '../lib/focus-goal-links'
import type { FocusTopicHeading } from '../lib/focus-collection-lanes'
import { agentWorkfaceLocationLabel } from '../lib/desktop-focus-navigation'
import { FocusExecutionDevice, useFocusExecutionDevice } from './FocusExecutionDevice'
import { AgentWorkModeBadge } from './AgentWorkModeBadge'
import { FocusZoneFooter } from './FocusZoneFooter'
import { OperationFeedback } from './AgentOperationFeedback'
import type { AgentOperationFeedback } from '../lib/agent-operation'
import { useAgentOperations } from '../lib/use-agent-operations'
import { focusRecoveryLabel } from '@agentmux/client-ui/agent-presentation'
import { semanticIconComponent } from '@agentmux/client-ui/icons'

const OpenSessionIcon = semanticIconComponent('action.open-external')

/** Move between task buttons in actual project and section order, including lazy slots. */
function moveTaskFocus(button: HTMLButtonElement, forward: boolean) {
  const rows = button.closest('.focus-project-lanes__rows')
  if (!rows) return
  const walker = button.ownerDocument.createTreeWalker(rows, NodeFilter.SHOW_ELEMENT, {
    acceptNode(node) {
      const element = node as Element
      if (element.matches('[hidden], [inert], .focus-project-lanes__row[data-collapsed="true"]')) return NodeFilter.FILTER_REJECT
      return element.matches('button.focus-context--list') ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP
    }
  })
  walker.currentNode = button
  const next = (forward ? walker.nextNode() : walker.previousNode()) as HTMLButtonElement | null
  next?.focus({ preventScroll: true })
  next?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}

function isSessionAction(item: AgentOperationFeedback) {
  return item.kind === 'restart' || item.kind === 'stop'
}

export const FocusContextRow = memo(function FocusContextRow({ context, identity, resolveIdentity, goalLinks, selected, searchActive = false, searchOptionId, compact = false, list = false, visible = true, pinGroup, pinControl, onUnpin, listCreationPorts, resolvePreview, disclosure, onSelect, onOpenWorkface, topic, interactionAt, incoming, createdAgents, listCreationMark, menuSelection, changedGroup, groupChangeSlot }: { changedGroup?: string | undefined; groupChangeSlot?: ReactNode; menuSelection?: ReadonlyMap<string, AgentMuxFocusContextReference> | undefined; incoming?: FocusCreationPort | undefined; createdAgents?: string | undefined; listCreationMark?: boolean; interactionAt?: number | undefined; context: FocusContext; identity?: FocusContextIdentity | undefined; resolveIdentity?: (() => FocusContextIdentity | undefined) | undefined; goalLinks?: GoalLinks | undefined; selected: boolean; searchActive?: boolean; searchOptionId?: string | undefined; compact?: boolean; list?: boolean; visible?: boolean; pinGroup?: FocusAgentPinGroup | undefined; pinControl?: ReactNode; onUnpin?: ((origin: HTMLElement) => void) | undefined; listCreationPorts?: boolean; resolvePreview?: (() => FocusContext) | undefined; disclosure?: { status: number; summary: number } | undefined; onSelect(id: string, click?: WorkfaceClickTiming): void; onOpenWorkface?: ((id: string) => void) | undefined; topic?: FocusTopicHeading | undefined }) {
  const [menuOpen, setMenuOpen] = useState(false)
  const [rename, setRename] = useState<ReturnType<typeof focusAgentRenameDraft>>(null)
  const [goalOpen, setGoalOpen] = useState(false)
  const operations = useAgentOperations(!compact && context.kind === 'agent' && !context.access ? context.control ?? null : null)
  const device = useFocusExecutionDevice(context)
  const deviceLabel = device && <FocusExecutionDevice device={device} />
  const active = useWorkbenchPresentationActive()
  useEffect(() => { if (!active) setMenuOpen(false) }, [active])
  const restoreRenameFocus = useRef(false)
  const hover = useAgentInformationPreview(context, !menuOpen && !goalOpen && rename === null, identity, goalLinks, () => (onOpenWorkface ?? onSelect)(context.id), { resolveContext: resolvePreview, resolveIdentity })
  const goalDisclosure = useCallback((open: boolean) => { hover.close(); setGoalOpen(open) }, [hover.close])
  useEffect(() => {
    if (active && rename === null && restoreRenameFocus.current) {
      restoreRenameFocus.current = false
      hover.suppressRestoredFocus()
      hover.anchor.current?.focus({ preventScroll: true })
    }
  }, [active, rename])
  function beginRename() {
    const draft = focusAgentRenameDraft(context)
    if (!draft) return
    hover.close()
    setRename(draft)
  }
  const description = !list && !compact && [context.detailIsRecap && context.recap ? null : context.detail, context.recap ? `${context.recap.source} (${context.recap.origin}) · ${context.recap.text}` : null].filter(Boolean).join('\n')
  const className = `focus-context focus-context--card${list ? ' focus-context--list' : ''}${compact ? ' focus-context--compact' : ''}${selected ? ' is-selected' : ''}${menuOpen || goalOpen ? ' is-menu-open' : ''}`
  function taskKey(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.target !== event.currentTarget || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    if (list && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault()
      moveTaskFocus(event.currentTarget, event.key === 'ArrowDown')
    } else if (event.key === ' ') {
      event.preventDefault()
      if (!event.repeat) hover.read()
    } else if (!list) hover.triggerEvents.onKeyDown(event)
  }
  const workfaceStatus = context.kind === 'agent' && identity && identity.locations.occurrences.length === 0
    ? agentWorkfaceLocationLabel(identity.locations.status === 'confirmed' ? { state: 'confirmed', count: 0 } : { state: 'unconfirmed' }) : undefined
  const openSession = (event: MouseEvent<HTMLButtonElement>) => {
    const click = workfaceClickTiming(event.nativeEvent)
    hover.close()
    onSelect(context.id, click)
  }
  const shortIssue = context.sourceIssueLabel ?? (context.access?.issue ? 'Source unconfirmed' :
    context.runUnobserved || context.detailKind === 'service' && context.bucket !== 'attention' ? context.stateLabel :
      context.detailKind === 'observation' && !context.recap ? 'Activity unknown' : undefined)
  const status = <>
    <FocusContextStatus context={context} animate={active && visible} opacity={mandatoryAgentContextDetails(context, 'card') ? undefined : disclosure?.status} />
    {context.recovery && !context.access ? <button type="button" className="focus-context__recovery-route"
      aria-label={`${focusRecoveryLabel[context.recovery]} · Open session to view recovery options for ${context.name}`}
      aria-description={context.recoveryDetail} onClick={openSession}>
      <FocusRecoveryMark context={context} />
    </button> : context.recovery ? <FocusRecoveryMark context={context} /> : null}
    {shortIssue && !context.recovery ? <span className="focus-context__footer-status" title={context.detail}>{shortIssue}</span> : null}
  </>
  const age = <FocusCardAge activityAt={context.lastActivityAt} interactionAt={interactionAt} active={visible} />
  const editRoute = rename && mandatoryAgentContextDetails(context, 'card')
    ? <button type="button" className="focus-context__rename-open" aria-label="Open Agent" title="Open Agent" onClick={openSession}><OpenSessionIcon size={13} /></button> : null
  const content = (title?: ReactNode) => compact ? <FocusShortcutHeading context={context} title={title} /> : list ? <FocusTaskListContent title={title} detailAction={editRoute} context={context} createdAgents={listCreationPorts ? createdAgents : undefined} identity={hover.position} device={deviceLabel} interactionAt={interactionAt} visible={visible} incoming={listCreationMark ? incoming : undefined} groupChangeSlot={groupChangeSlot} /> :
      <AgentContextContent title={title} detailAction={editRoute} context={context} identity={hover.position} presentation="card" scanCard visible={active && visible} disclosure={disclosure} metadata={<>{rename ? null : age}{groupChangeSlot}</>} />
  const card = <button ref={hover.anchor} type="button" id={searchOptionId} data-search-active={searchActive || undefined} className={className} data-session-id={context.id} data-state={context.state} data-bucket={context.bucket} data-activity={context.activitySemantic} data-focus-scan-card={!list || undefined} data-focus-list-goal={list && Boolean(goalLinks) || undefined} aria-pressed={selected} aria-label={`${context.name} · ${context.stateLabel}${context.recovery ? ` · ${focusRecoveryLabel[context.recovery]}` : ''}${topic ? ` · ${topic.kind === 'worktree' ? 'Zone' : 'Topic'} · ${topic.name}` : ''}${description ? ` · ${description}` : ''}`} aria-description={[list ? focusTaskListDescription(context) : context.originAddress, context.recoveryDetail, changedGroup, incoming?.title, createdAgents, workfaceStatus, device?.description].filter(Boolean).join(' · ') || undefined} aria-describedby={hover.describedBy} {...hover.triggerEvents}
    onFocus={list ? undefined : hover.triggerEvents.onFocus}
    onKeyDown={taskKey}
    aria-keyshortcuts={list ? 'ArrowUp ArrowDown Space Enter Shift+F10' : 'ArrowDown Space Enter Shift+F10'} onClick={openSession} onContextMenu={hover.close}>
    {content()}
  </button>
  const main = rename ? <FocusAgentNameEdit {...rename} sessionId={context.id} className={className}
    data-state={context.state} data-bucket={context.bucket} data-activity={context.activitySemantic} data-focus-scan-card={!list || undefined}
    onClose={restoreFocus => { restoreRenameFocus.current = restoreFocus; setRename(null) }}>
    {content}
  </FocusAgentNameEdit> : context.kind === 'agent' ? <FocusContextMenu selection={menuSelection} open={active && menuOpen} context={context} onOpenChange={setMenuOpen} onRestoreFocus={hover.suppressRestoredFocus} onRename={beginRename} pinGroup={pinGroup} onUnpin={onUnpin ? () => { if (hover.anchor.current) onUnpin(hover.anchor.current) } : undefined}>{card}</FocusContextMenu> : card
  if (compact) return main
  const goal = goalLinks ? <FocusGoalLinks links={goalLinks} onOpenChange={goalDisclosure} /> : null
  const inline = list && operations.length ? operations.filter(isSessionAction) : undefined
  const other = inline?.length ? operations.filter(item => !isSessionAction(item)) : operations
  const fork = operations.length ? <OperationFeedback originals={operations} compact="focus-fork" onOpen={hover.close} /> : null
  return <div className="focus-context-card">
    {main}
    {goalLinks?.items.map(link => link.decision ? <FocusDecision key={link.goalId} goal={link} /> : null)}
    {!list ? <FocusZoneFooter zone={topic} card status={<>{status}{fork}</>}
      metadata={<>{deviceLabel}{rename ? age : null}{context.kind === 'agent' && !context.access ? <AgentWorkModeBadge source={context} embedded /> : null}</>}
      actions={goal || pinControl || incoming || createdAgents ? <>{goal}{pinControl}<FocusCreationMarks incoming={incoming} createdAgents={createdAgents} /></> : null} /> : null}
    {inline?.length ? <OperationFeedback originals={inline} compact onOpen={hover.close} /> : null}
    {list ? fork : null}
    {context.kind === 'agent' ? <FocusCommunicationFeedback subject={focusListActivityKey(context)} /> : null}
    {context.kind === 'agent' && (context.access || context.control) ? <FocusTakeoverFeedback context={context} active={active} onOpen={hover.close} /> : null}
    {other.length ? <OperationFeedback originals={other} excludeFork onCardDismiss={() => {
      hover.suppressRestoredFocus()
      hover.anchor.current?.focus({ preventScroll: true })
    }} /> : null}
    {list ? goal : null}
  </div>
})

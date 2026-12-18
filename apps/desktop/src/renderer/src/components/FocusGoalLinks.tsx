import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import type { GoalRelationRole } from '@agentmux/demand/relations'
import type { FocusGoalLinks as Links, FocusGoalLink, FocusGoalTicketReading } from '../lib/focus-goal-links'
import { DEMAND_STATUS_LABELS } from '../lib/global-demand-board'
import { useWorkbenchPresentationActive } from '../lib/workbench-presentation'
import { useGoalNavigation } from '../lib/use-goal-navigation'
import * as Menu from './HoverDropdownMenu'
import { GoalPlanThumbnail } from './GoalPlanThumbnail'
import { GoalPlanMark, goalPlanStateLabel } from './GoalPlanState'

const GoalIcon = semanticIconComponent('object.goal')
const ForwardIcon = semanticIconComponent('navigation.forward')
const TicketIcon = semanticIconComponent('object.goal-ticket')

function ticketCountLabel(count: number, incomplete: boolean, acrossGoals = false) {
  const scope = acrossGoals ? ' across these Goals' : ''
  if (incomplete && !count) return `Ticket count unconfirmed${scope}`
  const quantity = `${count} ${incomplete ? 'confirmed ' : ''}current ${count === 1 ? 'Ticket' : 'Tickets'}`
  return `${quantity}${scope}${incomplete ? ' · total unconfirmed' : ''}`
}

function FocusGoalMark({ links }: { links: Links }) {
  const { confirmedCount, ticketCount, ticketsIncomplete } = links
  return <>
    <GoalIcon size={13} />
    {confirmedCount > 1 && <span className="focus-goal__count" aria-hidden="true">{confirmedCount}</span>}
    {!links.confirmedCount ? <span className="focus-goal__unknown" aria-hidden="true">?</span> : null}
    {ticketCount || ticketsIncomplete ? (
      <span className="focus-goal__ticket-count" aria-hidden="true">
        {confirmedCount > 1 && <span>·</span>}
        <TicketIcon size={13} />
        {ticketCount ? `${ticketCount}${ticketsIncomplete ? '+' : ''}` : '?'}
      </span>
    ) : null}
  </>
}
function roleLabel(role: GoalRelationRole): string {
  if (role.kind === 'supervisor' && (role.source.kind === 'dispatch-attention' || role.source.kind === 'delegation-attention')) return 'Supervision notice'
  return { assignee: 'Assignee', supervisor: 'Supervisor', related: 'Related Session', create: 'Created with', discussion: 'Discussion',
    requirements: 'Requirements', execution: 'Execution reference', continuation: 'Continuation reference', 'delegation-owner': 'Delegation owner',
    'delegation-worker': 'Delegated work reference', 'execution-progress': 'Progress record', 'execution-handoff': 'Handoff reference' }[role.kind]
}
function Roles({ roles, sources, unconfirmed = false, showHostLabel = true }: { roles: readonly GoalRelationRole[]; sources: boolean; unconfirmed?: boolean; showHostLabel?: boolean }) {
  return <span className="focus-goal__roles" data-goal-roles={unconfirmed ? 'unconfirmed' : 'confirmed'}>
    <span>{unconfirmed && showHostLabel ? 'Session Host unconfirmed · ' : ''}{[...new Set(roles.map(roleLabel))].join(' · ')}</span>
    {sources ? roles.map(role => <small key={JSON.stringify([role.kind, role.source.kind, role.source.id])} data-goal-reference>
      {roleLabel(role)} · {role.source.kind} · {role.source.id}
    </small>) : null}
  </span>
}
function TicketEntries({ reading, onSelect }: { reading: FocusGoalTicketReading; onSelect(nodeId: string): void }) {
  const [activeTicket, setActiveTicket] = useState<string>()
  const highlightedTickets = useMemo(() => new Set(reading.items.map(ticket => ticket.id)), [reading.items])
  const dependencies = useMemo(() => {
    const nodes = reading.plan?.nodes ?? []
    const titles = new Map(nodes.map(node => [node.id, node.title]))
    return new Map(nodes.filter(node => node.dependsOn.length).map(node => [node.id, `Depends on ${node.dependsOn.map(id => titles.get(id) ?? id).join(', ')}`]))
  }, [reading.plan])
  return <div className="focus-goal__tickets">
    <Menu.Label className="focus-goal__ticket-label">{ticketCountLabel(reading.items.length, reading.incomplete)}</Menu.Label>
    {reading.items.length ? <GoalPlanThumbnail demand={reading} highlightedTickets={highlightedTickets} activeTicket={activeTicket} /> : null}
    {reading.items.map(ticket => <Menu.Item key={ticket.id} className="tab-context-menu__item focus-goal__ticket" data-focus-ticket-id={ticket.id} aria-description={dependencies.get(ticket.id)}
      onSelect={() => onSelect(ticket.id)} onFocus={() => setActiveTicket(ticket.id)} onBlur={() => setActiveTicket(undefined)}
      onPointerEnter={() => setActiveTicket(ticket.id)} onPointerLeave={() => setActiveTicket(undefined)}>
      <GoalPlanMark item={ticket} />
      <span><strong>{ticket.title}</strong><small>{goalPlanStateLabel(ticket)}</small></span>
    </Menu.Item>)}
  </div>
}

function goalStatusLabel({ status, conclusion }: FocusGoalLink) {
  const label = {
    open: DEMAND_STATUS_LABELS[status],
    'accepted-open': `${DEMAND_STATUS_LABELS[status]} · Results accepted`,
    'marked-done': 'Marked done · Needs closeout',
    closed: 'Closed',
    finished: 'Accepted · Finished',
    'finished-with-gaps': 'Accepted with gaps · Finished',
    'finished-unverified': 'Closed with unverified results',
    cancelled: 'Cancelled'
  }[conclusion.kind]
  return conclusion.closed ? `${label} · Historical Goal` : label
}

function GoalEntry({ goal, sources, onSelect, onSelectTicket }: { goal: FocusGoalLink; sources: boolean; onSelect(): void; onSelectTicket(nodeId: string): void }) {
  return <Menu.Group className="focus-goal__group">
    <Menu.Item className="tab-context-menu__item focus-goal__item" data-goal-id={goal.goalId} onSelect={onSelect}>
      <span><strong>{goal.title}</strong>
        {goal.decision && <span className="focus-goal__question">{goal.decision.question}</span>}<small>{goalStatusLabel(goal)}</small>
        {goal.confirmedRoles.length ? <Roles roles={goal.confirmedRoles} sources={sources} /> : null}
        {goal.unconfirmedRoles.length ? <Roles roles={goal.unconfirmedRoles} sources={sources} showHostLabel={goal.confirmed} unconfirmed /> : null}
      </span>
    </Menu.Item>
    {goal.ticketReading ? <TicketEntries reading={goal.ticketReading} onSelect={onSelectTicket} /> : null}
  </Menu.Group>
}

/** The question opens its own Goal. It never sends input or changes the card's workface. */
export function FocusDecision({ goal }: { goal: FocusGoalLink }) {
  const navigate = useGoalNavigation()
  return <button type="button" className="focus-decision" onClick={() => void navigate(goal.goalId)}
    title={goal.title + ' · ' + goal.decision!.question}>
    <strong>Decide</strong><span>{goal.decision!.question}</span><ForwardIcon size={13} aria-hidden="true" />
  </button>
}

/** Secondary Goal viewing; the original card remains an independent workface action. */
export const FocusGoalLinks = memo(function FocusGoalLinks({ links, onOpenChange }: { links: Links; onOpenChange(open: boolean): void }) {
  const active = useWorkbenchPresentationActive(), [open, setOpen] = useState(false)
  const [sources, setSources] = useState(false)
  const dormantClose = useRef(false), navigate = useGoalNavigation()
  const trigger = useRef<HTMLButtonElement>(null), restoringFocus = useRef(false)
  if (!active) dormantClose.current = true
  const change = (next: boolean) => { if (next && active) dormantClose.current = false; setOpen(next); onOpenChange(next) }
  useEffect(() => { if (!active) { setOpen(false); onOpenChange(false) } }, [active])
  const confirmed = links.items.filter(goal => goal.confirmed), candidates = links.items.filter(goal => !goal.confirmed)
  const unknown = !links.confirmedCount
  const hasTicketCount = Boolean(links.ticketCount || links.ticketsIncomplete)
  const goalLabel = unknown ? 'Possible Goal links · Session Host unconfirmed' : `${links.confirmedCount} ${links.confirmedCount === 1 ? 'Goal' : 'Goals'}${candidates.length ? ' · additional possible Goal links' : ''}`
  const label = hasTicketCount ? `${goalLabel} · ${ticketCountLabel(links.ticketCount, links.ticketsIncomplete, links.confirmedCount > 1)}` : goalLabel
  const requests = confirmed.filter(goal => goal.decision)
  const single = links.items.length === 1 ? links.items[0] : undefined
  const select = (goalId: string) => { change(false); void navigate(goalId) }
  const selectTicket = (goal: FocusGoalLink, nodeId: string) => { change(false); void navigate(goal.goalId, { nodeId, address: goal.ticketReading?.address }) }
  const entry = (goal: FocusGoalLink) => <GoalEntry key={goal.goalId} goal={goal} sources={sources} onSelect={() => select(goal.goalId)} onSelectTicket={nodeId => selectTicket(goal, nodeId)} />
  return <Menu.Root open={active && open} onOpenChange={change}>
    <Menu.Trigger ref={trigger} className="focus-goal__trigger" data-goal-host-unconfirmed={unknown || undefined} aria-label={label}
      onFocus={() => { if (active && !restoringFocus.current) change(true) }}
      onPointerDown={event => { if (single && event.button === 0) event.preventDefault() }}
      onClick={event => { if (single) { event.preventDefault(); select(single.goalId) } }}
      onKeyDown={event => { if (single && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); select(single.goalId) } }}>
      <FocusGoalMark links={links} />
    </Menu.Trigger>
    <Menu.Portal><Menu.Content className="tab-context-menu focus-goal__menu" align="end" sideOffset={4}
      onCloseAutoFocus={event => {
        if (event.defaultPrevented || dormantClose.current) { event.preventDefault(); return }
        event.preventDefault()
        const current = document.activeElement
        if (current === document.body || event.target instanceof Element && event.target.contains(current)) {
          restoringFocus.current = true; trigger.current?.focus({ preventScroll: true }); restoringFocus.current = false
        }
      }}>
      {confirmed.length ? <><Menu.Label className="focus-goal__label">{links.confirmedCount === 1 ? 'Goal relationship' : `${links.confirmedCount} Goal relationships`}</Menu.Label>
        {requests.map(entry)}{confirmed.filter(goal => !goal.decision).map(entry)}</> : null}
      {candidates.length ? <>{confirmed.length ? <Menu.Separator /> : null}<Menu.Label className="focus-goal__label">Possible Goal links · Session Host unconfirmed</Menu.Label>
        {candidates.map(entry)}</> : null}
      <Menu.Separator /><Menu.Item className="tab-context-menu__item focus-goal__references" aria-expanded={sources}
        onSelect={event => { event.preventDefault(); setSources(value => !value) }}>{sources ? 'Hide original references' : 'Inspect original references'}</Menu.Item>
    </Menu.Content></Menu.Portal>
  </Menu.Root>
})

/** Shared read-only relationship facts with the original explicit Goal navigation. */
export function AgentGoalRelationships({ links }: { links: Links }) {
  const navigate = useGoalNavigation()
  return <section className="agent-information-relations__goals" aria-label="Related Goals">
    <h4>Goals</h4>
    <ul>{links.items.map(goal => <li key={goal.goalId} data-goal-id={goal.goalId}>
      <button type="button" onClick={() => void navigate(goal.goalId)}>{goal.title}</button>
      <small>{goalStatusLabel(goal)}</small>
      {goal.decision && <small className="focus-goal__question">{goal.decision.question}</small>}
      {goal.ticketReading ? <small>{ticketCountLabel(goal.ticketReading.items.length, goal.ticketReading.incomplete)}</small> : null}
      {goal.confirmedRoles.length ? <Roles roles={goal.confirmedRoles} sources={false} /> : null}
      {goal.unconfirmedRoles.length ? <Roles roles={goal.unconfirmedRoles} sources={false} unconfirmed /> : null}
    </li>)}</ul>
  </section>
}

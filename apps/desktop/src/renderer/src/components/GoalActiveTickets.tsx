import { Fragment, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { formatAmuxObjectLink, goalLinkMatchesAddress } from '@agentmux/core/sharing'
import type { GoalActivePlanResult } from '@agentmux/core/goal-delegation'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { compactReferenceId } from '@agentmux/client-ui/display-name'
import { sameHostConnectionConfiguration, type HostConfig } from '@agentmux/host/host-configuration'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { api } from '../lib/api'
import { useAppStore } from '../store'
import { useGoalAgentName } from '../lib/goal-discussion-recipient'
import type { DemandRecord } from '../lib/global-demand-board'
import { GoalStageMark } from '../lib/goal-groups'
import { GoalTicketProgress } from './GoalPlanGraph'
import { GoalPlanMark, goalPlanStateLabel } from './GoalPlanState'
import { SelectionField } from './SelectionField'
import { SurfaceState } from './SurfaceState'
import { TicketSourceStatus, type TicketRead, type TicketSource } from './TicketSourceStatus'
import { RemoteTicketDetail } from './RemoteTicketDetail'

const Disclosure = semanticIconComponent('navigation.disclosure')
const Agent = semanticIconComponent('object.agent')
const states = ['you', 'results', 'review', 'changes', 'ready', 'working', 'unknown'] as const
const local: HostConfig = { kind: 'local', id: 'local', label: 'This device' }
type Goal = GoalActivePlanResult['goals'][number]
type Ticket = Goal['nodes'][number]
type Row = { key: string; host: HostConfig; owner: GoalActivePlanResult['owner']; goal: Goal; node?: Ticket; stale: boolean }

const ticketStep: Record<Ticket['next'], string> = {
  'review-scope': 'Review existing work',
  assign: 'Supervisor to assign', dispatch: 'Supervisor to dispatch', claim: 'Open for Agent claim',
  collect: 'Supervisor to collect delivery', 'inspect-review': 'Awaiting independent review', review: 'Agent to review delivery',
  rework: 'Executor to revise delivery', observe: 'Awaiting executor report', wait: 'Waiting for an update', reconcile: 'Check original delivery'
}
const resultStep: Record<NonNullable<Goal['resultState']>, string> = {
  'verify-scope': 'Check coverage', 'awaiting-report': 'Awaiting result report', 'awaiting-evidence': 'Agent to verify evidence',
  'awaiting-decision': 'Decide', 'awaiting-acceptance': 'Review results', 'mote-verifying': 'Mote to verify results', 'handoff-unconfirmed': 'Mote handoff unconfirmed'
}

function TicketExecutor({ executor, host }: { executor: NonNullable<Ticket['executor']>; host: HostConfig }) {
  const { hostId, agentSessionId } = executor
  // A route named "local" on another device is not a local Session.
  const name = useGoalAgentName(agentSessionId, host.kind === 'local' ? hostId : undefined)
  const device = host.label || host.id
  return <span className="goals-ticket-row__executor" title={agentSessionId}><Agent size={12} aria-hidden="true" />
    {name ?? compactReferenceId(agentSessionId)} · {hostId === 'local' ? device : `${hostId} via ${device}`}</span>
}

function ticketRows(sources: TicketSource[], project: string, query: string) {
  const groups = new Map<typeof states[number], Row[]>()
  const projects = new Map<string, { label: string; hostId: string; projectId: string }>()
  const normalized = query.trim().toLocaleLowerCase()
  // A second connection to the same owner is not a second set of Tickets.
  const owners = new Map<string, TicketSource & { result: GoalActivePlanResult }>()
  for (const source of sources) {
    const { result } = source
    if (!result) continue
    const key = JSON.stringify([result.owner.runtimeId, result.owner.namespace])
    const previous = owners.get(key)
    if (!previous || previous.issue !== undefined && source.issue === undefined) owners.set(key, { ...source, result })
  }
  for (const { host, issue, result: { owner, goals } } of owners.values()) {
    const device = host.label || host.id
    const stale = issue !== undefined
    for (const goal of goals) {
      const { goalId, projectId, projectName, title, nodes, resultState } = goal
      const scope = JSON.stringify([owner.runtimeId, owner.namespace, projectId])
      if (projectId) projects.set(scope, { label: `${projectName || projectId} · ${device}`, hostId: host.id, projectId })
      if (project !== 'all' && project !== scope) continue
      const context = `${title} ${projectName ?? ''} ${device}`.toLocaleLowerCase()
      function add(state: typeof states[number], node?: Ticket) {
        if (normalized && !context.includes(normalized) && !node?.title.toLocaleLowerCase().includes(normalized)) return
        const key = JSON.stringify([owner.runtimeId, owner.namespace, goalId, node?.nodeId])
        const row = { goal, host, owner, key, stale, ...(node ? { node } : {}) }
        const rows = groups.get(state)
        if (rows) rows.push(row)
        else groups.set(state, [row])
      }
      if (resultState) add(!stale && (resultState === 'awaiting-acceptance' || resultState === 'awaiting-decision') ? 'you' : 'results')
      for (const node of nodes) add(node.state, node)
    }
  }
  const labels = new Set<string>()
  const duplicates = new Set<string>()
  for (const { label } of projects.values()) {
    if (labels.has(label)) duplicates.add(label)
    labels.add(label)
  }
  const options = [...projects].map(([value, { label, hostId, projectId }]) => ({
    value, label: duplicates.has(label) ? `${label} (${hostId} / ${projectId})` : label
  }))
  return { groups, options }
}

export function GoalActiveTickets({ search, viewSwitch, demands, project, onProjectChange, query, onOpen, onShowGoals, onClearConditions }: {
  search?: ReactNode
  viewSwitch?: ReactNode
  demands: Readonly<Record<string, DemandRecord>>
  project: string
  onProjectChange(project: string): void
  query: string
  onOpen(trigger: HTMLButtonElement, resultId?: string): void
  onShowGoals(): void
  onClearConditions(): void
}) {
  const hosts = useAppStore(state => state.config?.hosts)
  const [reads, setReads] = useState(new Map<string, TicketRead>())
  const [linkIssue, setLinkIssue] = useState<string>()
  const [expanded, setExpanded] = useState<string>()
  const [showAll, setShowAll] = useState(false)
  const update = useCallback((host: HostConfig, next: Omit<TicketRead, 'binding'>) => {
    setReads(previous => {
      const last = previous.get(host.id)
      const retained = last?.binding === host ? last : undefined
      return new Map(previous).set(host.id, { binding: host, ...(retained?.result ? { result: retained.result } : {}),
        ...(next.pending && retained?.issue !== undefined ? { issue: retained.issue } : {}), ...next })
    })
  }, [])
  const devices = useMemo(() => [local, ...(hosts ?? []).filter(host => host.kind === 'ssh')], [hosts])
  useEffect(() => {
    const configured = new Set(devices.map(host => host.id))
    setReads(previous => {
      const retained = new Map([...previous].filter(([id]) => configured.has(id)))
      return retained.size === previous.size ? previous : retained
    })
  }, [devices])
  const sources = useMemo(() => devices.map((host): TicketSource => {
    const read = reads.get(host.id)
    return read && sameHostConnectionConfiguration(read.binding, host) ? { ...read, host } : { binding: host, host }
  }), [devices, reads])
  const { groups, options } = useMemo(() => ticketRows(sources, project, query), [sources, project, query])

  async function open({ owner, goal: { goalId }, node }: Row, trigger: HTMLButtonElement) {
    setLinkIssue(undefined)
    onOpen(trigger, node ? undefined : goalId)
    if (!node) return
    try {
      await api.ui.openObjectLink(formatAmuxObjectLink({ kind: 'goal', goalId, nodeId: node.nodeId, ...owner }))
    } catch (error) {
      setLinkIssue(presentError(error).trim() || 'Could not open the original Ticket. Try opening it again.')
    }
  }

  const filtered = project !== 'all' || Boolean(query.trim())
  const multiple = sources.length > 1
  const ready = sources.filter(read => read.result && read.issue === undefined && !read.pending).length
  const complete = ready === sources.length
  return <>
    <header className="goals-toolbar goals-ticket-bar">
      {search}
      <SelectionField label="Filter ticket project" value={project} onValueChange={onProjectChange} options={[
        { value: 'all', label: 'All projects' },
        ...(project !== 'all' && !options.some(item => item.value === project) ? [{ value: project, label: 'Project unavailable', disabled: true }] : []),
        ...options
      ]} />
      {viewSwitch}
      <button type="button" className="goals-ticket-bar__toggle" aria-expanded={showAll} aria-controls="ticket-sources" onClick={() => setShowAll(!showAll)}>
        {complete ? sources.length : `${ready} of ${sources.length}`} {multiple ? 'sources' : 'source'} confirmed
        <Disclosure size={12} aria-hidden="true" />
      </button>
    </header>
    <div className="goals-collection goals-collection--tickets" role="region" aria-label="Active tickets">
      <div id="ticket-sources" className="goals-ticket-sources">
        {sources.map(source => <TicketSourceStatus key={source.host.id} source={source} update={update} multiple={multiple} showAll={showAll} />)}
      </div>
      {linkIssue ? <p className="goals-service goals-ticket-service" role="status">{linkIssue}</p> : null}
      {complete && !groups.size ? <SurfaceState layout="inline" className="goals-empty"
        title={filtered ? 'No tickets match this view.' : 'No active tickets.'}
        description={filtered ? undefined : 'Open a Goal to read its plan or continue work without a plan.'}
        actions={<button type="button" className="small-button" onClick={filtered ? onClearConditions : onShowGoals}>{filtered ? 'Clear search and filters' : 'Show goals'}</button>} /> : null}
      {groups.size ? <div className="goals-list">
        {states.flatMap(state => {
          const rows = groups.get(state)
          if (!rows) return []
          // Keep a selected reader mounted even when the source's confirmation changes its group.
          return [<h2 key={state} className="goals-group__heading" data-ticket-group={state}>
              {state === 'you' ? <><GoalStageMark stage="you" />Needs you</> : state === 'results' ? <><GoalStageMark stage="agents" />Goal results</>
                : <><GoalPlanMark item={{ state }} />{state === 'review' ? 'Agent review' : state === 'unknown' ? 'Needs a check' : goalPlanStateLabel({ state, unknown: [] })}</>}
              <span className="goals-group__count">{rows.length}</span>
            </h2>,
            ...rows.map(row => {
              const { key, host, owner, goal, node, stale } = row
              const { goalId, title, projectName, resultState, goalUpdatedAt } = goal
              const localGoal = demands[goalId]
              const inline = host.kind === 'ssh' || !node && (!localGoal?.address || !goalLinkMatchesAddress({ ...owner, goalId }, localGoal.id, localGoal.address))
              const selected = inline && expanded === key
              const step = node ? ticketStep[node.next] : resultState && resultStep[resultState]
              return <Fragment key={key}>
                <button type="button" className="goals-row goals-ticket-row" aria-expanded={inline ? selected : undefined}
                  data-ticket-stage={state} data-ticket-host={host.id} data-active-ticket={node?.nodeId} data-ticket-result={node ? undefined : goalId}
                  onClick={event => inline ? setExpanded(selected ? undefined : key) : void open(row, event.currentTarget)}>
                  <span className="goals-row__copy"><strong>{node?.title ?? title}</strong>
                    <span className="goals-ticket-row__context">
                      {projectName && <span className="goals-row__project">{projectName}</span>}
                      {node ? title : resultState === 'awaiting-decision' ? 'Decision requested' : 'Goal result'}
                    </span>
                  </span>
                  <span className="goals-ticket-row__next">
                    <span>{stale ? 'Update unconfirmed' : step}</span>
                    {node?.executor ? <TicketExecutor executor={node.executor} host={host} /> : <span>{host.label || host.id}</span>}
                    {node?.state === 'unknown' && node.unknown.length ? <span>{goalPlanStateLabel(node)}</span> : null}
                  </span>
                  <GoalTicketProgress progress={goal} />
                  <Disclosure size={13} aria-hidden="true" />
                </button>
                {selected ? <RemoteTicketDetail hostId={host.id} device={host.label || host.id} owner={owner} goalId={goalId} nodeId={node?.nodeId} updatedAt={goalUpdatedAt} /> : null}
              </Fragment>
            })]
        })}
      </div> : null}
    </div>
  </>
}

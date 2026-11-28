import { Fragment, useCallback, useEffect, useMemo, useState } from 'react'
import { formatAmuxObjectLink } from '@agentmux/core/sharing'
import type { GoalActivePlanResult } from '@agentmux/core/goal-delegation'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { sameHostConnectionConfiguration, type HostConfig } from '@agentmux/host/host-configuration'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { api } from '../lib/api'
import { useAppStore } from '../store'
import type { DemandRecord } from '../lib/global-demand-board'
import { GoalPlanMark, goalPlanStateLabel } from './GoalPlanState'
import { SurfaceState } from './SurfaceState'
import { TicketSourceStatus, type TicketRead, type TicketSource } from './TicketSourceStatus'
import { RemoteTicketDetail } from './RemoteTicketDetail'

const Disclosure = semanticIconComponent('navigation.disclosure')
const states = ['review', 'changes', 'ready', 'working', 'unknown'] as const
const local: HostConfig = { kind: 'local', id: 'local', label: 'This device' }
type Row = { goalId: string; title: string; project: string | null; key: string; host: HostConfig; owner: GoalActivePlanResult['owner']
  updatedAt: number; node: GoalActivePlanResult['goals'][number]['nodes'][number] }

export function GoalActiveTickets({ demands, project, query, onOpen, onShowGoals, onClearConditions }: {
  demands: Readonly<Record<string, DemandRecord>>
  project: string
  query: string
  onOpen(trigger: HTMLButtonElement): void
  onShowGoals(): void
  onClearConditions(): void
}) {
  const hosts = useAppStore(state => state.config?.hosts)
  const [reads, setReads] = useState(new Map<string, TicketRead>())
  const [linkIssue, setLinkIssue] = useState<string>()
  const [expanded, setExpanded] = useState<string>()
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

  const groups = useMemo(() => {
    const groups = new Map<Row['node']['state'], Row[]>()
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
    for (const { host, result: { owner, goals } } of owners.values()) {
      for (const { goalId, nodes, goalUpdatedAt } of goals) {
        const demand = demands[goalId]
        const goal = demand?.address?.runtimeId === owner.runtimeId && demand.address.namespace === owner.namespace ? demand : undefined
        if (project !== 'all' && goal?.projectId !== project) continue
        const title = goal?.title ?? `Goal ${goalId}`
        for (const node of nodes) {
          if (normalized && !`${node.title} ${title} ${goal?.projectName ?? ''} ${host.label}`.toLocaleLowerCase().includes(normalized)) continue
          const key = JSON.stringify([owner.runtimeId, owner.namespace, goalId, node.nodeId])
          const row = { goalId, title, project: goal?.projectName ?? null, node, host, owner, key, updatedAt: goalUpdatedAt }
          const rows = groups.get(node.state)
          if (rows) rows.push(row)
          else groups.set(node.state, [row])
        }
      }
    }
    return groups
  }, [sources, demands, project, query])

  async function open({ host, owner, goalId, node, key }: Row, trigger: HTMLButtonElement) {
    setLinkIssue(undefined)
    if (host.kind === 'ssh') {
      setExpanded(current => current === key ? undefined : key)
      return
    }
    setExpanded(undefined)
    onOpen(trigger)
    try {
      await api.ui.openObjectLink(formatAmuxObjectLink({ kind: 'goal', goalId, nodeId: node.nodeId, ...owner }))
    } catch (error) {
      setLinkIssue(presentError(error).trim() || 'Could not open the original Ticket. Try opening it again.')
    }
  }

  const filtered = project !== 'all' || Boolean(query.trim())
  const multiple = sources.length > 1
  const complete = sources.every(read => read.result && read.issue === undefined && !read.pending)
  return <div className="goals-collection goals-collection--tickets" role="region" aria-label="Active tickets">
    <div className={multiple ? 'goals-ticket-sources' : undefined}>
      {sources.map(source => <TicketSourceStatus key={source.host.id} source={source} update={update} multiple={multiple} />)}
    </div>
    {linkIssue ? <p className="goals-service goals-ticket-service" role="status">{linkIssue}</p> : null}
    {complete && !groups.size ? <SurfaceState layout="inline" className="goals-empty"
      title={filtered ? 'No tickets match this view.' : 'No active tickets.'}
      description={filtered ? undefined : 'Open a Goal to read its plan or continue work without a plan.'}
      actions={<button type="button" className="small-button" onClick={filtered ? onClearConditions : onShowGoals}>{filtered ? 'Clear search and filters' : 'Show goals'}</button>} /> : null}
    {groups.size ? <div className="goals-list">
      {states.map(state => {
        const rows = groups.get(state)
        return rows ? <section key={state} className="goals-group">
          <h2 className="goals-group__heading"><GoalPlanMark item={{ state }} />{state === 'unknown' ? 'Needs a check' : goalPlanStateLabel({ state, unknown: [] })}<span className="goals-group__count">{rows.length}</span></h2>
          {rows.map(row => {
            const { key, host, owner, goalId, title, project, node, updatedAt } = row
            const selected = host.kind === 'ssh' && expanded === key
            return <Fragment key={key}>
              <button type="button" className="goals-row goals-ticket-row" aria-expanded={host.kind === 'ssh' ? selected : undefined}
                data-ticket-host={host.id} data-active-ticket={node.nodeId} onClick={event => void open(row, event.currentTarget)}>
                <span className="goals-row__copy"><strong>{node.title}</strong><span className="goals-row__facts">
                  {multiple ? <span>{host.label || host.id}</span> : null}
                  <span>{title}{project ? ` · ${project}` : ''}</span>
                  {node.state === 'unknown' && node.unknown.length ? <span>{goalPlanStateLabel(node)}</span> : null}
                </span></span>
                <Disclosure size={13} aria-hidden="true" />
              </button>
              {selected ? <RemoteTicketDetail hostId={host.id} device={host.label || host.id} owner={owner} goalId={goalId} nodeId={node.nodeId} updatedAt={updatedAt} /> : null}
            </Fragment>
          })}
        </section> : null
      })}
    </div> : null}
  </div>
}

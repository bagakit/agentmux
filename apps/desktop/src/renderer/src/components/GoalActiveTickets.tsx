import { goalText } from '../lib/goal-text'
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
const local: HostConfig = { kind: 'local', id: 'local', get label() { return goalText('This device', '本机') } }
type Goal = GoalActivePlanResult['goals'][number]
type Ticket = Goal['nodes'][number]
type Row = { key: string; host: HostConfig; owner: GoalActivePlanResult['owner']; goal: Goal; node?: Ticket; stale: boolean }

const ticketStep: Record<Ticket['next'], string> = {
  get 'review-scope'() { return goalText('Review existing work', '核对已有工作') },
  get assign() { return goalText('Supervisor to assign', '待负责人分配') },
  get dispatch() { return goalText('Supervisor to dispatch', '待负责人派发') },
  get claim() { return goalText('Open for Agent claim', '可由 Agent 认领') },
  get collect() { return goalText('Supervisor to collect delivery', '待负责人收取交付') },
  get 'inspect-review'() { return goalText('Awaiting independent review', '待独立核验') },
  get review() { return goalText('Agent to review delivery', '待 Agent 核验交付') },
  get rework() { return goalText('Executor to revise delivery', '待执行人修订交付') },
  get observe() { return goalText('Awaiting executor report', '等待执行人报告') },
  get wait() { return goalText('Waiting for an update', '等待更新') },
  get reconcile() { return goalText('Check original delivery', '核对原交付') }
}
const resultStep: Record<NonNullable<Goal['resultState']>, string> = {
  get 'verify-scope'() { return goalText('Check coverage', '核对覆盖范围') },
  get 'awaiting-report'() { return goalText('Awaiting result report', '等待成果报告') },
  get 'awaiting-evidence'() { return goalText('Agent to verify evidence', '待 Agent 核验证据') },
  get 'awaiting-decision'() { return goalText('Decide', '待决定') },
  get 'awaiting-acceptance'() { return goalText('Review results', '验收成果') },
  get 'mote-verifying'() { return goalText('Mote to verify results', '待 Mote 核验成果') },
  get 'handoff-unconfirmed'() { return goalText('Mote handoff unconfirmed', 'Mote 交接待确认') }
}

function TicketExecutor({ executor, host }: { executor: NonNullable<Ticket['executor']>; host: HostConfig }) {
  const { hostId, agentSessionId } = executor
  // A route named "local" on another device is not a local Session.
  const name = useGoalAgentName(agentSessionId, host.kind === 'local' ? hostId : undefined)
  const device = host.label || host.id
  return <span className="goals-ticket-row__executor" title={agentSessionId}><Agent size={12} aria-hidden="true" />
    {name ?? compactReferenceId(agentSessionId)} · {hostId === 'local' ? device : goalText(`${hostId} via ${device}`, `${hostId}（经 ${device}）`)}</span>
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
      setLinkIssue(presentError(error).trim() || goalText('Could not open the original Ticket. Try opening it again.', '无法打开原工单，请重试。'))
    }
  }

  const filtered = project !== 'all' || Boolean(query.trim())
  const multiple = sources.length > 1
  const ready = sources.filter(read => read.result && read.issue === undefined && !read.pending).length
  const complete = ready === sources.length
  return <>
    <header className="goals-toolbar goals-ticket-bar">
      {search}
      <SelectionField label={goalText('Filter ticket project', '按项目筛选工单')} value={project} onValueChange={onProjectChange} options={[
        { value: 'all', label: goalText('All projects', '所有项目') },
        ...(project !== 'all' && !options.some(item => item.value === project) ? [{ value: project, label: goalText('Project unavailable', '项目不可用'), disabled: true }] : []),
        ...options
      ]} />
      {viewSwitch}
      <button type="button" className="goals-ticket-bar__toggle" aria-expanded={showAll} aria-controls="ticket-sources" onClick={() => setShowAll(!showAll)}>
        {goalText(`${complete ? sources.length : `${ready} of ${sources.length}`} ${multiple ? 'sources' : 'source'} confirmed`, `已确认 ${complete ? sources.length : `${ready}/${sources.length}`} 个来源`)}
        <Disclosure size={12} aria-hidden="true" />
      </button>
    </header>
    <div className="goals-collection goals-collection--tickets" role="region" aria-label={goalText('Active tickets', '活跃工单')}>
      <div id="ticket-sources" className="goals-ticket-sources">
        {sources.map(source => <TicketSourceStatus key={source.host.id} source={source} update={update} multiple={multiple} showAll={showAll} />)}
      </div>
      {linkIssue ? <p className="goals-service goals-ticket-service" role="status">{linkIssue}</p> : null}
      {complete && !groups.size ? <SurfaceState layout="inline" className="goals-empty"
        title={filtered ? goalText('No tickets match this view.', '没有符合条件的工单。') : goalText('No active tickets.', '暂无活跃工单。')}
        description={filtered ? undefined : goalText('Open a Goal to read its plan or continue work without a plan.', '打开目标查看计划，也可以在没有计划时继续工作。')}
        actions={<button type="button" className="small-button" onClick={filtered ? onClearConditions : onShowGoals}>{filtered ? goalText('Clear search and filters', '清除搜索和筛选') : goalText('Show goals', '显示目标')}</button>} /> : null}
      {groups.size ? <div className="goals-list">
        {states.flatMap(state => {
          const rows = groups.get(state)
          if (!rows) return []
          // Keep a selected reader mounted even when the source's confirmation changes its group.
          return [<h2 key={state} className="goals-group__heading" data-ticket-group={state}>
              {state === 'you' ? <><GoalStageMark stage="you" />{goalText('Needs you', '等我处理')}</> : state === 'results' ? <><GoalStageMark stage="agents" />{goalText('Goal results', '目标成果')}</>
                : <><GoalPlanMark item={{ state }} />{state === 'review' ? goalText('Agent review', 'Agent 核验') : state === 'unknown' ? goalText('Needs a check', '待核对') : goalPlanStateLabel({ state, unknown: [] })}</>}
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
                      {node ? title : resultState === 'awaiting-decision' ? goalText('Decision requested', '待决定') : goalText('Goal result', '目标成果')}
                    </span>
                  </span>
                  <span className="goals-ticket-row__next">
                    <span>{stale ? goalText('Update unconfirmed', '更新待确认') : step}</span>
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

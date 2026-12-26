import { goalText } from '../lib/goal-text'
import { Fragment, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type CSSProperties, type Ref } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { AgentMarkdown } from '@agentmux/client-ui/components/AgentMarkdown'
import { mintObjectId } from '@agentmux/core/object-id'
import { AGENTMUX_CONTROL_SCHEMA_VERSION } from '@agentmux/core/control'
import { goalPlanAttemptState, type GoalPlanAttemptState, type GoalPlanNodeProjection } from '@agentmux/demand/goal-plan'
import { goalConclusion, goalReviewFacts } from '@agentmux/demand/goals'
import { Button } from '@agentmux/client-ui/components/Button'
import { demandAgentReferenceLabel, goalSupervisorHostWitnesses, type DemandAgentReference } from '@agentmux/demand/relations'
import { agentSessionPresentationIndex } from '../lib/session-presentation'
import { goalAgentPresentation } from '../lib/goal-agent-selection'
import { useGoalPlanPath } from './useGoalPlanPath'
import { goalDependencyLayout } from './goal-dependency-layout'
import { goalPlanEdges, type GoalPlanBox, type GoalPlanEdge } from '../lib/goal-plan-routing'
export { goalPlanEdgePath } from '../lib/goal-plan-routing'
import { GoalPlanAssignment } from './GoalPlanAssignment'
import { AgentWorkModeBadge } from './AgentWorkModeBadge'
import { useAppStore } from '../store'
import type { DemandProjection, DemandRecord } from '../lib/global-demand-board'
import { useGoalAgentPresentation } from '../lib/goal-discussion-recipient'
import { SurfaceModeSwitch } from './SurfaceModeSwitch'
import { GoalPlanReadingPlacement } from './GoalPlanReadingPlacement'
import { GoalPlanThread } from './GoalPlanThread'
import { delegationWorkerHostId, type DemandDelegation } from '@agentmux/demand/delegations'
import { GoalExecutionTimeline, type GoalTimelineOriginal } from './GoalExecutionTimeline'
import { GoalPlanDelivery, type GoalPlanReviewDraft } from './GoalPlanDelivery'
import { clearGoalPlanReviewDraft, editGoalPlanReviewDraft, goalPlanReviewDraftKey } from '../lib/goal-edit-drafts'
import { goalNextStepFact, type GoalNextStepFact } from '../lib/goal-presentation'
import { GoalPlanMark, goalPlanStateLabel, type GoalPlanNodePresentation } from './GoalPlanState'
import { useWorkbenchPresentationActive } from '../lib/workbench-presentation'
import { GoalContinuationAgent } from './GoalContinuationControl'
import { markWindowOverlayDismissal, wasWindowOverlayDismissed } from './WindowOverlayHost'

/** A node as its Goal owner derived it; `state` is null when the owner returned no derivation. */
export type GoalPlanReadingTarget = { nodeId: string; attemptId?: string; wholeGoal?: true; reviewOperationId?: string }
export type GoalPlanReveal = { target: GoalPlanReadingTarget; reviewDelivery?: boolean; trigger?: HTMLButtonElement; restore?: () => void; restoreFocus?: () => void }
type GoalPlanSelection = GoalPlanReveal
export type GoalPlanNodeView = Omit<GoalPlanNodeProjection, 'state' | 'unknown' | 'predecessors' | 'claimBasis' | 'claimToken'> & GoalPlanNodePresentation & { team?: DemandAgentReference[]; teamRole?: 'target' | 'executor'; targetOnly?: true; claimed?: true; claimable?: true }
/** A revision belongs to the saved breakdown. The whole Goal is revision-free. */
export type GoalPlanView = { revision: number | null; nodes: GoalPlanNodeView[]; next: string[]; progress: { done: number; total: number } | null }
export function goalPlanDeliveries(plan: GoalPlanView) {
  return plan.nodes.filter((item): item is GoalPlanNodeView & { delegation: DemandDelegation } => item.state === 'review' && Boolean(item.delegation?.report))
}
const ThemeObjectAgentIcon = semanticIconComponent('object.agent')
const StartIcon = semanticIconComponent('action.start')
const ZoomIn = semanticIconComponent('action.zoom-in')
const ZoomOut = semanticIconComponent('action.zoom-out')
const ForwardIcon = semanticIconComponent('navigation.forward')
const finishIcons = {
  Succeeded: semanticIconComponent('status.completed'),
  'Closed with gaps': semanticIconComponent('status.gap'),
  Unverified: semanticIconComponent('status.unknown'),
  Cancelled: semanticIconComponent('status.disabled'),
  Closed: semanticIconComponent('status.completed'),
  'Report needed': semanticIconComponent('status.queued'),
  'Evidence needed': semanticIconComponent('status.unknown'),
  'Decision needed': semanticIconComponent('action.review-source'),
  'Mote verifying': semanticIconComponent('status.queued'),
  'Handoff unconfirmed': semanticIconComponent('status.unknown'),
  'Check coverage': semanticIconComponent('action.review-source'),
  'Awaiting acceptance': semanticIconComponent('action.review-source'),
  Accepted: semanticIconComponent('action.review-source'),
  Pending: semanticIconComponent('status.queued')
}
// These keys also identify the existing graph markers. Keep the visible text separate.
const finishLabels: Record<keyof typeof finishIcons, string> = {
  get Succeeded() { return goalText('Succeeded', '已达成') },
  get 'Closed with gaps'() { return goalText('Closed with gaps', '已结束，仍有差距') },
  get Unverified() { return goalText('Unverified', '未核实') },
  get Cancelled() { return goalText('Cancelled', '已取消') },
  get Closed() { return goalText('Closed', '已关闭') },
  get 'Report needed'() { return goalText('Report needed', '需提交报告') },
  get 'Evidence needed'() { return goalText('Evidence needed', '需补充证据') },
  get 'Decision needed'() { return goalText('Decision needed', '待决定') },
  get 'Mote verifying'() { return goalText('Mote verifying', 'Mote 核验中') },
  get 'Handoff unconfirmed'() { return goalText('Handoff unconfirmed', '交接待确认') },
  get 'Check coverage'() { return goalText('Check coverage', '核对覆盖范围') },
  get 'Awaiting acceptance'() { return goalText('Awaiting acceptance', '待验收') },
  get Accepted() { return goalText('Accepted', '已验收') },
  get Pending() { return goalText('Pending', '待完成') }
}
const planFinishLabels = {
  'awaiting-decision': 'Decision needed', 'verify-scope': 'Check coverage',
  'mote-verifying': 'Mote verifying', 'handoff-unconfirmed': 'Handoff unconfirmed',
  'awaiting-report': 'Report needed', 'awaiting-evidence': 'Evidence needed', 'awaiting-acceptance': 'Awaiting acceptance', accepted: 'Accepted'
} as const

/** Columns by dependency depth; within a column the plan order is kept. */
export function goalPlanColumns(projection: GoalPlanView): GoalPlanNodeView[][] {
  const columns: GoalPlanNodeView[][] = []
  for (const item of projection.nodes) (columns[item.column] ??= []).push(item)
  return columns
}

/** A card is about 100px tall. Beyond four lanes the centered columns no
 * longer meet in one viewport. Long chains also need a way to jump by depth. */
function planLayout(projection: GoalPlanView) {
  const columns = goalPlanColumns(projection)
  const dense = Boolean(projection.progress) && (columns.length > 6 || columns.some(column => column.length > 4))
  const successors = new Map<string, GoalPlanNodeView[]>()
  if (dense) for (const item of projection.nodes) {
    for (const id of item.node.dependsOn) {
      const children = successors.get(id) ?? []
      children.push(item)
      successors.set(id, children)
    }
  }
  const ordinals = new Map<string, string>()
  if (dense) for (const column of columns) for (const item of column) {
    ordinals.set(item.node.id, String(ordinals.size + 1).padStart(2, '0'))
  }
  return { columns, dense, successors, ordinals, byId: new Map(projection.nodes.map(item => [item.node.id, item])) }
}

function PlanLevels({ columns, highlight, jump, overview = false }: {
  overview?: boolean; columns: GoalPlanNodeView[][]; highlight: string | null; jump(id: string): void
}) {
  return <nav className="goal-plan-levels" aria-label={goalText('Dependency levels', '依赖层级')}>
    {!overview && <div className="goal-plan-levels__heading">
      <span>{goalText('Jump to a dependency level · Passed / total', '跳到依赖层级 · 已通过 / 总数')}</span>
      {highlight ? <Button type="button" onClick={() => jump(highlight)}>{goalText('Jump to next Ticket', '跳到下一张工单')}<ForwardIcon size={13} aria-hidden="true" /></Button> : null}
    </div>}
    <div className="goal-plan-levels__steps">
      {columns.map((items, level) => {
        const passed = items.filter(item => item.state === 'done').length
        return <button type="button" key={level} onClick={() => jump(items[0]!.node.id)}
          aria-label={goalText(`Show level ${level + 1}, ${passed} of ${items.length} passed`, `查看第 ${level + 1} 层，${items.length} 张工单中有 ${passed} 张已通过`)}>
          <span>{goalText('Level', '层级')} {level + 1}</span><strong>{passed}/{items.length}</strong>
          <span className="goal-plan-levels__bar"><span style={{ width: `${100 * passed / items.length}%` }} /></span>
        </button>
      })}
    </div>
  </nav>
}

function PlanNeighbors({ before, after, visit, ordinals }: {
  before: GoalPlanNodeView[]; after: GoalPlanNodeView[]; visit(item: GoalPlanNodeView): void; ordinals: ReadonlyMap<string, string>
}) {
  function group(label: string, items: GoalPlanNodeView[]) {
    return items.length ? <details open={items.length <= 3}>
      <summary>{label} · {items.length}</summary>
      {items.map(item => <button key={item.node.id} type="button" onClick={() => visit(item)}>
        <GoalPlanMark item={item} /><span>{item.node.title}</span>
        <span className="goal-plan-node__ordinal">{ordinals.get(item.node.id)}</span><small>{goalPlanStateLabel(item)}</small>
      </button>)}
    </details> : null
  }
  return before.length || after.length ? <nav className="goal-plan-neighbors" aria-label={goalText('Direct dependencies', '直接依赖')}>
    {group(goalText('Depends on', '依赖的工单'), before)}{group(goalText('Needed by', '依赖此项的工单'), after)}
  </nav> : null
}

/** Only the readout changes on pointer travel. Keep the graph and the open report mounted. */
function PlanTrace({ ref, layout, edgeCount, lastRead, enlarged }: {
  ref: Ref<(id: string | undefined) => void>
  layout: ReturnType<typeof planLayout>
  edgeCount: number
  lastRead: { current: string | undefined }
  enlarged: boolean
}) {
  const [active, setActive] = useState<string>()
  useImperativeHandle(ref, () => id => {
    if (id) lastRead.current = id
    setActive(id)
  }, [lastRead])
  const { byId, successors, ordinals } = layout
  const current = active && byId.get(active)
  if (!current) return <div className="goal-plan__legend">
    <div className="goal-plan__key">
      <span>{goalText('Upstream', '上游')}</span><ForwardIcon size={12} aria-hidden="true" />{goalText('Ticket', '工单')}<ForwardIcon size={12} aria-hidden="true" /><span>{goalText('Downstream', '下游')}</span>
    </div>
    <span>{edgeCount} {goalText('dependencies · Solid lines trace direct links', '条依赖 · 实线标出直接关联')}</span>
    <span className="goal-plan__hint">{goalText('Hover or use arrow keys to trace · Enter opens a Ticket', '悬停或用方向键追踪，按 Enter 打开工单')}<span> · {enlarged ? goalText('Fit to see all Tickets', '缩放至全部工单可见') : goalText('Enlarge for titles', '放大查看标题')}</span></span>
  </div>
  function group(direction: 'upstream' | 'downstream', ids: readonly string[]) {
    return <div data-goal-trace-side={direction}>
      <strong>{direction === 'upstream' ? goalText('Depends on', '依赖的工单') : goalText('Needed by', '依赖此项的工单')} · {ids.length}</strong>
      {ids.slice(0, 2).map(id => <span className="goal-plan__trace-title" key={id}>
        <span className="goal-plan-node__ordinal">{ordinals.get(id)}</span>{byId.get(id)?.node.title}
      </span>)}
    </div>
  }
  const { node } = current
  return <div className="goal-plan__trace" data-goal-trace-for={node.id}>
    {group('upstream', node.dependsOn)}
    <div data-goal-trace-side="current">
      <strong><GoalPlanMark item={current} />{goalPlanStateLabel(current)}<NodeExecutor item={current} compact /></strong>
      <span className="goal-plan__trace-title"><span className="goal-plan-node__ordinal">{ordinals.get(node.id)}</span>{node.title}</span>
    </div>
    {group('downstream', (successors.get(node.id) ?? []).map(next => next.node.id))}
  </div>
}

/** The first runnable node in reading order is the one place the page highlights. */
export function goalPlanHighlight(projection: GoalPlanView): string | null {
  return projection.nodes.find(item => item.state === 'changes')?.node.id ?? projection.next[0] ?? null
}

/**
 * The plan as its Goal owner derived it. The view only joins each node, its current attempt and
 * that attempt's review by the owner's identities. Without the owner's derivation no node state
 * is shown, and the nodes keep plan order in one column.
 */
export function goalPlanProjection(demand: DemandRecord, nextStep?: GoalNextStepFact): GoalPlanView {
  const { plan, planState } = demand
  if (!plan?.nodes.length) {
    const fact = nextStep ?? goalNextStepFact(demand)
    const source = fact.source
    const confirmed = source.kind === 'start' ? demand.dispatches?.some(start => start.operationId === source.operationId && start.stage === 'confirmed') ||
      demand.startObservations?.some(observation => observation.operationId === source.operationId && observation.input.state === 'confirmed')
      : source.kind === 'delegation' && demand.delegations?.some(attempt => attempt.operationId === source.operationId && attempt.linkedAt !== undefined)
    const executor = (source.kind === 'start' || source.kind === 'delegation') && source.agentSessionId && source.hostId
      ? { agentSessionId: source.agentSessionId, hostId: source.hostId } : null
    return { revision: null, next: [], progress: null, nodes: [{
      node: { id: demand.id, title: demand.title, outcome: demand.alignment?.summary || demand.description,
        dependsOn: [], criterionIds: [], check: '', executor },
      wholeGoal: { conclusion: demand.status === 'cancelled' ? goalText('Cancelled', '已取消') : source.kind === 'patrol' ? goalText('Whole goal', '整个目标') : fact.text, assignees: demand.assigneeSessionIds?.length ?? 0 },
      ...(executor && !confirmed ? { targetOnly: true as const } : {}),
      ...(source.kind === 'start' && source.agentReference ? { team: [source.agentReference], teamRole: confirmed ? 'executor' as const : 'target' as const }
        : { team: demand.assigneeSessionIds ?? [] }),
      state: null, column: 0, delegation: null, attempts: 0, review: null, staleCriteria: [], unknown: []
    }] }
  }
  // A full plan revision can replace any executor. Only more recent, attributable claims identify a claimant.
  const claimed = new Map<string, { hostId?: string; id: string }>()
  for (const entry of plan.history) {
    if (!entry.change) claimed.clear()
    else if (entry.change.assignment.kind === 'claim') claimed.set(entry.change.nodeId, entry.author)
    else claimed.delete(entry.change.nodeId)
  }
  const claimSource = (node: GoalPlanNodeProjection['node']) => {
    const author = claimed.get(node.id)
    return author && author.hostId === node.executor?.hostId && author.id === node.executor?.agentSessionId ? { claimed: true as const } : {}
  }
  if (!planState) return { revision: plan.revision, next: [], progress: null,
    nodes: plan.nodes.map(node => ({ node, ...claimSource(node), state: null, column: 0, delegation: null, attempts: 0, review: null, staleCriteria: [], unknown: [] })) }
  const reviews = new Map(plan.reviews.map(review => [review.delegationOperationId, review]))
  const delegations = new Map((demand.delegations ?? []).map(item => [item.operationId, item]))
  return { revision: planState.revision, next: planState.next, progress: { done: planState.done, total: planState.total },
    nodes: planState.nodes.map((item, index) => {
      const delegation = item.attempt ? delegations.get(item.attempt.delegationOperationId) ?? null : null
      const latest = delegation && reviews.get(delegation.operationId)
      const review = latest?.nodeId === item.id ? latest : null
      return { node: plan.nodes[index]!, ...claimSource(plan.nodes[index]!),
        ...(plan.nodes[index]!.claimOpen && item.state === 'ready' && !item.attempt && demand.status !== 'done' && demand.status !== 'cancelled' ? { claimable: true as const } : {}), state: item.state, column: item.column, delegation, attempts: item.attempts, review, staleCriteria: item.staleCriteria, unknown: item.unknown }
    }) }
}

/**
 * Edges are measured from the rendered cards, so they follow wrapping titles and opened details.
 * Only this graph's own layout changes trigger a re-measure; no global listener is installed.
 */
function useEdges(root: React.RefObject<HTMLElement | null>, projection: GoalPlanView, dense: boolean): { edges: GoalPlanEdge[]; width: number; height: number; scrollable: boolean } {
  const [state, setState] = useState<{ edges: GoalPlanEdge[]; width: number; height: number; scrollable: boolean }>({ edges: [], width: 0, height: 0, scrollable: false })
  useLayoutEffect(() => {
    const element = root.current
    if (!element || dense || !projection.progress && projection.revision !== null) return
    const cards = element.querySelectorAll<HTMLElement>('[data-goal-plan-node]')
    const start = element.querySelector<HTMLElement>('[data-goal-plan-boundary="start"]')!
    const finish = element.querySelector<HTMLElement>('[data-goal-plan-boundary="finish"]')!
    const measure = () => {
      const box = element.getBoundingClientRect()
      const content = element.querySelector<HTMLOListElement>('.goal-plan__columns')!
      // Absolute SVG coordinates begin at the canvas padding edge, just inside its border.
      const offsetX = element.scrollLeft - box.left - element.clientLeft
      const offsetY = element.scrollTop - box.top - element.clientTop
      const anchor = (card: HTMLElement, column: number): GoalPlanBox => {
        const rect = card.getBoundingClientRect()
        return { left: rect.left + offsetX, right: rect.right + offsetX, top: rect.top + offsetY, bottom: rect.bottom + offsetY, column }
      }
      const byId = new Map([...cards].map(card => [card.dataset.goalPlanNode!, card]))
      const tasks = projection.nodes.map(({ node, column, state }) => ({
        id: node.id, dependsOn: node.dependsOn, live: state === 'ready' || state === 'changes', box: anchor(byId.get(node.id)!, column)
      }))
      const lastColumn = tasks.reduce((last, task) => Math.max(last, task.box.column), 0)
      const edges = goalPlanEdges(tasks, anchor(start, -1), anchor(finish, lastColumn + 1))
      // Measure content, not scrollHeight: the previous absolute SVG also contributes to scrolling.
      const width = Math.max(element.clientWidth, content.scrollWidth), height = content.offsetTop + content.offsetHeight
      const scrollable = width > element.clientWidth + 1 || height > element.clientHeight + 1
      setState(previous => JSON.stringify(previous.edges) === JSON.stringify(edges) && previous.width === width && previous.height === height && previous.scrollable === scrollable
        ? previous : { edges, width, height, scrollable })
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    observer.observe(start)
    observer.observe(finish)
    for (const card of cards) observer.observe(card)
    return () => observer.disconnect()
  }, [root, projection, dense])
  return state
}

function teamRoleLabel(role: GoalPlanNodeView['teamRole']) {
  return role === 'executor' ? goalText('Executor', '执行人') : role === 'target' ? goalText('Task target', '任务接收方') : goalText('Assigned', '已分配')
}

function TeamAssignment({ team, role, compact = false }: { team: DemandAgentReference[]; role?: GoalPlanNodeView['teamRole']; compact?: boolean }) {
  const roleLabel = teamRoleLabel(role)
  const first = team[0]!
  const session = useAppStore(state => typeof first === 'string'
    ? goalAgentPresentation(agentSessionPresentationIndex(state.sessions).get(first) ?? [], first) : undefined)
  const presentation = useGoalAgentPresentation(session?.control.agentSessionId, session?.control.hostId)
  const name = presentation.name ?? (typeof first === 'string' ? first : first.execution.agentSessionId)
  return <span className="goal-plan-node__who" title={`${roleLabel} · ${team.map(demandAgentReferenceLabel).join(', ')}`}><ThemeObjectAgentIcon size={11} aria-hidden="true" />
    {compact && role !== 'executor' ? <span className="goal-plan-node__role">{roleLabel}{goalText(' ·', '')}</span> : null}
    <span className="goal-plan-node__name">{name}{team.length > 1 ? ` +${team.length - 1}` : ''}</span>{compact ? null : <span className="goal-node-assignment__qualifier">{roleLabel}</span>}</span>
}

function NodeExecutor({ item, compact = false }: { item: GoalPlanNodeView; compact?: boolean }) {
  const executor = item.delegation ? { hostId: delegationWorkerHostId(item.delegation), agentSessionId: item.delegation.workerAgentSessionId } : item.node.executor
  const presentation = useGoalAgentPresentation(executor?.agentSessionId, executor?.hostId)
  const hosts = useAppStore(state => state.config?.hosts)
  if (!executor) {
    if (item.team?.length) return <TeamAssignment team={item.team} role={item.teamRole} compact={compact} />
    const available = item.claimable
    return <span className="goal-plan-node__who goal-plan-node__who--open" data-claim-open={available || undefined}>{available ? goalText('Open to claim', '可认领') : item.state === null ? goalText('Executor unconfirmed', '执行人待确认') : goalText('Unassigned', '未分配')}</span>
  }
  const targetOnly = item.targetOnly || item.delegation && item.delegation.linkedAt === undefined
  const assignment = targetOnly ? goalText('Task target', '任务接收方') :
    !item.wholeGoal && !item.delegation ? (item.claimed ? goalText('Claimed', '已认领') : goalText('Assigned', '已分配')) : null
  const detail = targetOnly ? goalText('Dispatch unconfirmed', '派发待确认') : assignment ? goalText(`${assignment} · Awaiting dispatch`, `${assignment} · 待派发`) : null
  if (compact) return <span className="goal-plan-node__who" title={`${executor.agentSessionId} · ${executor.hostId}${detail ? ` · ${detail}` : ''}`}><ThemeObjectAgentIcon size={11} aria-hidden="true" />
    {assignment ? <span className="goal-plan-node__role">{assignment}{goalText(' ·', '')}</span> : null}
    <span className="goal-plan-node__name">{presentation.name ?? executor.agentSessionId}</span></span>
  const host = hosts?.find(host => host.id === executor.hostId)
  const toolsHost = presentation.toolExecution && hosts?.find(host => host.id === presentation.workPlacement?.resourceHostId)
  const place = presentation.toolExecution ? goalText(`Tools · ${toolsHost?.label ?? presentation.workPlacement?.resourceHostId ?? 'Host unknown'}`, `工具 · ${toolsHost?.label ?? presentation.workPlacement?.resourceHostId ?? '主机未知'}`)
    : presentation.hostId ? `${host?.kind === 'ssh' ? goalText('Remote', '远程') : 'Agent'} · ${host?.label ?? presentation.hostId}`
      : goalText(`Agent · ${host?.label ?? executor.hostId} · position unknown`, `Agent · ${host?.label ?? executor.hostId} · 位置未知`)
  return <span className="goal-plan-node__who" title={`${executor.agentSessionId} · ${executor.hostId}${presentation.toolExecution ? ` · ${presentation.toolExecution.workspacePath}` : ''}`}>
    <ThemeObjectAgentIcon size={11} aria-hidden="true" /><span className="goal-plan-node__name">{presentation.name ?? executor.agentSessionId}</span>{detail ? <span className="goal-node-assignment__qualifier">{detail}</span> : null}<AgentWorkModeBadge source={presentation.hostId && presentation.workspacePath ? {hostId: presentation.hostId, workspacePath: presentation.workspacePath, toolExecution: presentation.toolExecution ?? undefined, workPlacement: presentation.workPlacement} : undefined} hosts={hosts} embedded /><span className="goal-plan-node__place">{place}</span>
  </span>
}

function GoalPlanNodeButton({ item, expanded, readingId, dependencyNames, dependents, ordinal, onToggle }: {
  item: GoalPlanNodeView; expanded: boolean; ordinal: string | undefined; readingId: string; dependencyNames: string[]; dependents: number | undefined
  onToggle(trigger: HTMLButtonElement): void
}) {
  const description = useId()
  return <button type="button" className="goal-plan-node__head" aria-label={item.node.title} aria-describedby={description}
    data-goal-review-delivery={item.state === 'review' && item.delegation?.report ? item.node.id : undefined}
    aria-expanded={expanded} aria-controls={expanded ? readingId : undefined} onClick={event => onToggle(event.currentTarget)}>
    <span className="goal-plan-node__heading">
      <GoalPlanMark item={item} />
      {ordinal ? <span className="goal-plan-node__ordinal" aria-hidden="true">{ordinal}</span> : null}
      <span className="goal-plan-node__title">{item.node.title}</span>
    </span>
    <span className="goal-plan-node__metadata" id={description}>
      {!item.wholeGoal ? <span className="goal-plan-node__state" {...(item.unknown.length ? { 'data-goal-plan-unknown': item.unknown.join(' ') } : {})}>
        {item.state === 'ready' ? goalText('Ready', '可开始') : item.state === 'waiting' ? goalText('Waiting', '等待中') : goalPlanStateLabel(item)}</span> : null}
      {dependents !== undefined ? <span>
        {item.node.dependsOn.length ? goalText(`Depends on ${item.node.dependsOn.length}`, `依赖 ${item.node.dependsOn.length} 项`) : goalText('No dependencies', '无依赖')}
        {dependents ? goalText(` · Needed by ${dependents}`, ` · ${dependents} 项依赖此项`) : ''}
      </span> : null}
      <NodeExecutor item={item} compact />
    </span>
    {dependencyNames.length ? <span className={`goal-plan-node__depends${item.state === 'waiting' ? ' goal-plan-node__depends--waiting' : ''}`}>
      {goalText('Depends on ·', '依赖项 ·')} <DependencyNames names={dependencyNames} />
    </span> : null}
  </button>
}

function DependencyNames({ names }: { names: string[] }) {
  return <>{names.map((name, index) => <Fragment key={index}>{index ? ', ' : ''}<span className="goal-plan-dependency">{name}</span></Fragment>)}</>
}

function NodeDetail({ demand, item, historical, dependencyNames, onIssue, draft, onDraft, previousDrafts, onReadGoal, onConfirmed, onOpenGoalWork }: { demand: DemandProjection; item: GoalPlanNodeView; historical: boolean; dependencyNames: string[];
  onOpenGoalWork?: (() => void) | undefined;
  onIssue(message: string | null): void; draft?: GoalPlanReviewDraft | undefined; onDraft(value: GoalPlanReviewDraft): void; previousDrafts: Readonly<Record<string, GoalPlanReviewDraft>>; onReadGoal(): void; onConfirmed(request: NonNullable<GoalPlanReviewDraft['request']>): void }) {
  const open = async (agentSessionId: string, hostId: string) => {
    try {
      onIssue(null)
      const result = await useAppStore.getState().executeControl({ schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId: mintObjectId(),
        operation: 'focus', target: { kind: 'focus-agent', hostId, agentSessionId }, inputPolicy: 'preserve' })
      if (result.operation === 'focus' && result.navigation.state === 'rejected') onIssue(result.issues.map(issue => issue.message).join(' '))
    }
    catch (error) { onIssue(error instanceof Error ? error.message : String(error)) }
  }
  const facts = <dl className="goal-plan-node__facts">
      {item.wholeGoal ? <>
        {item.team?.length && !item.node.executor ? <div><dt>{item.teamRole ? teamRoleLabel(item.teamRole) : goalText('Goal team', '目标团队')}</dt><dd><TeamAssignment team={item.team} role={item.teamRole} />{item.teamRole !== 'executor' ? goalText(' · Executor unconfirmed', ' · 执行人待确认') : ''}</dd></div> : null}
        <div><dt>{goalText('Status', '状态')}</dt><dd>{item.wholeGoal.conclusion}</dd></div>
        {demand.alignment?.criteria.length ? <div><dt>{goalText('Success criteria', '成功标准')}</dt><dd><ul>{demand.alignment.criteria.map(criterion => <li key={criterion.id}>{criterion.text}</li>)}</ul></dd></div> : null}
      </> : <div><dt>{goalText('Check', '检查')}</dt><dd><code>{item.node.check}</code></dd></div>}
      {!item.delegation?.report && (item.delegation || item.node.executor) ? <div><dt>{item.targetOnly || item.delegation && item.delegation.linkedAt === undefined ? goalText('Task target', '任务接收方') : item.wholeGoal || item.delegation ? goalText('Executor', '执行人') : goalText('Assigned agent', '已指派的 Agent')}</dt><dd><NodeExecutor item={item} /></dd></div> : null}
      {dependencyNames.length ? <div><dt>{goalText('Depends on', '依赖项')}</dt><dd title={item.node.dependsOn.join(', ')}><DependencyNames names={dependencyNames} /></dd></div> : null}
      {item.delegation ? <div><dt>{goalText('Thread', '消息串')}</dt><dd><code>{item.delegation.threadId}</code>{item.attempts > 1 ? goalText(` · attempt ${item.attempts}`, ` · 第 ${item.attempts} 次执行`) : ''}</dd></div> : null}
      {item.unknown.includes('criteria') ? <div><dt>{goalText('Criteria', '标准')}</dt><dd className="goal-plan-node__stale">{item.staleCriteria.length
        ? goalText(`Changed or unavailable in the current goal: ${item.staleCriteria.join(', ')}`, `当前目标中已变更或不可用的标准有 ${item.staleCriteria.join('、')}`) : goalText('Covers no success criterion of the current goal. Revise the plan to name what this node delivers.', '此节点未覆盖当前目标的任何成功标准。请修订计划并注明节点的交付内容。')}</dd></div> : null}
      {item.unknown.includes('dispatch-link') ? <div><dt>{goalText('Delivery', '交付')}</dt><dd className="goal-plan-node__stale">{goalText('The original delegation link is unconfirmed. Read its receipt before acting; it is never resent automatically.', '尚未确认原委派的关联。请先查看回执，系统不会自动重发。')}</dd></div> : null}
    </dl>
  const actions = item.delegation ? <div className="goal-plan-node__actions">
      <Button type="button" data-goal-plan-open="executor" onClick={() => void open(item.delegation!.workerAgentSessionId, delegationWorkerHostId(item.delegation!))}>{goalText('Open executor', '打开执行人对话')}</Button>
      <Button type="button" data-goal-plan-open="owner" onClick={() => void open(item.delegation!.ownerAgentSessionId, item.delegation!.hostId)}>{goalText('Open owner', '打开负责人对话')}</Button>
    </div> : null
  return <div className="goal-plan-node__detail" data-goal-plan-detail={item.node.id}>
    {item.node.outcome ? item.wholeGoal && !demand.alignment?.summary
      ? <div className="goals-intent__reading"><AgentMarkdown content={item.node.outcome} className="goals-intent__prose" readOnly /></div>
      : <p className="goal-plan-node__outcome">{item.node.outcome}</p> : null}
    {item.delegation?.report ? <GoalPlanDelivery key={item.delegation.operationId} demand={demand} item={item} historical={historical} author={<NodeExecutor item={item} />} context={<>{facts}{actions}</>} draft={draft} onDraft={onDraft} previousDrafts={previousDrafts} onReadGoal={onReadGoal} onConfirmed={onConfirmed} /> : <>
      {facts}{actions}
      {item.delegation ? <GoalPlanThread key={JSON.stringify([item.delegation.hostId, item.delegation.sourceMessageId])} delegation={item.delegation} /> : null}
    </>}
    {!item.wholeGoal && !historical && demand.plan ? <GoalPlanAssignment demand={demand} item={item} /> : null}
    {item.wholeGoal && onOpenGoalWork ? <div className="goal-plan-node__actions"><Button type="button" onClick={onOpenGoalWork}>{goalText('View current work', '查看当前工作')}</Button></div> : null}
  </div>
}

/**
 * The plan reads left to right by dependency: each node sits one column past its deepest
 * dependency, joined to what it depends on by a smooth connector. State comes only from the
 * Goal owner's derivation; this view never decides it.
 */
export function GoalPlanGraph({ demand, projection: provided, planLink, planningLink, resultLink, onOpenGoalWork, onOpenTimelineRecord, currentDelegation, reveal }: {
  demand: DemandProjection
  projection?: GoalPlanView; planLink?: ReactNode; onOpenGoalWork?: (() => void) | undefined
  onOpenTimelineRecord: (target: GoalTimelineOriginal, restoreFocus: () => void) => boolean
  currentDelegation?: DemandDelegation | undefined
  planningLink?: ReactNode; resultLink?: ReactNode; reveal?: GoalPlanReveal | null
}) {
  const projection = useMemo(() => provided ?? goalPlanProjection(demand), [demand, provided])
  const wholeGoal = projection.revision === null
  const deliveries = goalPlanDeliveries(projection)
  const onlyDelivery = deliveries.length === 1 ? deliveries[0] : undefined
  const [selection, setSelection] = useState<GoalPlanSelection | null>()
  const defaultNode = onlyDelivery?.node.id, defaultAttempt = onlyDelivery?.delegation.operationId
  const selectedTarget = selection === undefined && defaultNode && defaultAttempt ? { nodeId: defaultNode, attemptId: defaultAttempt } : selection?.target
  const open = Boolean(selectedTarget && 'wholeGoal' in selectedTarget && selectedTarget.wholeGoal) === wholeGoal ? selectedTarget?.nodeId : undefined
  const [issue, setIssue] = useState<string | null>(null)
  const [readingState, setReadingState] = useState(false)
  const [showAssignments, setShowAssignments] = useState(false)
  const assignmentsId = useId()
  const retainedReviews = useAppStore(state => state.goalEditDrafts[demand.id]?.planReviews)
  const [reviewNotices, setReviewNotices] = useState<Record<string, Pick<GoalPlanReviewDraft, 'pending' | 'issue' | 'reread'>>>({})
  const canvas = useRef<HTMLDivElement>(null)
  const inlineReader = useRef<HTMLLIElement>(null), readingId = useId(), arrowId = useId()
  const readingHeading = useRef<HTMLHeadingElement>(null)
  const layout = useMemo(() => planLayout(projection), [projection])
  const { columns, dense, successors, byId, ordinals } = layout
  const [view, setView] = useState<'graph' | 'list'>('graph')
  const listView = dense && view === 'list'
  const [enlarged, setEnlarged] = useState(false)
  const overview = useMemo(() => dense && !listView ? goalDependencyLayout(columns, enlarged) : null, [dense, listView, columns, enlarged])
  // Only an initially dense plan starts collapsed. A revision that adds
  // branches must not discard an already visible reader or its zoom.
  const [showTimeline, setShowTimeline] = useState(!dense)
  useLayoutEffect(() => {
    if (!dense) setShowTimeline(true)
  }, [dense])
  const measured = useEdges(canvas, projection, dense)
  const edges = overview?.edges ?? measured.edges
  function nodeButton(id: string) {
    return canvas.current?.querySelector<HTMLButtonElement>(`[data-goal-plan-node="${CSS.escape(id)}"] .goal-plan-node__head`)
  }
  function jump(id: string) {
    const button = nodeButton(id)
    button?.focus({ preventScroll: true })
    button?.scrollIntoView?.({ block: overview ? 'nearest' : 'center', inline: 'nearest' })
  }
  const lastRead = useRef<string | undefined>(undefined)
  function moveAlongGraph(event: React.KeyboardEvent, column: GoalPlanNodeView[], row: number) {
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return
    const { node } = column[row]!
    const id = event.key === 'ArrowUp' ? column[row - 1]?.node.id
      : event.key === 'ArrowDown' ? column[row + 1]?.node.id
      : event.key === 'ArrowLeft' ? node.dependsOn[0]
      : event.key === 'ArrowRight' ? successors.get(node.id)?.[0]?.node.id : undefined
    if (id) { event.preventDefault(); jump(id) }
  }
  const preview = useRef<((id: string | undefined) => void) | null>(null)
  useGoalPlanPath(listView ? null : canvas, projection.nodes, edges, open, preview)
  useLayoutEffect(() => {
    if (!reveal) return
    setSelection(current => {
      if (reveal.trigger || current?.target.nodeId !== reveal.target.nodeId || current.target.wholeGoal) return reveal
      const latest = projection.nodes.find(item => item.node.id === reveal.target.nodeId)?.delegation?.operationId
      // The same live reader keeps its placement and focused draft when opened by a link.
      return current.target.attemptId === undefined || current.target.attemptId === latest ? current : reveal
    })
  }, [reveal])
  useLayoutEffect(() => {
    // Retain the first automatic choice while its report becomes reviewed or new work arrives.
    if (defaultNode && defaultAttempt) setSelection(current => current === undefined ? { target: { nodeId: defaultNode, attemptId: defaultAttempt } } : current)
  }, [defaultNode, defaultAttempt])
  useLayoutEffect(() => {
    // Zoom around the branch centerline, unless there is a Ticket to reveal.
    const viewport = canvas.current
    if (!viewport || !overview) return
    const id = open ?? lastRead.current
    const focus = id && nodeButton(id)
    const card = focus && focus.getBoundingClientRect()
    if (card) {
      const bounds = viewport.getBoundingClientRect()
      viewport.scrollTop += card.top - bounds.top - (viewport.clientHeight - card.height) / 2
      viewport.scrollLeft += card.left - bounds.left - (viewport.clientWidth - card.width) / 2
    } else {
      viewport.scrollTop = (viewport.scrollHeight - viewport.clientHeight) / 2
      viewport.scrollLeft = 0
    }
  }, [view, enlarged])
  useLayoutEffect(() => {
    const viewport = canvas.current
    const card = open && viewport?.querySelector(`[data-goal-plan-node="${CSS.escape(open)}"]`)
    if ((!selection?.trigger && reveal?.target.nodeId !== open) || !viewport || !card) return
    const bounds = viewport.getBoundingClientRect(), selected = card.getBoundingClientRect()
    if (selected.bottom > bounds.bottom) viewport.scrollTop += selected.bottom - bounds.bottom
    else if (selected.top < bounds.top) viewport.scrollTop += selected.top - bounds.top
    if (selected.right > bounds.right) viewport.scrollLeft += selected.right - bounds.right
    else if (selected.left < bounds.left) viewport.scrollLeft += selected.left - bounds.left
  }, [open, selection, reveal, view])
  useLayoutEffect(() => {
    if (!selection?.trigger) return
    const heading = readingHeading.current
    const reader = heading?.closest('.goal-plan__reading')
    if (reader && (selection.reviewDelivery || selection.restoreFocus)) {
      const region = selection.target.reviewOperationId ? '[data-goal-plan-verdict]' : '[data-goal-delivery-report]'
      for (const evidence of reader.querySelectorAll<HTMLDetailsElement>(region + ' .goal-delivery__evidence')) evidence.open = true
    }
    if (selection.reviewDelivery && selection.target.attemptId && reader) {
      const original = reader.querySelector<HTMLElement>(`[data-goal-delivery="${CSS.escape(selection.target.attemptId)}"]`)
      const form = original?.querySelector<HTMLDetailsElement>('.goal-delivery__form')
      if (form) form.open = true
      reader.scrollIntoView?.({ block: 'start' })
      heading?.focus({ preventScroll: true })
      return
    }
    const card = heading?.closest('.goal-plan-node__reader-slot')?.previousElementSibling
    if (card) card.scrollIntoView?.({ block: 'start' })
    else if (overview) reader?.scrollIntoView?.({ block: 'start' })
    else heading?.scrollIntoView?.({ block: 'nearest' })
    heading?.focus({ preventScroll: true })
  }, [selection])
  function supersedePendingTicketRead() {
    const pending = useAppStore.getState().goalReadingEntry
    if (pending?.goalId === demand.id && pending.phase === 'pending') useAppStore.setState({ goalReadingEntry: null })
  }
  function select(next: GoalPlanSelection) {
    supersedePendingTicketRead()
    setSelection(next)
  }
  function toggleNode(item: GoalPlanNodeView, trigger: HTMLButtonElement) {
    const attemptId = item.delegation?.operationId
    if (selection?.trigger && open === item.node.id && selection.target.attemptId === attemptId) closeNode(item.node.id)
    else select({ target: { nodeId: item.node.id, ...(attemptId ? { attemptId } : {}), ...(item.wholeGoal ? { wholeGoal: true } : {}) }, trigger })
  }
  function closeNode(id: string) {
    supersedePendingTicketRead()
    const target = selection?.trigger?.isConnected ? selection.trigger
      : nodeButton(id)
    if (selection?.restoreFocus) selection.restoreFocus()
    else if (target) {
      if (selection?.restore) { selection.restore(); requestAnimationFrame(() => target.focus()) }
      else target.focus()
    }
    setSelection(null)
  }
  async function readState() {
    setReadingState(true); setIssue(null)
    try { await useAppStore.getState().refreshDemand(demand.id) }
    catch (error) { setIssue(error instanceof Error ? error.message : String(error)) }
    finally { setReadingState(false) }
  }
  const stateIssue = demand.planStateIssue ?? (!wholeGoal && !projection.progress
    ? goalText("Node states are unavailable: this Goal's Host returned the plan without them. Read this Goal again; update that Host if the state remains unavailable. The plan itself is unchanged.", '无法获取节点状态。目标所在主机仅返回了计划。请重新读取目标，如仍无状态，请更新该主机。计划内容未变。') : undefined)
  const stateService = stateIssue ? <p className="goals-service" role="status" data-goal-plan-states-unavailable>{stateIssue}{' '}
    <Button type="button" disabled={readingState} onClick={() => void readState()}>{readingState ? goalText('Reading Goal…', '正在读取目标…') : goalText('Read Goal again', '重新读取目标')}</Button>
  </p> : null
  const highlight = goalPlanHighlight(projection)
  const selectedNode = open ? byId.get(open) : undefined
  const attemptId = open ? selectedTarget?.attemptId : undefined
  const attempts = selectedNode ? (demand.delegations ?? []).filter(attempt => attempt.planNodeId === selectedNode.node.id) : []
  const exact = attemptId ? attempts.find(attempt => attempt.operationId === attemptId) : undefined
  const historical = Boolean(attemptId && selectedNode?.delegation?.operationId !== attemptId)
  const selectedReviewId = open ? selectedTarget?.reviewOperationId : undefined
  const selectedReview = selectedReviewId && exact ? demand.plan?.reviews.find(review => review.operationId === selectedReviewId && review.nodeId === open && review.delegationOperationId === exact.operationId) : undefined
  const selectedAttempt = selectedNode && historical ? { ...selectedNode, state: null, delegation: exact ?? null,
    attempts: exact ? attempts.indexOf(exact) + 1 : 0, unknown: [], staleCriteria: [],
    review: exact ? demand.plan?.reviews.filter(entry => entry.nodeId === selectedNode.node.id && entry.delegationOperationId === exact.operationId).at(-1) ?? null : null }
    : selectedNode
  const selected = selectedAttempt && selectedReviewId ? { ...selectedAttempt, review: selectedReview ?? null } : selectedAttempt
  const handoff = selectedNode && !wholeGoal ? selected?.delegation : currentDelegation
  const handoffTitle = handoff?.planNodeId ? byId.get(handoff.planNodeId)?.node.title : demand.title
  const handoffNode = handoff?.planNodeId ? demand.planState?.nodes.find(node => node.id === handoff.planNodeId) : undefined
  const handoffState = handoff ? goalPlanAttemptState(handoffNode, handoff.operationId) : undefined
  const inlineHandoff = dense && selectedNode && handoff?.planNodeId === selectedNode.node.id
  const transfer = handoff && handoffTitle !== undefined
    ? <GoalPlanHandoff demand={demand} attempt={handoff} task={inlineHandoff ? null : handoffTitle} state={handoffState} /> : null
  const reviewKey = selected?.delegation && goalPlanReviewDraftKey(selected.node.id, selected.delegation.operationId)
  const reviewNoticeKey = JSON.stringify([demand.id, reviewKey])
  const { progress } = projection
  const conclusion = goalConclusion(demand)
  const { step: review } = goalReviewFacts(demand)
  const finishState = conclusion.kind === 'closed' ? 'Closed' : conclusion.kind === 'cancelled' ? 'Cancelled'
    : conclusion.kind === 'marked-done' || conclusion.kind === 'finished-unverified' ? 'Unverified'
    : conclusion.kind === 'finished-with-gaps' ? 'Closed with gaps' : conclusion.kind === 'finished' ? 'Succeeded'
    : review ? planFinishLabels[review] : 'Pending'
  const FinishIcon = finishIcons[finishState]
  return <section className={`goal-plan${wholeGoal || progress ? '' : ' goal-plan--unavailable'}`} aria-label={goalText('Goal plan', '目标计划')} data-goal-plan-revision={projection.revision ?? undefined}>
    <div className="goals-section-heading">
      <div className="goal-plan__heading">
        <h2>{goalText('Execution plan', '执行计划')}</h2>
        {!wholeGoal ? <span className="goals-caption" data-goal-plan-progress>{goalText('Revision', '版本')} {projection.revision}</span> : null}
        {dense && progress ? <span className="goal-plan__passed">{progress.done}/{progress.total} {goalText('Tickets passed', '张工单已通过')}</span> : null}
        {resultLink}
      </div>
      <div className="goal-plan__tools">
        {dense ? <SurfaceModeSwitch className="goal-plan__views" active ariaLabel={goalText('Plan view', '计划视图')} value={view} onChange={setView}
          semantics="pressed" selectionMotion="fade" options={[{ value: 'graph', label: goalText('Graph', '图表') }, { value: 'list', label: goalText('List', '列表') }]} /> : null}
        {overview ? <Button type="button" className="goal-plan__zoom" aria-pressed={enlarged} onClick={() => setEnlarged(value => !value)}>
          {enlarged ? <ZoomOut size={13} aria-hidden="true" /> : <ZoomIn size={13} aria-hidden="true" />}{enlarged ? goalText('Fit', '适应窗口') : goalText('Enlarge', '放大')}
        </Button> : null}
        {projection.nodes.length > 1 ? <Button type="button" className="goal-plan__assignment-toggle" aria-expanded={showAssignments} aria-controls={assignmentsId}
          onClick={() => setShowAssignments(value => !value)}>{goalText('Assignments', '分工')}</Button> : null}
        {planLink}
        {planningLink}
      </div>
    </div>
    {stateService}
    {issue ? <p className="goals-service" role="status">{issue}</p> : null}
    {projection.nodes.length > 1 ? <div className="goal-plan__assignments" id={assignmentsId} hidden={!showAssignments}>
      {showAssignments ? <nav aria-label={goalText('Task assignments', '任务分工')}>
        {projection.nodes.map(item => <button key={item.node.id} type="button"
          aria-current={open === item.node.id ? 'true' : undefined} onClick={event => toggleNode(item, event.currentTarget)}>
          <GoalPlanMark item={item} /><strong>{item.node.title}</strong>
          <span className="goal-plan__assignment-fact"><NodeExecutor item={item} compact /><span>{goalPlanStateLabel(item)}</span></span>
        </button>)}
      </nav> : null}
    </div> : null}
    <div className="goal-plan__workbench">
    <div className="goal-plan__stage">
    {!inlineHandoff && transfer}
    {listView ? <PlanLevels columns={columns} highlight={highlight} jump={jump} /> : null}
    {overview ? <div className="goal-plan__guide">
      <PlanTrace ref={preview} layout={layout} edgeCount={edges.length} lastRead={lastRead} enlarged={enlarged} />
      {highlight ? <Button type="button" onClick={() => jump(highlight)}>{goalText('Jump to next Ticket', '跳到下一张工单')}<ForwardIcon size={13} aria-hidden="true" /></Button>
        : !resultLink ? <span className="goal-plan__finish"><FinishIcon size={13} aria-hidden="true" />{finishLabels[finishState]}</span> : null}
    </div> : null}
    <div className="goal-plan__canvas" data-indexed={listView || undefined} data-overview={overview ? true : undefined} data-enlarged={overview && enlarged ? true : undefined} data-single-task={projection.nodes.length === 1 || undefined}
      ref={canvas} tabIndex={0} aria-label={listView ? goalText('Ticket list', '工单列表') : goalText('Execution graph', '执行图')}>
      <div className="goal-plan__plot" style={overview ? {
        '--goal-plan-columns': columns.length, '--goal-plan-height': overview.height + 'px', '--goal-plan-card': overview.cardWidth + '%'
      } as CSSProperties : undefined}>
        {overview ? <PlanLevels columns={columns} highlight={highlight} jump={jump} overview /> : null}
        {!listView && (progress || wholeGoal) ? <svg className="goal-plan__edges" aria-hidden="true"
          style={overview ? { '--goal-arrow': `url(#${arrowId})` } as CSSProperties : undefined}
          width={overview ? '100%' : measured.width} height={overview?.height ?? measured.height}
          viewBox={overview ? '0 0 ' + overview.width + ' ' + overview.height : undefined} preserveAspectRatio="none">
          <defs><marker id={arrowId} markerWidth={overview ? 4 : 6} markerHeight={overview ? 4 : 6} refX="6" refY="3" orient="auto" viewBox="0 0 6 6"><path d="M0 0 L6 3 L0 6 Z" fill="context-stroke" /></marker></defs>
          {edges.map(edge => <path key={JSON.stringify([edge.boundary, edge.from, edge.to])} d={edge.d} markerEnd={overview ? undefined : `url(#${arrowId})`}
            data-goal-edge-from={edge.from} data-goal-edge-to={edge.to}
            data-goal-plan-edge={edge.boundary ? undefined : `${edge.from}>${edge.to}`} data-goal-boundary-edge={edge.boundary}
            className={edge.live ? 'goal-plan__edge goal-plan__edge--live' : 'goal-plan__edge'} />)}
        </svg> : null}
        <ol className="goal-plan__columns" style={{ '--goal-plan-columns': columns.length } as CSSProperties} data-single-column={columns.length === 1 || undefined}>
          <li className="goal-plan__boundary" data-goal-plan-boundary="start">
            <span className="goal-plan__boundary-mark"><StartIcon size={13} aria-hidden="true" /></span><strong>{goalText('Start', '开始')}</strong>
          </li>
          {columns.map((column, index) => {
            const lane = overview?.rows[index]
            return <li key={index} className="goal-plan__column" data-goal-plan-column={index}
              data-density={lane ? lane.pitch < 24 ? 'compact' : lane.pitch < 58 ? 'short' : 'full' : undefined}>
              {progress && !wholeGoal && (columns.length > 1 || column.length > 1) ? <div className="goal-plan__depth">
                <span>{goalText('Level', '层级')} {index + 1}</span>{column.length > 1 ? <span>{column.length} {goalText('tasks', '项任务')}</span> : null}
              </div> : null}
              <ol className="goal-plan__nodes" style={lane ? { gridAutoRows: lane.pitch } : undefined}>
                {column.map((item, row) => {
                  const state = item.wholeGoal ? 'goal' : item.state ?? 'unavailable', expanded = open === item.node.id
                  return <Fragment key={item.node.id}><li className={`goal-plan-node${!open && item.node.id === highlight ? ' goal-plan-node--next' : ''}`}
                    aria-current={expanded || undefined}
                    onKeyDown={lane ? event => moveAlongGraph(event, column, row) : undefined}
                    onFocus={listView ? () => { lastRead.current = item.node.id } : undefined}
                    data-goal-plan-node={item.node.id} data-goal-plan-origin={item.wholeGoal ? item.node.id : undefined} data-goal-plan-state={state} {...(item.node.dependsOn.length ? { 'data-goal-plan-depends': item.node.dependsOn.join(' ') } : {})}>
                    <GoalPlanNodeButton item={item} expanded={expanded} readingId={readingId} ordinal={ordinals.get(item.node.id)}
                      dependencyNames={dense ? [] : item.node.dependsOn.map(id => byId.get(id)!.node.title)}
                      dependents={dense ? successors.get(item.node.id)?.length ?? 0 : undefined} onToggle={trigger => toggleNode(item, trigger)} />
                  </li>
                    {expanded && selection?.trigger ? <li ref={inlineReader} className="goal-plan-node__reader-slot" data-goal-reader-for={item.node.id} /> : null}
                  </Fragment>
                })}
              </ol>
            </li>
          })}
          <li className="goal-plan__boundary" data-goal-plan-boundary="finish" data-goal-finish-state={finishState}>
            <span className="goal-plan__boundary-mark"><FinishIcon size={14} aria-hidden="true" /></span>
            <span className="goal-plan__boundary-label"><strong>{goalText('Finish', '结束')}</strong><small>{finishLabels[finishState]}</small></span>
          </li>
        </ol>
      </div>
    </div>
    {!dense && measured.scrollable ? <p className="goal-plan__scroll-hint">{goalText('Scroll to explore the full plan', '滚动查看完整计划')}</p> : null}
    {selected ? <GoalPlanReadingPlacement canvas={canvas} inline={inlineReader} target={selected.node.id} explicit={!overview && Boolean(selection?.trigger)}>
      <div className="goal-plan__reading" data-review-entry={selection?.reviewDelivery || undefined} id={readingId} onKeyDown={event => {
        if (selection?.restoreFocus && event.key === 'Escape' && !event.nativeEvent.isComposing && !event.defaultPrevented && !wasWindowOverlayDismissed(event.nativeEvent)) {
          markWindowOverlayDismissal(event.nativeEvent)
          event.stopPropagation()
          closeNode(selected.node.id)
        }
      }}>
      <div className="goal-plan__reading-header"><GoalPlanMark item={selected} />
        {dense ? <span className="goal-plan-node__ordinal">{ordinals.get(selected.node.id)}</span> : null}
        <h3 ref={readingHeading} tabIndex={-1}>{selected.node.title}</h3>
        {!historical && !selected.wholeGoal ? <span className="goal-plan__reading-status" data-goal-plan-state={selected.state ?? undefined}>{goalPlanStateLabel(selected)}</span> : null}
        <Button type="button" onClick={() => closeNode(selected.node.id)}>{selection?.restoreFocus ? goalText('Back to event', '返回事件') : goalText('Back to node', '返回节点')}</Button></div>
      {historical ? <p className="goals-caption" role={!exact ? 'status' : undefined}>{exact ? goalText('Previous attempt', '此前的执行') : goalText('The selected original attempt is unavailable.', '无法获取所选的原执行记录。')}</p> : null}
      {selectedReviewId && !selectedReview ? <p className="goals-caption" role="status">{goalText('The selected original review is unavailable.', '无法获取所选的原核验记录。')}</p> : null}
      {inlineHandoff && transfer}
      {dense ? <PlanNeighbors key={selected.node.id} ordinals={ordinals}
        before={selected.node.dependsOn.map(id => byId.get(id)!)} after={successors.get(selected.node.id) ?? []}
        visit={item => { const button = nodeButton(item.node.id); if (button) toggleNode(item, button) }} /> : null}
      {(!historical || exact) ? <NodeDetail key={JSON.stringify([demand.address?.runtimeId, demand.address?.namespace, demand.id, selected.node.id, attemptId])} demand={demand} item={selected} historical={historical} dependencyNames={dense ? [] : selected.node.dependsOn.map(id => byId.get(id)!.node.title)} onIssue={setIssue} onOpenGoalWork={onOpenGoalWork}
        draft={reviewKey && retainedReviews?.[reviewKey] ? { ...retainedReviews[reviewKey], ...reviewNotices[reviewNoticeKey] } : undefined} onDraft={value => {
          editGoalPlanReviewDraft(demand.id, selected.node.id, selected.delegation!.operationId, value)
          const { pending, issue, reread } = value
          setReviewNotices(previous => ({ ...previous, [reviewNoticeKey]: { pending, issue, reread } }))
        }}
        previousDrafts={Object.fromEntries((demand.delegations ?? []).filter(attempt => attempt.planNodeId === selected.node.id).flatMap(attempt => {
          const draft = retainedReviews?.[goalPlanReviewDraftKey(selected.node.id, attempt.operationId)]
          return draft ? [[attempt.operationId, draft]] : []
        }))} onReadGoal={() => void readState()} onConfirmed={request => {
          clearGoalPlanReviewDraft(request.goalId, request.review.nodeId, request.review.delegationOperationId, request.review.operationId)
          setReviewNotices(previous => { if (!previous[reviewNoticeKey]) return previous; const { [reviewNoticeKey]: _notice, ...retained } = previous; return retained })
        }} /> : null}
    </div></GoalPlanReadingPlacement> : null}
    {dense ? <button type="button" className="goal-plan-history" aria-expanded={showTimeline} onClick={() => setShowTimeline(shown => !shown)}>
      <ForwardIcon size={14} aria-hidden="true" />{showTimeline ? goalText('Hide timeline', '收起时间线') : goalText('Execution timeline', '执行时间线')}
    </button> : null}
    {!dense || showTimeline ? <GoalExecutionTimeline demand={demand} nodes={projection.nodes} selected={open ? selectedTarget ?? null : null} onSelect={select} onOpenRecord={onOpenTimelineRecord} /> : null}
    </div>
    </div>
  </section>
}

/** The arrow describes one recorded handoff, independently of the plan's task dependencies. */
function GoalPlanHandoff({ demand, attempt, task, state }: { demand: DemandProjection; attempt: DemandDelegation; task: string | null; state: GoalPlanAttemptState | undefined }) {
  const active = useWorkbenchPresentationActive()
  const workerHost = delegationWorkerHostId(attempt)
  if (attempt.ownerAgentSessionId === attempt.workerAgentSessionId && attempt.hostId === workerHost) return null

  const supervisor = demand.supervisorSessionId
  const hosts = typeof supervisor === 'string' && supervisor === attempt.ownerAgentSessionId ? goalSupervisorHostWitnesses(demand) : []
  const isSupervisor = typeof supervisor === 'string' ? hosts.length === 1 && hosts[0] === attempt.hostId
    : supervisor?.execution.agentSessionId === attempt.ownerAgentSessionId && supervisor.execution.runtimeId === attempt.runtimeIdentity?.ownerRuntimeId
  const owner = { id: attempt.ownerAgentSessionId, host: attempt.hostId, role: isSupervisor ? goalText('Supervisor', '负责人') : goalText('Task owner', '任务负责人') }
  const worker = { id: attempt.workerAgentSessionId, host: workerHost, role: goalText('Executor', '执行人') }
  const reported = attempt.report?.authorAgentSessionId === worker.id
  const conclusion = state === 'done' ? goalText('Review passed', '核验通过') : state === 'changes' ? goalText('Changes requested', '需修改')
    : state === 'cancelled' ? goalText('Ticket cancelled', '工单已取消') : state === 'previous' ? goalText('Previous attempt', '此前的执行') : attempt.collection ? goalText('Report collected', '已收取报告') : undefined
  const phase = reported ? goalText('Delivery reported', '已提交交付报告') : attempt.linkedAt !== undefined ? goalText('Dispatch linked', '已关联派发记录') : goalText('Dispatch prepared', '已准备派发')
  const [from, to] = reported ? [worker, owner] : [owner, worker]
  const participant = (actor: typeof owner) => <div className="goal-plan-handoff__agent">
    <small>{actor.role}</small>
    <GoalContinuationAgent agentSessionId={actor.id} hostId={actor.host} active={active} size={18} />
  </div>
  return <aside className="goal-plan-handoff" aria-label={goalText('Task handoff', '任务交接')} data-goal-handoff={attempt.operationId}>
    <span className="goal-plan-handoff__task" title={task ?? undefined}>{[task, conclusion].filter(Boolean).join(' · ')}</span>
    <div className="goal-plan-handoff__flow">
      {participant(from)}
      <span className="goal-plan-handoff__transfer">
        <span>{phase}<span className="goals-visually-hidden"> {goalText('to', '至')}</span></span><ForwardIcon size={13} aria-hidden="true" />
      </span>
      {participant(to)}
    </div>
  </aside>
}

export function GoalTicketProgress({ progress, showUnit }: { progress: { done: number; total: number }; showUnit?: boolean }) {
  if (!progress.total) return null
  const circumference = 2 * Math.PI * 6, done = progress.done / progress.total
  const label = goalText(`${progress.done} of ${progress.total} Tickets passed`, `${progress.total} 张工单中有 ${progress.done} 张已通过`)
  return <span className="goal-plan-ring" data-goal-plan-ring={`${progress.done}/${progress.total}`} aria-label={label} title={label}>
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="6" className="goal-plan-ring__track" />
      <circle cx="8" cy="8" r="6" className="goal-plan-ring__done" strokeDasharray={`${circumference * done} ${circumference}`} transform="rotate(-90 8 8)" />
    </svg>
    <span>{progress.done}/{progress.total}{showUnit ? goalText(progress.total === 1 ? ' Ticket' : ' Tickets', ' 张工单') : ''}</span>
  </span>
}

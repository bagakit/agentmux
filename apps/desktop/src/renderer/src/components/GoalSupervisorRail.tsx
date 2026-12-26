import { goalText } from '../lib/goal-text'
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { demandAgentReferenceLabel } from '@agentmux/demand/relations'
import { delegationWorkerHostId, type DemandDelegation } from '@agentmux/demand/delegations'
import type { GoalPlanReviewer } from '@agentmux/demand/goal-plan'
import { Button } from '@agentmux/client-ui/components/Button'
import type { DemandProjection } from '../lib/global-demand-board'
import { goalSupervisorPresentationHosts } from '../lib/goal-agent-selection'
import { goalPatrolRequestLabel } from '../lib/goal-presentation'
import { useGoalAgentName } from '../lib/goal-discussion-recipient'
import { useWorkbenchPresentationActive } from '../lib/workbench-presentation'
import { GoalPatrolControl } from './GoalPatrolControl'
import { GoalContinuationAgent, GoalContinuationControl } from './GoalContinuationControl'
import { goalPlanRevisionPresentation } from './GoalPlanState'
import '../styles/goal-supervisor-rail.css'

const ReviewIcon = semanticIconComponent('action.review-source')
const ForwardIcon = semanticIconComponent('navigation.forward')
const RECENT = 6
const coordinationTime = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
type RecordedAuthor = GoalPlanReviewer | { kind: 'recorded'; id: string } | { kind: 'system' }
export type GoalCoordinationReveal = { key: string; focus(element: HTMLElement): void }
type AttemptTarget = { nodeId: string; operationId: string; title: string }
type CoordinationEntry = {
  key: string; at: number; label: string; author: RecordedAuthor | null; sourceId: string
  sourceKind: 'Operation' | 'Record'; detail?: string | undefined; attempt?: AttemptTarget | undefined
}

function authorLabel(author: RecordedAuthor | null): string {
  if (!author) return goalText('Author not recorded', '未记录提交人')
  if (author.kind === 'system') return 'AgentMux'
  const role = { agent: 'Agent', user: goalText('User', '用户'), device: goalText('Device', '设备'), recorded: goalText('Recorded actor', '记录中的操作人') }[author.kind]
  return `${role} ${author.id}${'hostId' in author && author.hostId ? goalText(` · Host ${author.hostId}`, ` · 主机 ${author.hostId}`) : ''}${'runtimeId' in author && author.runtimeId ? goalText(` · Runtime ${author.runtimeId}`, ` · 运行环境 ${author.runtimeId}`) : ''}`
}

function CoordinationAgentAuthor({ author }: { author: GoalPlanReviewer }) {
  const name = useGoalAgentName(author.id, author.hostId)
  const original = authorLabel(author)
  return <span className="goal-supervisor-rail__author" title={original}>{name ?? original}</span>
}

/** Original records provide authors and times; this reader never attributes them to today's Supervisor. */
function coordinationEntries(demand: DemandProjection): CoordinationEntry[] {
  const nodes = new Map(demand.plan?.nodes.map(node => [node.id, node]) ?? [])
  const attempts = new Map<string, DemandDelegation | null>()
  for (const delegation of demand.delegations ?? []) attempts.set(delegation.operationId, attempts.has(delegation.operationId) ? null : delegation)
  const target = (nodeId: string | undefined, operationId: string): AttemptTarget | undefined => {
    const node = nodeId ? nodes.get(nodeId) : undefined, delegation = attempts.get(operationId)
    return node && delegation?.planNodeId === node.id ? { nodeId: node.id, operationId, title: node.title } : undefined
  }
  const entries: CoordinationEntry[] = []
  for (const revision of demand.plan?.history ?? []) {
    const { label, note } = goalPlanRevisionPresentation(revision)
    entries.push({ key: `plan:${revision.operationId}`, at: revision.revisedAt,
      label: goalText(`${label} · revision ${revision.revision}`, `${label} · 版本 ${revision.revision}`), author: revision.author, sourceKind: 'Operation', sourceId: revision.operationId,
      detail: [note, ...(revision.explanation?.evidence ?? []).map(ref => goalText(`Evidence · ${ref}`, `证据 · ${ref}`)),
        revision.explanation?.decisionNeeded && goalText(`Decision needed · ${revision.explanation.decisionNeeded}`, `待决定 · ${revision.explanation.decisionNeeded}`)].filter(Boolean).join('\n') })
  }
  for (const review of demand.plan?.reviews ?? []) entries.push({ key: `review:${review.operationId}`, at: review.reviewedAt,
    label: review.verdict === 'pass' ? goalText('Ticket review passed', '工单核验通过') : goalText('Ticket changes requested', '工单需修改'), author: review.reviewer, sourceKind: 'Operation', sourceId: review.operationId,
    attempt: target(review.nodeId, review.delegationOperationId) })
  for (const delegation of demand.delegations ?? []) {
    const attempt = target(delegation.planNodeId, delegation.operationId)
    const owner: GoalPlanReviewer = { kind: 'agent', id: delegation.ownerAgentSessionId, hostId: delegation.hostId,
      ...(delegation.runtimeIdentity ? { runtimeId: delegation.runtimeIdentity.ownerRuntimeId } : {}) }
    entries.push({ key: `delegation:${delegation.operationId}`, at: delegation.preparedAt, label: goalText('Work prepared', '工作已就绪'), author: owner,
      sourceKind: 'Operation', sourceId: delegation.operationId, attempt })
    if (delegation.report) {
      const report = delegation.report, worker = report.authorAgentSessionId === delegation.workerAgentSessionId
      entries.push({ key: `report:${delegation.operationId}`, at: report.submittedAt, label: goalText('Delivery reported', '已提交交付报告'),
        author: { kind: 'agent', id: report.authorAgentSessionId, ...(worker ? { hostId: delegationWorkerHostId(delegation) } : {}),
          ...(worker && delegation.runtimeIdentity ? { runtimeId: delegation.runtimeIdentity.workerRuntimeId } : {}) },
        sourceKind: 'Operation', sourceId: report.operationId, attempt })
    }
    if (delegation.collection) entries.push({ key: `collection:${delegation.operationId}`, at: delegation.collection.collectedAt,
      label: goalText('Report collected', '已收取报告'), author: delegation.collection.collector, sourceKind: 'Operation', sourceId: delegation.collection.operationId, attempt })
  }
  for (const patrol of demand.patrols ?? []) {
    entries.push({ key: `patrol:${patrol.operationId}`, at: patrol.requestedAt, label: goalPatrolRequestLabel(patrol),
      author: patrol.purpose === 'advance' ? { kind: 'system' } : patrol.requestedBy, sourceKind: 'Operation', sourceId: patrol.operationId })
    if (patrol.report) entries.push({ key: `patrol-report:${patrol.operationId}`, at: patrol.report.reportedAt,
      label: patrol.executions.length
        ? patrol.report.applied ? goalText('Inspection recorded', '已记录检查结果') : goalText('Inspection reported · not applied', '已提交检查结果 · 未应用')
        : patrol.report.applied ? goalText('Supervisor report recorded', '已记录负责人报告') : goalText('Supervisor report · not applied', '负责人报告 · 未应用'),
      author: { kind: 'agent', id: patrol.report.authorAgentSessionId }, sourceKind: 'Operation', sourceId: patrol.report.operationId,
      detail: patrol.report.summary })
  }
  for (const decision of demand.decisions ?? []) entries.push({ key: `decision:${decision.id}`, at: decision.createdAt, label: goalText('Decision recorded', '已记录决定'),
    author: decision.actorId ? { kind: 'recorded', id: decision.actorId } : null, sourceKind: 'Record', sourceId: decision.id,
    detail: [decision.question && goalText(`Question: ${decision.question}`, `问题 · ${decision.question}`), decision.decision, decision.rationale && goalText(`Rationale: ${decision.rationale}`, `依据 · ${decision.rationale}`)].filter(Boolean).join('\n\n') })
  return entries.sort((left, right) => right.at - left.at)
}

/** A workbench over the Goal owner's records and explicit actions. */
export function GoalSupervisorRail({ demand, onChooseSupervisor, onAddAssignee, planning, inspectionIsCurrent = false, deliveries = [], onRevealAttempt, coordinationReveal, onReturnToTimeline }: {
  demand: DemandProjection
  onChooseSupervisor?: () => void
  onAddAssignee?: () => void
  planning?: ReactNode
  inspectionIsCurrent?: boolean
  deliveries?: AttemptTarget[]
  onRevealAttempt(nodeId: string, operationId: string, trigger: HTMLButtonElement, reviewDelivery?: boolean): void
  coordinationReveal?: GoalCoordinationReveal | undefined
  onReturnToTimeline?: (() => void) | undefined
}) {
  const active = useWorkbenchPresentationActive()
  const [all, setAll] = useState(false)
  const entries = useMemo(() => coordinationEntries(demand), [demand.plan, demand.delegations, demand.patrols, demand.decisions])
  const supervisor = demand.supervisorSessionId, hosts = goalSupervisorPresentationHosts(demand)
  const observation = demand.responsibility?.supervisor
  const diagnostic = observation && { ended: goalText('Supervisor Run ended', '负责人的运行已结束'), blocked: goalText('Supervisor needs attention', '负责人需要关注'), unknown: goalText('Supervisor observation unconfirmed', '负责人状态待确认'), missing: goalText('Supervisor unassigned', '尚未指派负责人'), available: '', busy: '' }[observation.state]
  const hostUnconfirmed = typeof supervisor === 'string' && hosts.length !== 1
  const showDiagnostic = diagnostic && (supervisor || observation?.state !== 'missing') && !(hostUnconfirmed && observation?.state === 'unknown')
  const rows = demand.responsibility?.executions ?? []
  const next = rows.find(row => row.nextOwner.kind === 'manager' && row.alert !== null)
    ?? rows.find(row => row.nextOwner.kind === 'manager' && row.phase !== 'closed')
    ?? rows.find(row => row.alert !== null) ?? rows.find(row => row.phase !== 'closed')
  const nextOwner = next ? { manager: goalText('Supervisor', '负责人'), worker: goalText('Executor', '执行人'), human: goalText('Human', '用户'), external: goalText('External', '外部人员') }[next.nextOwner.kind] : undefined
  const needsAssignee = !supervisor && !demand.assigneeSessionIds?.length
  const editProgressSupervisor = needsAssignee ? onAddAssignee : onChooseSupervisor
  const selectedRecord = useRef<HTMLDetailsElement>(null)
  useLayoutEffect(() => {
    const record = selectedRecord.current
    const heading = record?.querySelector<HTMLElement>('summary')
    if (coordinationReveal && record && heading) {
      record.open = true
      coordinationReveal.focus(heading)
    }
  }, [coordinationReveal])
  const recent = entries.slice(0, RECENT)
  const extra = coordinationReveal && !recent.some(entry => entry.key === coordinationReveal.key) ?
    entries.find(entry => entry.key === coordinationReveal.key) : undefined
  const shown = all ? entries : extra ? [...recent, extra] : recent
  return <section className="goal-supervisor-rail" aria-label={goalText('Goal Supervisor', '目标负责人')} data-goal-supervisor-rail={demand.id}>
    <header className="goal-supervisor-rail__heading"><h2>{goalText('Supervisor', '负责人')}</h2></header>
    <div className="goal-supervisor-rail__identity">
      <div className="goal-supervisor-rail__person">{supervisor ? typeof supervisor !== 'string' || hosts.length === 1
        ? <GoalContinuationAgent agentSessionId={supervisor} {...(typeof supervisor === 'string' ? { hostId: hosts[0]! } : {})} active={active} size={32} />
        : <strong title={demandAgentReferenceLabel(supervisor)}>{hosts.length ? goalText('Supervisor Host is conflicting', '负责人所在的主机信息冲突') : goalText('Supervisor Host is unconfirmed', '负责人所在的主机待确认')}</strong>
        : <strong>{goalText('No Supervisor assigned', '尚未指派负责人')}</strong>}</div>
      {needsAssignee && onAddAssignee
        ? <Button type="button" className="goal-supervisor-rail__assign" onClick={onAddAssignee}>{goalText('Add assignee', '添加执行人')}</Button>
        : onChooseSupervisor ? <Button type="button" className="goal-supervisor-rail__assign" onClick={onChooseSupervisor}>
          {typeof supervisor === 'string' && hosts.length !== 1 ? goalText('Choose Supervisor', '选择负责人') : <>{supervisor ? goalText('Change', '更换') : goalText('Assign', '指派')}<span className="goals-visually-hidden"> {goalText('Supervisor', '负责人')}</span></>}
        </Button> : null}
    </div>
    {showDiagnostic ? <p className="goal-supervisor-rail__issue" role="status">{diagnostic}</p> : null}
    {deliveries.map(delivery => <button key={delivery.operationId} type="button" className="goal-supervisor-rail__review" onClick={event => onRevealAttempt(delivery.nodeId, delivery.operationId, event.currentTarget, true)}>
      <ReviewIcon size={16} aria-hidden="true" /><span>{goalText('Awaiting review', '待核验')}<small>{delivery.title}</small></span><ForwardIcon size={14} aria-hidden="true" />
    </button>)}
    {next && !deliveries.some(delivery => delivery.operationId === next.execution.operationId) ? <div className="goal-supervisor-rail__next" data-goal-supervisor-next={next.execution.operationId}>
      <span>{next.nextOwner.kind === 'manager' ? goalText('Supervisor’s next step', '负责人的下一步') : goalText(`Waiting on · ${nextOwner}`, `等待${nextOwner}`)}</span><p>{next.nextOwner.action}</p>
    </div> : !deliveries.length && (rows.length || demand.dispatches?.length || demand.delegations?.length) ? <p className="goal-supervisor-rail__empty">{demand.responsibility ? goalText('No open execution responsibility recorded.', '没有尚待处理的执行职责记录。') : goalText('Current execution responsibility is unconfirmed.', '当前执行职责待确认。')}</p> : null}
    <GoalPatrolControl demand={demand} embedded primary={inspectionIsCurrent} />
    {planning}
    <GoalContinuationControl demand={demand} active={active}
      {...(editProgressSupervisor ? { onChooseSupervisor: editProgressSupervisor } : {})} />
    {demand.delegationObservationIssue ? <p className="goal-supervisor-rail__issue" role="status">{demand.delegationObservationIssue}</p> : null}
    {typeof supervisor === 'string' || diagnostic ? <details className="goal-supervisor-rail__detail" data-goal-supervisor-source>
      <summary>{goalText('Supervisor source', '负责人来源')}</summary>
      {typeof supervisor === 'string' ? <p className="goal-supervisor-rail__source">{hosts.length === 1 ? goalText(`Host ${hosts[0]}`, `主机 ${hosts[0]}`) : hosts.length ? goalText('Supervisor Host is conflicting', '负责人所在的主机信息冲突') : goalText('Supervisor Host is unconfirmed', '负责人所在的主机待确认')} {goalText('· Session', '· 会话')} {supervisor}</p> : null}
      {diagnostic ? <p>{observation?.reason}</p> : null}
    </details> : null}
    {entries.length ? <section className="goal-supervisor-rail__coordination" aria-label={goalText('Coordination history', '协调记录')}>
      <h3>{goalText('Coordination timeline', '协调时间线')}</h3>
      <ol className="goal-supervisor-rail__timeline">{shown.map(entry => <li key={entry.key} data-goal-coordination={entry.key}>
        <details ref={coordinationReveal?.key === entry.key ? selectedRecord : undefined} className="goal-supervisor-rail__detail goal-supervisor-rail__record">
          <summary><strong className="goal-supervisor-rail__event-title">{entry.label}</strong></summary>
          {entry.detail ? <p>{entry.detail}</p> : null}
          <span className="goal-supervisor-rail__operation">{entry.sourceKind === 'Operation' ? goalText('Operation', '操作') : goalText('Record', '记录')} · <code>{entry.sourceId}</code></span>
          {coordinationReveal?.key === entry.key && onReturnToTimeline ? <div className="goal-supervisor-rail__return">
            <Button type="button" onClick={onReturnToTimeline}>{goalText('Back to event', '返回事件')}</Button>
          </div> : null}
        </details>
        <div className="goal-supervisor-rail__event-head"><time dateTime={new Date(entry.at).toISOString()} title={new Date(entry.at).toLocaleString()}>{coordinationTime.format(entry.at)}</time><span aria-hidden="true">·</span>
          {entry.author?.kind === 'agent' && entry.author.hostId ? <CoordinationAgentAuthor author={entry.author} />
            : <span className="goal-supervisor-rail__author">{authorLabel(entry.author)}</span>}</div>
        {entry.attempt ? <button type="button" className="goal-supervisor-rail__attempt" data-goal-coordination-node={entry.attempt.nodeId} data-goal-coordination-attempt={entry.attempt.operationId}
          aria-label={goalText(`Read ${entry.attempt.title} · ${entry.label}`, `查看 ${entry.attempt.title} · ${entry.label}`)} onClick={event => onRevealAttempt(entry.attempt!.nodeId, entry.attempt!.operationId, event.currentTarget)}>{entry.attempt.title}<span aria-hidden="true">↗</span></button> : null}

      </li>)}</ol>
      {entries.length > RECENT ? <Button type="button" aria-expanded={all} onClick={() => setAll(value => !value)}>{all ? goalText('Show recent only', '仅显示最近记录') : goalText(`Show ${entries.length - RECENT} earlier`, `查看更早的 ${entries.length - RECENT} 条记录`)}</Button> : null}
    </section> : null}
  </section>
}

import { goalText } from '../lib/goal-text'
import { Button } from '@agentmux/client-ui/components/Button'
import { GoalEvidence } from './GoalEvidence'
import { mintObjectId } from '@agentmux/core/object-id'
import { useRef, useState, Fragment, type ReactNode } from 'react'
import { delegationWorkerHostId } from '@agentmux/demand/delegations'
import { demandAgentReferenceLabel, goalSupervisorHostWitnesses } from '@agentmux/demand/relations'
import { AGENTMUX_CONTROL_SCHEMA_VERSION } from '@agentmux/core/control'
import { api } from '../lib/api'
import type { DemandRecord } from '../lib/global-demand-board'
import { goalDelegationRows, isHistoricalGoalDelegation } from '../lib/goal-delegation-presentation'
import { goalStartRows } from '../lib/goal-start-presentation'
import { GoalRequestReader } from './GoalRequestReader'
import { GoalStartWork } from './GoalStartWork'
import type { GoalNextStepSource } from '../lib/goal-presentation'
import { GoalExecutionResponsibility, GoalResponsibilitySummary } from './GoalResponsibilitySummary'
import { GoalContinuationAgent } from './GoalContinuationControl'
import { applyGoalDelegationResult, beginGoalDelegationRead, refreshGoalDelegations, useGoalDelegationObservation } from '../lib/goal-delegation-work'
import { useAppStore } from '../store'

/** Same original Goal reports and actions in Goal details and a Mote's current work. */
export function GoalDelegationWork({ demand, active = true, compact = false, embedded = false, primary = true, focus, beforeRecords, afterRecords, onRevealResults }: {
  demand: DemandRecord; active?: boolean; compact?: boolean; embedded?: boolean; primary?: boolean; focus?: GoalNextStepSource | undefined; beforeRecords?: ReactNode; afterRecords?: ReactNode; onRevealResults?: (() => void) | undefined
}) {
  const current = useAppStore(state => active ? state.demands[demand.id] ?? demand : demand)
  useGoalDelegationObservation(current, active)
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set()), [issue, setIssue] = useState<string | null>(null)
  const collecting = useRef(new Set<string>())
  const rows = goalDelegationRows(current)
  const starts = goalStartRows(current)
  const supervisorHosts = goalSupervisorHostWitnesses(current)
  const supervisorHost = supervisorHosts.length === 1 ? supervisorHosts[0] : undefined
  const represented = new Set([...starts.map(row => `start:${row.start.operationId}`), ...rows.map(row => `delegation:${row.delegation.operationId}`)])
  const responsibilities = new Map(current.responsibility?.executions.map(row => [`${row.execution.kind}:${row.execution.operationId}`, row]))
  if (compact || !embedded && !rows.length && !starts.length) return <GoalResponsibilitySummary demand={current} compact={compact} active={active} />
  async function refresh() {
    await refreshGoalDelegations(demand.id)
    if (!useAppStore.getState().demands[demand.id]?.delegationObservationIssue) setIssue(null)
  }
  async function collect(operationId: string, replyMessageId: string) {
    if (collecting.current.has(operationId)) return
    const source = useAppStore.getState().demands[demand.id]
    const original = source?.delegations?.find(item => item.operationId === operationId)
    const report = original?.report ?? source?.delegationObservations?.find(item => item.operationId === operationId)?.recoverableReport
    if (!original || report?.replyMessageId !== replyMessageId || original.collection) {
      setIssue(goalText('The original report changed. Refresh this Goal before collecting.', '原报告已更新，请刷新目标后再收取。')); return
    }
    // Stable identity for this original report, including a lost receipt or Renderer restart.
    const collectionOperationId = `goal-collect:${demand.id}:${operationId}:${replyMessageId}`
    collecting.current.add(operationId); setBusy(new Set(collecting.current))
    const request = beginGoalDelegationRead()
    try {
      const result = await api.demands.delegation('goal.collect', { goalId: demand.id, operationId,
        collection: { operationId: collectionOperationId, replyMessageId } })
      applyGoalDelegationResult(result, request); setIssue(null)
    } catch (error) {
      setIssue(goalText('Collection is unconfirmed. Keep this original report and check its receipt. ', '尚未确认是否收取成功，请保留原报告并核对收取记录。 ') + (error instanceof Error ? error.message : String(error)))
    } finally {
      collecting.current.delete(operationId); setBusy(new Set(collecting.current)); await refreshGoalDelegations(demand.id)
      const confirmed = useAppStore.getState().demands[demand.id]?.delegations?.find(item => item.operationId === operationId)?.collection
      if (confirmed?.operationId === collectionOperationId && confirmed.replyMessageId === replyMessageId) setIssue(null)
    }
  }
  async function openAgent(agentSessionId: string, hostId = 'local') {
    try {
      const result = await useAppStore.getState().executeControl({ schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId: mintObjectId(),
        operation: 'focus', target: { kind: 'focus-agent', hostId, agentSessionId }, inputPolicy: 'preserve' })
      if (result.operation === 'focus' && result.navigation.state === 'rejected') setIssue(result.issues.map(item => item.message).join(' '))
    }
    catch (error) { setIssue(error instanceof Error ? error.message : String(error)) }
  }
  async function review() {
    if (onRevealResults) { onRevealResults(); return }
    try {
      const result = await useAppStore.getState().executeControl({ schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION,
        requestId: mintObjectId(), operation: 'focus', target: { kind: 'goal', goalId: demand.id }, inputPolicy: 'preserve' })
      if (result.operation === 'focus' && result.navigation.state === 'rejected') setIssue(result.issues.map(item => item.message).join(' '))
    } catch (error) { setIssue(error instanceof Error ? error.message : String(error)) }
  }
  const startRecords = starts.map(row => ({ key: `start:${row.start.operationId}`, title: goalText('One-time task', '一次性任务'), summary: row.next, historical: false,
    element: <GoalStartWork key={row.start.operationId} rows={[row]} supervisorSessionId={current.supervisorSessionId} active={active} openAgent={openAgent} review={review} embedded={embedded} responsibilities={embedded ? responsibilities : undefined} focus={focus} primary={primary} /> }))
  const planTitles = new Map(current.plan?.nodes.map(node => [node.id, node.title]))
  const delegationRecords = rows.map(row => {
    const summary = row.previousAttempt ? goalText('Previous attempt', '之前的尝试') : row.closedTicket === 'done' ? goalText('Ticket passed', '工单已通过') : row.closedTicket === 'cancelled' ? goalText('Ticket cancelled', '工单已取消') : row.next
    return { key: `delegation:${row.delegation.operationId}`, title: planTitles.get(row.delegation.planNodeId ?? '') ?? goalText('Delegated task', '已委派的任务'),
    summary, historical: isHistoricalGoalDelegation(row),
    element: <article className="goal-delegation__item" key={row.delegation.operationId} tabIndex={-1} aria-label={summary} data-goal-work-operation={row.delegation.operationId} data-goal-work-kind="delegation" data-goal-attempt={row.previousAttempt ? 'previous' : undefined}>
      {embedded && row.delegation.planNodeId && planTitles.has(row.delegation.planNodeId) ? <p className="goal-work-area__plan-task" data-goal-work-node={row.delegation.planNodeId}>
        {goalText('Plan task ·', '计划任务 ·')} {planTitles.get(row.delegation.planNodeId)}
      </p> : null}
      <strong data-goal-current-conclusion={focus?.kind === 'delegation' && focus.operationId === row.delegation.operationId ? true : undefined} data-goal-current-source={focus?.kind === 'delegation' && focus.operationId === row.delegation.operationId ? 'delegation' : undefined}>{summary}</strong>
      <p className="goal-delegation__identity">{goalText('Agent', '执行人')} <span><GoalContinuationAgent agentSessionId={row.delegation.workerAgentSessionId} hostId={delegationWorkerHostId(row.delegation)} active={active} size={14} /></span> {goalText('· Follow-up', '· 跟进人')} {current.supervisorSessionId
        ? supervisorHost ? <span><GoalContinuationAgent agentSessionId={current.supervisorSessionId} hostId={supervisorHost} active={active} size={14} /></span>
          : <span title={demandAgentReferenceLabel(current.supervisorSessionId)}>{goalText('Supervisor reference ·', '负责人信息 ·')} {typeof current.supervisorSessionId === 'string' ? goalText('Host unconfirmed', '主机未确认') : demandAgentReferenceLabel(current.supervisorSessionId)}</span> : goalText('needs an assigned Supervisor', '待指定负责人')}</p>
      {embedded ? <GoalExecutionResponsibility row={responsibilities.get(`delegation:${row.delegation.operationId}`)} /> : null}
      {row.state === 'changes' ? <>
        <p>{goalText('The original Agent needs to revise this task. Open its conversation to review the feedback. Opening it sends nothing.', '原执行人需要修改任务。打开原会话可查看反馈，不会发送消息。')}</p>
        {row.report ? <details className="goal-delegation__notice"><summary>{goalText('Previous report', '上次报告')}</summary><p className="goal-delegation__summary">{row.report.grounding.summary}</p></details> : null}
      </> : row.report ? <p className="goal-delegation__summary">{row.report.grounding.summary}</p> : null}
      {row.issue && row.issue !== current.delegationObservationIssue ? <details className="goal-delegation__notice">
        <summary>{goalText('Task update unavailable · Check with the original Agent or task owner', '暂时无法读取进展，请联系原执行人或任务负责人')}</summary>
        <p className="goals-service" role="status">{row.issue}</p>
      </details> : null}
      {row.attention?.state === 'confirmed' ? <details className="goal-delegation__notice"><summary>{goalText('Supervisor reminder received', '负责人已收到提醒')}</summary><p>{row.attention.reason} {goalText('The report and human review remain separate.', '报告仍需人工审核。')}</p></details> : row.attention ? <p className="goals-service" role="status">{row.attention.state === 'prepared' ? goalText('Supervisor reminder prepared.', '已准备好给负责人的提醒。') : goalText('Supervisor reminder unknown.', '尚未确认负责人是否收到提醒。')} {row.attention.reason} {goalText('Reminder receipt does not accept this Goal.', '收到提醒不代表目标已验收。')}
        {row.delegation.attention ? <Button type="button" onClick={() => void openAgent(row.delegation.attention!.supervisorAgentSessionId, row.delegation.attention!.hostId)}>{goalText('Open original Supervisor', '打开原负责人的会话')}</Button> : null}
      </p> : null}
      <div className="goal-delegation__actions">
        {row.report && !row.delegation.collection ? <button type="button" className={!embedded || primary && focus?.kind === 'delegation' && focus.operationId === row.delegation.operationId ? 'primary-button' : 'small-button'} disabled={busy.has(row.delegation.operationId)}
          onClick={() => void collect(row.delegation.operationId, row.report!.replyMessageId)}>{busy.has(row.delegation.operationId) ? goalText('Collecting…', '正在收取…') : goalText('Collect report', '收取报告')}</button> : null}
        {row.state === 'collected' && !isHistoricalGoalDelegation(row) ? <button type="button" className={!embedded || primary && focus?.kind === 'delegation' && focus.operationId === row.delegation.operationId ? 'primary-button' : 'small-button'} onClick={() => void review()}>{goalText('Review results', '查看成果')}</button> : null}
        <button type="button" className={embedded && primary && focus?.kind === 'delegation' && focus.operationId === row.delegation.operationId && !['report', 'collected'].includes(row.state) ? 'primary-button' : 'small-button'} title={goalText(`Host ${delegationWorkerHostId(row.delegation)} · Session ${row.delegation.workerAgentSessionId}`, `主机 ${delegationWorkerHostId(row.delegation)} · 会话 ${row.delegation.workerAgentSessionId}`)}
          onClick={() => void openAgent(row.delegation.workerAgentSessionId, delegationWorkerHostId(row.delegation))}>{goalText('Open original Agent', '打开原执行人的会话')}</button>
        <Button type="button" title={goalText(`Host ${row.delegation.hostId} · Session ${row.delegation.ownerAgentSessionId}`, `主机 ${row.delegation.hostId} · 会话 ${row.delegation.ownerAgentSessionId}`)}
          onClick={() => void openAgent(row.delegation.ownerAgentSessionId, row.delegation.hostId)}>{goalText('Open task owner', '打开任务负责人的会话')}</Button>
      </div>
      <GoalRequestReader text={row.delegation.requestText ?? row.delegation.text} details={<>
        <dl><dt>{goalText('Owner Host', '负责人所在主机')}</dt><dd>{row.delegation.hostId}</dd><dt>{goalText('Worker Host', '执行人所在主机')}</dt><dd>{delegationWorkerHostId(row.delegation)}</dd><dt>{goalText('Owner', '负责人')}</dt><dd>{row.delegation.ownerAgentSessionId}</dd>
          <dt>{goalText('Worker', '执行人')}</dt><dd>{row.delegation.workerAgentSessionId}</dd><dt>{goalText('Original Run', '原运行记录')}</dt><dd>{row.delegation.workerRunId}</dd>
          <dt>{goalText('Source message', '原消息')}</dt><dd>{row.delegation.sourceMessageId}</dd><dt>{goalText('Thread', '消息串')}</dt><dd>{row.delegation.threadId}</dd>
          {row.replyMessageId ? <><dt>{goalText('Reply', '回复')}</dt><dd>{row.replyMessageId}</dd></> : null}
          {row.delegation.collection ? <><dt>{goalText('Collected by', '收取人')}</dt><dd>{row.delegation.collection.collector.kind} · {row.delegation.collection.collector.id}</dd>
            <dt>{goalText('Collection', '收取记录')}</dt><dd>{row.delegation.collection.operationId}</dd></> : null}</dl>
        {row.delegation.attention ? <dl><dt>{goalText('Reminder operation', '提醒操作')}</dt><dd>{row.delegation.attention.operationId}</dd>
          <dt>{goalText('Reminder intent', '提醒请求')}</dt><dd>{row.delegation.attention.intentId}</dd><dt>{goalText('Original Supervisor', '原负责人')}</dt><dd>{row.delegation.attention.supervisorAgentSessionId}</dd>
          <dt>{goalText('Supervisor Run', '负责人的运行记录')}</dt><dd>{row.delegation.attention.supervisorRunId}</dd></dl> : null}
        </>}>
        {row.report ? <div className="goal-delegation__checks"><p>{row.report.grounding.summary}</p>
          {row.report.grounding.checks.map(check => <div key={check.criterionId}><strong>{check.criterionId} · {check.outcome}</strong>
            {check.note ? <p>{check.note}</p> : null}<GoalEvidence evidence={check.evidence} criterion={check.criterionId} /></div>)}
        </div> : null}
      </GoalRequestReader>
    </article> }
  })
  const records = [...startRecords, ...delegationRecords]
  const focusedKey = focus?.kind === 'start' || focus?.kind === 'delegation' ? `${focus.kind}:${focus.operationId}` : null
  const others = records.filter(record => record.key !== focusedKey)
  const attentionKeys = new Set([...starts.filter(row => row.state !== 'working').map(row => `start:${row.start.operationId}`), ...rows.filter(row => ['unknown', 'exited', 'question', 'report', 'collected'].includes(row.state)).map(row => `delegation:${row.delegation.operationId}`)])
  const needsAttention = others.filter(record => !record.historical && (attentionKeys.has(record.key) || responsibilities.get(record.key)?.alert)).length
  const single = others.length === 1 ? others[0] : undefined
  const readIssue = issue ?? current.delegationObservationIssue
  const refreshButton = <Button type="button" onClick={() => void refresh()}>{goalText('Refresh reports', '刷新报告')}</Button>
  const recordNodes = embedded ? [
    ...records.filter(record => record.key === focusedKey).map(record => <Fragment key={record.key}>{record.element}</Fragment>),
    ...(others.length ? [<details key="original-executions" className="goal-work-area__records">
      <summary data-goal-other-work data-needs-attention={needsAttention > 0 || undefined}>
        <span className="goal-work-area__history-label"><strong>{single?.title ?? goalText(`${others.length} recorded executions`, `${others.length} 条执行记录`)}</strong>
          {single ? <span>{single.summary}</span> : needsAttention ? <span>{needsAttention} {goalText('to check', '项待核对')}</span> : null}
        </span>
      </summary>
      {others.map(record => <Fragment key={record.key}>{record.element}</Fragment>)}
      {!readIssue ? <div className="goal-work-area__refresh">{refreshButton}</div> : null}
    </details>] : [])
  ] : records.map(record => <Fragment key={record.key}>{record.element}</Fragment>)
  const responsibility = <GoalResponsibilitySummary demand={current} active={active} embedded={embedded} represented={embedded ? represented : undefined} />
  return <>{beforeRecords}{responsibility}{rows.length || starts.length || current.delegationObservationIssue || issue ? <section id={`goal-work-${demand.id}`} tabIndex={-1} className="goal-delegation" aria-label={embedded ? goalText('Original work records', '原执行记录') : goalText('Delegated work', '已委派的任务')}>
    {!embedded ? <div className="goal-delegation__heading"><strong>{goalText('Delegated work', '已委派的任务')}</strong>{records.length ? refreshButton : null}</div> : null}
    {readIssue ? <div className="goals-service" role="status"><span>{readIssue} {goalText('Original Agents, tasks and last confirmed reports are kept.', '已保留原执行人、任务和最近确认的报告。')}</span>{embedded ? refreshButton : null}</div> : null}
    {recordNodes}
    {embedded && !readIssue && !others.length && records.length ? <div className="goal-work-area__refresh">{refreshButton}</div> : null}

  </section> : null}{afterRecords}</>
}

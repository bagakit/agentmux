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
      setIssue('The original report changed. Refresh this Goal before collecting.'); return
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
      setIssue('Collection is unconfirmed. Keep this original report and check its receipt. ' + (error instanceof Error ? error.message : String(error)))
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
  const startRecords = starts.map(row => ({ key: `start:${row.start.operationId}`, title: 'One-time task', summary: row.next, historical: false,
    element: <GoalStartWork key={row.start.operationId} rows={[row]} supervisorSessionId={current.supervisorSessionId} active={active} openAgent={openAgent} review={review} embedded={embedded} responsibilities={embedded ? responsibilities : undefined} focus={focus} primary={primary} /> }))
  const planTitles = new Map(current.plan?.nodes.map(node => [node.id, node.title]))
  const delegationRecords = rows.map(row => {
    const summary = row.previousAttempt ? 'Previous attempt' : row.closedTicket === 'done' ? 'Ticket passed' : row.closedTicket === 'cancelled' ? 'Ticket cancelled' : row.next
    return { key: `delegation:${row.delegation.operationId}`, title: planTitles.get(row.delegation.planNodeId ?? '') ?? 'Delegated task',
    summary, historical: isHistoricalGoalDelegation(row),
    element: <article className="goal-delegation__item" key={row.delegation.operationId} tabIndex={-1} aria-label={summary} data-goal-work-operation={row.delegation.operationId} data-goal-work-kind="delegation" data-goal-attempt={row.previousAttempt ? 'previous' : undefined}>
      {embedded && row.delegation.planNodeId && planTitles.has(row.delegation.planNodeId) ? <p className="goal-work-area__plan-task" data-goal-work-node={row.delegation.planNodeId}>
        Plan task · {planTitles.get(row.delegation.planNodeId)}
      </p> : null}
      <strong data-goal-current-conclusion={focus?.kind === 'delegation' && focus.operationId === row.delegation.operationId ? true : undefined} data-goal-current-source={focus?.kind === 'delegation' && focus.operationId === row.delegation.operationId ? 'delegation' : undefined}>{summary}</strong>
      <p className="goal-delegation__identity">Agent <span><GoalContinuationAgent agentSessionId={row.delegation.workerAgentSessionId} hostId={delegationWorkerHostId(row.delegation)} active={active} size={14} /></span> · Follow-up {current.supervisorSessionId
        ? supervisorHost ? <span><GoalContinuationAgent agentSessionId={current.supervisorSessionId} hostId={supervisorHost} active={active} size={14} /></span>
          : <span title={demandAgentReferenceLabel(current.supervisorSessionId)}>Supervisor reference · {typeof current.supervisorSessionId === 'string' ? 'Host unconfirmed' : demandAgentReferenceLabel(current.supervisorSessionId)}</span> : 'needs an assigned Supervisor'}</p>
      {embedded ? <GoalExecutionResponsibility row={responsibilities.get(`delegation:${row.delegation.operationId}`)} /> : null}
      {row.state === 'changes' ? <>
        <p>The original Agent needs to revise this task. Open its conversation to review the feedback. Opening it sends nothing.</p>
        {row.report ? <details className="goal-delegation__notice"><summary>Previous report</summary><p className="goal-delegation__summary">{row.report.grounding.summary}</p></details> : null}
      </> : row.report ? <p className="goal-delegation__summary">{row.report.grounding.summary}</p> : null}
      {row.issue && row.issue !== current.delegationObservationIssue ? <details className="goal-delegation__notice">
        <summary>Task update unavailable · Check with the original Agent or task owner</summary>
        <p className="goals-service" role="status">{row.issue}</p>
      </details> : null}
      {row.attention?.state === 'confirmed' ? <details className="goal-delegation__notice"><summary>Supervisor reminder received</summary><p>{row.attention.reason} The report and human review remain separate.</p></details> : row.attention ? <p className="goals-service" role="status">Supervisor reminder {row.attention.state === 'prepared' ? 'prepared' : 'unknown'}. {row.attention.reason} Reminder receipt does not accept this Goal.
        {row.delegation.attention ? <Button type="button" onClick={() => void openAgent(row.delegation.attention!.supervisorAgentSessionId, row.delegation.attention!.hostId)}>Open original Supervisor</Button> : null}
      </p> : null}
      <div className="goal-delegation__actions">
        {row.report && !row.delegation.collection ? <button type="button" className={!embedded || primary && focus?.kind === 'delegation' && focus.operationId === row.delegation.operationId ? 'primary-button' : 'small-button'} disabled={busy.has(row.delegation.operationId)}
          onClick={() => void collect(row.delegation.operationId, row.report!.replyMessageId)}>{busy.has(row.delegation.operationId) ? 'Collecting…' : 'Collect report'}</button> : null}
        {row.state === 'collected' && !isHistoricalGoalDelegation(row) ? <button type="button" className={!embedded || primary && focus?.kind === 'delegation' && focus.operationId === row.delegation.operationId ? 'primary-button' : 'small-button'} onClick={() => void review()}>Review results</button> : null}
        <button type="button" className={embedded && primary && focus?.kind === 'delegation' && focus.operationId === row.delegation.operationId && !['report', 'collected'].includes(row.state) ? 'primary-button' : 'small-button'} title={`Host ${delegationWorkerHostId(row.delegation)} · Session ${row.delegation.workerAgentSessionId}`}
          onClick={() => void openAgent(row.delegation.workerAgentSessionId, delegationWorkerHostId(row.delegation))}>Open original Agent</button>
        <Button type="button" title={`Host ${row.delegation.hostId} · Session ${row.delegation.ownerAgentSessionId}`}
          onClick={() => void openAgent(row.delegation.ownerAgentSessionId, row.delegation.hostId)}>Open task owner</Button>
      </div>
      <GoalRequestReader text={row.delegation.requestText ?? row.delegation.text} details={<>
        <dl><dt>Owner Host</dt><dd>{row.delegation.hostId}</dd><dt>Worker Host</dt><dd>{delegationWorkerHostId(row.delegation)}</dd><dt>Owner</dt><dd>{row.delegation.ownerAgentSessionId}</dd>
          <dt>Worker</dt><dd>{row.delegation.workerAgentSessionId}</dd><dt>Original Run</dt><dd>{row.delegation.workerRunId}</dd>
          <dt>Source message</dt><dd>{row.delegation.sourceMessageId}</dd><dt>Thread</dt><dd>{row.delegation.threadId}</dd>
          {row.replyMessageId ? <><dt>Reply</dt><dd>{row.replyMessageId}</dd></> : null}
          {row.delegation.collection ? <><dt>Collected by</dt><dd>{row.delegation.collection.collector.kind} · {row.delegation.collection.collector.id}</dd>
            <dt>Collection</dt><dd>{row.delegation.collection.operationId}</dd></> : null}</dl>
        {row.delegation.attention ? <dl><dt>Reminder operation</dt><dd>{row.delegation.attention.operationId}</dd>
          <dt>Reminder intent</dt><dd>{row.delegation.attention.intentId}</dd><dt>Original Supervisor</dt><dd>{row.delegation.attention.supervisorAgentSessionId}</dd>
          <dt>Supervisor Run</dt><dd>{row.delegation.attention.supervisorRunId}</dd></dl> : null}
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
  const refreshButton = <Button type="button" onClick={() => void refresh()}>Refresh reports</Button>
  const recordNodes = embedded ? [
    ...records.filter(record => record.key === focusedKey).map(record => <Fragment key={record.key}>{record.element}</Fragment>),
    ...(others.length ? [<details key="original-executions" className="goal-work-area__records">
      <summary data-goal-other-work data-needs-attention={needsAttention > 0 || undefined}>
        <span className="goal-work-area__history-label"><strong>{single?.title ?? `${others.length} recorded executions`}</strong>
          {single ? <span>{single.summary}</span> : needsAttention ? <span>{needsAttention} to check</span> : null}
        </span>
      </summary>
      {others.map(record => <Fragment key={record.key}>{record.element}</Fragment>)}
      {!readIssue ? <div className="goal-work-area__refresh">{refreshButton}</div> : null}
    </details>] : [])
  ] : records.map(record => <Fragment key={record.key}>{record.element}</Fragment>)
  const responsibility = <GoalResponsibilitySummary demand={current} active={active} embedded={embedded} represented={embedded ? represented : undefined} />
  return <>{beforeRecords}{responsibility}{rows.length || starts.length || current.delegationObservationIssue || issue ? <section id={`goal-work-${demand.id}`} tabIndex={-1} className="goal-delegation" aria-label={embedded ? 'Original work records' : 'Delegated work'}>
    {!embedded ? <div className="goal-delegation__heading"><strong>Delegated work</strong>{records.length ? refreshButton : null}</div> : null}
    {readIssue ? <div className="goals-service" role="status"><span>{readIssue} Original Agents, tasks and last confirmed reports are kept.</span>{embedded ? refreshButton : null}</div> : null}
    {recordNodes}
    {embedded && !readIssue && !others.length && records.length ? <div className="goal-work-area__refresh">{refreshButton}</div> : null}

  </section> : null}{afterRecords}</>
}

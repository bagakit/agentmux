import { goalText } from '../lib/goal-text'
import { Button } from '@agentmux/client-ui/components/Button'
import { goalRequestFirstDestination, useGoalAgentName } from '../lib/goal-discussion-recipient'
import { useRef, useState } from 'react'
import type { DemandRecord } from '../lib/global-demand-board'
import { api } from '../lib/api'
import { applyGoalDelegationResult, beginGoalDelegationRead, refreshGoalDelegations } from '../lib/goal-delegation-work'
import { useAppStore } from '../store'
import { GoalAgentPicker, type GoalRelationSave } from './GoalAgentPicker'
import { bindAgentConversationFloatingTarget, readPmoTeamsTopicFloatingState, requestAgentConversationFloatingOpen, setAgentConversationFloatingMessage } from '../lib/pmo-teams-topic-floating'
import { goalSupervisorHostWitnesses } from '@agentmux/demand/relations'

async function operation(kind: string, original: readonly unknown[]): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([kind, ...original])))
  return kind + '-' + Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
}
const labels = {
  get prepared() { return goalText('Inspection saved · Awaiting input', '巡查已保存，等待发送') },
  get delivered() { return goalText('Delivered · Awaiting inspection', '已送达，等待巡查') },
  get unknown() { return goalText('Original input unconfirmed', '原输入未确认') },
  get missing() { return goalText('Saved · Not delivered', '已保存，尚未送达') },
  get stale() { return goalText('Inspection scope changed', '巡查范围已变更') },
  get reported() { return goalText('Inspection recorded', '已记录巡查') },
  get planned() { return goalText('Plan saved', '计划已保存') }
}

/** One explicit action targets the original business owner; navigation and input are separate. */
export function GoalPatrolControl({ demand, compact = false, embedded = false, primary }: { demand: DemandRecord; compact?: boolean; embedded?: boolean; primary?: boolean | undefined }) {
  const [busy, setBusy] = useState(false), [issue, setIssue] = useState<string | null>(null)
  const [supervisorGoalId, setSupervisorGoalId] = useState<string | null>(null)
  const flight = useRef(false), scope = useRef(demand.id); scope.current = demand.id
  const patrol = demand.patrols?.filter(item => item.purpose === undefined).at(-1), observed = patrol && demand.patrolObservations?.find(item => item.operationId === patrol.operationId)
  const pending = Boolean(patrol && !patrol.report && observed?.state !== 'stale')
  const advancing = patrol?.executions.length === 0
  const checkOriginal = advancing ? goalText('Check original request', '核对原请求') : goalText('Check original inspection', '核对原巡查')
  const readLabel = advancing ? goalText('Read request', '查看请求') : goalText('Read inspection', '查看巡查')
  const manager = demand.responsibility?.supervisor, attempt = patrol?.attempts.at(-1)
  const targetSessionId = pending ? attempt?.target.agentSessionId ?? patrol?.supervisorAgentSessionId ?? null : typeof demand.supervisorSessionId === 'string' ? demand.supervisorSessionId : demand.supervisorSessionId ? null : manager?.agentSessionId ?? null
  const supervisorHosts = goalSupervisorHostWitnesses(demand)
  const targetHostId = pending ? attempt?.target.hostId : (manager?.agentSessionId === targetSessionId ? manager.hostId : undefined) ??
    (targetSessionId === demand.supervisorSessionId && supervisorHosts.length === 1 ? supervisorHosts[0] : undefined)
  const targetName = useGoalAgentName(targetSessionId, targetHostId)
  const firstDestination = goalRequestFirstDestination(demand, pending ? patrol : undefined)
  const firstName = useGoalAgentName(firstDestination?.agentSessionId, firstDestination?.hostId)
  const firstHostName = useAppStore(state => firstDestination ? state.config?.hosts.find(host => host.id === firstDestination.hostId)?.label ?? firstDestination.hostId : null)
  const latestReport = [...demand.patrols ?? []].reverse().find(item => item.purpose === undefined && item.report)
  const entryContext = { kind: 'goal-patrol' as const, goalId: demand.id, scope: demand.responsibility?.scope ?? null,
    afterReportOperationId: latestReport?.report?.operationId ?? null }
  const attention = demand.responsibility?.executions.some(row => row.alert !== null) || Boolean(demand.responsibility?.executions.length && manager && !['available', 'busy'].includes(manager.state))
  if (!attention && !patrol) return null
  function setEntryMessage(entry: number, message?: string) {
    const floating = readPmoTeamsTopicFloatingState()
    if (floating?.conversationEntry === entry) setAgentConversationFloatingMessage(floating.agentTarget?.agentSessionId ?? null, message, entry)
  }
  function bindOriginalTarget(entry: number, original: typeof patrol) {
    const target = original?.attempts.at(-1)?.target
    if (target) bindAgentConversationFloatingTarget(entry, target.agentSessionId, target.hostId)
  }
  async function readOriginal(entry: number) {
    await refreshGoalDelegations(demand.id)
    bindOriginalTarget(entry, useAppStore.getState().demands[demand.id]?.patrols?.find(item => item.operationId === patrol?.operationId))
  }
  async function run(action: () => Promise<void>, expectedEntry?: number) {
    if (flight.current) return
    flight.current = true; const goalId = demand.id; setBusy(true); setIssue(null)
    try { await action() }
    catch (e) { const message = (e instanceof Error ? e.message : String(e)) + ' 原请求与工作保留；读取原巡查核对。'
      if (expectedEntry !== undefined) setEntryMessage(expectedEntry, message)
      if (scope.current === goalId) setIssue(message) }
    finally { flight.current = false; if (scope.current === goalId) setBusy(false); void refreshGoalDelegations(goalId) }
  }
  async function request(expectedEntry: number) {
    const goalId = demand.id, basis = demand.responsibility?.scope
    if (!basis) { const message = '执行责任依据尚未确认，尚未提交巡查；正在读取原执行责任，请核对后再试。'; setIssue(message); setEntryMessage(expectedEntry, message); return }
    const operationId = await operation('goal-patrol-request', [goalId, basis, patrol?.report?.operationId ?? null]), cut = beginGoalDelegationRead()
    const result = await api.demands.delegation('goal.patrol', { goalId, operationId })
    applyGoalDelegationResult(result, cut)
    const saved = result.patrols?.find(item => item.purpose === undefined && item.operationId === operationId) ?? result.patrols?.find(item => item.purpose === undefined && !item.report && item.expectedScope === basis)
    bindOriginalTarget(expectedEntry, saved)
    // This click explicitly starts work. Only an authoritative ended original Run
    // may use the existing same-Session Core recovery, and only never-attempted input continues.
    if (manager?.state === 'ended' && saved?.supervisorAgentSessionId === targetSessionId && !saved.report && !saved.attempts.some(item => item.attemptedAt)) {
      const state = useAppStore.getState(), originals = targetHostId && manager.hostId === targetHostId && manager.runId ? state.sessions.filter(session => session.kind === 'agent' && session.control.agentSessionId === targetSessionId &&
        session.hostId === targetHostId && session.control.hostId === targetHostId && session.control.run.runId === manager.runId) : []
      const original = originals.length === 1 ? originals[0] : undefined
      if (!original || original.kind !== 'agent') { setEntryMessage(expectedEntry, goalText('The original owner exited. Recovery details are unconfirmed. Open the original conversation to continue the saved inspection.', '原负责人已退出，尚未确认恢复信息。已保留请求和工作区，请打开原会话继续巡查。')); return }
      setEntryMessage(expectedEntry, goalText('The original owner exited. Core is restoring the same conversation. The inspection has not been sent.', '原负责人已退出，Core 正在恢复原会话。尚未发送巡查请求。'))
      const recoveryId = await operation('goal-patrol-resume', [goalId, saved.operationId, original.control.run.runId])
      const recovered = await state.recoverSession(original.id, recoveryId, { preserveView: true })
      if (!recovered || recovered.kind !== 'agent' || recovered.control.agentSessionId !== targetSessionId || recovered.control.hostId !== original.control.hostId ||
        recovered.processState !== 'running' || recovered.control.run.runId === original.control.run.runId) {
        setEntryMessage(expectedEntry, goalText('Recovery is unconfirmed. The request and workspace are retained. Check recovery before continuing. No input was resent.', '原会话恢复情况未确认。已保留原请求和工作区，未重发输入。请核对恢复状态后继续。')); return
      }
      const continuationId = await operation('goal-patrol-continue', [goalId, saved.operationId, recovered.control.run.runId]), continuationCut = beginGoalDelegationRead()
      applyGoalDelegationResult(await api.demands.delegation('goal.patrol.continue', { goalId, patrolOperationId: saved.operationId,
        operationId: continuationId, expectedRunId: recovered.control.run.runId }), continuationCut)
    }
    setEntryMessage(expectedEntry)
  }
  async function continueOriginal() {
    if (!patrol || !manager?.runId || manager.agentSessionId !== patrol.supervisorAgentSessionId || manager.agentSessionId !== targetSessionId || !targetHostId || manager.hostId !== targetHostId) return
    const operationId = await operation('goal-patrol-continue', [demand.id, patrol.operationId, manager.runId]), cut = beginGoalDelegationRead()
    applyGoalDelegationResult(await api.demands.delegation('goal.patrol.continue', { goalId: demand.id, patrolOperationId: patrol.operationId, operationId, expectedRunId: manager.runId }), cut)
  }
  async function sendFirstDestination(entry: number) {
    if (!patrol || !firstDestination) return
    const operationId = await operation('goal-patrol-continue', [demand.id, patrol.operationId, firstDestination.runId]), cut = beginGoalDelegationRead()
    const result = await api.demands.delegation('goal.patrol.continue', { goalId: demand.id, patrolOperationId: patrol.operationId, operationId, expectedRunId: firstDestination.runId })
    applyGoalDelegationResult(result, cut)
    bindOriginalTarget(entry, result.patrols?.find(item => item.operationId === patrol.operationId))
  }
  const saveSupervisor: GoalRelationSave = async (patch, expectedUpdatedAt) => {
    await useAppStore.getState().updateDemand(demand.id, patch, undefined, expectedUpdatedAt)
    return true
  }
  const needsSupervisor = !manager || !['available', 'busy'].includes(manager.state)
  const canContinue = pending && patrol?.supervisorAgentSessionId && manager?.agentSessionId === patrol.supervisorAgentSessionId && manager.agentSessionId === targetSessionId && manager.runId &&
    targetHostId && manager.hostId === targetHostId && manager.state !== 'ended' && manager.state !== 'unknown' && !patrol.attempts.some(a => a.attemptedAt) && (!attempt || attempt.target.runId !== manager.runId)
  const openConversation = targetSessionId ? <Button type="button" onClick={() => requestAgentConversationFloatingOpen(targetHostId ? targetSessionId : null, targetHostId,
    targetHostId ? undefined : goalText('The original Supervisor destination is unconfirmed. Check the retained inspection to read its destination.', '尚未确认原负责人的接收位置，请核对保留的巡查记录。'), undefined, entryContext)}>{targetName ? goalText(`Open ${targetName} conversation`, `打开 ${targetName} 的会话`) : goalText('Open owner conversation', '打开负责人的会话')}</Button> : null
  const feedback = observed ? <p className="goal-patrol__feedback" role="status"><strong data-goal-current-conclusion={primary ? true : undefined} data-goal-current-source={primary ? 'patrol' : undefined}>{advancing && observed.state === 'delivered' ? goalText('Delivered · Supervisor to advance', '已送达，待负责人推进') : labels[observed.state]}</strong>{!compact || !['delivered', 'reported'].includes(observed.state) ? <span>{observed.reason}</span> : null}</p> : null
  return <div className={`goal-patrol${compact ? ' goal-patrol--compact' : ''}`} aria-label="PMO 巡查"
    data-goal-work-kind={embedded && patrol ? 'patrol' : undefined} data-goal-work-operation={embedded ? patrol?.operationId : undefined}
    tabIndex={embedded && patrol ? -1 : undefined} onClick={event => event.stopPropagation()}>
    {embedded ? feedback : null}
    <div className="goal-patrol__actions">
      <button type="button" className={(primary ?? !pending) && !needsSupervisor && !firstDestination ? 'primary-button' : 'small-button'} aria-busy={busy}
        aria-label={pending ? checkOriginal : targetName ? goalText(`Request inspection from ${targetName}`, `请 ${targetName} 巡查`) : goalText('Request owner inspection', '请负责人巡查')} onClick={() => {
        const entry = requestAgentConversationFloatingOpen(targetHostId ? targetSessionId : null, targetHostId,
          pending ? observed?.reason ?? '原巡查请求已保存；正在读取原回执。' : '正在请求原 PMO 巡查；实际工作状态以原 Agent 为准。', undefined, entryContext)
        void run(pending ? () => readOriginal(entry) : () => request(entry), entry)
      }}>{busy ? goalText('Checking original request…', '正在核对原请求…') : pending ? checkOriginal : targetName ? goalText(`Request inspection from ${targetName}`, `请 ${targetName} 巡查`) : goalText('Request owner inspection', '请负责人巡查')}</button>
      {!compact && !embedded && patrol ? <Button type="button" disabled={busy} onClick={() => void run(() => refreshGoalDelegations(demand.id))}>{readLabel}</Button> : null}
      {canContinue ? <Button type="button" disabled={busy} onClick={() => void run(continueOriginal)}>{goalText('Continue original inspection', '继续原巡查')}</Button> : null}
      {!embedded && (!compact || needsSupervisor) ? openConversation : null}
      {needsSupervisor && !embedded ? <button type="button" className={primary && !firstDestination ? 'primary-button' : 'small-button'} onClick={() => setSupervisorGoalId(demand.id)}>{goalText('Choose Supervisor', '选择负责人')}</button> : null}
    </div>
    {firstDestination ? <div className="goals-inline-actions">
      <button type="button" className={primary ? 'primary-button' : 'small-button'} disabled={busy} onClick={() => {
        const entry = requestAgentConversationFloatingOpen(null, undefined, goalText('Confirming this inspection’s first Supervisor destination.', '正在确认首次接收这次巡查的负责人。'), undefined, entryContext)
        void run(() => sendFirstDestination(entry), entry)
      }}>{goalText('Send first inspection', '首次发送巡查请求')}</button>
      <span className="goals-caption" title={goalText(`Host ${firstDestination.hostId} · Session ${firstDestination.agentSessionId} · Run ${firstDestination.runId}`, `主机 ${firstDestination.hostId} · 会话 ${firstDestination.agentSessionId} · 运行记录 ${firstDestination.runId}`)}>{goalText(
        `First send to ${firstName ?? 'the current Supervisor'} on ${firstHostName}.`,
        `首次将发给 ${firstHostName} 上的${firstName ?? '当前负责人'}。`)}</span>
    </div> : null}
    {!embedded ? feedback : null}
    {!embedded && observed?.state === 'missing' ? <p className="goal-patrol__feedback">{goalText('The original PMO is unconfirmed. Restore it to continue the inspection, or choose a Supervisor. Choosing does not send a request.', '原 PMO 尚未确认，巡查尚未开始。请恢复原 PMO 后继续巡查，或另选负责人。选择后不会自动发送。')}</p> : null}
    {!embedded && manager?.state === 'ended' ? <p className="goal-patrol__feedback">{goalText('The original owner exited. Open the original PMO to restore its conversation, then continue or report the inspection.', '原负责人已退出。请打开原 PMO 恢复同一会话，再继续巡查或报告实际结果。')}</p> : null}
    {patrol?.report ? <p className="goal-patrol__feedback"><span className="goal-patrol__report-summary">{patrol.report.summary}</span><span>{goalText('Next:', '下一步')} {patrol.report.nextOwner.agentSessionId ?? patrol.report.nextOwner.kind} · {patrol.report.nextOwner.action}</span></p> : null}
    {issue ? <p className="goal-patrol__feedback" role="status">{issue}</p> : null}
    {supervisorGoalId === demand.id ? <GoalAgentPicker key={demand.id} demand={demand} role="supervisor" onSave={saveSupervisor} onClose={() => setSupervisorGoalId(null)} /> : null}
    {patrol || embedded || compact && targetSessionId && !needsSupervisor ? <details className="goal-patrol__source"><summary>{advancing ? compact ? goalText('Request details', '请求详情') : goalText('Original request and input', '原请求与输入') : compact ? goalText('Inspection details', '巡查详情') : goalText('Original inspection and input', '原巡查与输入')}</summary>
      {embedded ? <><div className="goal-patrol__secondary">{openConversation}</div>{manager ? <p>{goalText('Supervisor:', '负责人')} {manager.agentSessionId ?? goalText('Unassigned', '未指定')} · {manager.state}. {manager.reason}</p> : null}{observed?.state === 'missing' ? <p>{goalText('The original inspection has not started. Restore its original Supervisor or explicitly choose a Supervisor; selection never sends input.', '原巡查尚未开始。请恢复原负责人或选择负责人。选择后不会自动发送。')}</p> : null}</> : null}
      {compact ? <div className="goal-patrol__secondary">
        {patrol ? <Button type="button" disabled={busy} onClick={() => void run(() => refreshGoalDelegations(demand.id))}>{readLabel}</Button> : null}
        {!needsSupervisor ? openConversation : null}
      </div> : null}
      {patrol ? <dl><dt>{goalText('Request operation', '请求操作')}</dt><dd>{patrol.operationId}</dd>
      {patrol.attempts.map(a => <div key={a.operationId}><dt>{goalText('Original input', '原输入')}</dt><dd>{a.operationId}</dd><dt>{goalText('PMO Host / Session / Run', 'PMO 主机 / 会话 / 运行记录')}</dt><dd>{a.target.hostId} / {a.target.agentSessionId} / {a.target.runId}</dd><dt>{goalText('Attempt', '尝试')}</dt><dd>{a.attemptedAt ? goalText('Attempted · Inspect only', '已尝试，仅核对') : a.supersededAt ? goalText('Explicit continuation · Original reference kept', '经确认继续，已保留原引用') : goalText('Not attempted', '尚未尝试')}</dd></div>)}
      {patrol.report ? <><dt>{goalText('Reporting Run', '提交报告的运行记录')}</dt><dd>{patrol.report.reportingRunId}</dd><dt>{goalText('Business update', '进展更新')}</dt><dd>{patrol.report.applied ? goalText('Applied · Human acceptance is separate', '已应用，仍需人工验收') : goalText('History only · Current work was not overwritten', '仅记入历史，未覆盖当前工作')}</dd></> : null}</dl> : null}
    </details> : null}
  </div>
}

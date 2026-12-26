import { goalText } from '../lib/goal-text'
import { useEffect, useRef, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import type { DemandProjection } from '../lib/global-demand-board'
import { useAppStore, retainGoalPlanRequest } from '../store'
import { goalDiscussionRequestKey } from '../lib/goal-discussion-request'
import { goalRequestFirstDestination, useGoalAgentPresentation } from '../lib/goal-discussion-recipient'
import { api } from '../lib/api'
import { applyGoalDelegationResult, beginGoalDelegationRead, refreshGoalDelegations } from '../lib/goal-delegation-work'
import { bindAgentConversationFloatingTarget, readPmoTeamsTopicFloatingState, requestAgentConversationFloatingOpen, setAgentConversationFloatingMessage } from '../lib/pmo-teams-topic-floating'
import { deriveObjectId, mintObjectId } from '@agentmux/core/object-id'
import { GoalAgentPicker, type GoalRelationSave } from './GoalAgentPicker'
import { goalSupervisorHostWitnesses } from '@agentmux/demand/relations'

type Goal = DemandProjection
const labels = {
  get prepared() { return goalText('Planning request saved', '计划请求已保存') },
  get delivered() { return goalText('Delivered · waiting for a saved plan', '已送达，等待保存计划') },
  get missing() { return goalText('Planning request saved · Supervisor unavailable', '计划请求已保存 · 负责人不可用') },
  get unknown() { return goalText('Planning input unconfirmed', '计划请求是否送达尚未确认') },
  get stale() { return goalText('Original planning request needs attention', '原计划请求需要处理') },
  get planned() { return goalText('Plan saved', '计划已保存') },
  get reported() { return goalText('Original request recorded', '原请求已记录') }
}

/** The original Host request is delivery truth; the native user document keeps only the person's action reference. */
export function GoalPlanRequest({ demand, onRequest, onChooseSupervisor, pending, busy }: { demand: Goal; onRequest(): void; onChooseSupervisor?: (() => void) | undefined; pending: boolean; busy: boolean }) {
  const split = !demand.plan?.nodes.length
  const retained = useAppStore(state => state.goalDiscussionRequests?.[goalDiscussionRequestKey(demand.id, 'plan')])
  const [choose, setChoose] = useState(false), [issue, setIssue] = useState<string | null>(null), [working, setWorking] = useState(false)
  // Only this picker can know its freshly minted reference has never reached the Host.
  const [unsentSelection, setUnsentSelection] = useState<string | null>(null)
  const flight = useRef(false)
  const requests = (demand.patrols ?? []).filter(item => item.purpose === 'plan')
  const original = requests.find(item => item.operationId === retained?.requestId || item.requestOperationIds?.includes(retained?.requestId ?? '')) ?? requests.at(-1)
  const observed = original && demand.patrolObservations?.find(item => item.operationId === original.operationId)
  const pendingRead = original ? observed?.state !== 'planned' : Boolean(retained)
  const attempt = original?.attempts.at(-1), target = attempt?.target.agentSessionId ?? original?.supervisorAgentSessionId ?? demand.supervisorSessionId
  const supervisorHosts = goalSupervisorHostWitnesses(demand), currentHostId = supervisorHosts.length === 1 ? supervisorHosts[0] : undefined
  const targetHostId = original ? attempt?.target.hostId : currentHostId
  const presentation = useGoalAgentPresentation(target, targetHostId)
  const currentPresentation = useGoalAgentPresentation(demand.supervisorSessionId, currentHostId)
  const firstDestination = goalRequestFirstDestination(demand, original)
  const firstPresentation = useGoalAgentPresentation(firstDestination?.agentSessionId, firstDestination?.hostId)
  const firstHostName = useAppStore(state => firstDestination ? state.config?.hosts.find(host => host.id === firstDestination.hostId)?.label ?? firstDestination.hostId : null)
  const currentRun = presentation.runId
  useEffect(() => {
    if (!original) return
    void refreshGoalDelegations(demand.id)
    return api.demands.onChanged(ids => { if (ids.includes(demand.id)) void refreshGoalDelegations(demand.id) })
  }, [demand.id, original?.operationId])
  async function run(action: () => Promise<unknown>) {
    if (flight.current) return
    flight.current = true; setWorking(true); setIssue(null)
    try { await action() } catch (error) { setIssue(error instanceof Error ? error.message : String(error)) }
    finally { flight.current = false; setWorking(false) }
  }
  const saveSupervisor: GoalRelationSave = async (patch, expectedUpdatedAt) => {
    await useAppStore.getState().updateDemand(demand.id, patch, undefined, expectedUpdatedAt)
    return true
  }
  const chooseSupervisor = () => void run(async () => {
    const key = goalDiscussionRequestKey(demand.id, 'plan'), previous = useAppStore.getState().goalDiscussionRequests[key]
    await retainGoalPlanRequest(demand.id)
    if (!previous) setUnsentSelection(useAppStore.getState().goalDiscussionRequests[key]!.requestId)
    if (onChooseSupervisor) onChooseSupervisor()
    else setChoose(true)
  })
  const canContinue = original && original.supervisorAgentSessionId === demand.supervisorSessionId && !original.attempts.some(item => item.attemptedAt) &&
    currentRun && (!attempt || attempt.target.runId !== currentRun)
  const newRequest = original && observed?.state === 'stale' || retained && !original
  async function sendFirstDestination() {
    if (!original || !firstDestination) return
    const entry = requestAgentConversationFloatingOpen(null, undefined, goalText('Confirming this planning request’s first Supervisor destination.', '正在确认首次接收此计划请求的负责人。'))
    try {
      const cut = beginGoalDelegationRead()
      const result = await api.demands.delegation('goal.patrol.continue', { goalId: demand.id, patrolOperationId: original.operationId,
        operationId: deriveObjectId('goal-plan-first-destination', JSON.stringify([demand.id, original.operationId, firstDestination.hostId, firstDestination.agentSessionId, firstDestination.runId])), expectedRunId: firstDestination.runId })
      applyGoalDelegationResult(result, cut)
      const target = result.patrols?.find(item => item.operationId === original.operationId)?.attempts.at(-1)?.target
      if (target) bindAgentConversationFloatingTarget(entry, target.agentSessionId, target.hostId)
    } catch (error) {
      const floating = readPmoTeamsTopicFloatingState()
      if (floating?.conversationEntry === entry) setAgentConversationFloatingMessage(floating.agentTarget?.agentSessionId ?? null, error instanceof Error ? error.message : String(error), entry)
      throw error
    }
  }
  const controls = <>
    {!demand.supervisorSessionId ? <>
      <Button type="button" data-goal-plan-request={original ? undefined : true} disabled={working} onClick={chooseSupervisor}>{split ? goalText('Choose Supervisor to split work', '选择负责人拆分任务') : goalText('Choose Supervisor to revise plan', '选择负责人修订计划')}</Button>
    </> : null}
    {demand.supervisorSessionId && typeof demand.supervisorSessionId !== 'string' && !original ? <p className="goals-service" role="status">{goalText(`Supervisor ${currentPresentation.name} is retained. Planning requires its original current execution access.`, `已保留负责人 ${currentPresentation.name}。制定计划需要原会话当前的执行权限。`)}</p> : null}
    {typeof demand.supervisorSessionId === 'string' || original ? <div className="goals-inline-actions">
      <Button type="button" data-goal-plan-request disabled={pending || busy || working} onClick={() => { setUnsentSelection(null); onRequest() }}>
        {pending ? goalText(`Preparing request to ${presentation.name ?? 'Supervisor'}…`, `正在准备发给${presentation.name ?? '负责人'}的请求…`) : original ? goalText(`Check request to ${presentation.name ?? 'original Supervisor'}`, `核对发给${presentation.name ?? '原负责人'}的请求`)
          : retained && retained.requestId !== unsentSelection ? goalText(`Check request to ${currentPresentation.name ?? 'Supervisor'}`, `核对发给${currentPresentation.name ?? '负责人'}的请求`) : goalText(`Ask ${currentPresentation.name ?? 'Supervisor'} to ${split ? 'split work' : 'revise plan'}`, `请${currentPresentation.name ?? '负责人'}${split ? '拆分任务' : '修订计划'}`)}
      </Button>
      {newRequest && typeof demand.supervisorSessionId === 'string' ? <Button type="button" disabled={working || pending} onClick={() => void run(async () => {
        await useAppStore.getState().requestDemandPmoTask(demand.id, 'plan', { newRequest: true })
      })}>{goalText(`New request to ${currentPresentation.name ?? 'current Supervisor'}`, `向${currentPresentation.name ?? '当前负责人'}发送新请求`)}</Button> : null}
      {typeof target === 'string' ? <Button type="button" onClick={() => requestAgentConversationFloatingOpen(targetHostId ? target : null,
        targetHostId, targetHostId === undefined ? goalText('The original Supervisor destination is unconfirmed. Check the retained request to read its destination.', '尚未确认原负责人所在的位置。请核对已保留的请求，查看接收方。') : undefined)}>
        {goalText(`Open ${presentation.name ?? 'Supervisor'} conversation`, `打开与${presentation.name ?? '负责人'}的对话`)}</Button> : null}
      {canContinue ? <Button type="button" disabled={working} onClick={() => void run(async () => {
        const cut = beginGoalDelegationRead()
        applyGoalDelegationResult(await api.demands.delegation('goal.patrol.continue', { goalId: demand.id, patrolOperationId: original.operationId,
          operationId: mintObjectId(), expectedRunId: currentRun }), cut)
      })}>{goalText('Continue original planning request', '继续原计划请求')}</Button> : null}
    </div> : null}
    {firstDestination ? <div className="goals-inline-actions">
      <Button type="button" disabled={working || pending || busy} onClick={() => void run(sendFirstDestination)}>{goalText('Send planning request', '发送计划请求')}</Button>
      <span className="goals-caption" title={goalText(`Host ${firstDestination.hostId} · Session ${firstDestination.agentSessionId} · Run ${firstDestination.runId}`, `主机 ${firstDestination.hostId} · 会话 ${firstDestination.agentSessionId} · 运行 ${firstDestination.runId}`)}>{goalText(`First send to ${firstPresentation.name ?? 'the current Supervisor'} on ${firstHostName}.`, `首次发送给 ${firstHostName} 上的${firstPresentation.name ?? '当前负责人'}。`)}</span>
    </div> : null}
    {observed ? firstDestination ? <>
      <p className="goals-caption" role="status"><strong>{goalText('Planning request saved · Not sent yet', '计划请求已保存 · 尚未发送')}</strong></p>
      <details><summary>{goalText('Original request observation', '原请求的观察记录')}</summary><p className="goals-caption">{observed.reason}</p></details>
    </> : <p className="goals-service" role="status"><strong>{labels[observed.state]}</strong><span>{observed.reason}</span></p>
      : original ? <p className="goals-caption" role="status">{goalText('Planning request saved. Reading its original input receipt…', '计划请求已保存。正在读取原输入回执…')}</p>
      : retained ? <p className="goals-caption" role="status">{goalText('Your planning request is retained.', '已保留计划请求。')} {demand.supervisorSessionId ? goalText('Check the original request before sending again.', '请先核对原请求再重新发送。') : goalText('Choose a Supervisor, then explicitly send it.', '请选择负责人，再手动发送。')}</p> : null}
    {issue ? <p className="goals-service" role="status">{issue} {goalText('Your original request and work are retained.', '已保留原请求及已有工作。')}</p> : null}
    {choose ? <GoalAgentPicker demand={demand} role="supervisor" onSave={saveSupervisor} onClose={() => setChoose(false)} /> : null}
  </>
  return <div className="goal-plan__request" data-goal-plan-request-feedback>
    {split ? controls : <details open={Boolean(pendingRead || pending || choose || issue) || undefined}>
      <summary>{goalText('Plan actions', '计划操作')}</summary>{controls}
    </details>}
  </div>
}

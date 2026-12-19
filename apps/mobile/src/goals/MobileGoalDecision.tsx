import { useId, useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import dialogueArt from '@agentmux/client-ui/brand/illustrations/goals/demand-dialogue.png'
import type { AgentMuxRpcGoal } from '@agentmux/core'
import type { AgentMuxHostedClient } from '@agentmux/core/hosted'
import { randomClientRequestId } from '@agentmux/core/relay-hosted'
import { pendingGoalDecision, type GoalDecisionRequest } from '@agentmux/demand/goals'
import { getDeviceWorkface, type GoalAnswerIntent } from '../recovery/device-workface'
import { sameMobileGoalDraftScope, type MobileGoalDraftScope } from '../recovery/goal-drafts'
import { useMobileWebUpdateSafetyOwner } from '../mobile-web/update-safety'
import { answerBelongsToGoal, goalOwnerParams, matchesGoalOwner } from './goal-intents'
import { mobileGoalDecisionState } from './presentation'
import { mobileGoalDraftSource } from './useGoalDraft'

export type MobileGoalDecisionCheck = {
  checked: string | undefined
  onChecked(goalId: string, operationId?: string): void
}

type DecisionProps = MobileGoalDecisionCheck & {
  goal: AgentMuxRpcGoal
  request: GoalDecisionRequest
  client: AgentMuxHostedClient | null
  connected: boolean
  factScope: MobileGoalDraftScope | null
  answers: GoalAnswerIntent[]
  updated(goal: AgentMuxRpcGoal, fields: Array<keyof AgentMuxRpcGoal>): void
  refresh(): void
}

export async function reconcileGoalAnswers(goal: AgentMuxRpcGoal, scope: MobileGoalDraftScope, recordId: string | null, ownerInstanceId: string) {
  const owner = getDeviceWorkface()
  if (owner.recordIdentity() !== recordId || !goal.decisionRequests?.length) return
  for (const intent of owner.snapshotGoalAnswers(scope, goal.id)) {
    if (!answerBelongsToGoal(intent, goal, ownerInstanceId) || owner.goalIntentRunning(intent.operationId)) continue
    const resolution = goal.decisionRequests.find(item => item.id === intent.decisionId)?.resolution
    if (!resolution) continue
    if (resolution.kind === 'answer' && resolution.operationId === intent.operationId && resolution.optionId !== intent.optionId)
      throw new Error('保存的选择与这次提交不一致，请在原来的 Mac 上核对。')
    await owner.settleGoalIntent(intent, 'confirmed', recordId, intent)
  }
}

export function MobileGoalDecision({ goal: original, request, client, connected, factScope, answers, checked, onChecked, updated, refresh }: DecisionProps) {
  const { id: goalId, address } = original
  const group = useId()
  const owner = getDeviceWorkface()
  const identity = owner.snapshotIdentity()
  const { recordId, host } = identity
  const fingerprint = host?.deviceKeyFingerprint ?? null
  const instance = !address && answers.length ? mobileGoalDraftSource(client, owner, identity)?.ownerInstanceId : undefined
  const retained = answers.find(intent => answerBelongsToGoal(intent, original, instance))
  const missingOwner = !retained && answers.some(intent => !address || !intent.namespace)
  const [selected, setSelected] = useState<string>()
  const [unsaved, setUnsaved] = useState<GoalAnswerIntent>()
  const [activity, setActivity] = useState<'sending' | 'checking'>()
  const [issue, setIssue] = useState('')
  const retrySave = unsaved && (!retained || retained.operationId === unsaved.operationId) ? unsaved : undefined
  const originalInstance = (retrySave ?? retained)?.ownerInstanceId
  const choice = retained?.optionId ?? retrySave?.optionId ?? selected
  useMobileWebUpdateSafetyOwner(() => retrySave ? '决定还没存到本机，请先保全原选择。' : null)
  const inFlight = useRef(false)
  const mounted = useRef(false)
  const currentClient = useRef(client)
  currentClient.current = client
  useLayoutEffect(() => {
    mounted.current = true
    return () => { mounted.current = false; onChecked(goalId) }
  }, [goalId, onChecked])
  const source = () => {
    const identity = owner.snapshotIdentity()
    const current = mobileGoalDraftSource(client, owner, identity)
    return !missingOwner && connected && client === currentClient.current && client?.forwardRpc && current && factScope &&
      recordId === identity.recordId && fingerprint === (identity.host?.deviceKeyFingerprint ?? null) &&
      (!address || address.runtimeId === current.scope.runtimeId) &&
      (!originalInstance || originalInstance === current.ownerInstanceId) &&
      sameMobileGoalDraftScope(current.scope, factScope) ? current : null
  }
  const available = Boolean(source())
  const sending = activity === 'sending' || !!retained && owner.goalIntentRunning(retained.operationId)
  const busy = sending || activity === 'checking'
  const { retry, heading: status } = mobileGoalDecisionState(retained?.operationId, checked)
  const checking = retained && !retrySave && !retry && !sending
  const heading = sending ? '正在提交决定' : retrySave ? '决定未保存' : status
  async function submit() {
    if (inFlight.current || busy || !choice) return
    const current = source()
    if (!client?.forwardRpc || !current) {
      setIssue('连接已变化，决定没有发送。')
      return
    }
    const target = { runtimeId: current.scope.runtimeId, ownerInstanceId: current.ownerInstanceId }
    inFlight.current = true
    setActivity(checking ? 'checking' : 'sending')
    setIssue('')
    onChecked(goalId)
    let attempt: GoalAnswerIntent | undefined
    let stored = false
    let dispatched = false
    try {
      if (checking && retained) {
        const { goal } = await client.forwardRpc('goal.inspect', { goalId, ...goalOwnerParams(address) }, undefined, target)
        if (!mounted.current) return
        if (!goal || !answerBelongsToGoal(retained, goal, target.ownerInstanceId) || source()?.ownerInstanceId !== target.ownerInstanceId)
          throw new Error('未能在原来的 Mac 上核对这个目标。')
        const original = goal.decisionRequests?.find(item => item.id === retained.decisionId)
        if (!original || !original.options.some(option => option.id === retained.optionId)) throw new Error('没有读到原问题和选择，请再次核对。')
        await reconcileGoalAnswers(goal, current.scope, recordId, target.ownerInstanceId)
        if (!mounted.current || source()?.ownerInstanceId !== target.ownerInstanceId) return
        updated(goal, ['decisionRequests', 'patrols'])
        if (pendingGoalDecision(goal)?.id === retained.decisionId) onChecked(goalId, retained.operationId)
        return
      }
      const intent: GoalAnswerIntent = retrySave ?? retained ?? { ...current.scope, deviceKeyFingerprint: fingerprint, kind: 'answer',
        ...(address ? { namespace: address.namespace } : { ownerInstanceId: target.ownerInstanceId }),
        ...(!fingerprint && recordId ? { deviceRecordId: recordId } : {}),
        goalId, decisionId: request.id, optionId: choice, operationId: randomClientRequestId(), phase: 'sending' }
      const saving = owner.retainGoalIntent(intent, recordId)
      attempt = intent
      await saving
      stored = true
      if (mounted.current) setUnsaved(undefined)
      if (!mounted.current || source()?.ownerInstanceId !== target.ownerInstanceId) throw new Error('连接已变化，决定没有发送。')
      const { operationId, decisionId, optionId } = intent
      dispatched = true
      const { goal, receipt } = await client.forwardRpc('goal.decision', { goalId, operationId, ...goalOwnerParams(address), action: { kind: 'answer', decisionId, optionId } }, undefined, target)
      const answer = goal.decisionRequests?.find(item => item.id === request.id)?.resolution
      if (source()?.ownerInstanceId !== target.ownerInstanceId || !matchesGoalOwner(goal, address) || goal.id !== goalId || receipt.goalId !== goalId ||
        receipt.operationId !== operationId || receipt.decisionId !== request.id || answer?.kind !== 'answer' ||
        answer.operationId !== operationId || answer.optionId !== choice) throw new Error('保存结果与原目标、问题或选择不一致。')
      owner.releaseGoalIntent(intent, recordId)
      attempt = undefined
      await owner.settleGoalIntent(intent, 'confirmed', recordId, intent)
      if (mounted.current && source()?.ownerInstanceId === target.ownerInstanceId) updated(goal, ['decisionRequests', 'patrols'])
    } catch (error) {
      const denied = dispatched && error && typeof error === 'object' && 'code' in error && error.code === 'CONTROL_PERMISSION_DENIED'
      if (attempt) {
        owner.releaseGoalIntent(attempt, recordId)
        if (!stored) {
          if (mounted.current) {
            setUnsaved(attempt)
            setIssue('决定还没确认存到本机，这次没有发送。请恢复存储后重试。')
          }
          return
        }
        try {
          await owner.settleGoalIntent(attempt, denied ? 'confirmed' : 'unknown', recordId, attempt)
        } catch (failure) {
          if (mounted.current) setIssue(failure instanceof Error ? failure.message : String(failure))
          return
        }
      }
      if (mounted.current) setIssue(denied ? '当前设备未获准提交决定。请在 Mac 上核对授权。' : error instanceof Error ? error.message : String(error))
    } finally {
      inFlight.current = false
      if (mounted.current) setActivity(undefined)
    }
  }
  return <section className="mobile-goal-question" aria-label={heading}>
    <div className="mobile-goal-question__heading">
      <div><strong>{heading}</strong><h3 id={group} dir="auto">{request.question}</h3></div>
      <img src={dialogueArt} alt="" width="64" height="46" loading="lazy" decoding="async" />
    </div>
    <p id={group + '-context'} dir="auto">{request.context}</p>
    <div role="radiogroup" aria-labelledby={group} aria-describedby={group + '-context'}>
      {request.options.map((option, index) => {
        const title = group + '-option-' + index
        return <label key={option.id}>
          <input type="radio" name={group} value={option.id} checked={choice === option.id} disabled={!available || busy || !!retained || !!retrySave}
            aria-labelledby={title} aria-describedby={title + '-effect'} onChange={() => { setSelected(option.id); setIssue('') }} />
          <span>
            <span id={title}><strong dir="auto">{option.label}</strong>{option.id === request.recommendedId && <small>主管推荐</small>}</span>
            <span id={title + '-effect'} dir="auto">{option.consequence}</span>
          </span>
        </label>
      })}
    </div>
    <details>
      <summary>回复给提问的主管 · <bdi>{request.askedBy.agentSessionId}</bdi></summary>
      <p>Host <bdi>{request.askedBy.hostId}</bdi> · Runtime <bdi>{request.askedBy.runtimeId}</bdi></p>
    </details>
    {checking && <p role="alert">还不能确认 Mac 是否已保存你的选择。</p>}
    {issue && !checking && <p role="alert">{issue}</p>}
    {!available ? <div className="mobile-goal-question__actions">
        <span>{missingOwner ? '目标来源待确认，原决定已保留。' : choice ? '已保留你的选择。' : '连回原来的 Mac 后可回答。'}</span><Button type="button" onClick={refresh}>重新读取目标</Button>
    </div>
      : <div className="mobile-goal-question__actions">
        <span id={group + '-action'}>{checking ? '核对不会重复提交。' : retry ? '问题仍待答。重试会提交原选择。' : '提交决定不会结束目标。'}</span>
        <Button type="button" variant="primary" className="mobile-goal-decision" aria-describedby={group + '-action'} disabled={!choice || busy} onClick={() => void submit()}>
          {sending ? '正在提交…' : activity === 'checking' ? '正在核对…' : retrySave ? '重试保存并提交' : checking ? '核对决定' : retry ? '重试提交决定' : '提交决定'}
        </Button>
      </div>}
    {issue && checking && <details><summary>查看未确认的原因</summary><p>{issue}</p></details>}
  </section>
}

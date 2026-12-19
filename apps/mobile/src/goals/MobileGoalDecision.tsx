import { useId, useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import dialogueArt from '@agentmux/client-ui/brand/illustrations/goals/demand-dialogue.png'
import type { AgentMuxRpcGoal } from '@agentmux/core'
import type { AgentMuxHostedClient } from '@agentmux/core/hosted'
import { randomClientRequestId } from '@agentmux/core/relay-hosted'
import { pendingGoalDecision, type GoalDecisionRequest } from '@agentmux/demand/goals'
import { getDeviceWorkface, type GoalAnswerIntent } from '../recovery/device-workface'
import { sameMobileGoalDraftScope, type MobileGoalDraftScope } from '../recovery/goal-drafts'
import { mobileGoalDecisionState } from './presentation'
import { mobileGoalDraftSource } from './useGoalDraft'

export type MobileGoalDecisionCheck = {
  checked: string | undefined
  onChecked(goalId: string, operationId?: string): void
}

type DecisionProps = MobileGoalDecisionCheck & {
  goalId: string
  request: GoalDecisionRequest
  client: AgentMuxHostedClient | null
  connected: boolean
  factScope: MobileGoalDraftScope | null
  retained: GoalAnswerIntent | undefined
  updated(goal: AgentMuxRpcGoal, fields: Array<keyof AgentMuxRpcGoal>): void
  refresh(): void
}

export async function reconcileGoalAnswers(goal: AgentMuxRpcGoal, scope: MobileGoalDraftScope, recordId: string | null) {
  const owner = getDeviceWorkface()
  if (owner.recordIdentity() !== recordId || !goal.decisionRequests?.length) return
  for (const intent of owner.snapshotGoalAnswers(scope, goal.id)) {
    if (owner.goalIntentRunning(intent.operationId)) continue
    const resolution = goal.decisionRequests.find(item => item.id === intent.decisionId)?.resolution
    if (!resolution) continue
    if (resolution.kind === 'answer' && resolution.operationId === intent.operationId && resolution.optionId !== intent.optionId)
      throw new Error('保存的选择与这次提交不一致，请在原来的 Mac 上核对。')
    await owner.settleGoalIntent(intent, 'confirmed', recordId, intent)
  }
}

export function MobileGoalDecision({ goalId, request, client, connected, factScope, retained, checked, onChecked, updated, refresh }: DecisionProps) {
  const group = useId()
  const owner = getDeviceWorkface()
  const { recordId, host } = owner.snapshotIdentity()
  const fingerprint = host?.deviceKeyFingerprint ?? null
  const [selected, setSelected] = useState<string>()
  const [activity, setActivity] = useState<'sending' | 'checking'>()
  const [issue, setIssue] = useState('')
  const choice = retained?.optionId ?? selected
  const inFlight = useRef(false)
  const mounted = useRef(false)
  const currentClient = useRef(client)
  currentClient.current = client
  useLayoutEffect(() => {
    mounted.current = true
    return () => { mounted.current = false; onChecked(goalId) }
  }, [goalId, onChecked])
  const source = () => {
    const current = mobileGoalDraftSource(client, owner)
    const identity = owner.snapshotIdentity()
    return connected && client === currentClient.current && client?.forwardRpc && current && factScope &&
      recordId === identity.recordId && fingerprint === (identity.host?.deviceKeyFingerprint ?? null) &&
      sameMobileGoalDraftScope(current.scope, factScope) ? current : null
  }
  const available = Boolean(source())
  const sending = activity === 'sending' || !!retained && owner.goalIntentRunning(retained.operationId)
  const busy = sending || activity === 'checking'
  const { retry, heading: status } = mobileGoalDecisionState(retained?.operationId, checked)
  const checking = retained && !retry && !sending
  const heading = sending ? '正在提交决定' : status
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
    let dispatched = false
    try {
      if (checking && retained) {
        const { goal } = await client.forwardRpc('goal.inspect', { goalId }, undefined, target)
        if (!mounted.current) return
        if (!goal || goal.id !== goalId || source()?.ownerInstanceId !== target.ownerInstanceId) throw new Error('未能在原来的 Mac 上核对这个目标。')
        const original = goal.decisionRequests?.find(item => item.id === retained.decisionId)
        if (!original || !original.options.some(option => option.id === retained.optionId)) throw new Error('没有读到原问题和选择，请再次核对。')
        await reconcileGoalAnswers(goal, current.scope, recordId)
        if (!mounted.current || source()?.ownerInstanceId !== target.ownerInstanceId) return
        updated(goal, ['decisionRequests', 'patrols'])
        if (pendingGoalDecision(goal)?.id === retained.decisionId) onChecked(goalId, retained.operationId)
        return
      }
      const intent: GoalAnswerIntent = retained ?? { ...current.scope, deviceKeyFingerprint: fingerprint, kind: 'answer',
        ...(!fingerprint && recordId ? { deviceRecordId: recordId } : {}),
        goalId, decisionId: request.id, optionId: choice, operationId: randomClientRequestId(), phase: 'sending' }
      const saving = owner.retainGoalIntent(intent, recordId)
      attempt = intent
      await saving
      if (!mounted.current || source()?.ownerInstanceId !== target.ownerInstanceId) throw new Error('连接已变化，决定没有发送。')
      const { operationId, decisionId, optionId } = intent
      dispatched = true
      const { goal, receipt } = await client.forwardRpc('goal.decision', { goalId, operationId, action: { kind: 'answer', decisionId, optionId } }, undefined, target)
      const answer = goal.decisionRequests?.find(item => item.id === request.id)?.resolution
      if (source()?.ownerInstanceId !== target.ownerInstanceId || goal.id !== goalId || receipt.goalId !== goalId ||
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
          <input type="radio" name={group} value={option.id} checked={choice === option.id} disabled={!available || busy || !!retained}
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
      <span>{choice ? '已保留你的选择。' : '连回原来的 Mac 后可回答。'}</span><Button type="button" onClick={refresh}>重新读取目标</Button>
    </div>
      : <div className="mobile-goal-question__actions">
        <span id={group + '-action'}>{checking ? '核对不会重复提交。' : retry ? '问题仍待答。重试会提交原选择。' : '提交决定不会结束目标。'}</span>
        <Button type="button" variant="primary" className="mobile-goal-decision" aria-describedby={group + '-action'} disabled={!choice || busy} onClick={() => void submit()}>
          {sending ? '正在提交…' : activity === 'checking' ? '正在核对…' : checking ? '核对决定' : retry ? '重试提交决定' : '提交决定'}
        </Button>
      </div>}
    {issue && checking && <details><summary>查看未确认的原因</summary><p>{issue}</p></details>}
  </section>
}

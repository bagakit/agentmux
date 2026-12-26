import { goalText } from '../lib/goal-text'
import { useRef, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { mintObjectId } from '@agentmux/identity'
import { goalConclusion, type GoalClosureRequest } from '@agentmux/demand/goals'
import type { DemandRecord } from '../lib/global-demand-board'
import { useAppStore } from '../store'

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

export function GoalClosure({ goal }: { goal: DemandRecord }) {
  const close = useAppStore(state => state.closeDemandGoal)
  const refresh = useAppStore(state => state.refreshDemand)
  const [reason, setReason] = useState('')
  const [activityId, setActivityId] = useState('')
  const [attempt, setAttempt] = useState<GoalClosureRequest>()
  const [issue, setIssue] = useState<string>()
  const [pending, setPending] = useState(false)
  const inFlight = useRef(false)
  const conclusion = goalConclusion(goal)
  const records = goal.closures ?? []
  const closed = conclusion.kind === 'closed' ? conclusion.closure : undefined
  const previous = records.filter(record => record.reopenedAt !== undefined)
  const activities = goal.activityScope === 'latest' ? [] : goal.activities?.filter(activity => activity.kind === 'closure') ?? []

  async function perform(action: () => Promise<void>) {
    if (inFlight.current) return
    inFlight.current = true
    setPending(true)
    setIssue(undefined)
    try { await action() }
    catch (error) { setIssue(error instanceof Error ? error.message : String(error)) }
    finally { inFlight.current = false; setPending(false) }
  }

  async function check(request: GoalClosureRequest) {
    await refresh(goal.id)
    const current = useAppStore.getState().demands[goal.id]
    if (current?.closures?.some(record => record.operationId === request.operationId)) {
      setAttempt(undefined)
      setReason('')
      setActivityId('')
      return
    }
    if (current && current.closureBasis !== request.expectedBasis) {
      setAttempt(undefined)
      setIssue(goalText('Goal changed. Review the current goal before saving your decision.', '目标已变化，请核对当前目标后再保存决定。'))
      return
    }
    throw new Error(goalText('No receipt was found. You can retry the original closure.', '暂未查到回执，可以重试原结案请求。'))
  }

  if (conclusion.closed && !records.length) return null
  return <div className="goals-detail__closure">
    {closed ? <section aria-label={goalText('Goal closure', '目标结案')}>
      <h3>{goalText('Closure decision', '结案决定')}</h3>
      <p>{closed.reason}</p>
      <p className="goals-caption">{goalText('Recorded', '记录于')} {dateTime.format(closed.recordedAt)}{closed.originalAt === undefined ? '' : goalText(` · Original closure record ${dateTime.format(closed.originalAt)}`, ` · 原结案记录 ${dateTime.format(closed.originalAt)}`)}</p>
    </section> : null}
    {previous.length ? <details className="goal-review__disclosure">
      <summary>{goalText('Previous closure decisions', '以往的结案决定')}</summary>
      <ul>{previous.map(record => <li key={record.operationId}>{dateTime.format(record.recordedAt)} · {record.reason}</li>)}</ul>
    </details> : null}
    {!conclusion.closed && goal.closureBasis ? <details className="goal-review__disclosure">
      <summary>{goalText('Close goal without accepting results', '仅关闭目标，保留当前验收状态')}</summary>
      <form className="goal-closeout__checks" onSubmit={event => {
        event.preventDefault()
        if (!reason.trim() || !goal.closureBasis) return
        const request = attempt ?? { operationId: mintObjectId(), expectedBasis: goal.closureBasis, reason: reason.trim(), ...(activityId ? { activityId } : {}) }
        void perform(async () => {
          setAttempt(request)
          await close(goal.id, request)
          setAttempt(undefined)
          setReason('')
          setActivityId('')
        })
      }}>
        <p className="goals-caption">{goalText('Stops this goal’s scheduled follow-up and keeps its reports, evidence, and acceptance state.', '停止按计划跟进，保留报告、证据和验收状态。')}</p>
        <label>{goalText('Reason for closing', '关闭原因')}<textarea rows={2} required value={reason} disabled={Boolean(attempt) || pending} onChange={event => setReason(event.target.value)} /></label>
        {activities.length ? <label>{goalText('Original closure record', '原结案记录')}
          <select value={activityId} disabled={Boolean(attempt) || pending} onChange={event => setActivityId(event.target.value)}>
            <option value="">{goalText('Use today’s decision', '使用本次决定')}</option>
            {activities.map(activity => <option key={activity.id} value={activity.id}>{dateTime.format(activity.createdAt)}</option>)}
          </select>
          {activityId ? <span className="goals-caption">{activities.find(activity => activity.id === activityId)?.message}</span> : null}
        </label> : null}
        {issue ? <p role="status">{issue}</p> : null}
        <div className="goals-inline-actions">
          {attempt ? <Button type="button" disabled={pending} onClick={() => void perform(() => check(attempt))}>{goalText('Check closure receipt', '核对结案回执')}</Button> : null}
          <Button type="submit" disabled={pending || !reason.trim()}>{pending ? goalText('Checking…', '正在核对…') : attempt ? goalText('Retry original closure', '重试原结案请求') : goalText('Save closure decision', '保存结案决定')}</Button>
        </div>
      </form>
    </details> : null}
  </div>
}

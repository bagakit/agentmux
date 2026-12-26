import { goalText } from '../lib/goal-text'
import { useEffect, useId, useRef, useState } from 'react'
import dialogueArtwork from '@agentmux/client-ui/brand/illustrations/goals/demand-dialogue.png'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { Button } from '@agentmux/client-ui/components/Button'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { mintObjectId } from '@agentmux/core/object-id'
import type { GoalDecisionRequest } from '@agentmux/demand/goals'
import type { DemandRecord } from '../lib/global-demand-board'
import { useWorkbenchPresentationActive } from '../lib/workbench-presentation'
import { GoalContinuationAgent } from './GoalContinuationControl'
import { refreshGoalDelegations } from '../lib/goal-delegation-work'
import { useAppStore } from '../store'

const CheckIcon = semanticIconComponent('action.confirm')
const SendIcon = semanticIconComponent('action.send')
const UnknownIcon = semanticIconComponent('status.unknown')
const WaitingIcon = semanticIconComponent('status.waiting')
const HistoryIcon = semanticIconComponent('object.history')

type DecisionProps = { demand: DemandRecord; request: GoalDecisionRequest }

function DecisionRecipient({ request }: Pick<DecisionProps, 'request'>) {
  const { hostId, agentSessionId } = request.askedBy
  const active = useWorkbenchPresentationActive()
  return <details className="goal-decision__recipient">
    <summary>
      <span>{request.resolution ? goalText('Supervisor who asked', '提问的负责人') : goalText('Reply to the Supervisor who asked', '回复提问的负责人')}</span>
      <span className="goal-decision__name">
        <GoalContinuationAgent agentSessionId={agentSessionId} hostId={hostId} active={active} size={16} />
      </span>
    </summary>
    <p>{goalText('Session', '会话')} <bdi>{agentSessionId}</bdi> {goalText('· Host', '· 主机')} <bdi>{hostId}</bdi></p>
  </details>
}

function DecisionReceipt({ demand, request }: DecisionProps) {
  const answer = request.resolution!
  const [expanded, setExpanded] = useState(false)
  const [checking, setChecking] = useState(false)
  if (answer.kind !== 'answer') return <details className="goal-decision__receipt">
    <summary>{answer.kind === 'withdraw' ? goalText('Question withdrawn', '问题已撤回') : goalText('Question expired after the Goal changed', '目标已变化，该问题已过期')}</summary>
    <p dir="auto">{request.question}</p>
  </details>
  const selected = request.options.find(option => option.id === answer.optionId)!
  const observation = demand.patrolObservations?.find(item => item.operationId === answer.operationId)
  const historical = answer.supersededAt !== undefined || observation?.state === 'stale'
  const delivered = observation?.state === 'delivered'
  const pending = !historical && !delivered
  const waiting = observation?.state === 'prepared'
  const status = historical ? goalText('Earlier decision', '以往的决定') : delivered ? goalText('Delivered to Supervisor', '已送达负责人')
    : waiting ? goalText('Waiting for delivery', '等待送达') : goalText('Delivery unconfirmed', '尚未确认送达')
  const StatusIcon = historical ? HistoryIcon : delivered ? CheckIcon : waiting ? WaitingIcon : UnknownIcon
  const issue = pending && (demand.delegationObservationIssue || observation?.reason)
  return <div className="goal-decision__receipt" data-delivery={historical ? 'past' : delivered ? 'delivered' : 'pending'}>
    <details onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary>
        <span className="goal-decision__saved"><StatusIcon size={14} aria-hidden="true" /></span>
        <strong>{goalText('Decision saved ·', '已保存决定 ·')} <bdi>{selected.label}</bdi></strong>
        <span className="goal-decision__delivery">{status}</span>
      </summary>
      <p dir="auto">{request.question}</p>
      <p dir="auto">{selected.consequence}</p>
      {expanded && <DecisionRecipient request={request} />}
    </details>
    {pending && <div className="goal-decision__check">
      <span>{goalText('Check whether the Supervisor received your decision. This won’t send it again.', '核对负责人是否收到决定，不会重复发送。')}</span>
      <Button type="button" variant="primary" disabled={checking} onClick={async () => {
        setChecking(true)
        try { await refreshGoalDelegations(demand.id) } finally { setChecking(false) }
      }}>{checking ? goalText('Checking…', '正在核对…') : goalText('Check delivery', '核对送达情况')}</Button>
    </div>}
    {issue && <p>{issue}</p>}
  </div>
}

export function GoalDecision({ demand, request }: DecisionProps) {
  const group = useId()
  const [choice, setChoice] = useState<string>()
  const [failure, setFailure] = useState<string>()
  const [busy, setBusy] = useState<'checking' | 'sending'>()
  const inFlight = useRef(false), attempt = useRef<{ optionId: string; operationId: string } | undefined>(undefined)
  const receipt = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (request.resolution && attempt.current && document.activeElement === document.body) receipt.current?.focus({ preventScroll: true })
  }, [request.resolution])
  if (request.resolution) return <div role="status" tabIndex={-1} ref={receipt}>
    <DecisionReceipt demand={demand} request={request} />
  </div>
  async function submit(refresh = false) {
    if (inFlight.current) return
    inFlight.current = true
    setBusy(refresh ? 'checking' : 'sending')
    const store = useAppStore.getState()
    try {
      if (refresh) {
        await store.refreshDemand(demand.id)
        setFailure(undefined)
      } else if (choice) {
        // A lost acknowledgement must retry the same choice with its original operation.
        if (attempt.current?.optionId !== choice) attempt.current = { optionId: choice, operationId: mintObjectId() }
        await store.answerGoalDecision(demand.id, request.id, choice, attempt.current.operationId)
        void refreshGoalDelegations(demand.id)
      }
    } catch (error) {
      setFailure(presentError(error))
    } finally {
      inFlight.current = false
      setBusy(undefined)
    }
  }
  const retry = choice !== undefined && choice === attempt.current?.optionId
  return <section className="goal-decision" aria-labelledby={group}>
    <header className="goal-decision__heading">
      <h3 dir="auto" id={group}>{request.question}</h3>
      <p dir="auto" id={group + '-context'}>{request.context}</p>
      <img src={dialogueArtwork} alt="" width={84} height={60} draggable={false} />
    </header>
    <div className="goal-decision__options" role="radiogroup" aria-labelledby={group} aria-describedby={group + '-context'}>
      {request.options.map((option, index) => {
        const title = group + '-option-' + index
        return <label key={option.id} className="goal-decision__option">
          <input type="radio" name={group} value={option.id} checked={choice === option.id} disabled={!!busy}
            aria-labelledby={title} aria-describedby={title + '-effect'} onChange={() => setChoice(option.id)} />
          <span className="goal-decision__copy">
            <span className="goal-decision__title" id={title}>
              <strong dir="auto">{option.label}</strong>
              {option.id === request.recommendedId && <small>{goalText('Recommended', '推荐')}</small>}
            </span>
            <span dir="auto" id={title + '-effect'}>{option.consequence}</span>
          </span>
        </label>
      })}
    </div>
    {failure && <div className="goal-decision__check" role="alert">
      <div>
        <strong>{goalText('We couldn’t confirm your decision was saved.', '暂时无法确认决定是否已保存。')}</strong> {failure}
        <p>{goalText('Your choice is kept. Checking won’t send it again.', '已保留你的选择，核对时不会重复发送。')}</p>
      </div>
      <Button type="button" variant="primary" disabled={!!busy} onClick={() => void submit(true)}>
        {busy === 'checking' ? goalText('Checking…', '正在核对…') : goalText('Check saved decision', '核对已保存的决定')}
      </Button>
    </div>}
    {!failure && retry && !busy && <p role="status">{goalText('This question is still open. You can retry your decision.', '该问题仍待处理，可以重试原决定。')}</p>}
    <footer className="goal-decision__send">
      <div id={group + '-scope'}>
        <DecisionRecipient request={request} />
        <span>{goalText('Your reply won’t close the Goal or stop the Agent.', '回复后目标仍保持开放，Agent 会继续运行。')}</span>
      </div>
      <Button type="button" variant={failure ? 'secondary' : 'primary'} aria-describedby={group + '-scope'} disabled={!!busy || !choice} onClick={() => void submit()}>
        {busy === 'sending' ? goalText('Sending…', '正在发送…') : retry ? goalText('Retry decision', '重试原决定') : goalText('Send decision', '发送决定')}
        <SendIcon size={13} aria-hidden="true" />
      </Button>
    </footer>
  </section>
}

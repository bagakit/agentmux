import { useEffect, useId, useRef, useState } from 'react'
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

type DecisionProps = { demand: DemandRecord; request: GoalDecisionRequest }

function DecisionRecipient({ request }: Pick<DecisionProps, 'request'>) {
  const { hostId, agentSessionId } = request.askedBy
  const active = useWorkbenchPresentationActive()
  return <div className="goal-decision__recipient">
    <span>To </span>
    <GoalContinuationAgent agentSessionId={agentSessionId} hostId={hostId} active={active} size={16} />
    <span>Supervisor</span>
  </div>
}

function DecisionReceipt({ demand, request }: DecisionProps) {
  const answer = request.resolution!
  const [expanded, setExpanded] = useState(false)
  const [checking, setChecking] = useState(false)
  if (answer.kind !== 'answer') return <details className="goal-decision__receipt">
    <summary>{answer.kind === 'withdraw' ? 'Question withdrawn' : 'Question expired after the Goal changed'}</summary>
    <p dir="auto">{request.question}</p>
  </details>
  const selected = request.options.find(option => option.id === answer.optionId)!
  const observation = demand.patrolObservations?.find(item => item.operationId === answer.operationId)
  const historical = answer.supersededAt !== undefined || observation?.state === 'stale'
  const delivered = observation?.state === 'delivered'
  const status = historical ? 'Earlier decision' : delivered ? 'Delivered to Supervisor'
    : observation?.state === 'prepared' ? 'Waiting for delivery' : 'Delivery unconfirmed'
  const issue = !historical && !delivered && (demand.delegationObservationIssue || observation?.reason)
  return <div className="goal-decision__receipt">
    <details onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary>
        <span className="goal-decision__saved"><CheckIcon size={13} aria-hidden="true" /></span>
        <strong>Decision saved · <bdi>{selected.label}</bdi></strong>
        <span className="goal-decision__delivery">{status}</span>
      </summary>
      <p dir="auto">{request.question}</p>
      <p dir="auto">{selected.consequence}</p>
      {expanded && <DecisionRecipient request={request} />}
    </details>
    {!historical && !delivered && <Button type="button" disabled={checking} onClick={async () => {
      setChecking(true)
      try { await refreshGoalDelegations(demand.id) } finally { setChecking(false) }
    }}>{checking ? 'Checking…' : 'Check delivery'}</Button>}
    {issue && <p>{issue}</p>}
  </div>
}

export function GoalDecision({ demand, request }: DecisionProps) {
  const group = useId()
  const [choice, setChoice] = useState<string>()
  const [failure, setFailure] = useState<string>()
  const [busy, setBusy] = useState(false)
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
    setBusy(true)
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
      setBusy(false)
    }
  }
  return <section className="goal-decision" aria-labelledby={group}>
    <header className="goal-decision__heading">
      <h3 dir="auto" id={group}>{request.question}</h3>
      <p dir="auto" id={group + '-context'}>{request.context}</p>
    </header>
    <div className="goal-decision__options" role="radiogroup" aria-labelledby={group} aria-describedby={group + '-context'}>
      {request.options.map((option, index) => {
        const title = group + '-option-' + index
        return <label key={option.id} className="goal-decision__option">
          <input type="radio" name={group} value={option.id} checked={choice === option.id} disabled={busy}
            aria-labelledby={title} aria-describedby={title + '-effect'} onChange={() => setChoice(option.id)} />
          <span aria-hidden="true" className="goal-decision__index">
            {choice === option.id ? <CheckIcon size={14} /> : index + 1}
          </span>
          <span className="goal-decision__copy">
            <span className="goal-decision__title" id={title}>
              <strong dir="auto">{option.label}</strong>
              {option.id === request.recommendedId && <small>Recommended</small>}
            </span>
            <span dir="auto" id={title + '-effect'}>{option.consequence}</span>
          </span>
        </label>
      })}
    </div>
    {failure && <div className="goal-decision__error" role="alert">
      <span>Decision unconfirmed. {failure}</span>
      <Button type="button" disabled={busy} onClick={() => void submit(true)}>Reload question</Button>
    </div>}
    <footer className="goal-decision__send">
      <div id={group + '-scope'}>
        <DecisionRecipient request={request} />
        <span>Your reply won’t close the Goal or stop the Agent.</span>
      </div>
      <Button type="button" variant="primary" aria-describedby={group + '-scope'} disabled={busy || !choice} onClick={() => void submit()}>
        {busy ? 'Checking…' : failure && choice === attempt.current?.optionId ? 'Retry decision' : 'Send decision'}
        <SendIcon size={13} aria-hidden="true" />
      </Button>
    </footer>
  </section>
}

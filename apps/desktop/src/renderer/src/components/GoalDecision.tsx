import { useEffect, useId, useRef, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { mintObjectId } from '@agentmux/core/object-id'
import type { GoalDecisionRequest } from '@agentmux/demand/goals'
import type { DemandRecord } from '../lib/global-demand-board'
import { useGoalAgentName } from '../lib/goal-discussion-recipient'
import { refreshGoalDelegations } from '../lib/goal-delegation-work'
import { useAppStore } from '../store'

type DecisionProps = { demand: DemandRecord; request: GoalDecisionRequest }

function DecisionReceipt({ demand, request }: DecisionProps) {
  const answer = request.resolution!
  const [checking, setChecking] = useState(false)
  if (answer.kind !== 'answer') return <details className="goal-decision__receipt">
    <summary>{answer.kind === 'withdraw' ? 'Question withdrawn' : 'Question expired after the Goal changed'}</summary>
    <p>{request.question}</p>
  </details>
  const selected = request.options.find(option => option.id === answer.optionId)!
  const observation = demand.patrolObservations?.find(item => item.operationId === answer.operationId)
  const historical = answer.supersededAt !== undefined || observation?.state === 'stale'
  const delivered = observation?.state === 'delivered'
  const status = historical ? 'Earlier decision' : delivered ? 'Delivered to Supervisor'
    : observation?.state === 'prepared' ? 'Waiting for delivery' : 'Delivery unconfirmed'
  const issue = !historical && !delivered && (demand.delegationObservationIssue || observation?.reason)
  return <div className="goal-decision__receipt">
    <details>
      <summary><strong>Decision saved · {selected.label}</strong> <span>{status}</span></summary>
      <p>{request.question}</p><p>{selected.consequence}</p>
    </details>
    {!historical && !delivered && <Button type="button" disabled={checking} onClick={async () => {
      setChecking(true)
      try { await refreshGoalDelegations(demand.id) } finally { setChecking(false) }
    }}>{checking ? 'Checking…' : 'Check delivery'}</Button>}
    {issue && <p>{issue}</p>}
  </div>
}

export function GoalDecision({ demand, request }: DecisionProps) {
  const { hostId, agentSessionId } = request.askedBy
  const name = useGoalAgentName(agentSessionId, hostId)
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
    <div className="goal-decision__from" title={hostId + ' · ' + agentSessionId}>Supervisor · {name || agentSessionId}</div>
    <h3 id={group}>{request.question}</h3>
    <p id={group + '-context'}>{request.context}</p>
    <div className="goal-decision__options" role="radiogroup" aria-labelledby={group} aria-describedby={group + '-context'}>
      {request.options.map(option => <label key={option.id}>
        <input type="radio" name={group} value={option.id} checked={choice === option.id} disabled={busy}
          onChange={() => setChoice(option.id)} />
        <span><strong>{option.label}</strong>
          {option.id === request.recommendedId && <small>Recommended</small>}
          <span>{option.consequence}</span>
        </span>
      </label>)}
    </div>
    <div className="goal-decision__send">
      <span>Sends your choice to the Supervisor without closing the Goal or stopping the Agent.</span>
      <Button type="button" variant="primary" disabled={busy || !choice} onClick={() => void submit()}>
        {busy ? 'Checking…' : failure && choice === attempt.current?.optionId ? 'Retry decision' : 'Send decision'}
      </Button>
    </div>
    {failure && <div className="goals-service" role="alert">
      <span>Decision unconfirmed. {failure}</span>
      <Button type="button" disabled={busy} onClick={() => void submit(true)}>Reload question</Button>
    </div>}
  </section>
}

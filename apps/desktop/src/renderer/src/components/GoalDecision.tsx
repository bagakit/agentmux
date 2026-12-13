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
      <span>{request.resolution ? 'Supervisor who asked' : 'Reply to the Supervisor who asked'}</span>
      <span className="goal-decision__name">
        <GoalContinuationAgent agentSessionId={agentSessionId} hostId={hostId} active={active} size={16} />
      </span>
    </summary>
    <p>Session <bdi>{agentSessionId}</bdi> · Host <bdi>{hostId}</bdi></p>
  </details>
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
  const pending = !historical && !delivered
  const waiting = observation?.state === 'prepared'
  const status = historical ? 'Earlier decision' : delivered ? 'Delivered to Supervisor'
    : waiting ? 'Waiting for delivery' : 'Delivery unconfirmed'
  const StatusIcon = historical ? HistoryIcon : delivered ? CheckIcon : waiting ? WaitingIcon : UnknownIcon
  const issue = pending && (demand.delegationObservationIssue || observation?.reason)
  return <div className="goal-decision__receipt" data-delivery={historical ? 'past' : delivered ? 'delivered' : 'pending'}>
    <details onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary>
        <span className="goal-decision__saved"><StatusIcon size={14} aria-hidden="true" /></span>
        <strong>Decision saved · <bdi>{selected.label}</bdi></strong>
        <span className="goal-decision__delivery">{status}</span>
      </summary>
      <p dir="auto">{request.question}</p>
      <p dir="auto">{selected.consequence}</p>
      {expanded && <DecisionRecipient request={request} />}
    </details>
    {pending && <div className="goal-decision__check">
      <span>Check whether the Supervisor received your decision. This won’t send it again.</span>
      <Button type="button" variant="primary" disabled={checking} onClick={async () => {
        setChecking(true)
        try { await refreshGoalDelegations(demand.id) } finally { setChecking(false) }
      }}>{checking ? 'Checking…' : 'Check delivery'}</Button>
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
              {option.id === request.recommendedId && <small>Recommended</small>}
            </span>
            <span dir="auto" id={title + '-effect'}>{option.consequence}</span>
          </span>
        </label>
      })}
    </div>
    {failure && <div className="goal-decision__check" role="alert">
      <div>
        <strong>We couldn’t confirm your decision was saved.</strong> {failure}
        <p>Your choice is kept. Checking won’t send it again.</p>
      </div>
      <Button type="button" variant="primary" disabled={!!busy} onClick={() => void submit(true)}>
        {busy === 'checking' ? 'Checking…' : 'Check saved decision'}
      </Button>
    </div>}
    {!failure && retry && !busy && <p role="status">This question is still open. You can retry your decision.</p>}
    <footer className="goal-decision__send">
      <div id={group + '-scope'}>
        <DecisionRecipient request={request} />
        <span>Your reply won’t close the Goal or stop the Agent.</span>
      </div>
      <Button type="button" variant={failure ? 'secondary' : 'primary'} aria-describedby={group + '-scope'} disabled={!!busy || !choice} onClick={() => void submit()}>
        {busy === 'sending' ? 'Sending…' : retry ? 'Retry decision' : 'Send decision'}
        <SendIcon size={13} aria-hidden="true" />
      </Button>
    </footer>
  </section>
}

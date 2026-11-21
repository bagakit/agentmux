import { useEffect, useRef, useState } from 'react'
import { presentError } from '@agentmux/client-ui/error-presentation'
import type { AgentPromotionReceipt, AgentPromotionTarget } from '@agentmux/core/agent-promotion'
import { Button } from '@agentmux/client-ui/components/Button'
import { api } from '../lib/api'

/** Accepted association operations retain their own promise; new work uses shared Takeover. */
export function AgentPromotionRecovery({ target }: { target: AgentPromotionTarget }) {
  const identity = JSON.stringify([target.hostId, target.agentSessionId])
  return <AcceptedPromotion key={identity} identity={identity} target={target} />
}

const continuingLabel = 'Continuing Promotion…'
type Continuation = { receipt: AgentPromotionReceipt; result: Promise<{ promotion: AgentPromotionReceipt } | { issue: string }> }
// One legacy record per exact target. Share only the pending Renderer request and its original receipt.
const continuingPromotions = new Map<string, Continuation>()
const continuationStarted = new EventTarget()

function AcceptedPromotion({ identity, target: { hostId, agentSessionId } }: { identity: string; target: AgentPromotionTarget }) {
  const [receipt, setReceipt] = useState<AgentPromotionReceipt | null>(null)
  const [issue, setIssue] = useState<string | null>(null)
  const [continuing, setContinuing] = useState(false)
  const summary = useRef<HTMLElement>(null)
  useEffect(() => {
    let current = true
    let revision = 0
    let operationId: string | undefined
    function followContinuation() {
      const pending = continuingPromotions.get(identity)
      if (!pending || (operationId !== undefined && pending.receipt.operationId !== operationId)) return
      const observation = ++revision
      operationId = pending.receipt.operationId
      setReceipt(pending.receipt); setContinuing(true); setIssue(null)
      void pending.result.then(result => {
        if (!current || revision !== observation) return
        if ('promotion' in result) {
          const disclosure = summary.current
          if (result.promotion.state === 'complete' && disclosure?.parentElement?.contains(disclosure.ownerDocument.activeElement)) {
            disclosure.focus({ preventScroll: true })
          }
          setReceipt(result.promotion)
        } else setIssue(result.issue)
        setContinuing(false)
      })
    }
    continuationStarted.addEventListener(identity, followContinuation)
    followContinuation()
    if (revision === 0) void api.agentPromotions.call('agent.promote.inspect', { target: { hostId, agentSessionId } }).then(result => {
      if (!current || revision !== 0) return
      operationId = result.promotion?.operationId
      setReceipt(result.promotion); setIssue(null)
    }, cause => { if (current && revision === 0) setIssue(presentError(cause)) })
    return () => { current = false; continuationStarted.removeEventListener(identity, followContinuation) }
  }, [identity, hostId, agentSessionId])
  function continueOriginal() {
    if (receipt?.state !== 'partial' || continuingPromotions.has(identity)) return
    const { target, source, operationId, title } = receipt
    const result = api.agentPromotions.call('agent.promote.apply', { target, source, operationId, title })
      .catch(cause => ({ issue: presentError(cause) }))
    continuingPromotions.set(identity, { receipt, result })
    void result.then(() => continuingPromotions.delete(identity))
    continuationStarted.dispatchEvent(new Event(identity))
  }
  if (!receipt && !issue) return null
  const label = receipt?.state === 'complete' ? 'Earlier Promotion completed'
    : !receipt ? 'Could not read earlier Promotion'
      : issue ? 'Earlier Promotion continuation unconfirmed' : 'Earlier Promotion partially complete'
  return <details className="session-takeover__retained agent-promotion-recovery" aria-label="Earlier accepted Promotion" data-continuing={continuing || undefined}>
    <summary ref={summary}><span>{label}</span>
      {continuing ? <span className="agent-promotion-recovery__collapsed-progress">{continuingLabel}</span> : null}
    </summary>
    {receipt ? <><p>{receipt.title} · <code>{receipt.operationId}</code></p><p>{receipt.state === 'complete' ? 'Its original result is retained. This is separate from the new Takeover.' : 'This already accepted operation keeps its original destination and input.'}</p>
      {receipt.unavailable.map((item, index) => <p key={index}>{item.message}</p>)}
      {receipt.state === 'partial' ? <Button type="button" aria-disabled={continuing || undefined} onClick={continueOriginal}>
        {continuing ? continuingLabel : 'Continue accepted Promotion'}
      </Button> : null}</> : null}
    <p role="status" className={issue ? undefined : 'agent-promotion-recovery__status'}>{continuing ? continuingLabel : issue}</p>
  </details>
}

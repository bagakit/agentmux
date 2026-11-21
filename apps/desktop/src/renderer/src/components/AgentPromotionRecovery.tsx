import { useEffect, useRef, useState } from 'react'
import { presentError } from '@agentmux/client-ui/error-presentation'
import type { AgentPromotionReceipt, AgentPromotionTarget } from '@agentmux/core/agent-promotion'
import { Button } from '@agentmux/client-ui/components/Button'
import { api } from '../lib/api'

/** Accepted association operations retain their own promise; new work uses shared Takeover. */
export function AgentPromotionRecovery({ target }: { target: AgentPromotionTarget }) {
  return <AcceptedPromotion key={JSON.stringify([target.hostId, target.agentSessionId])} target={target} />
}

const continuingLabel = 'Continuing Promotion…'

function AcceptedPromotion({ target: { hostId, agentSessionId } }: { target: AgentPromotionTarget }) {
  const [receipt, setReceipt] = useState<AgentPromotionReceipt | null>(null)
  const [issue, setIssue] = useState<string | null>(null)
  const [continuing, setContinuing] = useState(false)
  const inFlight = useRef(false)
  const summary = useRef<HTMLElement>(null)
  useEffect(() => {
    let current = true
    void api.agentPromotions.call('agent.promote.inspect', { target: { hostId, agentSessionId } }).then(result => {
      if (current) { setReceipt(result.promotion); setIssue(null) }
    }, cause => { if (current) setIssue(presentError(cause)) })
    return () => { current = false }
  }, [hostId, agentSessionId])
  async function continueOriginal() {
    if (receipt?.state !== 'partial' || inFlight.current) return
    inFlight.current = true
    setContinuing(true); setIssue(null)
    const input = { target: receipt.target, source: receipt.source, operationId: receipt.operationId, title: receipt.title }
    try {
      const { promotion } = await api.agentPromotions.call('agent.promote.apply', input)
      const disclosure = summary.current
      if (promotion.state === 'complete' && disclosure?.parentElement?.contains(disclosure.ownerDocument.activeElement)) {
        disclosure.focus({ preventScroll: true })
      }
      setReceipt(promotion)
    }
    catch (cause) { setIssue(presentError(cause)) }
    finally { inFlight.current = false; setContinuing(false) }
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
      {receipt.state === 'partial' ? <Button type="button" aria-disabled={continuing || undefined} onClick={() => { void continueOriginal() }}>
        {continuing ? continuingLabel : 'Continue accepted Promotion'}
      </Button> : null}</> : null}
    <p role="status" className={issue ? undefined : 'agent-promotion-recovery__status'}>{continuing ? continuingLabel : issue}</p>
  </details>
}

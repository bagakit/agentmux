import { useEffect, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import type { AutomationHookReceipt, AutomationHookResultMap, ContextSubscription } from '@agentmux/core'
import { api } from '../../../lib/api'
import { hookLabels, hookStatus } from '../../../lib/mote-automation'
import { GrantTarget } from '../context/ContextConversation'

type Grant = Pick<ContextSubscription, 'target' | 'subscriptionId' | 'source'> & { name: string }

function Receipt({ event }: { event: AutomationHookReceipt }) {
  const { execution } = event
  return <li>
    <div className="context-line">
      <strong>{execution ? hookLabels[execution.event] + ' · ' + hookStatus[execution.status] : 'Calendar record'}</strong>
      <time>{new Date(event.at).toLocaleString()}</time>
    </div>
    {execution && <p>{execution.count} {execution.count === 1 ? 'match' : 'matches'} · Rule v{execution.revision}
      {execution.status === 'accepted' && ' · Completion unconfirmed'}
    </p>}
    {execution?.issue && <p role="alert">{execution.issue}</p>}
    <details>
      <summary>Receipt #{event.id}</summary>
      <p>Subscription <code>{event.subscriptionId}</code></p>
      <p>Schedule <code>{event.scheduleId}</code></p>
      <p>Submission <code>{event.submissionId}</code></p>
      {execution?.threadId && <p>Thread <code>{execution.threadId}</code></p>}
      {execution?.agentSessionId && <p>Session <code>{execution.agentSessionId}</code></p>}
    </details>
  </li>
}

export function HookActivity({ target, subscriptionId, source, name }: Grant) {
  const home = JSON.stringify(target)
  const [request, read] = useState<{ before?: number }>()
  const [page, show] = useState<AutomationHookResultMap['automation.history']>()
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading')
  useEffect(() => {
    if (!request) return
    let current = true
    setState('loading')
    void api.automation.call('automation.history', {
      target, subscriptionId, from: 0, to: Number.MAX_SAFE_INTEGER, limit: 5, ...request
    }).then(result => {
      if (current) { show(result); setState('ready') }
    }, () => { if (current) setState('failed') })
    return () => { current = false }
  }, [home, subscriptionId, request])

  function changePage(next?: { before?: number }) {
    show(undefined)
    read(next)
  }

  return <div className="hook-activity">
    <div className="context-actions">
      <Button aria-expanded={!!request} onClick={() => changePage(request ? undefined : {})}>
        {request ? 'Hide activity' : 'View activity'}
      </Button>
      {request && <Button disabled={state === 'loading'} onClick={() => read({ ...request })}>Refresh activity</Button>}
    </div>
    {request && <section aria-label="Activity for this subscription">
      <GrantTarget name={name} source={source} />
      {state === 'loading' && <p role="status">Checking receipts…</p>}
      {state === 'failed' && <p role="alert">Activity unconfirmed. {page && 'Showing the last confirmed page. '}Refresh activity to check again.</p>}
      {page && (page.events.length ? <ul>{page.events.map(event => <Receipt key={event.id} event={event} />)}</ul>
        : <p>{request.before ? 'No older receipts.' : 'No activity recorded for this subscription.'}</p>)}
      <div className="context-actions">
        {request.before && <Button onClick={() => changePage({})}>Latest receipts</Button>}
        {page?.next && <Button onClick={() => changePage({ before: page.next! })}>Older receipts</Button>}
      </div>
    </section>}
  </div>
}

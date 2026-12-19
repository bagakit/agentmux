import { useEffect, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import type { AutomationHookReceipt, AutomationHookResultMap, ContextSubscription } from '@agentmux/core'
import { forGrant, readContext } from '../../../lib/context-observation'
import { api } from '../../../lib/api'
import { hookLabels, hookStatus } from '../../../lib/mote-automation'
import { GrantTarget } from '../context/ContextConversation'

type Grant = Pick<ContextSubscription, 'target' | 'subscriptionId' | 'source'> & { name: string }
type PageRequest = { before?: number }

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

export function HookActivity(grant: Grant) {
  return <ActivityPages key={JSON.stringify([grant.target, grant.subscriptionId])} {...grant} />
}

function ActivityPages({ target, subscriptionId, source, name }: Grant) {
  const home = JSON.stringify(target)
  const [request, read] = useState<PageRequest>()
  const [confirmed, show] = useState<{ request: PageRequest; page: AutomationHookResultMap['automation.history'] }>()
  const page = confirmed?.page
  const changingPage = confirmed && confirmed.request.before !== request?.before
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading')
  useEffect(() => {
    if (!request) return
    setState('loading')
    const matches = forGrant(target, subscriptionId)
    return readContext(change => change.kind === 'activity' && matches(change), async current => {
      try {
        const page = await api.automation.call('automation.history', {
          target, subscriptionId, from: 0, to: Number.MAX_SAFE_INTEGER, limit: 5, ...request
        })
        if (current()) { show({ request, page }); setState('ready') }
      } catch { if (current()) setState('failed') }
    })
  }, [home, subscriptionId, request])

  function toggle() {
    show(undefined)
    read(request ? undefined : {})
  }

  return <div className="hook-activity">
    <div className="context-actions">
      <Button aria-expanded={!!request} onClick={toggle}>
        {request ? 'Hide activity' : 'View activity'}
      </Button>
      {request && <Button disabled={state === 'loading'} onClick={() => read({ ...request })}>Refresh activity</Button>}
    </div>
    {request && <section aria-label="Activity for this subscription">
      <GrantTarget name={name} source={source} />
      {state === 'loading' && <p role="status">Checking receipts…</p>}
      {state === 'failed' && <p role="alert">
        {changingPage ? request.before === undefined ? 'Latest receipts unavailable.' : 'Older receipts unavailable.' : 'Activity unconfirmed.'}
        {page && ' Showing the last confirmed page.'} Refresh activity to check again.
      </p>}
      {page && (page.events.length ? <ul>{page.events.map(event => <Receipt key={event.id} event={event} />)}</ul>
        : <p>{confirmed.request.before !== undefined ? 'No older receipts.' : 'No activity recorded for this subscription.'}</p>)}
      <div className="context-actions">
        {request.before !== undefined && <Button onClick={() => read({})}>Latest receipts</Button>}
        {page?.next != null && page.next !== request.before &&
          <Button onClick={() => read({ before: page.next! })}>Older receipts</Button>}
      </div>
    </section>}
  </div>
}

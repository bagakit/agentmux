import { useEffect, useState, type ReactNode } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import type { AutomationHookParamsMap, AutomationHookReceipt, AutomationHookResultMap, ContextSubscription } from '@agentmux/core'
import { forGrant, readContext } from '../../../lib/context-observation'
import { sourceKey } from '../../../lib/context-source'
import { api } from '../../../lib/api'
import { hookLabels, hookStatus } from '../../../lib/mote-automation'
import { HookMatches } from '../../HookMatches'
import { GrantTarget } from '../context/ContextConversation'

// A completed run can still have an active observation or open commitments.
export const activityStatus = { ...hookStatus, completed: 'Run completed' }

type FollowUp = NonNullable<AutomationHookParamsMap['automation.hook']['followUp']>
type Controls = { saving: boolean; onFollowUp(change: FollowUp): Promise<boolean> }
type Grant = Partial<Controls> & Pick<ContextSubscription, 'target' | 'subscriptionId' | 'source'> & { name: string; displayName?: string | undefined; children?: ReactNode }
type PageRequest = { before?: number }

function Receipt({ target, source, event, saving, onFollowUp }: Pick<Grant, 'target' | 'source'> & Partial<Controls> & { event: AutomationHookReceipt }) {
  const { execution } = event
  const [expanded, setExpanded] = useState(false)
  return <li>
    <div className="context-line">
      <strong>{execution ? hookLabels[execution.event] + ' · ' + activityStatus[execution.status] : 'Calendar record'}</strong>
      <time>{new Date(event.at).toLocaleString()}</time>
    </div>
    {execution && <p>{execution.count} {execution.count === 1 ? 'match' : 'matches'} · Rule v{execution.revision}
      {execution.status === 'accepted' && ' · Completion unconfirmed'}
    </p>}
    {execution?.following && <p>Following receipt #{execution.following}</p>}
    {execution?.observingUntil && <div className="context-line">
      <p>Observing related activity until <time>{new Date(execution.observingUntil).toLocaleString()}</time></p>
      {onFollowUp && <div className="context-actions">
        <Button disabled={saving} aria-label={'Renew observation for receipt ' + event.id}
          onClick={() => void onFollowUp({ receiptId: event.id, action: 'renew' })}>Renew</Button>
        <Button disabled={saving} aria-label={'Stop observing for receipt ' + event.id}
          onClick={() => void onFollowUp({ receiptId: event.id, action: 'stop' })}>Stop observing</Button>
      </div>}
      <p>Stopping observation does not change any private plan or commitment.</p>
    </div>}
    {execution?.issue && <p role="alert">{execution.issue}</p>}
    <details onToggle={change => setExpanded(change.currentTarget.open)}>
      <summary>Receipt #{event.id}</summary>
      {expanded && execution && <HookMatches target={target} source={source} receiptId={event.id} />}
      <p>Subscription <code>{event.subscriptionId}</code></p>
      <p>Schedule <code>{event.scheduleId}</code></p>
      <p>Submission <code>{event.submissionId}</code></p>
      {execution?.threadId && <p>Thread <code>{execution.threadId}</code></p>}
      {execution?.agentSessionId && <p>Session <code>{execution.agentSessionId}</code></p>}
    </details>
  </li>
}

export function HookActivity(grant: Grant) {
  return <ActivityPages key={JSON.stringify([grant.target, grant.subscriptionId, sourceKey(grant.source)])} {...grant} />
}

function ActivityPages({ target, subscriptionId, source, name, displayName, saving, onFollowUp, children }: Grant) {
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
        if (!current()) return
        if (page.events.some(event => event.subscriptionId !== subscriptionId)) return setState('failed')
        show({ request, page })
        setState('ready')
      } catch { if (current()) setState('failed') }
    })
  }, [home, subscriptionId, request])

  async function followUp(change: FollowUp) {
    if (!onFollowUp) return false
    const saved = await onFollowUp(change)
    // A write returns the rule inventory. Only a fresh history page confirms the observation.
    if (saved) read(current => current && { ...current })
    return saved
  }

  function toggle() {
    show(undefined)
    read(request ? undefined : {})
  }

  return <div className="hook-activity">
    <div className="context-actions">
      <Button aria-expanded={!!request} onClick={toggle}>
        {request ? 'Hide activity' : 'View activity'}
      </Button>
      {children}
      {request && <Button disabled={state === 'loading'} onClick={() => read({ ...request })}>Refresh activity</Button>}
    </div>
    {request && <section aria-label="Activity for this subscription">
      <GrantTarget name={name} source={source} displayName={displayName} />
      {state === 'loading' && <p role="status">Checking receipts…</p>}
      {state === 'failed' && <p role="alert">
        {changingPage ? request.before === undefined ? 'Latest receipts unavailable.' : 'Older receipts unavailable.' : 'Activity unconfirmed.'}
        {page && ' Showing the last confirmed page.'} Refresh activity to check again.
      </p>}
      {page && (page.events.length ? <ul>{page.events.map(event => <Receipt key={event.id} event={event} target={target} source={source}
        saving={saving || state !== 'ready'} {...(onFollowUp && { onFollowUp: followUp })} />)}</ul>
        : <p>{confirmed.request.before !== undefined ? 'No older receipts.' : 'No activity recorded for this subscription.'}</p>)}
      <div className="context-actions">
        {request.before !== undefined && <Button onClick={() => read({})}>Latest receipts</Button>}
        {page?.next != null && page.next !== request.before &&
          <Button onClick={() => read({ before: page.next! })}>Older receipts</Button>}
      </div>
    </section>}
  </div>
}

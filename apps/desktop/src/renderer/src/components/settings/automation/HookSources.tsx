import { useId, useMemo, useState, type ReactNode } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { SearchInput } from '@agentmux/client-ui/input'
import type { AutomationHook } from '@agentmux/core'
import { hookLabels } from '../../../lib/mote-automation'
import { repeatedNames } from '../context/ContextConversation'
import { HumanConnectorIcon, humanConnectorName } from '../context/HumanConnectorCatalog'
import { ruleDestination } from './HookRuleEditor'

type SourceProps = {
  hook: AutomationHook; duplicate: boolean; single: boolean; stale: boolean; hidden: boolean
  editing: boolean; saving: boolean; children(): ReactNode
}

function Source({ hook, duplicate, single, stale, hidden, editing, saving, children }: SourceProps) {
  const [expanded, expand] = useState(editing || single)
  const id = useId()
  const { displayName, source, subscriptionId, context, executable, rules } = hook
  const { accountId, adapterId, channelId } = source
  const title = displayName || humanConnectorName(adapterId)
  const status = !context ? 'Status unknown' : context.archive ? 'History only' : context.receiving ? 'Receiving' : 'Receiving off'
  const access = context?.read
  const limit = !access ? 'Unconfirmed' : access === 'metadata' ? 'Details only' :
    access === 'summary' ? 'Message previews' : 'Full messages'
  const enabled = rules?.filter(item => item.enabled)
  const open = single || expanded
  return <li className="hook-source" hidden={hidden}>
    <div>
      <div className="context-line">
        <h3>
          <HumanConnectorIcon adapterId={adapterId} />
          <bdi>{title}</bdi>{(!displayName || duplicate) && <> · <code>{channelId}</code></>}
        </h3>
        <strong className="hook-receiving">{stale ? 'Last confirmed · ' : ''}{status}</strong>
      </div>
      <details className="context-home">
        <summary>{displayName && humanConnectorName(adapterId) + ' · '}Account <code>{accountId}</code> · Subscription details</summary>
        {displayName && <p>Source <code>{channelId}</code></p>}
        <p>Subscription <code>{subscriptionId}</code></p>
        {(single || !open) && <p>Reading limit · {limit}</p>}
      </details>
      {!context ? <p>Refresh to check receiving and reading limits.</p> :
        context.archive ? <p>History only. New events need a live subscription.</p> :
        !context.receiving ? <p>Turn on receiving in Subscriptions to process new events.</p> :
        !executable && <p>Event execution unavailable for this source. Calendar records are separate.</p>}
    </div>
    {!single && <div className="context-line">
      <div className="hook-source-summary">
        {open && <span>Reading limit · {limit}</span>}
        {!open && (enabled?.length ? enabled.map(rule => <div key={rule.event}>
          <strong>{hookLabels[rule.event]}</strong> → {ruleDestination(rule)}
        </div>) : <span>No enabled rules</span>)}
        {!open && rules?.some(item => item.issue) && <p role="alert">Check rule issues.</p>}
        {!open && hook.enabled && <span>Calendar records on</span>}
      </div>
      <Button aria-label={(open ? 'Hide' : 'View') + ' rules for ' + title + ' · ' + channelId + ' · ' + accountId}
        disabled={open && saving} aria-expanded={open} aria-controls={id} onClick={() => expand(!open)}>{open ? 'Hide rules' : 'View rules'}</Button>
    </div>}
    <div id={id} className="hook-source-details" hidden={!open}>{open && children()}</div>
  </li>
}

/** Filter only the loaded page. Keep expanded editors mounted with their own drafts. */
export function HookSources({ hooks, stale, pending, editing, children }: {
  hooks: readonly AutomationHook[]; stale: boolean; pending: string | undefined
  editing(hook: AutomationHook): boolean; children(hook: AutomationHook): ReactNode
}) {
  const [query, search] = useState('')
  const duplicates = useMemo(() => repeatedNames(hooks.map(hook => hook.displayName)), [hooks])
  const term = query.trim().toLowerCase()
  const matches = term && new Set(hooks.filter(({ source, displayName, subscriptionId }) =>
    [displayName, source.channelId, source.accountId, humanConnectorName(source.adapterId), subscriptionId]
      .some(value => value?.toLowerCase().includes(term))))
  return <>
    {(hooks.length > 1 || query) && <SearchInput className="hook-source-filter" aria-label="Find a subscription"
      value={query} onValueChange={search} placeholder="Find a source or account on this page" clearLabel="Clear subscription search"
      onKeyDown={event => {
        if (event.key === 'Escape' && query) { event.preventDefault(); search('') }
      }} />}
    {matches && !matches.size && <p role="status">No matching subscriptions on this page.</p>}
    <ul>{hooks.map(hook => <Source key={hook.subscriptionId} hook={hook} stale={stale} single={hooks.length === 1}
      hidden={!!matches && !matches.has(hook)} duplicate={!!hook.displayName && duplicates.has(hook.displayName)}
      saving={pending === hook.subscriptionId} editing={editing(hook)}>{() => children(hook)}</Source>)}</ul>
  </>
}

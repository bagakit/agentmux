import { useContext, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { NativeSelect, Textarea } from '@agentmux/client-ui/input'
import { presentError } from '@agentmux/client-ui/error-presentation'
import type { AutomationHook, AutomationHookResultMap, AutomationHookRule } from '@agentmux/core'
import { api } from '../../../lib/api'
import { hookEvents, hookLabels, hookTiming, requiresTriage } from '../../../lib/mote-automation'
import { levels } from '../context/grantPolicy'
import { forGrant, readContext } from '../../../lib/context-observation'
import { sourceKey } from '../../../lib/context-source'
import { humanConnectorName } from '../context/HumanConnectorCatalog'
import { HookSetupSession } from '../context/ContextHome'
import type { Home } from '../context/LocalMotePane'
import { forSelected } from '../context/selected-sources'
import { messageTextLimit } from './hook-reading'
import './automation-hooks.css'

type Event = AutomationHookRule['event']
type Source = Pick<AutomationHook, 'source' | 'subscriptionId'> & { displayName?: string | undefined }
type Check = { hook: AutomationHook; outcome?: string } | { issue: string; missing?: boolean }
const destinations = {
  main: 'Private Main · current subscription',
  hits: 'Dedicated Thread per source · read matches',
  count: 'Dedicated Thread per source · count only',
  shared: 'Shared automation Thread · count only'
}
type Destination = keyof typeof destinations
export type BatchHookDraft = { sources: Source[]; event: Event | ''; prompt: string; destination: Destination; excluded: Set<string> }

function unavailable(check: Check | undefined, event: Event | '') {
  if (!check) return 'Checking…'
  if ('issue' in check) return check.issue
  const { context, executable, rules, eventTypes } = check.hook
  if (!context) return 'Receiving status unknown'
  if (context.archive) return 'History only'
  if (!context.receiving) return 'Receiving off'
  if (!executable || !rules) return 'Rules unavailable'
  if (!event) return 'Choose an event'
  if (!(eventTypes ?? hookEvents).some(item => item === event)) return 'Different source type'
  const existing = rules.find(item => item.event === event)
  if (existing) return existing.enabled ? 'Already enabled' : 'Existing rule paused'
}

function buildRule(event: Event, destination: Destination, prompt: string): AutomationHookRule {
  const common = { event, prompt, revision: 0, ...hookTiming(event) }
  if (destination === 'main') return { ...common, destination: { kind: 'mote' } }
  if (destination === 'shared') return { ...common, thread: 'shared' }
  return { ...common, thread: 'reuse', ...(destination === 'hits' && { access: 'hits' as const }) }
}

export type HookReview = { order: number; hooks: Map<string, AutomationHook | null> }
type HookPage = AutomationHookResultMap['automation.hooks'] & { order: number }
type Props = {
  home: Home
  onSaved?(): void
  startRead?(): number
  onReviewed?(result: HookReview): void
  onInspect(subscriptionId: string, receiving: boolean): void
}

export function BatchHooks(props: Props & (
  { sources: Source[]; selectionKey: string } | { page: HookPage | undefined; cursor: string | null; issue: boolean }
)) {
  const { home } = props
  const { drafts } = useContext(HookSetupSession)!
  const [editing, setEditing] = useState<string>()
  const key = JSON.stringify([home.target, 'page' in props ? ['hooks', props.cursor] : ['access', props.selectionKey]])
  const prior = drafts.get(key)
  const sources = 'page' in props ? !props.issue && props.page && props.page.hooks.length > 1 ? props.page.hooks : [] : props.sources
  if (home.archived || !prior && !sources.length && editing !== key) return null
  if (editing !== key) return <Button variant="primary" onClick={() => setEditing(key)}>
    {prior ? 'Continue hook setup' : 'Set up multiple hooks'}
  </Button>
  return <BatchEditor key={key} {...props} initial={sources} draftKey={key} close={() => setEditing(undefined)} />
}

function BatchEditor({ home, initial, page, startRead, onReviewed, onSaved, onInspect, draftKey, close }: Props & {
  initial: Source[]; page?: HookPage | undefined
  draftKey: string; close(): void
}) {
  const { drafts, pending } = useContext(HookSetupSession)!
  const mounted = useRef(false)
  // Membership and exclusions belong to this edit, even when the page changes.
  // Only the current eligibility of those exact grants follows newer reads.
  const [draft, setDraft] = useState<BatchHookDraft>(() => drafts.get(draftKey) ?? {
    sources: initial.map(({ subscriptionId, source, displayName }) => ({ subscriptionId, source, displayName })),
    event: '', destination: 'main', prompt: '', excluded: new Set<string>()
  })
  const { event, destination, prompt, excluded, sources } = draft
  const [review, setReview] = useState(() => ({ order: 0, checks: new Map<string, Check>() }))
  const checks = useMemo(() => {
    if (!page || page.order <= review.order) return review.checks
    const byId = new Map(page.hooks.map(hook => [hook.subscriptionId, hook]))
    return new Map<string, Check>(sources.map(row => {
      const hook = byId.get(row.subscriptionId)
      return [row.subscriptionId, hook && sourceKey(row.source) === sourceKey(hook.source)
        ? { hook } : { issue: 'Not on this page. Recheck access.' }]
    }))
  }, [page, review, sources])
  function update(order: number, checks: Map<string, Check>) {
    setReview({ order, checks })
    if (!onReviewed) return
    // Only a successful empty lookup can remove a row from an older list.
    const hooks = new Map<string, AutomationHook | null>()
    for (const [id, result] of checks) {
      if ('hook' in result) hooks.set(id, result.hook)
      else if (result.missing) hooks.set(id, null)
    }
    onReviewed({ order, hooks })
  }
  const [busy, setBusy] = useState(false)
  const [revision, refresh] = useState(0)
  const [notice, report] = useState('')
  const [discarding, discard] = useState(false)
  function edit(next: Partial<BatchHookDraft>) {
    const value = { ...draft, ...next }
    if (notice) report('')
    drafts.set(draftKey, value)
    setDraft(value)
  }

  async function check(row: Source): Promise<Check> {
    try {
      const { hooks } = await api.automation.call('automation.hooks', { target: home.target, subscriptionId: row.subscriptionId })
      const hook = hooks.find(item => item.subscriptionId === row.subscriptionId && sourceKey(item.source) === sourceKey(row.source))
      return hook ? { hook } : { issue: 'Grant unavailable', missing: !hooks.length }
    } catch (error) { return { issue: presentError(error) } }
  }

  useLayoutEffect(() => {
    mounted.current = true
    const order = startRead?.() ?? 0
    setReview({ order, checks: new Map() })
    report('')
    setBusy(true)
    // The Hooks pane already receives live inventory. A batch opened directly
    // from a grant has no such parent and checks only its original selection.
    const matches = forGrant(home.target)
    const ids = new Set(sources.map(row => row.subscriptionId))
    const keys = new Set(sources.map(row => sourceKey(row.source)))
    const release = readContext(startRead ? undefined : change => {
      if (change.kind === 'source') return keys.has(sourceKey(change.source))
      return (change.kind === 'hook' || change.kind === 'subscription') &&
        matches(change) && ids.has(change.subscriptionId)
    }, async current => {
      const results = new Map<string, Check>()
      let waited = false
      await forSelected(sources, async row => {
        const write = pending.get(row.subscriptionId)
        if (write) { waited = true; await write }
        if (current()) results.set(row.subscriptionId, await check(row))
      })
      if (!current()) return
      update(order, results)
      setBusy(false)
      if (waited) onSaved?.()
    })
    return () => { release(); mounted.current = false }
  }, [revision])

  const options = new Set<Event>()
  if (event) options.add(event)
  for (const result of checks.values()) if ('hook' in result && result.hook.executable)
    for (const item of result.hook.eventTypes ?? hookEvents) {
      // Private triage needs the person's per-source configuration and templates.
      if (!requiresTriage(item)) options.add(item)
    }
  const countOnly = destination === 'count' || destination === 'shared'
  const fixedReading = countOnly ? 'Count only' : event === 'document' ? 'Editor and time only' : undefined
  const rows = sources.map(row => {
    const result = checks.get(row.subscriptionId)
    const reason = unavailable(result, event)
    const checked = !reason && !excluded.has(row.subscriptionId)
    const scope = result && 'hook' in result ? result.hook.context : undefined
    // The result of the last submission survives the subsequent inventory read.
    const attempt = review.checks.get(row.subscriptionId)
    const outcome = notice && attempt && 'hook' in attempt && attempt.outcome
    const limit = scope && event && !fixedReading ? messageTextLimit(scope, event) : undefined
    const label = reason ?? fixedReading ?? limit?.label ?? (scope?.read === 'full' ? 'Full matched text' : 'Plain text previews only')
    return { row, scope, reason, checked, outcome, label, limit }
  })
  const ready = rows.flatMap(({ row, checked }) => checked ? [row] : [])
  const limited = rows.flatMap(({ row, checked, scope, limit }) =>
    checked && scope && limit ? [{ row, scope, reason: limit.label }] : [])
  const canSubmit = event && prompt.trim() && ready.length && !busy
  async function submit() {
    if (!canSubmit || !event) return
    const rule = buildRule(event, destination, prompt)
    setBusy(true)
    const order = startRead?.() ?? 0
    const next = new Map(checks)
    let enabled = 0
    if (ready.some(row => pending.has(row.subscriptionId))) {
      setBusy(false)
      refresh(n => n + 1)
      return
    }
    const writing = forSelected(ready, async row => {
      // A rule may have been edited or paused elsewhere after this preview.
      // Never adopt its revision, even when the prompt looks identical.
      const original = await check(row)
      const id = row.subscriptionId
      next.set(id, original)
      if (unavailable(original, event) || !('hook' in original)) return
      const prior = checks.get(id)
      if (!prior || !('hook' in prior) || prior.hook.context?.read !== original.hook.context?.read ||
          prior.hook.context?.retention !== original.hook.context?.retention) {
        next.set(id, { ...original, outcome: 'Access changed. Review before retrying.' })
        return
      }
      try {
        const hook = await api.automation.call('automation.hook', {
          target: home.target, subscriptionId: id, enabled: true, rule, expectedContext: original.hook.context!
        })
        const confirmed = hook.rules?.some(item => item.enabled && item.event === event)
        next.set(id, { hook, outcome: confirmed ? 'Created' : 'Change unconfirmed' })
        if (confirmed) enabled++
      } catch (error) {
        // A missing reply is not a refusal. Re-read the same subscription before offering retry.
        const latest = await check(row)
        next.set(id, 'hook' in latest ? { ...latest, outcome: 'Change unconfirmed. ' + presentError(error) } : latest)
      }
    })
    // Reserve the complete selection, including rows still waiting for a worker.
    for (const row of ready) pending.set(row.subscriptionId, writing)
    try { await writing } finally {
      for (const row of ready) pending.delete(row.subscriptionId)
    }
    if (enabled === ready.length && drafts.get(draftKey) === draft) drafts.delete(draftKey)
    if (!mounted.current) return
    update(order, next)
    report(enabled + ' of ' + ready.length + ' changes confirmed.' +
      (enabled < ready.length ? ' Check the current rules below before retrying.' : ''))
    setBusy(false)
    onSaved?.()
  }

  const timing = event && hookTiming(event)
  return <section className="hook-batch context-detail" aria-label="Set up multiple hooks">
    <div className="context-line">
      <h3>New hooks for {home.name}</h3>
      <Button disabled={busy} onClick={close}>Close</Button>
    </div>
    <p>Use one prompt for the original selection. New sources and existing rules stay unchanged.</p>
    <fieldset disabled={busy}>
      <label>When
        <NativeSelect aria-label="Batch event" value={event} onChange={e => edit({ event: e.target.value as Event })}>
          <option value="" disabled>Choose an event</option>
          {[...options].map(item => <option key={item} value={item}>{hookLabels[item]}</option>)}
        </NativeSelect>
      </label>
      {event && <>
        <label>What should {home.name} do?
          <Textarea rows={3} aria-label="Batch prompt" maxLength={8192} value={prompt}
            placeholder="Tell me privately if the release date changes. Skip routine discussion."
            onChange={e => edit({ prompt: e.target.value })} />
        </label>
        <label>Run in
          <NativeSelect aria-label="Batch destination" value={destination} onChange={e => edit({ destination: e.target.value as Destination })}>
            {Object.entries(destinations).map(([value, title]) => <option key={value} value={value}>{title}</option>)}
          </NativeSelect>
        </label>
        <p>{destination === 'main' ? 'Main receives a count and can check each source within its existing grant.'
          : destination === 'hits' ? 'Each Thread can check matches within that source’s reading limits.'
          : 'The Thread cannot use this rule to read content.'}</p>
        {timing && <p>Wait {timing.debounceMs / 1000} s after the last match, up to {timing.maxWaitMs / 1000} s.
          {event === 'group' && ' A separate @mention rule takes priority.'}</p>}
      </>}
      <ul>{rows.map(({ row, scope, reason, checked, outcome, label, limit }) => {
        const { source, displayName, subscriptionId: id } = row
        return <li key={id} className="context-line">
          <div>
            <label>
              <input type="checkbox" aria-label={'Include ' + source.channelId + ' · ' + source.accountId} checked={checked} disabled={!!reason}
                onChange={e => {
                  const next = new Set(excluded)
                  if (e.target.checked) next.delete(id)
                  else next.add(id)
                  edit({ excluded: next })
                }} />
              <span>{displayName ?? humanConnectorName(source.adapterId)} · <code>{source.channelId}</code></span>
            </label>
            <small>{source.accountId}</small>
            <strong className="hook-reading" data-limited={checked && (!!limit || !!fixedReading) || undefined}>{label}</strong>
            {outcome && <small>{outcome}</small>}
          </div>
          {scope && !scope.archive && <Button onClick={() => onInspect(id, scope.receiving)}>
            {scope.receiving ? 'View rules' : 'Manage receiving'}
          </Button>}
        </li>
      })}</ul>
    </fieldset>
    {!!ready.length && (fixedReading || limited.length > 0) &&
      <div className="hook-batch-limit">
        <p role="status">{countOnly
          ? 'Count only. These Threads cannot tell what changed from the activity count.'
          : event === 'document' ? 'Only the editor and time are available. Mote cannot tell what changed in the document.'
          : <>{limited.length} {limited.length === 1 ? 'hook' : 'hooks'} can run on events alone. {home.name} cannot tell what changed without message text.</>}</p>
        {!!limited.length && <div>{limited.map(({ row: { source, displayName, subscriptionId }, scope, reason }) =>
          <details key={subscriptionId}>
            <summary>
              <strong>{displayName ?? humanConnectorName(source.adapterId)}</strong> · {reason}
              <small>Check access · <code>{source.channelId}</code> · Account <code>{source.accountId}</code></small>
            </summary>
            <p>Subscription <code>{subscriptionId}</code></p>
            <p>Retention · {levels[scope.retention]}<br />Reading access · {levels[scope.read]}</p>
          </details>)}</div>}
      </div>}
    {notice && <p role="status">{notice}</p>}
    <div className="context-actions">
      <Button variant="primary" disabled={!canSubmit} onClick={() => void submit()}>Enable {ready.length} {ready.length === 1 ? 'hook' : 'hooks'}</Button>
      <Button disabled={busy} onClick={() => refresh(n => n + 1)}>Recheck</Button>
      {drafts.has(draftKey) && (discarding ? <>
        <Button disabled={busy} onClick={() => discard(false)}>Keep draft</Button>
        <Button variant="danger" disabled={busy} onClick={() => { drafts.delete(draftKey); close() }}>Discard hook draft</Button>
      </> : <Button disabled={busy} onClick={() => discard(true)}>Discard draft…</Button>)}
    </div>
  </section>
}

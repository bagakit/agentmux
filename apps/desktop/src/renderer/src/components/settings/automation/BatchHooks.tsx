import { useContext, useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { NativeSelect, Textarea } from '@agentmux/client-ui/input'
import { presentError } from '@agentmux/client-ui/error-presentation'
import type { AutomationHook, AutomationHookRule } from '@agentmux/core'
import { api } from '../../../lib/api'
import { hookEvents, hookLabels, hookTiming } from '../../../lib/mote-automation'
import { sourceKey } from '../context/ContextConversation'
import { humanConnectorName } from '../context/HumanConnectorCatalog'
import { HookSetupSession } from '../context/ContextHome'
import type { Home } from '../context/LocalMotePane'
import { forSelected } from '../context/selected-sources'
import './automation-hooks.css'

type Event = AutomationHookRule['event']
type Source = Pick<AutomationHook, 'source' | 'subscriptionId'> & { displayName?: string | undefined }
type Check = { hook: AutomationHook; outcome?: string } | { issue: string }
const destinations = {
  main: 'Private Main · current subscription',
  hits: 'Dedicated Thread per source · read matches',
  count: 'Dedicated Thread per source · count only',
  shared: 'Shared automation Thread · count only'
}
type Destination = keyof typeof destinations
export type BatchHookDraft = { event: Event | ''; prompt: string; destination: Destination; excluded: Set<string> }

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

function reading(scope: NonNullable<AutomationHook['context']>, event: Event, destination: Destination) {
  if (destination === 'count' || destination === 'shared') return 'Count only'
  if (event === 'document') return 'Editor and time only'
  if (scope.read === 'metadata' || scope.retention === 'metadata') return 'No new message text'
  if (scope.read === 'full') return 'Full matched text'
  return event === 'mention' ? 'Mention text withheld' : 'Plain text previews only'
}

function buildRule(event: Event, destination: Destination, prompt: string): AutomationHookRule {
  const common = { event, prompt, revision: 0, ...hookTiming(event) }
  if (destination === 'main') return { ...common, destination: { kind: 'mote' } }
  if (destination === 'shared') return { ...common, thread: 'shared' }
  return { ...common, thread: 'reuse', ...(destination === 'hits' && { access: 'hits' as const }) }
}

type Props = {
  home: Home
  sources: Source[]
  onSaved?(): void
  onInspect(subscriptionId: string, receiving: boolean): void
}

export function BatchHooks(props: Props) {
  const { home, sources } = props
  const { drafts } = useContext(HookSetupSession)!
  const [editing, setEditing] = useState<string>()
  if (home.archived || !sources.length) return null
  const key = JSON.stringify([home.target, sources.map(row => JSON.stringify([row.subscriptionId, sourceKey(row.source)])).sort()])
  if (editing !== key) return <Button variant="primary" onClick={() => setEditing(key)}>
    {drafts.has(key) ? 'Continue hook setup' : 'Set up multiple hooks'}
  </Button>
  return <BatchEditor key={key} {...props} draftKey={key} close={() => setEditing(undefined)} />
}

function BatchEditor({ home, sources, onSaved, onInspect, draftKey, close }: Props & {
  draftKey: string; close(): void
}) {
  const { drafts, pending } = useContext(HookSetupSession)!
  const mounted = useRef(false)
  const [checks, update] = useState(new Map<string, Check>())
  const [busy, setBusy] = useState(false)
  const [revision, refresh] = useState(0)
  const [notice, report] = useState('')
  const [draft, setDraft] = useState<BatchHookDraft>(() => drafts.get(draftKey) ??
    { event: '', destination: 'main', prompt: '', excluded: new Set<string>() })
  const { event, destination, prompt, excluded } = draft
  function edit(next: Partial<BatchHookDraft>) {
    const value = { ...draft, ...next }
    if (notice) {
      report('')
      update(new Map([...checks].map(([id, result]) => [id, 'hook' in result ? { hook: result.hook } : result])))
    }
    drafts.set(draftKey, value)
    setDraft(value)
  }

  async function check(row: Source): Promise<Check> {
    try {
      const { hooks } = await api.automation.call('automation.hooks', { target: home.target, subscriptionId: row.subscriptionId })
      const hook = hooks.find(item => item.subscriptionId === row.subscriptionId && sourceKey(item.source) === sourceKey(row.source))
      return hook ? { hook } : { issue: 'Grant unavailable' }
    } catch (error) { return { issue: presentError(error) } }
  }

  useLayoutEffect(() => {
    mounted.current = true
    update(new Map())
    report('')
    let current = true, waited = false
    const results = new Map<string, Check>()
    setBusy(true)
    void forSelected(sources, async row => {
      const write = pending.get(row.subscriptionId)
      if (write) { waited = true; await write }
      if (current) results.set(row.subscriptionId, await check(row))
    }).then(() => {
      if (!current) return
      update(results)
      setBusy(false)
      if (waited) onSaved?.()
    })
    return () => { current = false; mounted.current = false }
  }, [revision])

  const options = new Set<Event>()
  for (const result of checks.values()) if ('hook' in result && result.hook.executable)
    for (const item of result.hook.eventTypes ?? hookEvents) options.add(item)
  const ready = sources.filter(row => !excluded.has(row.subscriptionId) && !unavailable(checks.get(row.subscriptionId), event))
  const limited = ready.filter(row => {
    const result = checks.get(row.subscriptionId)
    if (!result || !('hook' in result)) return false
    const scope = result.hook.context
    return scope?.read === 'metadata' || scope?.retention === 'metadata' || (event === 'mention' && scope?.read === 'summary')
  }).length
  const countOnly = destination === 'count' || destination === 'shared'
  const canSubmit = event && prompt.trim() && ready.length && !busy
  async function submit() {
    if (!canSubmit || !event) return
    const rule = buildRule(event, destination, prompt)
    setBusy(true)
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
    update(next)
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
    <p>Use one prompt for several sources. Existing and paused rules stay unchanged.</p>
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
      <ul>{sources.map(({ source, displayName, subscriptionId: id }) => {
        const result = checks.get(id)
        const reason = unavailable(result, event)
        const scope = result && 'hook' in result && result.hook.context
        return <li key={id} className="context-line">
          <div>
            <label>
              <input type="checkbox" aria-label={'Include ' + source.channelId + ' · ' + source.accountId} checked={!reason && !excluded.has(id)} disabled={!!reason}
                onChange={e => {
                  const next = new Set(excluded)
                  if (e.target.checked) next.delete(id)
                  else next.add(id)
                  edit({ excluded: next })
                }} />
              <span>{displayName ?? humanConnectorName(source.adapterId)} · <code>{source.channelId}</code></span>
            </label>
            <small>{source.accountId} · {reason || (scope && event && reading(scope, event, destination))}</small>
            {result && 'hook' in result && result.outcome && <small>{result.outcome}</small>}
          </div>
          {scope && !scope.archive && <Button onClick={() => onInspect(id, scope.receiving)}>
            {scope.receiving ? 'View rules' : 'Manage receiving'}
          </Button>}
        </li>
      })}</ul>
    </fieldset>
    {!!ready.length && (countOnly || event === 'document' || limited > 0) &&
      <p className="hook-batch-limit" role="status">{countOnly
        ? 'Count only. These Threads cannot tell what changed from the activity count.'
        : event === 'document' ? 'Only the editor and time are available. Mote cannot tell what changed in the document.'
        : <>{limited} selected {limited === 1 ? 'source has' : 'sources have'} no readable text for this event. Mote cannot tell what changed there. Check source retention and reading access for content alerts.</>}</p>}
    {notice && <p role="status">{notice}</p>}
    <div className="context-actions">
      <Button variant="primary" disabled={!canSubmit} onClick={() => void submit()}>Enable {ready.length} {ready.length === 1 ? 'hook' : 'hooks'}</Button>
      <Button disabled={busy} onClick={() => refresh(n => n + 1)}>Recheck</Button>
    </div>
  </section>
}

import { useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { NativeSelect, Switch } from '@agentmux/client-ui/input'
import { presentError } from '@agentmux/client-ui/error-presentation'
import type { AutomationHook, AutomationHookParamsMap, AutomationHookResultMap } from '@agentmux/core'
import { sourceKey } from '../../../lib/context-source'
import { hookEvents, hookLabels, isDocumentEvent, requiresTriage } from '../../../lib/mote-automation'
import { HumanConnectorIcon, humanConnectorName } from '../context/HumanConnectorCatalog'
import { GrantTarget, repeatedNames } from '../context/ContextConversation'
import { selectedSubscription } from '../context/ContextHome'
import { BatchHooks, type HookReview } from './BatchHooks'
import { HookPreview } from './HookPreview'
import { HookIntake, type IntakeDrafts } from './HookIntake'
import { HookActivity } from './HookActivity'
import { HookRuleEditor, type HookDrafts } from './HookRuleEditor'
import { ContextSyncStatus } from '../../ContextSyncStatus'
import { forGrant, readContext } from '../../../lib/context-observation'
import { api } from '../../../lib/api'
import type { SettingsPaneProps } from '../settings-catalog'
import { LocalMotePane, type Home } from '../context/LocalMotePane'
import { useSettingsSave } from '../SettingsSaveBar'
import './automation-hooks.css'

const observationOptions = {
  '': ['Counts only', 'Threads receive the event and count. Managing hooks grants no message access.'],
  main: ['Wake private Main', 'Main can send events to its own conversation and check activity using its existing subscription.'],
  hits: ['Thread · Matches', 'Main can let a dedicated Thread read the events that triggered its run.'],
  around: ['Thread · Matches and context', 'Main can let a dedicated Thread read matches and up to five shared records on each side.']
} satisfies Record<NonNullable<AutomationHook['delegatedObservation']> | '', [string, string]>

type HookInventory = {
  inventory?: AutomationHookResultMap['automation.hooks'] & { order: number }
  reviewed?: HookReview
}

function currentPage({ inventory, reviewed }: HookInventory) {
  if (!inventory || !reviewed || reviewed.order <= inventory.order) return inventory
  return { ...inventory, hooks: inventory.hooks.flatMap(item => {
    const latest = reviewed.hooks.get(item.subscriptionId)
    return latest === null ? [] : [latest ?? item]
  }) }
}

function HookRules({ home, active, onNavigate, selected, drafts }: Pick<SettingsPaneProps, 'active' | 'onNavigate'> & {
  home: Home; selected: string | undefined; drafts: HookDrafts
}) {
  // List and targeted reads share the same ordering for this Home. An
  // inventory response includes members, but no delivery revision.
  const serial = useRef(0)
  const startRead = () => ++serial.current
  const [reads, update] = useState<HookInventory>({})
  const page = useMemo(() => currentPage(reads), [reads])
  const duplicates = useMemo(() => repeatedNames(page?.hooks.map(hook => hook.displayName) ?? []), [page])
  const [after, setAfter] = useState<string | null>(null)
  const [revision, setRevision] = useState(0)
  const [issue, setIssue] = useState('')
  const [reading, setReading] = useState(false)
  const [observed, setObserved] = useState('')
  const [writeTarget, setWriteTarget] = useState<{ subscriptionId: string; draftKey: string | undefined }>()
  const save = useSettingsSave()
  const key = JSON.stringify(home.target)
  useEffect(() => {
    if (!active) return
    setReading(true)
    const matches = forGrant(home.target, selected)
    return readContext(change => {
      if (change.kind === 'subscription' || change.kind === 'hook') return matches(change)
      return change.kind === 'source' && sourceKey(change.source)
    }, async current => {
      const order = startRead()
      try {
        const result = await api.automation.call('automation.hooks', { target: home.target, ...(selected ? { subscriptionId: selected } : after && { after }) })
        if (!current(result.hooks.map(item => sourceKey(item.source)))) return
        update(previous => ({ ...previous, inventory: { ...result, order } }))
        setIssue('')
        setReading(false)
        setObserved(new Date().toLocaleTimeString())
      } catch (error) {
        if (current()) { setReading(false); setIssue(presentError(error)) }
      }
    })
  }, [active, key, selected, after, revision])

  function refresh(cursor: string | null) {
    save.resolve()
    if (cursor !== after) update({})
    setAfter(cursor)
    setRevision(value => value + 1)
  }

  function change(hook: AutomationHook, patch: Omit<AutomationHookParamsMap['automation.hook'], 'target' | 'subscriptionId'>, draftKey?: string) {
    return save.run(async () => {
      setWriteTarget({ subscriptionId: hook.subscriptionId, draftKey })
      const saved = await api.automation.call('automation.hook', {
        target: home.target, subscriptionId: hook.subscriptionId, ...patch
      })
      const order = startRead()
      update(previous => {
        const latest = currentPage(previous)
        if (!latest) return previous
        const hooks = latest.hooks.map(row => row.subscriptionId === saved.subscriptionId ? saved : row)
        return { inventory: { ...latest, order, hooks } }
      })
      refresh(after)
    })
  }

  return <section className="hook-subscriptions" aria-label="Existing subscriptions">
    <ContextSyncStatus />
    <div className="context-line">
      <h3>Existing subscriptions</h3>
      <div className="context-actions">
        <Button onClick={() => onNavigate('automation-matters')}>Follow-ups</Button>
        {selected && <Button onClick={() => onNavigate('automation-hooks', JSON.stringify({ target: home.target }))}>Show all</Button>}
        <Button disabled={save.saving} onClick={() => refresh(after)}>Refresh</Button>
      </div>
    </div>
    <p>Choose which new events start work for {home.name}. These rules use the access already granted to each subscription. Sending replies requires separate permission.</p>
    {active && !selected && <BatchHooks key={after} home={home} page={page} cursor={after} issue={!!issue}
      startRead={startRead} onReviewed={reviewed => update(previous => ({ ...previous, reviewed }))}
      onSaved={() => refresh(after)} onInspect={(subscriptionId, receiving) => onNavigate(
        receiving ? 'automation-hooks' : 'context-subscriptions', JSON.stringify({ target: home.target, subscriptionId }))} />}
    {page && (reading || issue) && <p role="status">Last confirmed at {observed}. {reading ? 'Refreshing…' : 'Current rule status is unknown.'}</p>}

    {issue && <p role="alert">{issue}</p>}
    {!page ? !issue && <p role="status">Loading hooks…</p> :
      page.hooks.length ? <ul>{page.hooks.map(hook => {
        const { subscriptionId, source, displayName, enabled, delegated, executable } = hook
        const chat = source.channelId + ' · ' + source.accountId
        const known = hook.rules?.map(item => item.event) ?? []
        const document = hook.eventTypes?.some(isDocumentEvent) || known.some(isDocumentEvent)
        const offered = hook.eventTypes ?? (document ? ['document'] as const : hookEvents)
        const events = new Set([...(executable ? offered : []), ...known])
        const unsupported = (Object.keys(hookLabels) as (keyof typeof hookLabels)[]).filter(event =>
          requiresTriage(event) && isDocumentEvent(event) === !!document && !events.has(event))
        const observation = hook.delegatedObservation ?? ''
        const available = !home.archived && !!executable
        const route = JSON.stringify({ target: home.target, subscriptionId })
        const status = !hook.context ? 'Status unknown' : hook.context.archive ? 'History only'
          : hook.context.receiving ? 'Receiving' : 'Receiving off'
        const configured = hook.rules?.filter(item => item.enabled).length ?? 0
        const access = hook.context?.read
        return <li className="hook-source" key={subscriptionId}>
          <div>
            <div className="context-line">
              <h3>
                <HumanConnectorIcon adapterId={source.adapterId} />
                {displayName ? <bdi>{displayName}</bdi> : humanConnectorName(source.adapterId)}
                {(!displayName || duplicates.has(displayName)) && <> · <code>{source.channelId}</code></>}
              </h3>
              <strong className="hook-receiving">{reading || issue ? 'Last confirmed · ' : ''}{status}</strong>
            </div>
            <details className="context-home">
              <summary>{displayName && humanConnectorName(source.adapterId) + ' · '}Account <code>{source.accountId}</code> · Subscription details</summary>
              {displayName && <p>Source <code>{source.channelId}</code></p>}
              <p>Subscription <code>{subscriptionId}</code></p>
              <p>Reading limit · {!access ? 'Unconfirmed' : access === 'metadata' ? 'Details only' :
                access === 'summary' ? 'Message previews' : 'Full messages'}</p>
            </details>
            {!hook.context ? <p>Refresh to check receiving and reading limits.</p> :
              hook.context.archive ? <p>History only. New events need a live subscription.</p> :
              !hook.context.receiving ? <p>Receiving is off. Turn it on in Subscriptions to process new events.</p> :
              !executable && <p>Event execution unavailable for this source. Calendar records are separate.</p>}
          </div>
          {writeTarget?.subscriptionId === subscriptionId && save.error && <p role="alert">{save.error} <Button onClick={() => refresh(after)}>Refresh rules</Button></p>}
          {active && <HookActivity name={home.name} displayName={displayName} target={home.target} source={source} subscriptionId={subscriptionId}
            saving={save.saving} onFollowUp={followUp => change(hook, { enabled: true, followUp })}>
            <Button onClick={() => onNavigate('context-subscriptions', route)}>Subscriptions</Button>
            <Button onClick={() => onNavigate('context-access', route)}>Access &amp; Permissions</Button>
          </HookActivity>}
          {(available || !!hook.rules?.length) && <section aria-label="Event execution rules">
            <div className="hook-rule-heading">
              <h4>Event execution rules</h4>
              <span>{configured} enabled{hook.context?.receiving === false && ' · waiting for receiving'}</span>
            </div>
            {[...events].map(event => {
              const supported = !!executable && offered.some(item => item === event)
              const draftKey = JSON.stringify([key, subscriptionId, event])
              const rule = hook.rules?.find(item => item.event === event)
              return (available || rule) && <HookRuleEditor key={event} event={event} rule={rule}
                target={home.target} active={active} hooks={page.hooks}
                drafts={drafts} draftKey={draftKey}
                hook={hook} executable={supported} available={available && supported} saving={save.saving}
                writeState={writeTarget?.draftKey === draftKey ? save.state : 'idle'}
                moteName={home.name}
                onSave={(enabled, input, submittedDraft) => change(hook, { enabled, rule: input }, submittedDraft)} />
            })}
            {!!unsupported.length && <p className="context-home">Not supported by this source · {unsupported.map(event => hookLabels[event]).join(', ')}</p>}
          </section>}
          <HookPreview hook={hook} archived={home.archived} />
          <details className="hook-controls">
            <summary>Calendar {enabled ? 'on' : 'off'} · Main management {delegated ? 'on' : 'off'}</summary>
            <GrantTarget name={home.name} source={source} displayName={displayName} />
            <p>These controls are independent. Only you can enable private triage or account discovery. Neither setting lets Main reply on your behalf.</p>
          <div className="context-line">
            <div><h4>Calendar records</h4><p>Record unread activity at each heartbeat, without message text. This does not run a Hook or mark items reviewed. Turning it off stops Calendar records only.</p></div>
            <Switch aria-label={'Record activity in Calendar for ' + chat}
              checked={enabled} disabled={save.saving || (home.archived && !enabled)} onChange={() => void change(hook, { enabled: !enabled })} />
          </div>
          {(executable || delegated) && <div className="context-line">
            <div><h4>Allow Main to manage hooks</h4>
              <p>{delegated
                ? 'Permission stays with this Mote when Main changes. Turning it off pauses hooks last saved by Main. It does not change Calendar records.'
                : 'Turn this on to let this Mote’s current and future private Main choose events and prompts for this source. It does not start event execution or enable Calendar records.'}</p>
            </div>
            <Switch aria-label={'Allow Main to manage hooks for ' + chat}
              checked={!!delegated} disabled={save.saving || (!available && !delegated)} onChange={() => void change(hook, { enabled, delegated: !delegated })} />
          </div>}
          {delegated && <div>
            <label>What Main can set up
              <NativeSelect aria-label={'Observation permission for ' + chat} disabled={save.saving || !available}
                value={observation} onChange={e => {
                  const scope = e.target.value as keyof typeof observationOptions
                  void change(hook, { enabled, delegated: true, ...(scope && { delegatedObservation: scope }) })
                }}>
                {Object.entries(observationOptions).map(([value, [label]]) => <option key={value} value={value}>{label}</option>)}
              </NativeSelect>
            </label>
            <p>{observationOptions[observation][1]} Reading limits still apply. Changing this pauses Main’s rules outside the new scope.</p>
          </div>}
          <details><summary>What can Main see?</summary>
            <p>This Mote’s private Main can see the subscription ID, account, {document ? 'document' : 'chat'} and calendar setting. Managing hooks grants no message access to Main. Check Access &amp; Permissions for its separate reading limits.</p>
          </details>
          </details>
        </li>
      })}</ul> : <p>{selected ? 'This subscription is unavailable. Check access for this Mote or show all chats.'
        : after ? 'No more sources.' : 'Share a source with this Mote in Access & Permissions before setting up rules.'}</p>}
    <div className="context-actions">
      {!page?.hooks.length && <>
        <Button onClick={() => onNavigate('context-subscriptions')}>Subscriptions</Button>
        <Button onClick={() => onNavigate('context-access')}>Access &amp; Permissions</Button>
      </>}
      {after && <Button disabled={save.saving} onClick={() => refresh(null)}>First page</Button>}
      {page?.next && <Button disabled={save.saving} onClick={() => refresh(page.next)}>Next page</Button>}
    </div>
  </section>
}

export function AutomationHooksPane({ active, onNavigate, navigationRequest }: SettingsPaneProps) {
  // Editors can remount on a targeted visit, page change or Show all. Keep only open drafts in this Settings window.
  const [intake] = useState<IntakeDrafts>(() => ({ edits: new Map(), writes: new Map() }))
  const [drafts] = useState<HookDrafts>(() => new Map())
  return <LocalMotePane active={active} onNavigate={onNavigate} navigationRequest={navigationRequest}>
    {home => {
      const selected = selectedSubscription(navigationRequest?.field, home.target)
      return <>
        <HookIntake key={home.id} home={home} active={active} drafts={intake} />
        <HookRules key={JSON.stringify([home.id, selected])} home={home} active={active} selected={selected} drafts={drafts} onNavigate={onNavigate} />
      </>
    }}
  </LocalMotePane>
}

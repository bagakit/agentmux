import { useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { NativeSelect, Textarea, TextInput } from '@agentmux/client-ui/input'
import type { AutomationHook, AutomationHookParamsMap, AutomationConversationChoice, AutomationConversationTarget } from '@agentmux/core'
import { hookLabels, hookTiming, isDocumentEvent, requiresTriage, threadLabels, triageLimit, type HookRule } from '../../../lib/mote-automation'
import { HumanConnectorIcon, humanConnectorName } from '../context/HumanConnectorCatalog'
import type { useSettingsSave } from '../SettingsSaveBar'
import { HookTriage, readTriage, triageDraft, TriageSummary } from './HookTriage'
import { HookDestinationPicker } from './HookDestinationPicker'

type RuleInput = NonNullable<AutomationHookParamsMap['automation.hook']['rule']>
type Place = NonNullable<RuleInput['thread']> | AutomationConversationTarget['kind'] | 'triage'
const places = { ...threadLabels, triage:'Private Main triage', mote:'Mote main conversation', thread:'Existing internal Thread', agent:'Private member Agent' } satisfies Record<Place,string>
const place = (rule?: RuleInput): Place => rule?.triage ? 'triage' : rule?.destination?.kind ?? rule?.thread ?? 'reuse'
const address = (target?: AutomationConversationTarget) => target?.kind === 'agent' ? target.agentId : target?.kind === 'thread' ? target.threadId : ''

export function ruleDestination(rule: HookRule) {
  return places[place(rule)]
}

function choice(where: Place, id: string): AutomationConversationChoice {
  if (where === 'mote' || where === 'triage') return { destination:{kind:'mote'} }
  if (where === 'thread') return { destination:{kind:'thread',threadId:id} }
  if (where === 'agent') return { destination:{kind:'agent',agentId:id} }
  return { thread:where }
}

type Draft = { revision: number; place: Place; id: string; access: RuleInput['access']; prompt: string; quiet: string; limit: string; triage: ReturnType<typeof triageDraft> }

export type HookDrafts = Map<string, Draft>

const chatAccess = { hits: 'Matched messages', around: 'Matches and nearby messages' }
const documentAccess = { hits: 'Matched edits', around: 'Matches and nearby observations' }

function milliseconds(seconds: string) {
  return /^\d+(?:\.\d{1,3})?$/.test(seconds) ? Math.round(Number(seconds) * 1000) : NaN
}

export function HookRuleEditor({ event, rule, available, executable, saving, writeState, onSave, hook, drafts, draftKey, moteName, target, active, hooks }: {
  drafts: HookDrafts; draftKey: string
  target: AutomationHookParamsMap['automation.hooks']['target']; active: boolean; hooks: readonly AutomationHook[]
  event: HookRule['event']; hook: AutomationHook; rule: HookRule | undefined; available: boolean; executable: boolean; saving: boolean
  writeState: ReturnType<typeof useSettingsSave>['state']
  moteName: string
  onSave(enabled: boolean, input: RuleInput, submittedDraft?: string): Promise<boolean>
}) {
  const [draft, edit] = useState(() => drafts.get(draftKey))
  function setDraft(value: Draft | undefined) {
    if (value) drafts.set(draftKey, value)
    else if (drafts.get(draftKey) === draft) drafts.delete(draftKey)
    edit(value)
  }
  const { source, subscriptionId, context } = hook
  const receiving = context?.receiving
  const title = hookLabels[event]
  const fixed = requiresTriage(event)
  const limit = triageLimit(hook, event)
  const blocked = !executable ? 'This source does not support this event.' : (fixed || rule?.triage) && limit
  const state = !rule?.enabled ? 'Paused' : blocked ? 'Unavailable' : receiving === false
    ? 'Waiting for subscription' : receiving ? 'Enabled' : 'Status unknown'
  const revision = rule?.revision ?? 0
  const open = () => setDraft({
    revision, place: fixed ? 'triage' : place(rule), triage: triageDraft(event, rule?.triage), id: address(rule?.destination), access: rule?.access, prompt: rule?.prompt ?? '',
    quiet: String((rule ?? hookTiming(event)).debounceMs / 1000),
    limit: String((rule ?? hookTiming(event)).maxWaitMs / 1000)
  })
  const debounceMs = milliseconds(draft?.quiet ?? '')
  const maxWaitMs = milliseconds(draft?.limit ?? '')
  const stale = draft && draft.revision !== revision
  const invalidTime = !(debounceMs >= 0 && maxWaitMs > 0 && maxWaitMs >= debounceMs && maxWaitMs <= 3600000)
  const triaging = draft?.place === 'triage'
  const result = triaging ? readTriage(event, draft.triage) : undefined
  const triage = result && 'value' in result ? result.value : undefined
  const issue = result && 'issue' in result ? result.issue : undefined
  const unchanged = rule && draft && draft.prompt === rule.prompt && draft.place === place(rule) && draft.id === address(rule.destination) && draft.access === rule.access &&
    debounceMs === rule.debounceMs && maxWaitMs === rule.maxWaitMs &&
    JSON.stringify(draft.triage) === JSON.stringify(triageDraft(event, rule.triage))
  const submit = async () => {
    if (draft && (!triaging || triage && !limit) && await onSave(rule?.enabled ?? true, {
      event, ...choice(draft.place,draft.id), ...(triage && { triage }), ...(draft.access && { access: draft.access }), prompt: draft.prompt, debounceMs, maxWaitMs, revision: draft.revision
    }, draftKey)) setDraft(undefined)
  }
  const accessLabels = isDocumentEvent(event) ? documentAccess : chatAccess
  return <section className="hook-rule" aria-label={title}>
    <div className="context-line">
      <div>
        <strong>{title}</strong>
        {rule && <p>{state} · {ruleDestination(rule)} · v{revision} · {rule.triage ? <TriageSummary triage={rule.triage} /> : rule.access ? accessLabels[rule.access] : 'Count only'}</p>}
        {!rule && fixed && <p>{event === 'command' ? 'Mention yourself, then use ! or a named command such as !swarm.'
          : event === 'reaction' ? 'Your new reactions on saved messages. Requires continuous collection.'
          : event === 'broadcast' ? 'A group message that mentions everyone.' : 'A comment that mentions you. The comment text stays private.'}</p>}
        {blocked && <p>{blocked}</p>}
        {rule?.managedByMain && <p>Managed by Main. Saving or pausing this rule takes it out of Main’s control.</p>}
        {rule?.destination && address(rule.destination) && <details className="context-home"><summary>Destination ID</summary><code>{address(rule.destination)}</code></details>}
      </div>
      <div className="context-actions">
        {rule && <Button disabled={saving || ((!available || !!blocked) && !rule.enabled)} aria-label={(rule.enabled ? 'Pause ' : 'Resume ') + title}
          onClick={() => void onSave(!rule.enabled, { event, revision, ...choice(place(rule),address(rule.destination)), ...(rule.triage && { triage: rule.triage }), ...(rule.access && { access: rule.access }), prompt: rule.prompt,
            debounceMs: rule.debounceMs, maxWaitMs: rule.maxWaitMs })}>{rule.enabled ? 'Pause' : 'Resume'}</Button>}
        {!draft && <Button disabled={saving || (!rule && !!blocked)} aria-label={(rule ? 'Edit ' : 'Set up ') + title} onClick={open}>{rule ? 'Edit' : 'Set up'}</Button>}
      </div>
    </div>
    {writeState === 'saved' && !draft && rule && <p role="status">{title} saved for {moteName} · <code>{source.channelId}</code></p>}
    {rule?.issue && <p role="alert">{rule.issue}</p>}
    {draft && <fieldset disabled={saving}>
      <div className="hook-edit-context" data-hook-edit-context aria-label="Current hook target">
        <div>
          <strong>Editing for {moteName}</strong>
          <p><HumanConnectorIcon adapterId={source.adapterId} />{humanConnectorName(source.adapterId)} · <code>{source.channelId}</code></p>
        </div>
        <p className="hook-edit-context__ids">
          Account <code>{source.accountId}</code> · Subscription <code>{subscriptionId}</code>
        </p>
      </div>
      <label>Prompt<Textarea rows={3} aria-label="Hook prompt" maxLength={8192} placeholder={isDocumentEvent(event) ? 'What should this Mote do when the document changes?' : 'What should this Mote do when messages arrive?'}
        value={draft.prompt} onChange={e => setDraft({ ...draft, prompt: e.target.value })} /></label>
      {!fixed && <label>Run in<NativeSelect aria-label="Hook Thread" value={draft.place}
        onChange={e => setDraft({ ...draft, place: e.target.value as Place, id: '', access: undefined })}>
        {(['reuse','shared','thread','mote','agent','per-occurrence'] as const).map(value =>
          <option key={value} value={value}>{places[value]}</option>)}
        {(hook.triageSupported || triaging) && <option value="triage" disabled={!!limit}>{places.triage}</option>}
      </NativeSelect></label>}
      {limit && !blocked && (hook.triageSupported || triaging) && <p>{limit}</p>}
      {triaging && <HookTriage event={event} draft={draft.triage} update={triage => setDraft({ ...draft, triage })} />}
      {issue && <p role="alert">{issue}</p>}
      {active && (draft.place === 'thread' || draft.place === 'agent') && <HookDestinationPicker
        key={draftKey + draft.place} kind={draft.place} target={target} hooks={hooks}
        value={draft.id} onChange={id => setDraft({ ...draft, id })} />}
      {draft.place === 'mote' && <p>The notification gives this Mote’s current private Main a count, even after a handoff. Main can look up matches within its active subscription.</p>}
      {draft.place === 'per-occurrence' && <p>Each batch starts a separate Thread with the match count.</p>}
      {draft.place === 'shared' && <p>Shared Threads receive only the match count. Other schedules and hooks can use this Thread.</p>}
      {draft.place === 'reuse' && <>
        <label>What this dedicated Thread can read
          <NativeSelect aria-label={event === 'document' ? 'Hook edit access' : 'Hook message access'} value={draft.access ?? ''}
            onChange={e => setDraft({ ...draft, access: (e.target.value || undefined) as Draft['access'] })}>
            <option value="">Count only</option>
            <option value="hits">{accessLabels.hits}</option>
            <option value="around">{accessLabels.around}</option>
          </NativeSelect>
        </label>
        {draft.access && <p>{draft.access === 'around' ? 'Includes a limited number of nearby shared records. ' : ''}This subscription’s reading limits apply.</p>}
      </>}
      {(draft.access || rule?.access) && <p>Changing access leaves previously read records in the Thread.</p>}
      <div className="hook-timing">
        <label>Quiet time (s)<TextInput aria-label="Quiet time (s)" inputMode="decimal" value={draft.quiet}
          onChange={e => setDraft({ ...draft, quiet: e.target.value })} /></label>
        <label>Max wait (s)<TextInput aria-label="Max wait (s)" inputMode="decimal" value={draft.limit}
          onChange={e => setDraft({ ...draft, limit: e.target.value })} /></label>
      </div>
      <p>Quiet time restarts with each match. Max wait limits the batch from its first match. Delivery may take longer.</p>
      {invalidTime && <p role="alert">Use 0–3600 seconds with up to 3 decimals. Max wait must be positive and at least as long as quiet time.</p>}
      {stale && <p role="alert">The saved rule changed. Copy any edits before reloading.</p>}
      <p className="hook-edit-context__save" data-hook-edit-context-save aria-label="Current hook target">
        <strong>{title}</strong> for <strong>{moteName}</strong> · {places[draft.place]}{draft.id && <> · <code>{draft.id}</code></>}<br />
        <HumanConnectorIcon adapterId={source.adapterId} />{humanConnectorName(source.adapterId)} · <code>{source.channelId}</code>
        {' · '}Account <code>{source.accountId}</code> · Subscription <code>{subscriptionId}</code>
      </p>
      <div className="context-actions">
        {stale ? <Button onClick={open}>Reload rule</Button> :
          <Button variant="primary" disabled={!available || !draft.prompt.trim() || (triaging && (!!limit || !triage)) ||
            ((draft.place === 'agent' || draft.place === 'thread') && !draft.id) || invalidTime || !!unchanged} onClick={() => void submit()}>
            {writeState === 'saving' ? 'Saving…' : rule ? rule.enabled ? 'Save changes' : 'Save paused rule' : 'Enable hook'}
          </Button>}
        <Button onClick={() => setDraft(undefined)}>Cancel</Button>
      </div>
    </fieldset>}
  </section>
}

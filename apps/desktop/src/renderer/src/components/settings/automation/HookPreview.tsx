import { HookCheck } from './HookCheck'
import { useState } from 'react'
import { NativeSelect } from '@agentmux/client-ui/input'
import { SegmentedControl } from '@agentmux/client-ui/components/SegmentedControl'
import type { AutomationHook, AutomationHookParamsMap } from '@agentmux/core'
import { hookEvents, isDocumentEvent, requiresTriage, triageLimit, type HookRule } from '../../../lib/mote-automation'
import { messageTextLimit } from './hook-reading'
import { TriageSummary } from './HookTriage'
import { groupFallback, ruleDestination } from './HookRuleEditor'

type Event = HookRule['event']
type Scope = NonNullable<AutomationHook['context']>
const examples = { group: 'Group message', mention: 'Group @me', direct: 'Direct message', document: 'Document edit',
  command: 'My command', reaction: 'My reaction', broadcast: 'Group @all', 'document-mention': 'Document @me' } satisfies Record<Event, string>

function reading(scope: Scope, rule: HookRule, event: Event) {
  if (rule.triage) return isDocumentEvent(event) ? 'Document activity details only.' : 'Full messages within this subscription.'
  if (rule.destination?.kind === 'mote') return 'Event and count only. Main can check activity separately within its subscription.'
  if (!rule.access || rule.thread !== 'reuse') return 'Event and count only. This rule gives no access to source records.'
  if (event === 'document') return 'Editor and modification time only. Document contents are never collected.'
  const limit = messageTextLimit(scope, event)
  const match = limit ? 'Match status only. ' + limit.reason
    : scope.read === 'full' ? 'Full text of the matched message.'
    : 'Up to 240 characters of plain text. Mentions, attachments and structured messages have no preview.'
  if (rule.access === 'hits') return match
  const nearby = scope.read === 'metadata' ? 'details' : 'previews'
  return match + ' Plus ' + nearby + ' for up to 5 shared messages before and 5 after, where available.'
}

function timing(rule: HookRule) {
  if (!rule.debounceMs) return 'Try delivery as soon as a match is detected.'
  return 'Try delivery after ' + rule.debounceMs / 1000 + ' s without another match, or ' + rule.maxWaitMs / 1000 + ' s from the first match, whichever comes first.'
}

// A hypothetical platform event and the last saved settings only. The Host classifies and delivers real events.
function Outcome({ hook, archived, event }: { hook: AutomationHook; archived: boolean; event: Event }) {
  const { context, rules } = hook
  if (!context) return <p>Subscription status and reading limits are unknown. Refresh or check Subscriptions.
    {!hook.executable && ' Event execution unavailable for this source.'}</p>
  if (context.archive) return <p>History only. New activity cannot start a run. Share a live source in Access &amp; Permissions.</p>
  if (!context.receiving) return <p>Receiving is off. Rules are saved. No new runs or heartbeat records until you turn receiving on in Subscriptions. Only new activity can trigger a run after that.</p>
  if (!hook.executable) return <p>Event execution unavailable for this source.</p>

  const exact = rules?.find(item => item.event === event)
  const rule = exact?.enabled ? exact : groupFallback(hook, event)
  const limit = (requiresTriage(rule?.event ?? event) || rule?.triage) && triageLimit(hook, event)
  if (limit) return <p>{limit}</p>
  if (!rule) return <p>No run. {exact ? 'This rule is paused.' : 'There is no rule for this event.'}
    {event === 'mention' && ' No group rule is enabled either.'}</p>
  return <>
    {archived && <p>Archiving this Mote leaves existing rules on. Pause this rule to stop new runs.</p>}
    {event === 'mention' && <p>{rule.event === 'mention'
      ? 'A platform-confirmed @mention takes priority. It counts once.'
      : 'No @mention rule is enabled, so the group rule handles this once.'}</p>}
    {event === 'broadcast' && rule.event === 'group' && <p>The regular group rule also handles @all.</p>}
    {event === 'command' && <p>Only a self-mention followed by a listed command matches.</p>}
    {event === 'reaction' && <p>Only a new reaction you add with a listed key matches. Requires continuous collection.</p>}
    <dl>
      <dt>Goes to</dt><dd>{ruleDestination(rule)}</dd>
      {rule.triage && <><dt>Scope</dt><dd><TriageSummary triage={rule.triage} /></dd></>}
      <dt>Can read</dt><dd>{reading(context, rule, event)}</dd>
      <dt>When</dt><dd>{timing(rule)} Delivery can take longer if busy.</dd>
    </dl>
    {rule.issue && <p role="alert">Live checks are unconfirmed. See the rule below.</p>}
    <details key={rule.event}><summary>Saved instructions</summary><p>{rule.prompt}</p>
      {rule.triage?.shortcuts?.map(item => <p key={item.key}><code>{item.key}</code> · {item.prompt}</p>)}
      {rule.triage?.excludedSenderIds && <p>Excluded sender IDs · {rule.triage.excludedSenderIds.join(', ')}</p>}
    </details>
  </>
}

export function HookPreview({ hook, archived, target }: {
  hook: AutomationHook; archived: boolean; target: AutomationHookParamsMap['automation.hooks']['target']
}) {
  const events = hook.eventTypes ?? (hook.rules?.some(item => item.event === 'document') ? ['document'] as const : hookEvents)
  const [selected, setEvent] = useState<Event>('group')
  const choices = events.map(value => ({ value, label: examples[value] }))
  if (!choices.length) return <p>Event execution unavailable for this source.</p>
  const event = choices.find(item => item.value === selected)?.value ?? choices[0]!.value
  if (choices.length === 1 && event === 'document') return <section className="context-detail hook-preview" aria-label="Preview a document edit">
    <strong>When another person edits the document</strong>
    <p>Checks see the last editor and time only. Several changes can appear as one edit.</p>
    <Outcome hook={hook} archived={archived} event={event} />
    <HookCheck hook={hook} target={target} event={event} />
  </section>
  return <section className="context-detail hook-preview" aria-label="Preview the next message">
    <div>
      <strong>What if the next {choices.some(item => requiresTriage(item.value)) ? 'event' : 'message'} is…</strong>
      <p>Preview saved rules only. No real messages, runs or changes.</p>
    </div>
    {choices.length <= 3
      ? <SegmentedControl aria-label="Example message" options={choices} value={event} onValueChange={setEvent} />
      : <NativeSelect aria-label="Example event" value={event} onChange={e => setEvent(e.target.value as Event)}>
          {choices.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
        </NativeSelect>}
    <div role="status" aria-atomic="true"><Outcome hook={hook} archived={archived} event={event} /></div>
    {event === 'reaction' && hook.rules?.some(rule => rule.event === event)
      ? <p>Use Check rule under My reactions to verify a key and review the latest reaction.</p>
      : <HookCheck hook={hook} target={target} event={event} />}
  </section>
}

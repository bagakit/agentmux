import { useRef, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { TextInput } from '@agentmux/client-ui/input'
import type { AutomationHook, AutomationHookParamsMap, AutomationHookPreview, AutomationHookSample } from '@agentmux/core'
import { api } from '../../../lib/api'
import { sourceKey } from '../../../lib/context-source'
import { hookLabels } from '../../../lib/mote-automation'
import { activityStatus } from './HookActivity'

type Target = AutomationHookParamsMap['automation.hooks']['target']
type Props = { target: Target; hook: AutomationHook; event: AutomationHookSample['event'] }
type Observation = NonNullable<AutomationHookPreview['latest']>

const checkLabels = {
  reaction: 'Check rule', command: 'Check command', direct: 'Check direct message', group: 'Check group message',
  broadcast: 'Check @all', mention: 'Check group mention', document: 'Check document edit',
  'document-mention': 'Check document mention'
} satisfies Record<Props['event'], string>

const outcomes = {
  match: 'Would match a new, verified event.',
  unsupported: 'This source does not support this event.',
  'no-rule': 'No saved rule handles this event.',
  paused: 'The saved rule is paused.',
  'not-receiving': 'This subscription is not receiving live events.',
  'insufficient-access': 'Check this subscription’s reading and retention limits.',
  'collection-required': 'Turn on continuous full collection for this source.',
  'unlisted-key': 'This key is not on the saved rule.',
  excluded: 'This sender is excluded.',
  unconfirmed: 'Live eligibility is unconfirmed. Check the source and try again.'
} satisfies Record<AutomationHookPreview['outcome'], string>

const reasons = {
  'before-start': 'Predates the active rule or collection period.',
  'original-unavailable': 'The original version could not be verified.',
  'unlisted-key': 'No shortcut for this key.',
  'previously-handled': 'Already handled under an earlier rule.',
  withdrawn: 'Reaction removed before delivery.',
  duplicate: 'Already recorded. No new run.',
  matched: 'Matched the saved rule.'
} satisfies Record<Observation['reason'], string>

function Original({ target, hook, receiptId, sequence }: Pick<Props, 'target' | 'hook'> & { receiptId: number; sequence: number }) {
  const [state, set] = useState<{ text?: string; pending?: boolean; issue?: boolean }>({})
  async function read() {
    set({ pending: true })
    try {
      const record = await api.automation.call('automation.hit', { target, receiptId, sequence })
      if (record.receiptId !== receiptId || record.hit.sequence !== sequence || record.hit.state !== 'current' ||
          sourceKey(record.source) !== sourceKey(hook.source)) return set({ issue: true })
      const { issue, preview, truncated } = record.hit
      set({ text: record.event?.text || issue || (preview
        ? preview + (truncated ? '…' : '')
        : 'No text available for this message.') })
    } catch { set({ issue: true }) }
  }
  return <>
    <Button disabled={state.pending} aria-expanded={!!state.text} onClick={() => state.text ? set({}) : void read()}>
      {state.pending ? 'Checking original…' : state.text ? 'Hide original' : 'View original'}
    </Button>
    {state.issue && <p role="status">Original unavailable. Check access or try again.</p>}
    {state.text && <blockquote><bdi>{state.text}</bdi></blockquote>}
  </>
}

function Latest({ latest, hook, target }: Pick<Props, 'target' | 'hook'> & { latest: Observation | undefined }) {
  const { execution, receiptId } = latest ?? {}
  return <div className="hook-check__latest" aria-label="Latest verified reaction">
    <strong>Latest verified reaction</strong>
    {!latest ? <p>No reaction confirmed for this rule yet.</p> : <>
      <p><code>{latest.key}</code> · <time>{new Date(latest.at).toLocaleString()}</time> · Rule v{latest.revision}</p>
      <p>{reasons[latest.reason]}</p>
      {execution && receiptId && <>
        <p>Receipt #{receiptId} · {activityStatus[execution.status]}
          {execution.count > 1 && ' · ' + execution.count + ' matches grouped'}
          {execution.status === 'accepted' && ' · Completion unconfirmed'}
        </p>
        {execution.following && <p>Following receipt #{execution.following}</p>}
        {execution.observingUntil && <p>Observation deadline · {new Date(execution.observingUntil).toLocaleString()}</p>}
        {execution.issue && <p>{execution.issue}</p>}
        <Original key={receiptId + '-' + latest.sequence} target={target} hook={hook} receiptId={receiptId} sequence={latest.sequence} />
      </>}
    </>}
  </div>
}

// Scope in-flight reads and displayed originals to the same saved grant and rule versions.
function scope({ target, hook, event }: Props) {
  return JSON.stringify([target, sourceKey(hook.source), hook.subscriptionId, event, hook.context, hook.executable,
    hook.eventTypes, hook.rules?.map(rule => [rule.event, rule.enabled, rule.revision, rule.issue])])
}

export function HookCheck(props: Props) {
  return <Check key={scope(props)} {...props} />
}

function Check({ target, hook, event }: Props) {
  const keyed = event === 'command' || event === 'reaction'
  const label = event === 'command' ? 'Example command' : event === 'reaction' ? 'Example reaction key' : 'Sender ID (optional)'
  const [value, edit] = useState(() => hook.rules?.find(rule => rule.event === event)?.triage?.shortcuts?.[0]?.key ?? '')
  const [result, show] = useState<{ preview: AutomationHookPreview; value: string; at: string }>()
  const [state, set] = useState<'idle' | 'pending' | 'failed' | 'changed'>('idle')
  const serial = useRef(0)
  const valid = !keyed || (event === 'reaction' ? /^\S{1,64}$/.test(value) : /^!(?:[A-Za-z][A-Za-z0-9_-]{0,31})?$/.test(value))
  async function check() {
    if (!valid || state === 'pending') return
    const current = ++serial.current
    set('pending')
    const preview: AutomationHookSample = keyed ? {event, key: value} : event === 'direct' && value ? {event, senderId: value} : {event}
    try {
      const page = await api.automation.call('automation.hooks', {target, subscriptionId: hook.subscriptionId, preview})
      if (serial.current !== current) return
      const saved = page.hooks[0]
      if (!saved || page.hooks.length !== 1 || scope({target, event, hook: saved}) !== scope({target, event, hook})) {
        show(undefined)
        return set('changed')
      }
      if (!page.preview) return set('failed')
      show({preview: page.preview, value, at: new Date().toLocaleTimeString()})
      set('idle')
    } catch { if (serial.current === current) set('failed') }
  }
  const outcome = result?.value === value ? result.preview : undefined
  return <div className="hook-check" aria-label="Check saved rule">
    <div className="hook-check__controls">
      {(keyed || event === 'direct') && <label>{label}
        <TextInput aria-label={label} value={value} maxLength={keyed ? event === 'reaction' ? 64 : 33 : 256}
          onChange={e => { ++serial.current; set('idle'); edit(e.target.value) }}
          onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); void check() } }} />
      </label>}
      <Button disabled={!valid || state === 'pending'} onClick={() => void check()}>
        {state === 'pending' ? 'Checking…' : checkLabels[event]}
      </Button>
    </div>
    {event === 'reaction' && <p>Saved settings only. No run or reply.</p>}
    <div role="status" aria-atomic="true">
      {!valid && <p>{event === 'command' ? 'Enter ! or a command like !review.' : 'Enter an exact key without spaces.'}</p>}
      {state === 'failed' && <p>Check unavailable. {result && 'Showing the previous check. '}Try again.</p>}
      {state === 'changed' && <p>Subscription or rule changed. Refresh rules before checking again.</p>}
      {outcome && <p>{keyed && <><code><bdi>{value}</bdi></code> · </>}<strong>{outcomes[outcome.outcome]}</strong> {outcome.ruleEvent && hookLabels[outcome.ruleEvent] + ' · '}{result?.at}</p>}
    </div>
    {event === 'reaction' && result && <Latest target={target} hook={hook} latest={result.preview.latest} />}
  </div>
}

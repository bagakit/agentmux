import { useId, useState, type Ref } from 'react'
import type { ContextSource } from '@agentmux/core'
import { renderAmuxProtocol } from '@agentmux/core/amux-protocol'
import { useContextRead } from '../context/useContextRead'
import { sourceKey } from '../../../lib/context-source'
import { Button } from '@agentmux/client-ui/components/Button'
import { Textarea, TextInput } from '@agentmux/client-ui/input'
import { isDocumentEvent, type HookRule } from '../../../lib/mote-automation'
import './hook-reaction.css'

type Event = HookRule['event']
type Triage = NonNullable<HookRule['triage']>
type Shortcut = NonNullable<Triage['shortcuts']>[number]
type TriageDraft = { minutes: string; shortcuts: Shortcut[]; excluded: string }

export function triageDraft(event: Event, triage?: Triage): TriageDraft {
  const shortcuts = event === 'command' || event === 'reaction'
    ? [{ key: event === 'command' ? '!' : '', prompt: '' }] : []
  return {
    minutes: String(triage ? triage.followUpMs / 60000 : event === 'reaction' ? 0 : 30),
    shortcuts: triage?.shortcuts ?? shortcuts,
    excluded: triage?.excludedSenderIds?.join('\n') ?? ''
  }
}

export function followUpDuration(value: string, intake: boolean) {
  const minutes = Number(value)
  if (/^\d+(?:\.\d+)?$/.test(value) && (!intake && minutes === 0 || minutes >= 1 && minutes <= 1440))
    return Math.round(minutes * 60000)
}

const validReactionKey = (key: string) => !!key && !/\s/.test(key) && key.length <= 64

export function readTriage(event: Event, draft: TriageDraft, intake = false): { issue: string; incomplete?: boolean } | { value: Triage } {
  const followUpMs = followUpDuration(draft.minutes, intake)
  if (followUpMs === undefined)
    return { issue: intake ? 'Use 1–1440 minutes for each new chat.' : 'Use 1–1440 minutes, or 0 for a single review.' }
  const value: Triage = { followUpMs }
  if (event === 'direct' && draft.excluded.trim()) {
    const ids = draft.excluded.split(/\r?\n/).filter(line => line.trim())
    if (ids.length > 100 || new Set(ids).size !== ids.length) return { issue: 'Use up to 100 distinct sender IDs.' }
    value.excludedSenderIds = ids
  }
  if (event === 'command' || event === 'reaction') {
    const keys = draft.shortcuts.map(item => item.key)
    if (event === 'command' && keys.some(key => !/^!(?:[A-Za-z][A-Za-z0-9_-]{0,31})?$/.test(key)))
      return { issue: 'Use ! alone or ! followed by a letter and up to 31 letters, digits, underscores or hyphens.' }
    if (event === 'reaction' && keys.some(key => key && !validReactionKey(key)))
      return { issue: 'Each reaction needs an exact key of up to 64 characters without spaces.' }
    if (event === 'reaction' && keys.includes('')) return { issue: 'Choose a recent reaction or enter its exact key.', incomplete: true }
    if (new Set(keys).size !== keys.length) return { issue: 'Use a different key for each template.' }
    if (event === 'reaction' && draft.shortcuts.some(item => !item.prompt))
      return { issue: 'Choose a private note or to-do list, or write your own instructions.', incomplete: true }
    if (draft.shortcuts.some(item => !item.prompt.trim() || item.prompt.length > 2000))
      return { issue: 'Add an instruction for every template (up to 2,000 characters).' }
    value.shortcuts = draft.shortcuts
  }
  return { value }
}

export function TriageSummary({ triage }: { triage: Triage }) {
  return <>
    {triage.shortcuts?.map(({ key }) => <code key={key} className="hook-shortcut-key">{key}</code>)}
    {triage.shortcuts && ' · '}
    {triage.excludedSenderIds && <>{triage.excludedSenderIds.length} excluded · </>}
    {triage.followUpMs ? 'Observe updates for ' + triage.followUpMs / 60000 + ' min' : 'Single review'}
  </>
}

// A saved group is a spelling aid only. Nothing here supplies an action ID or
// serves as evidence that the owner added a new reaction.
function ReactionChoices({ source, choose }: { source: ContextSource; choose(key: string): void }) {
  const [open, show] = useState(false)
  const { page, error } = useContextRead(open, 'context.history', open ? {
    source, recent:true, order:'sent', limit:20, bodies:true, rich:'structured', reactions:true
  } : undefined)
  const choices = new Map(page && sourceKey(page.source) === sourceKey(source)
    ? page.reactions?.flatMap(row => row.reactions.filter(item => validReactionKey(item.key)).map(item => [item.key, item.emoji] as const)) : [])
  return <div className="context-actions hook-reaction-choices">
    <Button onClick={() => show(!open)} aria-expanded={open}>{open ? 'Hide recent reactions' : 'Choose a recent reaction'}</Button>
    {open && (error ? <span role="status">Recent keys unavailable. Enter the key manually.</span>
      : !page ? <span role="status">Reading saved reactions…</span>
      : !choices.size ? <span role="status">No reaction keys on the last 20 saved messages.</span>
      : [...choices].map(([key, emoji]) => <Button key={key} aria-label={'Choose ' + key}
          onClick={() => { choose(key); show(false) }}>{emoji && emoji + ' '}<bdi>{key}</bdi></Button>))}
  </div>
}

const note = renderAmuxProtocol('schedule-input', 'reaction-digest')
const todo = renderAmuxProtocol('schedule-input', 'reaction-task')

function ReactionTemplates({ index, prompt, choose }: { index: number; prompt: string; choose(value: string): void }) {
  if (prompt && prompt !== note && prompt !== todo) return <p>Clear the custom instructions to use a preset.</p>
  return <div className="context-actions" role="group" aria-label={'Private output for reaction ' + (index + 1)}>
    <Button className={prompt === note ? 'small-button--active' : undefined} aria-pressed={prompt === note} onClick={() => choose(note)}>Private note</Button>
    <Button className={prompt === todo ? 'small-button--active' : undefined} aria-pressed={prompt === todo} onClick={() => choose(todo)}>Private to-do list</Button>
  </div>
}

type ReactionTarget = { source: ContextSource; sourceName: string; moteName: string; firstKey: Ref<HTMLInputElement> }
type TriageFields = { draft: TriageDraft; update(next: TriageDraft): void; intake?: boolean }

export function ObservationWindow({ draft, update, intake }: TriageFields) {
  return <>
    <label>Observation window (minutes)<TextInput aria-label="Observation window (minutes)" inputMode="decimal"
      value={draft.minutes} onChange={e => update({ ...draft, minutes: e.target.value })} /></label>
    <p>{intake ? 'Choose 1–1440 minutes for each new chat. Only related activity can trigger another review.' :
      'Use 0 for a single review. Related activity can resume review during this window. Use View activity to stop or renew.'}</p>
  </>
}

export function ReactionIntent({ target, shortcut, saved }: {
  target: Pick<ReactionTarget,'sourceName' | 'moteName'>; shortcut: Shortcut; saved?: boolean
}) {
  const { key, prompt } = shortcut
  if (!validReactionKey(key) || !prompt.trim()) return null
  const action = prompt === note ? 'prepare a private note' : prompt === todo ? 'prepare a private to-do list' : 'follow your custom instructions'
  return <p className="hook-reaction-intent">
    {!saved && <><strong>Draft</strong> · </>}When you add <code><bdi>{key}</bdi></code> in <bdi>{target.sourceName}</bdi>, ask <strong><bdi>{target.moteName}</bdi></strong> to {action} in Main.
  </p>
}

export function HookTriage({ event, draft, update, intake, reaction }: TriageFields & { event: Event; reaction?: ReactionTarget }) {
  const id = useId()
  const { shortcuts } = draft
  const command = event === 'command'
  const name = command ? 'Command' : 'Reaction key'
  function replace(index: number, change: Partial<Shortcut>) {
    update({ ...draft, shortcuts: shortcuts.map((item, i) => index === i ? { ...item, ...change } : item) })
  }
  function fill(index: number, change: Partial<Shortcut>) {
    replace(index, change)
    document.getElementById(id + index)?.focus()
  }
  return <div className="hook-triage">
    {!intake && !reaction && <p><strong>Private Main triage</strong> · {isDocumentEvent(event) ? 'Document activity details only.' : 'Uses full messages from this subscription.'} This rule does not grant permission to send a reply.</p>}
    {shortcuts.length > 0 && <>
      {command && <p>Start your own message with a real mention of yourself. Add a case-sensitive command and a space before the request, such as <code>@me ! review this</code> or <code>@me !swarm compare options</code>. Only commands listed here work. Each template adds instructions to the prompt.</p>}
      {shortcuts.map((shortcut, index) => <div className={reaction ? 'hook-reaction' : 'hook-shortcut'} key={index}>
        <label>{name} {index + 1}<TextInput ref={index === 0 ? reaction?.firstKey : undefined}
          aria-label={name + ' ' + (index + 1)} maxLength={command ? 33 : 64}
          placeholder={command ? '!swarm' : 'Exact key, such as STAR'} value={shortcut.key}
          onChange={e => replace(index, { key: e.target.value })} /></label>
        {reaction && <ReactionChoices source={reaction.source} choose={key => fill(index, { key })} />}
        <div className={reaction ? 'hook-reaction-template' : undefined}>
          {reaction && <>
            <ReactionTemplates index={index} prompt={shortcut.prompt} choose={prompt => fill(index, { prompt })} />
            <ReactionIntent target={reaction} shortcut={shortcut} />
          </>}
          <label htmlFor={id + index}>Template {index + 1}</label>
          <div className="context-actions">
            <Textarea id={id + index} rows={command ? 2 : 3} aria-label={'Template ' + (index + 1)} maxLength={2000}
              placeholder={reaction ? 'Choose an output above or write your own instructions.' : undefined}
              value={shortcut.prompt} onChange={e => replace(index, { prompt: e.target.value })} />
            {shortcuts.length > 1 && <Button aria-label={'Remove template ' + (index + 1)}
              onClick={() => update({ ...draft, shortcuts: shortcuts.filter((_, i) => i !== index) })}>Remove</Button>}
          </div>
        </div>
      </div>)}
      {shortcuts.length < 20 && <div className="context-actions">
        <Button onClick={() => update({ ...draft, shortcuts: [...shortcuts, { key: '', prompt: '' }] })}>
          {command ? 'Add command' : 'Add reaction'}
        </Button>
      </div>}
    </>}
    {event === 'direct' && <label>Exclude sender IDs (optional)
      <Textarea aria-label="Excluded sender IDs" rows={2} placeholder="One ID per line, up to 100"
        value={draft.excluded} onChange={e => update({ ...draft, excluded: e.target.value })} />
    </label>}
    {reaction
      ? <p className="hook-reaction-scope">Only new reactions you add after enabling count. Continuous collection must be on. Your Mote reads the full message and relevant context within this subscription. It works in your <strong>private Main conversation</strong> and does not post a reply to the source chat.</p>
      : <ObservationWindow draft={draft} update={update} intake={!!intake} />}
  </div>
}

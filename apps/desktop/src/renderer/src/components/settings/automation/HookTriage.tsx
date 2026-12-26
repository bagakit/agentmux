import { useId, useState } from 'react'
import type { ContextSource } from '@agentmux/core'
import { renderAmuxProtocol } from '@agentmux/core/amux-protocol'
import { useContextRead } from '../context/useContextRead'
import { sourceKey } from '../../../lib/context-source'
import { Button } from '@agentmux/client-ui/components/Button'
import { Textarea, TextInput } from '@agentmux/client-ui/input'
import { isDocumentEvent, type HookRule } from '../../../lib/mote-automation'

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

export function readTriage(event: Event, draft: TriageDraft, intake = false): { issue: string } | { value: Triage } {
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
    if (event === 'reaction' && keys.some(key => !key || /\s/.test(key) || key.length > 64))
      return { issue: 'Each reaction needs an exact key of up to 64 characters without spaces.' }
    if (new Set(keys).size !== keys.length) return { issue: 'Use a different key for each template.' }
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
    ? page.reactions?.flatMap(row => row.reactions.filter(item => !/\s/.test(item.key)).map(item => [item.key, item.emoji] as const)) : [])
  return <div className="context-actions">
    <Button onClick={() => show(!open)} aria-expanded={open}>{open ? 'Hide recent reactions' : 'Choose a recent reaction'}</Button>
    {open && (error ? <span role="status">Recent keys unavailable. Enter the key manually.</span>
      : !page ? <span role="status">Reading saved reactions…</span>
      : !choices.size ? <span>No reaction keys on the last 20 saved messages.</span>
      : [...choices].map(([key, emoji]) => <Button key={key} aria-label={'Choose ' + key}
          onClick={() => { choose(key); show(false) }}>{emoji && emoji + ' '}<bdi>{key}</bdi></Button>))}
  </div>
}

export function HookTriage({ event, draft, update, intake, source }: { event: Event; intake?: boolean; source?: ContextSource; draft: TriageDraft; update(next: TriageDraft): void }) {
  const id = useId()
  const { shortcuts } = draft
  const command = event === 'command'
  const name = command ? 'Command' : 'Reaction key'
  function replace(index: number, change: Partial<Shortcut>) {
    update({ ...draft, shortcuts: shortcuts.map((item, i) => index === i ? { ...item, ...change } : item) })
  }
  function fill(index:number, change:Partial<Shortcut>) {
    replace(index,change)
    document.getElementById(id+index)?.focus()
  }
  return <div className="hook-triage">
    {!intake && <p><strong>Private Main triage</strong> · {isDocumentEvent(event) ? 'Document activity details only.' : 'Uses full messages from this subscription.'} This rule does not grant permission to send a reply.</p>}
    {shortcuts.length > 0 && <>
      <p>{command
        ? <>Start your own message with a real mention of yourself. Add a case-sensitive command and a space before the request, such as <code>@me ! review this</code> or <code>@me !swarm compare options</code>. Only commands listed here work.</>
        : <>Keep continuous collection on. Only a new reaction you add to a saved message can start work. Selecting a key here never reacts or runs a task.</>} Each template adds instructions to the prompt.</p>
      {shortcuts.map(({ key, prompt }, index) => <div className="hook-shortcut" key={index}>
        <label>{name} {index + 1}<TextInput aria-label={name + ' ' + (index + 1)} maxLength={command ? 33 : 64}
          placeholder={command ? '!swarm' : 'Reaction key'} value={key} onChange={e => replace(index, { key: e.target.value })} /></label>
        <div>
          <label htmlFor={id + index}>Template {index + 1}</label>
          {!command && source && <ReactionChoices source={source} choose={key => fill(index, { key })} />}
          {!command && !prompt && <div className="context-actions">
            <Button onClick={() => fill(index, { prompt: renderAmuxProtocol('schedule-input', 'reaction-digest') })}>Digest privately</Button>
            <Button onClick={() => fill(index, { prompt: renderAmuxProtocol('schedule-input', 'reaction-task') })}>Prepare a task</Button>
          </div>}
          <div className="context-actions">
            <Textarea id={id + index} rows={command ? 2 : 6} aria-label={'Template ' + (index + 1)} maxLength={2000}
              value={prompt} onChange={e => replace(index, { prompt: e.target.value })} />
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
    <label>Observation window (minutes)<TextInput aria-label="Observation window (minutes)" inputMode="decimal"
      value={draft.minutes} onChange={e => update({ ...draft, minutes: e.target.value })} /></label>
    <p>{intake ? 'Choose 1–1440 minutes for each new chat. Only related activity can trigger another review.' :
      'Use 0 for a single review. Related activity can resume review during this window. Use View activity to stop or renew.'}</p>
  </div>
}

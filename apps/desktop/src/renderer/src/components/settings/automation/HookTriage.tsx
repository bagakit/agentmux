import { useId } from 'react'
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
    minutes: String(triage ? triage.followUpMs / 60000 : 30),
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

export function HookTriage({ event, draft, update, intake }: { event: Event; intake?: boolean; draft: TriageDraft; update(next: TriageDraft): void }) {
  const id = useId()
  const { shortcuts } = draft
  const command = event === 'command'
  const name = command ? 'Command' : 'Reaction key'
  function replace(index: number, change: Partial<Shortcut>) {
    update({ ...draft, shortcuts: shortcuts.map((item, i) => index === i ? { ...item, ...change } : item) })
  }
  return <div className="hook-triage">
    {!intake && <p><strong>Private Main triage</strong> · {isDocumentEvent(event) ? 'Document activity details only.' : 'Uses full messages from this subscription.'} This rule does not grant permission to send a reply.</p>}
    {shortcuts.length > 0 && <>
      <p>{command
        ? <>Start your own message with a real mention of yourself. Add a case-sensitive command and a space before the request, such as <code>@me ! review this</code> or <code>@me !swarm compare options</code>. Only commands listed here work.</>
        : <>Continuous collection must be on. Enter the exact key for a new reaction you add to a saved message.</>} Each template adds instructions to the prompt.</p>
      {shortcuts.map(({ key, prompt }, index) => <div className="hook-shortcut" key={index}>
        <label>{name} {index + 1}<TextInput aria-label={name + ' ' + (index + 1)} maxLength={command ? 33 : 64}
          placeholder={command ? '!swarm' : 'Reaction key'} value={key} onChange={e => replace(index, { key: e.target.value })} /></label>
        <div>
          <label htmlFor={id + index}>Template {index + 1}</label>
          <div className="context-actions">
            <Textarea id={id + index} rows={2} aria-label={'Template ' + (index + 1)} maxLength={2000}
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

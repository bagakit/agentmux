import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { Switch, TextInput } from '@agentmux/client-ui/input'
import {
  evaluateAgentDeriveCounts, type AgentDerivedAction, type AgentDeriveInputConditions
} from '@agentmux/core/agent-derived-actions'
import { useId } from 'react'

const SelectedIcon = semanticIconComponent('status.selected')
const SOURCES = [
  { value: 'single', label: 'One' },
  { value: 'multiple', label: 'Multiple' },
  { value: 'both', label: 'Either' }
] as const
const INPUTS = [
  { value: 'references', label: 'References', hint: 'Send links that let the recipient read the selected Agents’ work.' },
  { value: 'excerpts', label: 'Excerpts', hint: 'Send selected text. Two replies from one Agent count as two items.' },
  { value: 'mixed', label: 'Any mix', hint: 'Accept Agent references, selected text or a combination of both.' }
] as const
type Rule = Pick<AgentDerivedAction, 'base' | 'sourceCount' | 'inputConditions'>

export function inputSummary({ scope, minItems = 1, maxItems, citations, browser }: AgentDeriveInputConditions): string {
  const count = maxItems === minItems ? String(minItems) : maxItems ? `${minItems}–${maxItems}` : `${minItems}+`
  const noun = scope === 'excerpts' ? 'excerpt' : scope === 'references' ? 'reference' : 'item'
  return `${count} ${noun}${count === '1' ? '' : 's'}${scope === 'mixed' ? ' · Any mix' : ''}${citations ? ' · Citations' : ''}${browser ? ' · Browser' : ''}`
}

function Choices<T extends string>({ label, values, selected, change }: {
  label: string; values: readonly { value: T; label: string }[]; selected: T; change(value: T): void
}) {
  const group = useId()
  return <div className="derive-inputs__row">
    <span id={group}>{label}</span>
    <div role="radiogroup" aria-labelledby={group} className="derived-actions__scope-choices">
      {values.map(option => <label key={option.value} data-selected={selected === option.value || undefined} className="derived-actions__scope-choice">
        <input className="settings-choice-radio" type="radio" name={group} value={option.value} checked={selected === option.value}
          onChange={() => change(option.value)} />
        {option.label}
      </label>)}
    </div>
  </div>
}

/** Preview counts only. The launch surface evaluates the actual selection, including its identities. */
export function DerivedInputExamples({ action }: { action: Rule }) {
  const { scope = 'references', minItems = 1 } = action.inputConditions ?? {}
  const many = Number.isSafeInteger(minItems) ? Math.max(2, minItems) : 2
  const samples = [
    { sourceCount: 1, itemCount: 1 },
    ...(scope !== 'references' ? [{ sourceCount: 1, itemCount: many }] : []),
    { sourceCount: scope === 'references' ? many : 2, itemCount: many }
  ]
  return <div className="derive-inputs__examples" role="group" aria-label="Example selections" aria-live="polite">
    {samples.map(({ sourceCount, itemCount }) => {
      const { eligible, reason } = evaluateAgentDeriveCounts(action, {
        sourceCount, itemCount, kind: scope === 'references' ? 'reference' : 'excerpt'
      })
      const label = `${itemCount} item${itemCount === 1 ? '' : 's'} · ${sourceCount} Agent${sourceCount === 1 ? '' : 's'}`
      return <span key={label} data-eligible={eligible} title={eligible ? 'Available' : reason}>
        {eligible ? <SelectedIcon size={13} aria-label="Available" /> : <span aria-label="Unavailable" role="img">–</span>}
        {label}
      </span>
    })}
  </div>
}

export function DerivedActionInputs({ action, conditions = { scope: 'references' }, update }: {
  action: AgentDerivedAction; conditions: AgentDeriveInputConditions | undefined
  update(patch: Partial<AgentDerivedAction>): void
}) {
  function setCount(field: 'minItems' | 'maxItems', text: string) {
    const next = { ...conditions }
    if (text) next[field] = Number(text)
    else delete next[field]
    update({ inputConditions: next })
  }
  return <fieldset className="derived-actions__base derive-inputs">
    <legend>Input conditions</legend>
    <Choices label="Accept" values={INPUTS} selected={conditions.scope}
      change={scope => update({ inputConditions: { ...conditions, scope } })} />
    <small>{conditions.scope === 'excerpts' && action.sourceCount === 'multiple'
      ? 'Two replies from one Agent count as two items. Include at least two different Agents.'
      : INPUTS.find(option => option.value === conditions.scope)?.hint}</small>
    <Choices label="Source Agents" values={SOURCES} selected={action.sourceCount ?? 'single'} change={sourceCount => update({ sourceCount })} />
    <div className="derive-inputs__row">
      <span>Items</span>
      <div className="derive-inputs__bounds">
        <label>Min<TextInput type="number" aria-label="Minimum items" min={1} step={1} value={conditions.minItems ?? ''}
          placeholder="1" onChange={event => setCount('minItems', event.target.value)} /></label>
        <label>Max<TextInput type="number" aria-label="Maximum items" min={1} step={1} value={conditions.maxItems ?? ''}
          placeholder="Any" onChange={event => setCount('maxItems', event.target.value)} /></label>
      </div>
    </div>
    {conditions.scope === 'excerpts' ? <label className="derive-inputs__citations">
      <Switch checked={!!conditions.citations} onChange={event => {
        const next = { ...conditions }
        if (event.target.checked) next.citations = true
        else delete next.citations
        update({ inputConditions: next })
      }} />
      <span>Request citations <small>Link claims to the selected excerpts.</small></span>
    </label> : null}
    <label className="derive-inputs__browser">
      <Switch checked={!!conditions.browser} onChange={event => update({ inputConditions: { ...conditions, browser: event.target.checked } })} />
      <span>Accept Browser pages <small>Survey sends {conditions.scope === 'references' ? 'links' : 'links and page excerpts'}. Each page counts as one item. Agent counts apply only to Agent sources.</small></span>
    </label>
    <DerivedInputExamples action={action} />
  </fieldset>
}

import { useState } from 'react'
import { prepareAgentDeriveInputs, type AgentDeriveInputConditions } from '@agentmux/core/agent-derived-actions'
import type { FocusContext } from '../lib/focus-context'
import type { QuerySummary, StoredInput } from '../lib/focus-query-rounds'
import { readMaterialReplies } from '../lib/focus-replies'
import { agentFor, excerpt, referenceInput, type MaterialInput } from '../lib/material-derive'
import type { ExistingAgentTarget } from '../lib/session-presentation'
import { materialKey } from '../lib/use-material-draft'
import { ExistingAgentField } from './ExistingAgentField'

type Props = {
  scope: AgentDeriveInputConditions['scope']
  initial: MaterialInput[]
  available: MaterialInput[]
  selected: MaterialInput[]
  history: QuerySummary[]
  sources: readonly FocusContext[]
  busy: boolean
  perform(work: (signal: AbortSignal) => Promise<void>): Promise<void>
  add(item: MaterialInput): void
  addOriginal(input: StoredInput): void
}

export function MaterialPicker({ scope, initial, available, selected, history, sources, busy, perform, add, addOriginal }: Props) {
  const [from, setFrom] = useState<ExistingAgentTarget | null>(null)
  const [found, setFound] = useState<MaterialInput[]>([])
  const excerpts = scope !== 'references'
  const candidates = excerpts ? prepareAgentDeriveInputs([...selected, ...initial, ...available, ...found]).items.slice(selected.length) : []
  function read(target: ExistingAgentTarget) {
    void perform(async signal => {
      const agent = agentFor(target)
      const answers = await readMaterialReplies(agent, sources, signal)
      if (!answers.length) throw new Error('No public final reply found in the recent conversation.')
      setFound(answers.map(answer => excerpt(agent, answer)))
    })
  }
  return <section className="material-picker" aria-label="Add input">
    {excerpts && history.map((step, i) => step.recipient.reply ? <button type="button" key={step.id} className="material-add" disabled={busy}
      onClick={() => addOriginal({ kind: 'excerpt', agent: step.recipient.agent, location: step.recipient.reply!, resultId: step.id })}>
      <span>Result {i + 1} · {step.label}</span>+ {step.recipient.agent.name}</button> : null)}
    <span>{scope === 'excerpts' ? 'Recent replies from' : 'Choose a conversation'}</span>
    <ExistingAgentField language="en" target={from} container={undefined} onSelect={target => {
      setFrom(target); setFound([])
      if (scope === 'excerpts') read(target)
    }} sources={[]} busy={busy} />
    {from && scope !== 'excerpts' && <button className="material-add" type="button" disabled={busy}
      onClick={() => void perform(async () => add(referenceInput(agentFor(from))))}>+ Share a conversation reference</button>}
    {from && scope === 'mixed' && <button className="material-link" type="button" disabled={busy}
      onClick={() => read(from)}>Choose a recent reply</button>}
    {candidates.map(item => <button key={materialKey(item.origin)} className="material-add" type="button" disabled={busy} onClick={() => add(item)}>
      <span>{item.origin.agent.name} · {item.text ?? 'Conversation reference'}</span> +</button>)}
  </section>
}

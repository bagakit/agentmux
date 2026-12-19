import { useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { Textarea } from '@agentmux/client-ui/input'
import { describeError } from '@agentmux/client-ui/error-presentation'
import { allowsAgentDerivedExecutor, prepareAgentDeriveInputs } from '@agentmux/core/agent-derived-actions'
import { type QuerySummary, type StoredInput } from '../lib/focus-query-rounds'
import { materialActions, materialAuthorNumbers, resolveInput, sendMaterials, type MaterialInput } from '../lib/material-derive'
import { materialParents, reviewMaterialAction } from '../lib/material-review'
import { materialKey, materialOrigin, useMaterialDraft } from '../lib/use-material-draft'
import { selectedAgentSession } from '../lib/session-presentation'
import { openOriginalReply } from '../lib/focus-replies'
import type { RevealConversationItem } from '../lib/mailbox-message-navigation'
import type { FocusContext } from '../lib/focus-context'
import { isDeriveSource, matchesDeriveRuntime } from '../lib/derive-source-identity'
import { useAppStore } from '../store'
import { CitedText } from './CitedText'
import { ExistingAgentField } from './ExistingAgentField'
import { DerivedActionPage } from './DerivedActionPage'
import { DeriveLines } from './DeriveLines'
import { MaterialPicker } from './MaterialPicker'
import './material-derive.css'

type Props = {
  citationAvailable?(origin: StoredInput): boolean
  summaryScope?: string | undefined
  draftScope?: string | undefined
  reveal?: RevealConversationItem | undefined
  initial: MaterialInput[]
  available?: MaterialInput[]
  sources: readonly FocusContext[]
  question?: string | undefined
  previous?: QuerySummary | undefined
  history?: QuerySummary[]
  close(): void
  onLocated?(): void
  queued(summary: QuerySummary): void
}
const countLabel = (n: number) => n + (n === 1 ? ' input' : ' inputs')

export function MaterialDerivePage(props: Props) {
  const { initial, citationAvailable, previous, available = [], history = [], question, sources, close, queued, reveal } = props
  const [undo, setUndo] = useState<StoredInput[]>()
  const details = useRef<HTMLDetailsElement>(null)
  const [picker, setPicker] = useState(false)
  const [issue, setIssue] = useState('')
  const [busy, setBusy] = useState(false)
  const surface = useRef<HTMLElement>(null), pending = useRef<AbortController | null>(null)
  const configured = useAppStore(state => state.config?.agentDerivedActions?.actions)
  const options = materialActions(configured)
  const { draft, instruction, entries, update, submitted, saveIssue, retrySave, reading, refresh } = useMaterialDraft(props, options[0]!, !!question && !previous)
  const { action, target, include, inputs } = draft
  const scope = action.inputConditions?.scope ?? 'references'
  const items = entries.flatMap(entry => entry.item ? [entry.item] : [])
  const prepared = prepareAgentDeriveInputs(items)
  const live = options.find(option => option.id === action.id)
  const review = reviewMaterialAction(action, live, items)
  const authors = materialAuthorNumbers(inputs)
  const sourceCount = new Set(authors).size
  const targetIssue = useAppStore(state => {
    if (!target) return
    const session = selectedAgentSession(state.sessions, target)
    if (!session || !matchesDeriveRuntime(state, target)) return 'The original target is unavailable. Check it or choose another Agent.'
    if (isDeriveSource(state, prepared.sources, target)) return 'Choose a recipient outside the selected inputs.'
    if (!allowsAgentDerivedExecutor(review, session.executorId)) return 'This action does not allow the selected Executor.'
  })
  const missing = entries.map(({ input, item }) => !item || input.kind === 'excerpt' && !!input.resultId &&
    !materialParents(input, history).some(step => step.id === input.resultId))
  const unavailable = missing.some(Boolean)
  const incompatible = scope === 'references' && inputs.some(input => input.kind === 'excerpt')
  const problem = incompatible ? 'Remove the replies or choose an action that accepts excerpts.'
    : unavailable ? reading ? 'Checking the saved inputs…' : 'Check the original versions or remove unavailable inputs.'
    : prepared.itemCount !== inputs.length ? 'Some inputs identify the same source. Review your selection.'
    : review.issue ?? targetIssue
  const result = previous && initial[0]
  useLayoutEffect(() => {
    const page = surface.current!
    page.querySelector('h2')?.focus({ preventScroll: true })
    const layout = details.current?.parentElement
    if (!layout) return () => pending.current?.abort()
    let expanded: boolean | undefined
    const adjust = () => {
      const wide = layout.clientWidth >= 590
      if (details.current && expanded !== wide) details.current.open = wide
      expanded = wide
    }
    adjust()
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(adjust) : null
    observer?.observe(layout)
    return () => { observer?.disconnect(); pending.current?.abort() }
  }, [])
  function change(next: StoredInput[], item?: MaterialInput) {
    update({ inputs: next }, item)
    setIssue('')
  }
  function add(item: MaterialInput) {
    let input = materialOrigin(item)
    if (inputs.some(existing => materialKey(existing) === materialKey(input)) ||
        prepareAgentDeriveInputs([...items, item]).itemCount <= prepared.itemCount) {
      setIssue('This input is already selected.'); return
    }
    if (input.kind === 'excerpt' && !input.resultId) {
      const matches = materialParents(input, history)
      if (matches.length > 1) { setIssue('This reply matches several results. Choose a numbered result above.'); return }
      if (matches.length) input = { ...input, resultId: matches[0]!.id }
    }
    change([...inputs, input], { ...item, origin: input })
    setPicker(false); setUndo(undefined)
  }
  function move(index: number, step: number) {
    const next = [...inputs]
    next.splice(index + step, 0, ...next.splice(index, 1))
    change(next); setUndo(undefined)
  }
  async function perform(work: (signal: AbortSignal) => Promise<void>) {
    if (pending.current) return
    const controller = new AbortController()
    pending.current = controller
    setBusy(true); setIssue('')
    try { await work(controller.signal) }
    catch (cause) { if (!controller.signal.aborted) setIssue(describeError(cause).message) }
    finally { controller.abort(); pending.current = null; setBusy(false) }
  }
  function addOriginal(origin: StoredInput) {
    void perform(async signal => {
      const item = await resolveInput(origin, sources, signal)
      if (!signal.aborted) add(item)
    })
  }
  function send() {
    if (!target || problem || !instruction.trim()) return
    void perform(async signal => {
      const summary = await sendMaterials(items, sources, action, instruction, include ? question : undefined, target, signal)
      submitted()
      queued(summary)
    })
  }
  return <DerivedActionPage surfaceRef={surface} active className="session-takeover--handoff agent-task-review material-derive"
    data-derived-action={action.id} artwork={<DeriveLines />} aria-label="Derive from inputs"
    closeLabel="Back" onClose={() => {
      if (!picker) return close()
      pending.current?.abort(); setPicker(false)
    }}
    heading={<><h2 tabIndex={-1}>{previous ? 'Derive again' : 'Derive from replies'}</h2>
      <p>{countLabel(inputs.length)} · {sourceCount} {sourceCount === 1 ? 'Agent' : 'Agents'}</p></>}>
    <div className="material-layout">
      {previous && result ? <details className="material-previous" ref={details}>
        <summary>Previous result · {result.origin.agent.name}</summary>
        {previous.citations && citationAvailable ? <CitedText text={result.text!} summary={previous} available={citationAvailable} /> : <p>{result.text}</p>}
        <button type="button" className="material-link" disabled={busy} onClick={() => void perform(async signal => {
          const destination = await openOriginalReply(result.origin.agent, sources, result.origin.kind === 'excerpt' ? result.origin.location.record : undefined, reveal)
          if (signal.aborted) return
          if (destination?.kind === 'unavailable') setIssue(destination.message)
          else if (destination?.kind === 'located') (props.onLocated ?? close)()
        })}>Show in conversation ↗</button>
        <h3>Original inputs</h3>
        {previous.inputs.map((origin, i) => <button key={i} className="material-add" type="button"
          disabled={busy || (origin.kind === 'reference' ? scope === 'excerpts' : scope === 'references')}
          onClick={() => addOriginal(origin)}><span>[{i + 1}] {origin.agent.name}</span> + Add {origin.kind === 'reference' ? 'reference' : 'reply'}</button>)}
      </details> : null}
      <div className="material-form">
        <label className="material-action">Action
          <select aria-label="Derived action" disabled={busy} value={action.id} onChange={event => {
            const next = options.find(option => option.id === event.target.value)
            if (next) update({ action: structuredClone(next), target: null })
            setPicker(false); setIssue('')
          }}>
            {!live ? <option value={action.id}>{action.label} · Removed</option> : null}
            {options.map(a => <option key={a.id} value={a.id}>{a.id === action.id ? action.label : a.label}</option>)}
          </select>
        </label>
        <div className="material-heading"><h3>Inputs to send</h3>
          {undo && <button className="material-link" type="button" disabled={busy} onClick={() => { change(undo); setUndo(undefined) }}>Undo removal</button>}
          <button className="material-link" type="button" aria-expanded={picker} disabled={busy} onClick={() => setPicker(!picker)}>{picker ? 'Done' : '+ Add input'}</button>
        </div>
        {picker && <MaterialPicker {...{ scope, initial, available, history, sources, busy, perform, add, addOriginal }} selected={prepared.items} />}
        <ol aria-label="Ordered inputs">{entries.map(({ input, key, item }, i) => <li key={key}>
          <span className="material-index">[{i + 1}]</span>
          <details><summary><strong>{input.agent.name}</strong>
            <small>Agent {authors[i]} · {input.kind === 'reference' ? 'Conversation reference' : input.resultId ? 'Derived result' : 'Original reply'}</small>
            {missing[i] ? <span role="alert">{reading ? 'Checking original…' : input.kind === 'reference' ? 'Original conversation unavailable'
              : scope === 'references' ? 'Reply excluded by this action' : 'Original version unavailable'}</span> : <span>{item?.text}</span>}
          </summary>
            <small>{input.agent.source?.runtimeId ?? input.agent.hostId} · {input.agent.sid}</small>
            <p>{item?.text ?? (input.kind === 'reference' ? 'The recipient can read this conversation within the original permissions.' : '')}</p></details>
          <div className="material-order">
            {inputs.length > 1 && <>
              <button type="button" disabled={busy || !i} aria-label={'Move input ' + (i + 1) + ' up'} onClick={() => move(i, -1)}>↑</button>
              <button type="button" disabled={busy || i === inputs.length - 1} aria-label={'Move input ' + (i + 1) + ' down'} onClick={() => move(i, 1)}>↓</button>
            </>}
            <button type="button" disabled={busy} aria-label={'Remove input ' + (i + 1)} onClick={() => { setUndo(inputs); change(inputs.filter(x => x !== input)) }}>×</button>
          </div>
        </li>)}</ol>
        {previous && <small>Earlier citations stay with the result. Only the inputs listed here go to the recipient.</small>}
        {question && <label className="material-question"><input type="checkbox" checked={include} disabled={busy} onChange={event => update({ include: event.target.checked })} />Include original question</label>}
        {problem && <small role="status">{problem} {unavailable && !reading && !incompatible &&
          <button type="button" className="material-link" disabled={busy} onClick={refresh}>Check again</button>}</small>}
        <label className="material-instruction">Instructions
          <Textarea disabled={busy} value={instruction} aria-label="Instructions" onChange={event => {
            update({ instructions: { ...draft.instructions, [action.id]: event.currentTarget.value } })
            setIssue('')
          }} />
        </label>
        <details className="reply-material">
          <summary>Review {include && question ? 'question and ' : ''}{countLabel(inputs.length)}{inputs.some(i => i.kind === 'reference') ? ' · Includes conversation access' : ' · Selected text only'}</summary>
          {include && question ? <p>{question}</p> : null}
          {entries.map(({ input, key, item }, i) => <p key={key}><strong>[{i + 1}] {input.agent.name} · Agent {authors[i]}</strong>{'\n'}
            {missing[i] ? 'Original version unavailable' : item?.text ?? 'Conversation reference · ' + input.agent.contextId}</p>)}
        </details>
        {saveIssue && <small role="alert">{saveIssue} <button type="button" className="material-link" onClick={retrySave}>Retry save</button></small>}
        {issue && <small role="alert">{issue}</small>}
        <div className="material-send">
          <span>To</span>
          <ExistingAgentField language="en" target={target} container={undefined} busy={busy} sources={prepared.sources}
            onSelect={target => { update({ target }); setIssue('') }} allowedExecutorIds={review.allowedExecutorIds} />
          <Button variant="primary" type="button" data-task-confirm disabled={busy || !target || !!problem || !instruction.trim()} onClick={send}>
            {busy ? 'Checking…' : 'Send ' + countLabel(inputs.length)}</Button>
        </div>
      </div>
    </div>
  </DerivedActionPage>
}

import { useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { Textarea } from '@agentmux/client-ui/input'
import { describeError } from '@agentmux/client-ui/error-presentation'
import { evaluateAgentDeriveInputs, prepareAgentDeriveInputs } from '@agentmux/core/agent-derived-actions'
import { conversationRevision } from '@agentmux/core/conversation'
import { type QuerySummary, type StoredInput } from '../lib/focus-query-rounds'
import { agentFor, excerpt, materialActions, referenceInput, resolveInput, sendMaterials, type MaterialInput } from '../lib/material-derive'
import { type ExistingAgentTarget, selectedAgentSession } from '../lib/session-presentation'
import { openOriginalReply, readMaterialReplies } from '../lib/focus-replies'
import type { FocusContext } from '../lib/focus-context'
import { isDeriveSource, matchesDeriveRuntime } from '../lib/derive-source-identity'
import { useLauncherState } from '../lib/launcher-state'
import { useAppStore } from '../store'
import { CitedText } from './CitedText'
import { ExistingAgentField } from './ExistingAgentField'
import { DerivedActionPage } from './DerivedActionPage'
import './material-derive.css'

export function DeriveLines() {
  return <svg className="derive-lines" aria-hidden="true" viewBox="0 0 192 56" fill="none" stroke="currentColor">
    {Array.from({ length: 10 }, (_, i) => <path key={i} strokeWidth=".7" opacity={.32 + i * .045}
      d={`M1 ${40 - i * 3} C60 ${50 - i * 6}, 81 ${-38 + i * 12}, 128 ${28 + i} S177 ${44 - i * 3},191 ${35 - i * 3}`} />)}
  </svg>
}

type Props = {
  citationAvailable?(origin: StoredInput): boolean
  summaryScope?: string | undefined
  initial: MaterialInput[]
  available?: MaterialInput[]
  sources: readonly FocusContext[]
  question?: string | undefined
  previous?: QuerySummary | undefined
  history?: QuerySummary[]
  close(): void
  queued(summary: QuerySummary): void
}
const number = (i: number) => String(i + 1).padStart(2, '0')
const countLabel = (n: number) => n + (n === 1 ? ' input' : ' inputs')
const identity = (item: MaterialInput) => conversationRevision([item.kind, item.id, item.revision, item.source])

export function MaterialDerivePage({ initial, citationAvailable, summaryScope, previous, available = [], history = [], question, sources, close, queued }: Props) {
  const [items, setItems] = useState(() => prepareAgentDeriveInputs(initial).items)
  const [undo, setUndo] = useState<MaterialInput[]>()
  const details = useRef<HTMLDetailsElement>(null)
  const [picker, setPicker] = useState(false)
  const [found, setFound] = useState<MaterialInput[]>([])
  const [from, setFrom] = useState<ExistingAgentTarget | null>(null)
  const [include, setInclude] = useState(!!question && !previous)
  const [target, setTarget] = useState<ExistingAgentTarget | null>(null)
  const [actionId, setActionId] = useState('reply-summary')
  const [issue, setIssue] = useState('')
  const [busy, setBusy] = useState(false)
  const surface = useRef<HTMLElement>(null), pending = useRef<AbortController | null>(null)
  const configured = useAppStore(state => state.config?.agentDerivedActions?.actions)
  const options = materialActions(configured), action = options.find(option => option.id === actionId)
  const prepared = prepareAgentDeriveInputs(items)
  const evaluation = action && evaluateAgentDeriveInputs(action, items)
  const [scope] = useState(() => conversationRevision(initial.map(identity)))
  // Keep the established round/selection key so an unfinished summary survives the upgrade.
  const key = actionId === 'reply-summary' && summaryScope
    ? 'focus-task-prompt:' + JSON.stringify([summaryScope, actionId])
    : 'focus-task-prompt:materials:' + scope + ':' + actionId
  const draft = useLauncherState(state => state.drafts[key]?.prompt)
  const instruction = draft ?? action?.instruction ?? ''
  const present = useAppStore(state => !!target && matchesDeriveRuntime(state, target) && !!selectedAgentSession(state.sessions, target) && !isDeriveSource(state, prepared.sources, target))
  const reference = action?.inputConditions?.scope !== 'excerpts'
  const candidates = prepareAgentDeriveInputs([...initial, ...available, ...found]).items
  const selected = new Set(items.map(identity))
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
  function change(next: MaterialInput[]) {
    const prepared = prepareAgentDeriveInputs(next)
    if (target && isDeriveSource(useAppStore.getState(), prepared.sources, target)) setTarget(null)
    setItems(prepared.items)
    setIssue('')
  }
  function add(item: MaterialInput) {
    if (selected.has(identity(item))) { setIssue('This input is already selected.'); return }
    change([...items, item])
    setPicker(false); setUndo(undefined)
  }
  function move(index: number, step: number) {
    const next = [...items]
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
    void perform(async signal => add(await resolveInput(origin, sources, signal)))
  }
  function read(target: ExistingAgentTarget) {
    setFrom(target); setFound([])
    void perform(async signal => {
      const agent = agentFor(target)
      const answers = await readMaterialReplies(agent, sources, signal)
      if (!answers.length) setIssue('No public final reply found in the recent conversation.')
      setFound(answers.map(answer => excerpt(agent, answer)))
    })
  }
  function send() {
    if (!action || !target || !present || !evaluation?.eligible || !instruction.trim()) return
    void perform(async signal => queued(await sendMaterials(items, sources, action, instruction, include ? question : undefined, target, signal)))
  }
  return <DerivedActionPage surfaceRef={surface} active className="session-takeover--handoff agent-task-review material-derive"
    data-derived-action={actionId} artwork={<DeriveLines />} aria-label="Derive from inputs"
    closeLabel="Back" onClose={() => picker ? setPicker(false) : close()}
    heading={<><h2 tabIndex={-1}>{previous ? 'Derive again' : 'Derive from replies'}</h2>
      <p>{countLabel(items.length)} · {prepared.sourceCount} {prepared.sourceCount === 1 ? 'Agent' : 'Agents'}</p></>}>
    <div className="material-layout">
      {previous && result ? <details className="material-previous" ref={details}>
        <summary>Previous result · {result.origin.agent.name}</summary>
        {previous.citations && citationAvailable ? <CitedText text={result.text!} summary={previous} available={citationAvailable} /> : <p>{result.text}</p>}
        <button type="button" className="material-link" disabled={busy} onClick={() => void perform(async () => {
          const destination = await openOriginalReply(result.origin.agent, sources, result.origin.kind === 'excerpt' ? result.origin.location.record : undefined)
          if (destination?.kind === 'unavailable') setIssue(destination.message)
        })}>Show in conversation ↗</button>
        <h3>Original inputs</h3>
        {previous.inputs.map((origin, i) => <button key={i} className="material-add" type="button" disabled={busy || (!reference && origin.kind === 'reference')}
          onClick={() => addOriginal(origin)}><span>[{i + 1}] {origin.agent.name}</span> + Add {origin.kind === 'reference' ? 'reference' : 'reply'}</button>)}
      </details> : null}
      <div className="material-form">
        <label className="material-action">Action
          <select aria-label="Derived action" disabled={busy} value={actionId} onChange={event => {
            setActionId(event.target.value); setTarget(null); setIssue('')
          }}>
            {!action ? <option value={actionId}>Action removed</option> : null}
            {options.map(a => <option key={a.id} value={a.id}>{a.label}</option>)}
          </select>
        </label>
        <div className="material-heading"><h3>Inputs to send</h3>
          {undo && <button className="material-link" type="button" disabled={busy} onClick={() => { change(undo); setUndo(undefined) }}>Undo removal</button>}
          <button className="material-link" type="button" aria-expanded={picker} disabled={busy} onClick={() => setPicker(!picker)}>{picker ? 'Done' : '+ Add input'}</button>
        </div>
        {picker && <section className="material-picker" aria-label="Add input">
          {history.map((step, i) => step.recipient.reply ? <button type="button" key={step.id} className="material-add" disabled={busy}
            onClick={() => addOriginal({ kind: 'excerpt', agent: step.recipient.agent, location: step.recipient.reply!, resultId: step.id })}>
            <span>Result {i + 1} · {step.label}</span>+ {step.recipient.agent.name}</button> : null)}
          <span>Recent replies from</span>
          <ExistingAgentField language="en" target={from} container={undefined} onSelect={read} sources={[]} busy={busy} />
          {from && reference && <button className="material-add" type="button" disabled={busy}
            onClick={() => void perform(async () => add(referenceInput(agentFor(from))))}>+ Share a conversation reference</button>}
          {candidates.filter(item => !selected.has(identity(item))).map(item =>
            <button key={identity(item)} className="material-add" type="button" disabled={busy} onClick={() => add(item)}>
              <span>{item.origin.agent.name} · {item.text ?? 'Conversation reference'}</span> +</button>)}
        </section>}
        <ol aria-label="Ordered inputs">{items.map((item, i) => <li key={identity(item)}>
          <span className="material-index">{number(i)}</span>
          <details><summary><strong>{item.origin.agent.name}</strong>
            <small>{item.origin.kind === 'reference' ? 'Conversation reference' : item.origin.resultId ? 'Derived result' : 'Original reply'}</small>
            <span>{item.text}</span></summary><p>{item.text ?? 'The recipient can read this conversation within the original permissions.'}</p></details>
          <div className="material-order">
            {items.length > 1 && <>
              <button type="button" disabled={busy || !i} aria-label={'Move input ' + (i + 1) + ' up'} onClick={() => move(i, -1)}>↑</button>
              <button type="button" disabled={busy || i === items.length - 1} aria-label={'Move input ' + (i + 1) + ' down'} onClick={() => move(i, 1)}>↓</button>
            </>}
            <button type="button" disabled={busy} aria-label={'Remove input ' + (i + 1)} onClick={() => { setUndo(items); change(items.filter(x => x !== item)) }}>×</button>
          </div>
        </li>)}</ol>
        {previous && <small>Earlier citations stay with the result. Only the inputs listed here go to the recipient.</small>}
        {question && <label className="material-question"><input type="checkbox" checked={include} disabled={busy} onChange={event => setInclude(event.target.checked)} />Include original question</label>}
        {!evaluation?.eligible && <small role="status">{evaluation?.reason ?? 'Choose another action.'}</small>}
        <label className="material-instruction">Instructions
          <Textarea disabled={busy} value={instruction} aria-label="Instructions" onChange={event => {
            const saved = useLauncherState.getState().setDraft(key, 'prompt', event.currentTarget.value)
            setIssue(saved ? '' : 'The draft could not be saved. Keep a copy before closing.')
          }} />
        </label>
        <details className="reply-material">
          <summary>Review {include && question ? 'question and ' : ''}{countLabel(items.length)}{items.some(i => i.kind === 'reference') ? ' · Includes conversation access' : ' · Selected text only'}</summary>
          {include && question ? <p>{question}</p> : null}
          {items.map((item, i) => <p key={i}><strong>[{i + 1}] {item.origin.agent.name}</strong>{'\n'}{item.text ?? 'Conversation reference · ' + item.origin.agent.contextId}</p>)}
        </details>
        {issue && <small role="alert">{issue}</small>}
        <div className="material-send">
          <span>To</span>
          <ExistingAgentField language="en" target={target} container={undefined} busy={busy} sources={prepared.sources}
            onSelect={setTarget} allowedExecutorIds={action?.allowedExecutorIds} />
          <Button variant="primary" type="button" data-task-confirm disabled={busy || !present || !evaluation?.eligible || !instruction.trim()} onClick={send}>
            {busy ? 'Checking…' : 'Send ' + countLabel(items.length)}</Button>
        </div>
      </div>
    </div>
  </DerivedActionPage>
}

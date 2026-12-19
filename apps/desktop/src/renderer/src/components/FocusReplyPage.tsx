import { useLayoutEffect, useRef, useState } from 'react'
import { conversationRevision } from '@agentmux/core/conversation'
import { Button } from '@agentmux/client-ui/components/Button'
import { Textarea } from '@agentmux/client-ui/input'
import { isImeOwnedKeyboardEvent } from '@agentmux/client-ui/ime-keyboard-event'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { describeError } from '@agentmux/client-ui/error-presentation'
import { useAppStore } from '../store'
import type { FocusContext } from '../lib/focus-context'
import { type Reading, openOriginalReply, sendQuery, updateQuery } from '../lib/focus-replies'
import { sameLocation, type StoredInput, type FocusQueryRound, type QuerySummary } from '../lib/focus-query-rounds'
import { focusRecipients } from '../lib/focus-selection'
import { useFocusReplies } from '../lib/use-focus-replies'
import { DerivedActionPage } from './DerivedActionPage'
import { FocusWorkspaceStage } from './FocusWorkspaceStage'
import { CitedText } from './CitedText'
import { MaterialDerivePage } from './MaterialDerivePage'
import { excerpt, resolveInput, type MaterialInput } from '../lib/material-derive'
import './focus-replies.css'

const labels: Record<Reading['state'], string> = {
  checking: 'Checking…', queued: 'Queued', waiting: 'Waiting', progress: 'In progress', reply: 'Replied',
  'not-queued': 'Not queued', ambiguous: 'Multiple possible inputs', unknown: 'Reply unconfirmed',
  unavailable: 'Source unavailable', 'no-answer': 'No final reply found', failed: 'Turn failed', interrupted: 'Interrupted'
}
const time = (round: FocusQueryRound) => new Date(round.createdAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
type Sources = { sources: readonly FocusContext[] }
export function FocusReplyHistory({ sources, active }: Sources & { active: boolean }) {
  const latest = useAppStore(state => state.focusQueryRounds?.[0]?.id)
  const [trigger, setTrigger] = useState<HTMLButtonElement | null>(null)
  if (!latest || !active) return null
  const close = () => {
    setTrigger(null)
    queueMicrotask(() => trigger?.focus({ preventScroll: true }))
  }
  return <>
    <button className="focus-workface-control" type="button" title="Query history" aria-label="Query history"
      onClick={event => setTrigger(event.currentTarget)}><SemanticIcon name="object.history" size={14} /></button>
    {trigger ? <FocusWorkspaceStage trigger={trigger} onNavigateAway={() => setTrigger(null)}>
      <FocusReplyPage id={latest} sources={sources} close={close} />
    </FocusWorkspaceStage> : null}
  </>
}

export function FocusReplyPage({ id, sources, close }: Sources & { id: string; close(): void }) {
  const rounds = useAppStore(state => state.focusQueryRounds)
  const [current, setCurrent] = useState(id)
  const round = rounds.find(r => r.id === current) ?? rounds[0]
  return round ? <Round key={round.id} round={round} rounds={rounds} sources={sources} visit={setCurrent} close={close} /> : null
}

type Mode = 'list' | 'detail' | 'compare' | 'ask' | 'derive'
function Round({ round, rounds, sources, close, visit }: Sources & {
  round: FocusQueryRound; rounds: FocusQueryRound[]; close(): void; visit(id: string): void
}) {
  const [stepId, setStep] = useState('')
  const steps = [...(round.history ?? []), ...(round.summary ? [round.summary] : [])]
  const summary = steps.find(step => step.id === stepId) ?? round.summary
  const { get, refresh } = useFocusReplies(summary ? { ...round, summary } : round, sources)
  const [external, setExternal] = useState<MaterialInput>()
  const checking = useRef<AbortController | null>(null)
  useLayoutEffect(() => () => checking.current?.abort(), [stepId])
  const surface = useRef<HTMLElement>(null)
  const [mode, setMode] = useState<Mode>('list')
  const [tab, setTab] = useState('All')
  const [selected, setSelected] = useState<number[]>([])
  const [focus, setFocus] = useState<number[]>([])
  const [summaryScope, setSummaryScope] = useState<string>()
  const [material, setMaterial] = useState<MaterialInput[]>([])
  const [issue, setIssue] = useState('')
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const draftKey = focus.join(',')
  const draft = drafts[draftKey] ?? ''
  const sending = useRef(false)
  const { recipients } = round
  const rows = recipients.map((item, index) => {
    const reading = get(item)
    const fresh = reading.state === 'reply' && reading.location.revision !== item.seen
    return { item, index, reading, fresh, group: reading.state === 'reply' ? 'Replies' :
      ['checking', 'queued', 'waiting', 'progress'].includes(reading.state) ? 'Waiting' : 'Check' }
  })
  const answers = rows.flatMap(({ reading, index }) => reading.state === 'reply' ? [{ index, answer: reading }] : [])
  const authors = (indices: number[]) => focusRecipients(new Map(indices.map(i => [String(i), recipients[i]!.agent])))
  const followUp = authors(focus)
  const picked = answers.filter(r => selected.includes(r.index))
  const missingSelection = picked.length !== selected.length
  const summaryReading = summary && get(summary.recipient)
  const originals = answers.map(row => excerpt(recipients[row.index]!.agent, row.answer))
  const outsideSummary = !round.materialOnly && summary && answers.filter(row =>
    !summary.inputs.some(s => s.kind === 'excerpt' && sameLocation(s.location, row.answer.location))).length
  const visible = (key: string) => rows.filter(row => key === 'All' || (key === 'New' ? row.fresh : key === row.group))
  const back = () => {
    checking.current?.abort(); setExternal(undefined)
    if (mode !== 'list') { setMode('list'); setIssue(''); return }
    if (stepId) { setStep(''); return }
    close()
  }
  const see = (indices: number[], page: Mode) => {
    checking.current?.abort()
    setIssue('')
    setFocus(indices)
    setMode(page)
    if (page !== 'compare' && page !== 'detail') return
    updateQuery(round.id, active => ({ ...active, recipients: active.recipients.map((item, i) => {
      const reading = rows[i]?.reading
      return indices.includes(i) && reading?.state === 'reply' ? { ...item, seen: reading.location.revision } : item
    }) }))
  }
  useLayoutEffect(() => {
    const node = surface.current
    node?.querySelector<HTMLElement>(mode === 'ask' ? 'textarea' : 'h2')?.focus({ preventScroll: true })
    node?.querySelector('.focus-replies__body')?.scrollTo?.(0, 0)
  }, [mode])
  function derive(selection: MaterialInput[]) {
    checking.current?.abort()
    const original = selection.flatMap(input => input.origin.kind === 'excerpt' && !input.origin.resultId
      ? [{ index: localIndex(input.origin), location: input.origin.location }] : [])
    setSummaryScope(original.length === selection.length && !round.materialOnly
      ? JSON.stringify(['reply-summary', round.id, conversationRevision(original)]) : undefined)
    setMaterial(selection)
    setMode('derive')
  }
  function queued(value: QuerySummary) {
    updateQuery(round.id, active => {
      const previous = [...(active.history ?? []), ...(active.summary ? [active.summary] : [])]
      return previous.some(step => step.id === value.id) ? active : { ...active, history: previous, summary: value }
    })
    setStep('')
    setMode('list'); setSelected([])
  }
  function send() {
    if (sending.current || !draft.trim() || !focus.length) return
    sending.current = true
    const next = sendQuery(followUp, draft, sources, round.id, (_, error) => useAppStore.getState().reportError(error))
    visit(next.round.id)
  }
  async function open({ item, reading }: Pick<typeof rows[number], 'item' | 'reading'>) {
    try {
      const result = await openOriginalReply(item.agent, sources, reading.state === 'reply' ? reading.location.record : undefined)
      if (result?.kind === 'unavailable') setIssue(result.message)
    } catch (e) { setIssue(describeError(e).message) }
  }
  function localIndex(origin: StoredInput) {
    return origin.kind === 'excerpt' ? answers.find(row => sameLocation(row.answer.location, origin.location) &&
      recipients[row.index]!.agent.source?.runtimeId === origin.agent.source?.runtimeId)?.index : undefined
  }
  function follow(origin: StoredInput) {
    checking.current?.abort()
    const index = localIndex(origin)
    if (index !== undefined && origin.kind === 'excerpt' && !origin.resultId) { see([index], 'detail'); return }
    const controller = new AbortController()
    checking.current = controller
    setIssue('')
    void resolveInput(origin, sources, controller.signal).then(input => {
      if (controller.signal.aborted) return
      const parent = origin.kind === 'excerpt' && origin.resultId && steps.find(step => step.id === origin.resultId)
      if (parent && origin.kind === 'excerpt' && sameLocation(parent.recipient.reply, origin.location)) {
        setStep(parent.id); surface.current?.scrollTo?.(0, 0)
      } else { setExternal(input); see([], 'detail') }
    }).catch(error => { if (!controller.signal.aborted) setIssue(describeError(error).message) })
  }
  function available(origin: StoredInput) {
    return origin.kind === 'excerpt' && (localIndex(origin) !== undefined || !!origin.resultId ||
      !recipients.some(r => sameLocation(r.reply, origin.location)))
  }
  if (mode === 'derive') return <MaterialDerivePage initial={material} summaryScope={summaryScope} sources={sources} available={originals} citationAvailable={available} history={steps}
    previous={material[0]?.origin.kind === 'excerpt' && material[0].origin.resultId ? summary : undefined}
    question={round.materialOnly ? undefined : round.text} close={back} queued={queued} />
  const list = mode === 'list'
  return <DerivedActionPage surfaceRef={surface} active className="session-takeover--handoff focus-replies" artwork={null}
    onKeyDownCapture={event => {
      if (list && selected.length && event.key === 'Escape' && !event.defaultPrevented && !isImeOwnedKeyboardEvent(event)) {
        event.preventDefault()
        event.stopPropagation()
        setSelected([])
      }
    }}
    aria-label="Query replies" closeLabel={list ? stepId ? 'Back to latest result' : 'Close replies' : 'Back to replies'} onClose={back}
    heading={<><h2 tabIndex={-1}>{({list: round.materialOnly ? 'Derived results' : 'Query replies', ask: 'Follow up', compare: 'Compare replies', detail: 'Original reply'})[mode]}</h2>
      <p>{time(round)} · {round.materialOnly ? rows.length + ' inputs' : answers.length + ' of ' + rows.length + ' replied'}</p></>}>
    <div className="focus-replies__body">
      {list ? <div className="focus-replies__nav">
        {rounds.length > 1 ? <select aria-label="Recent queries" value={round.id} onChange={event => visit(event.target.value)}>
          {rounds.map(r => <option key={r.id} value={r.id}>{r.id === round.id ? 'Recent queries · ' + rounds.length : time(r) + ' · ' + r.text.slice(0, 62)}</option>)}
        </select> : null}
        {round.parent && rounds.some(r => r.id === round.parent) ? <Button type="button" onClick={() => visit(round.parent!)}>Previous round</Button> : null}
        {steps.length > 1 && <select value={summary?.id} aria-label="Result history" onChange={event => {
          setIssue(''); setStep(event.target.value === round.summary?.id ? '' : event.target.value)
        }}>{steps.map((step, i) => <option key={step.id} value={step.id}>{i + 1} · {step.label} · {step.recipient.agent.name}</option>)}</select>}
        {stepId && <Button type="button" onClick={() => setStep('')}>Latest result</Button>}
        <Button type="button" onClick={refresh}>Refresh</Button>
      </div> : <button type="button" className="reply-link" onClick={back}>← Back to replies</button>}
      <p className="focus-replies__question">{round.text}</p>
      {list ? <>
        {summary && summaryReading ? <section className="focus-digest" aria-label="Cited summary">
          <strong>{summary.label} · {summary.inputs.length} {summary.inputs.length === 1 ? 'input' : 'inputs'}</strong>
          <small> · {summary.recipient.agent.name}</small>
          {summaryReading.state === 'reply' ? <>
            {summary.citations ? <CitedText text={summaryReading.text} summary={summary} show={follow}
              available={available} /> : <p>{summaryReading.text}</p>}
            <Button type="button" data-derive-again onClick={() => derive([excerpt(summary.recipient.agent, summaryReading, summary.id)])}>
              <SemanticIcon name="object.derived-actions" size={14} />Derive again</Button>
          </> : <p role="status">{labels[summaryReading.state]}</p>}
          <details className="result-sources"><summary>View inputs · {summary.inputs.length}</summary>
            {summary.inputs.map((origin, i) => <button key={i} type="button" className="reply-original" onClick={() => follow(origin)}>
              [{i + 1}] {origin.agent.name} · {origin.kind === 'reference' ? 'Conversation' : origin.resultId ? 'Previous result' : 'Reply'}
            </button>)}
          </details>
          <div className="focus-digest__sources">
            <button type="button" className="reply-original" onClick={() => void open({ item: summary.recipient, reading: summaryReading })}>
              {summaryReading.state === 'reply' ? 'Show result in conversation' : 'Open result conversation'}
            </button>
            {outsideSummary && !stepId ? <small>{outsideSummary} {outsideSummary === 1 ? 'reply' : 'replies'} outside this result</small> : null}
          </div>
          {issue ? <p role="alert">{issue}</p> : null}
        </section> : null}
        <div className="focus-replies__tabs" role="group" aria-label="Filter recipients">
          {['All', 'New', 'Replies', 'Waiting', 'Check'].map(key =>
            <button key={key} type="button" aria-pressed={tab === key} onClick={() => setTab(key)}>{key} {visible(key).length}</button>)}
        </div>
        <ul aria-label="Query recipients">
          {visible(tab).map(({ item, reading, fresh, index }) => <li key={index} data-selected={selected.includes(index) || undefined}>
            {reading.state === 'reply' ? <input type="checkbox" aria-label={'Select reply from ' + item.agent.name} checked={selected.includes(index)}
              onChange={event => setSelected(event.target.checked ? [...selected, index] : selected.filter(i => i !== index))} /> : <span />}
            <button type="button" className="focus-replies__row" onClick={() => see([index], 'detail')}>
              <span><strong>{item.agent.name}</strong>{fresh ? <em>New</em> : null}<small data-state={reading.state}>{labels[reading.state]}</small></span>
              <span className="focus-replies__excerpt">{reading.state === 'reply' ? reading.text : (item.agent.source?.runtimeId ?? item.agent.hostId) + ' · ' + (item.agent.sid ?? 'Unconfirmed')}</span>
            </button>
          </li>)}
        </ul>
        {!visible(tab).length ? <p className="focus-replies__empty">No matching recipients</p> : null}
        <div className="focus-replies__actions">
          {missingSelection ? <small role="status">Some selected replies are unavailable.</small> : null}
          {selected.length ? <button className="reply-link" type="button" onClick={() => setSelected([])}>Clear {selected.length}</button> : null}
          {!missingSelection && picked.length === 2 ? <Button type="button" onClick={() => see(picked.map(r => r.index), 'compare')}>Compare</Button> : null}
          {!missingSelection && picked.length ? <Button type="button" onClick={() => see(picked.map(r => r.index), 'ask')}>Follow up · {authors(picked.map(item => item.index)).length}</Button> : null}
          <Button type="button" variant="primary" disabled={missingSelection || !answers.length || !!summaryReading && ['checking','waiting','queued','progress'].includes(summaryReading.state)}
            onClick={() => derive((picked.length ? picked : answers).map(row => excerpt(recipients[row.index]!.agent, row.answer)))}><SemanticIcon name="object.derived-actions" size={14} />
            {selected.length ? 'Summarize selected · ' + selected.length : 'Summarize all · ' + answers.length}</Button>
        </div>
      </> : mode === 'ask' ? <>
        <p>{followUp.map(agent => agent.name).join(' · ')}</p>
        <label>Only this message goes to each conversation.
          <Textarea aria-label="Follow-up question" value={draft} onChange={e => setDrafts({ ...drafts, [draftKey]: e.currentTarget.value })} onKeyDown={e => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !isImeOwnedKeyboardEvent(e)) { e.preventDefault(); send() }
          }} />
        </label>
        <div className="focus-replies__actions"><Button type="button" variant="primary" disabled={!draft.trim()} onClick={send}>Send to {followUp.length}</Button></div>
      </> : <>
        <div className="focus-replies__compare">
          {external && <section><strong>{external.origin.agent.name}</strong><p>{external.text ?? 'Conversation reference'}</p>
            <button type="button" className="reply-link" onClick={() => void open({ item: { agent: external.origin.agent, receipt: 'Check conversation' },
              reading: external.origin.kind === 'excerpt' ? { state: 'reply', text: external.text!, location: external.origin.location } : { state: 'unknown' } })}>Show in conversation</button>
          </section>}
          {focus.map(i => {
            const { item, reading } = rows[i]!
            return <section key={i}><strong>{item.agent.name}</strong>
              <small>{item.agent.source?.runtimeId ?? item.agent.hostId} · {item.agent.sid}</small>
              <p>{reading.state === 'reply' ? reading.text : labels[reading.state]}</p>
              <button className="reply-link" type="button" onClick={() => void open({ item, reading })}>{reading.state === 'reply' ? 'Show in conversation' : 'Open conversation'}</button>
            </section>
          })}
        </div>
        {issue ? <p role="alert">{issue}</p> : null}
        {focus.length && focus.every(i => rows[i]?.reading.state === 'reply') ?
          <div className="focus-replies__actions"><Button type="button" variant="primary" onClick={() => see(focus, 'ask')}>Follow up · {followUp.length}</Button></div> : null}
      </>}
    </div>
  </DerivedActionPage>
}

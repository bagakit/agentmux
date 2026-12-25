import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import type { AgentMuxSurveyPageReference } from '@agentmux/core/control'
import { useAppStore } from '../store'
import { openOriginalReply, readQueryReply, type Reading } from '../lib/focus-replies'
import type { TaskReply } from '../lib/survey-task-text'
import type { QueryRecipient } from '../lib/focus-query-rounds'
import type { SurveyDeriveReceiptInput } from '../lib/survey-derive'
import { surveyCitations, surveyDerivePage, type SurveyDeriveSource } from '../lib/survey-derive-source'
import { surveyPageTitle } from '../lib/survey-page-labels'
import '../styles/survey-derive-sources.css'

const LocateIcon = semanticIconComponent('action.locate')
type Props = {
  submission: SurveyDeriveReceiptInput
  location?: TaskReply | undefined
  recipient?: QueryRecipient | undefined
  onPage(page: AgentMuxSurveyPageReference): void
}
type Follow = (source: SurveyDeriveSource) => void

function sourceName(source: SurveyDeriveSource) {
  if (!source.page) return source.material.title.includes('://') ? 'Webpage' : source.material.title
  const title = surveyPageTitle(source.page.page)
  return source.label ? title + ' · ' + source.label : title
}

export function SurveyDeriveSources({ submission, recipient, onPage, location }: Props) {
  const [missing, setMissing] = useState<SurveyDeriveSource>()
  const list = useRef<HTMLOListElement>(null)
  const { target, sources, delivery } = submission
  const input = recipient?.input, agent = recipient?.agent
  // The delivery owner withdraws the recipient after an edit. Never carry a pinned
  // reply from another read or accept a queue acknowledgement as response evidence.
  const confirmed = recipient?.receipt !== 'Edited in queue' && recipient?.receipt !== 'Not queued' &&
    input?.runId && input.operationId === delivery?.operationId &&
    (!delivery.runId || delivery.runId === input.runId) && agent?.sid === target.sessionId &&
    agent.contextId === target.presentationSessionId && agent.hostId === target.hostId && agent.runtimeId === target.runtimeId
  function follow(source: SurveyDeriveSource) {
    if (!source.page) {
      const details = list.current?.children[sources.indexOf(source)]?.querySelector('details')
      if (details) {
        details.open = true
        details.querySelector('summary')?.focus()
      }
      return
    }
    const page = surveyDerivePage(source, useAppStore.getState().tabs)
    setMissing(page ? undefined : source)
    if (page) onPage(page)
  }
  return <section className="survey-derive-references" aria-label="Request sources">
    {confirmed && recipient ? <Reply key={JSON.stringify([agent.hostId, agent.runtimeId, agent.sid, agent.contextId, input.operationId, input.runId])}
      submission={submission} recipient={recipient} follow={follow} location={location} /> : null}
    <strong>Sources</strong>
    {sources.some(source => source.page) ? <small className="survey-source-key">Select a source to locate its page.</small>
      : <small className="survey-source-key">Saved links and excerpts · Original tabs unverified</small>}
    {missing && sources.includes(missing) ? <p role="status">The original page [{missing.material.index}] changed or is unavailable. Review the saved material below.</p> : null}
    <ol ref={list}>{sources.map(source => {
      const { index, excerpt, url } = source.material
      return <li key={index}>
        {source.page && <button type="button" className="survey-derive-source" onClick={() => follow(source)}
          title={'Locate original page · ' + sourceName(source)} aria-label={'Show source [' + index + '] ' + sourceName(source)}>
          <span>[{index}]</span><span className="survey-derive-name">{surveyPageTitle(source.page.page)}</span>
          {source.label ? <small>→ {source.label}</small> : null}
          <LocateIcon size={12} aria-hidden="true" />
        </button>}
        <details>
          <summary>{source.page ? excerpt ? 'Link and excerpt' : 'Link' : '[' + index + '] ' + sourceName(source)}</summary>
          <div>{url}</div>
          {excerpt ? <blockquote>{excerpt}</blockquote> : null}
        </details>
      </li>
    })}</ol>
  </section>
}

function Reply({ submission, recipient, follow, location }: {
  location?: TaskReply | undefined
  submission: SurveyDeriveReceiptInput; recipient: QueryRecipient; follow: Follow
}) {
  // A search result carries only a location. Re-read its original through Core.
  const [request] = useState<QueryRecipient>(() => ({ agent: recipient.agent, receipt: recipient.receipt, input: recipient.input!,
    ...(location && location.runId === recipient.input?.runId && location.record.agentSessionId === recipient.agent.sid && { reply: location }) }))
  const [attempt, refresh] = useState(0)
  const [reading, setReading] = useState<Reading>({ state: 'checking' })
  const [issue, setIssue] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    const update = (next: Reading) => { if (!controller.signal.aborted) setReading(next) }
    void readQueryReply(request, [], controller.signal).then(update, () => update({ state: 'unavailable' }))
    return () => controller.abort()
  }, [request, attempt])
  const answer = reading.state === 'reply' ? reading : undefined
  const { citations, sources } = submission
  const matches = useMemo(() => answer && citations ? surveyCitations(answer.text, sources) : [], [answer, citations, sources])
  const marker = useRef<HTMLElement>(null)
  useEffect(() => { marker.current?.scrollIntoView?.({ block: 'center' }) }, [answer])
  if (!answer) return <div className="survey-derive-check">
    {reading.state === 'checking' ? <span role="status">Checking for a reply…</span> : <>
      <span role="status">{reading.state === 'ambiguous' ? 'Could not match a reply to this request.' : 'No verified reply yet.'}</span>
      <button type="button" onClick={() => { setReading({ state: 'checking' }); refresh(n => n + 1) }}>Check reply</button>
    </>}
  </div>
  const parts: ReactNode[] = []
  const range = location && request.reply && location.revision === answer.location.revision ? location : undefined
  let cursor = 0
  function append(text: string, end: number) {
    if (range && range.start >= cursor && range.end <= end) {
      parts.push(text.slice(cursor, range.start),
        <mark ref={marker} key="original-match">{text.slice(range.start, range.end)}</mark>, text.slice(range.end, end))
    } else parts.push(text.slice(cursor, end))
  }
  for (const { offset, token, source } of matches) {
    append(answer.text, offset)
    parts.push(<button type="button" key={offset} className="survey-derive-citation"
      title={sourceName(source)} aria-label={'Show source ' + token + ' ' + sourceName(source)} onClick={() => follow(source)}>{token}</button>)
    cursor = offset + token.length
  }
  append(answer.text, answer.text.length)
  return <div className="survey-derive-answer">
    <div className="survey-derive-check"><strong>Agent reply</strong>
      <button type="button" onClick={() => {
        setIssue('')
        void openOriginalReply(request.agent, [], answer.location.record).then(result => {
          if (result?.kind === 'unavailable') setIssue(result.message)
        }, () => setIssue('Could not open the original reply. Try again in the conversation.'))
      }}>View in conversation</button>
    </div>
    {issue ? <p role="status">{issue}</p> : null}
    <p>{parts}</p>
    {citations && !matches.length ? <small>No matching citations. Review the sources below.</small> : null}
  </div>
}

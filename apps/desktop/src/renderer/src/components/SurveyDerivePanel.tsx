import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { Button } from '@agentmux/client-ui/components/Button'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { Textarea } from '@agentmux/client-ui/input'
import { AGENT_MATERIAL_PRESETS, acceptsBrowserPages, allowsAgentDerivedExecutor, type AgentDerivedAction } from '@agentmux/core/agent-derived-actions'
import { useAppStore } from '../store'
import { handoffAgentTask, type AgentTaskDeliveryIssue, type AgentTaskHandoff } from '../lib/agent-task-handoff'
import { matchesDeriveRuntime } from '../lib/derive-source-identity'
import { agentFor } from '../lib/material-derive'
import { selectedAgentSession, type ExistingAgentTarget } from '../lib/session-presentation'
import { batchPages, browserActions, browserPrompt, checkPage, currentBatchPage, hasPageLink, pageLink, pageName,
  readBrowserPage, reviewedBrowser, type BatchPage, type BrowserMaterial } from '../lib/survey-batch'
import { surveyPageSite, surveyPageTitle } from '../lib/survey-page-labels'
import type { SurveyDeriveSubmission } from '../lib/survey-derive'
import type { SurveyCompositionSource } from '../lib/survey-tab-composition'
import { ExistingAgentField } from './ExistingAgentField'
import { SelectionField } from './SelectionField'
import '../styles/survey-derive.css'

const Disclosure = semanticIconComponent('navigation.down')
const Send = semanticIconComponent('action.send')
const Ready = semanticIconComponent('status.completed')
const Warning = semanticIconComponent('status.warning')
const Pending = semanticIconComponent('status.waiting')
const Restore = semanticIconComponent('action.restore')

type Props = {
  sources: readonly SurveyCompositionSource[]
  visible: boolean
  profileLabel: string
  pageLabels?: ReadonlyMap<string, string> | undefined
  onSubmitted(submission: SurveyDeriveSubmission): void
  onDeliveryIssue(issue: AgentTaskDeliveryIssue): void
}

type Preview = { state: 'waiting' | 'reading' } | { state: 'failed'; issue: string }
  | { state: 'ready'; material: Omit<BrowserMaterial, 'index'> }
type Row = { page: BatchPage; label: string | undefined; excluded: boolean; preview: Preview }
const initialRow = (page: BatchPage, label?: string): Row => ({ page, label, excluded: false, preview: { state: 'waiting' } })
type CurrentPage = ReturnType<typeof currentBatchPage>
const labels = { ready: 'Ready', waiting: 'Waiting', reading: 'Reading…', failed: 'Failed', changed: 'Page changed', excluded: 'Excluded' }

function pageStatus(row: Row, current: CurrentPage, excerpts: boolean) {
  if (row.excluded) return 'excluded'
  if (current !== row.page.page) return 'changed'
  if (!hasPageLink(row.page)) return 'failed'
  return excerpts ? row.preview.state : 'ready'
}

const PagePreview = memo(function PagePreview({ row, current, excerpts, number, change }: {
  row: Row; current: CurrentPage; excerpts: boolean; number: number | undefined
  change(page: BatchPage, value: Partial<Row>): void
}) {
  const { page, preview, label } = row
  const title = surveyPageTitle(page.page), state = pageStatus(row, current, excerpts)
  const name = label ? title + ' · ' + label : title
  const [review, setReview] = useState<CurrentPage>(null)
  const changed = state === 'changed', failed = state === 'failed'
  const available = current && hasPageLink({ ...page, page: current })
  const reviewing = review && current && reviewedBrowser(review, current) === review
  const issue = !current ? 'Original page unavailable. Check the original tab or exclude this page.'
    : changed ? 'Navigation changed. Review the new page before including it.'
    : !hasPageLink(page) ? 'This page has no link yet.' : preview.state === 'failed' ? preview.issue : ''
  const Status = changed || failed ? Warning : row.excluded ? Restore : state === 'ready' ? Ready : Pending
  const exclude = <Button data-exclude-page aria-label={'Exclude ' + name} onClick={() => change(page, { excluded: true })}>Exclude</Button>
  return <li value={number} data-state={state}>
    <details>
      <summary>
        <span className="survey-derive-number">{number ?? '–'}</span>
        <span className="survey-derive-title" title={name}>
          <bdi>{title}</bdi>{label && <small>{label}</small>}
        </span>
        <span className="survey-derive-state"><Status size={14} aria-hidden="true" />{!excerpts && state === 'ready' ? 'Link only' : labels[state]}</span>
        <Disclosure size={14} aria-hidden="true" />
      </summary>
      <div className="survey-derive-details">
        <p className="survey-derive-url">{pageLink(page)}</p>
        {excerpts && preview.state === 'ready' ? <p className="survey-derive-excerpt">{preview.material.excerpt}</p> : null}
        {state === 'ready' || state === 'waiting' || state === 'reading' ? exclude : null}
      </div>
    </details>
    {(failed || changed) && <p className="survey-derive-issue">{issue}</p>}
    {changed && current && reviewing && <div className="survey-derive-details">
      <strong>{current.title}</strong><p className="survey-derive-url">{pageLink({ ...page, page: current })}</p>
    </div>}
    {(failed || changed || row.excluded) && <div className="survey-derive-recovery">
      {row.excluded ? <Button data-restore-page aria-label={'Include again ' + name} onClick={() => change(page,
        preview.state === 'failed' ? initialRow(page, label) : { excluded: false })}>Include again</Button> : <>
        {failed && available && <Button data-retry-page aria-label={'Retry ' + name} onClick={() => change(page, initialRow(page, label))}>Retry this page</Button>}
        {changed && current && (!reviewing
          ? <Button data-review-page onClick={() => setReview(current)}>Review new page</Button>
          : <Button data-use-page disabled={!available} onClick={() => {
              const replacement = { ...page, page: current }
              if (currentBatchPage(replacement) === current)
                change(page, initialRow(replacement, surveyPageSite(page.page) === surveyPageSite(current) ? label : undefined))
            }}>Use this page</Button>)}
        {exclude}
      </>}
    </div>}
  </li>
})

const pageCount = (count: number) => count + (count === 1 ? ' page' : ' pages')

function actionLimits(action: AgentDerivedAction) {
  const { minItems = 1, maxItems } = action.inputConditions ?? {}
  if (minItems === maxItems) return pageCount(minItems)
  if (maxItems) return minItems > 1 ? minItems + '–' + pageCount(maxItems) : 'up to ' + pageCount(maxItems)
  return minItems > 1 ? 'at least ' + pageCount(minItems) : ''
}

function sameInstructions(action: AgentDerivedAction, live: AgentDerivedAction) {
  return action.instruction === live.instruction && action.inputConditions?.scope === live.inputConditions?.scope &&
    !!action.inputConditions?.citations === !!live.inputConditions?.citations
}

/** One explicitly opened review owns its page order, even as Survey navigation or selection changes. */
export function SurveyDerivePanel({ sources, visible, profileLabel, pageLabels, onSubmitted, onDeliveryIssue }: Props) {
  const [rows, setRows] = useState(() => batchPages(sources).map(page => initialRow(page, pageLabels?.get(page.regionId))))
  const [question, setQuestion] = useState('')
  const [target, setTarget] = useState<ExistingAgentTarget | null>(null)
  const [issue, setIssue] = useState('')
  const submitted = useRef(false)
  const count = rows.filter(row => !row.excluded).length
  const configured = useAppStore(state => state.config?.agentDerivedActions?.actions)
  const actions = useMemo(() => browserActions(count, configured), [count, configured])
  const [action, setAction] = useState(actions[0])
  const description = AGENT_MATERIAL_PRESETS.find(entry => entry.id === action?.id)?.description
  const live = actions.find(entry => entry.id === action?.id)
  const excerpts = action?.inputConditions?.scope !== 'references'
  const current = useAppStore(useShallow(state => visible ? rows.map(row => currentBatchPage(row.page, state.tabs)) : []))
  const statuses = current.map((page, i) => pageStatus(rows[i]!, page, excerpts))
  const ready = statuses.filter(state => state === 'ready').length
  const failed = statuses.filter(state => state === 'failed').length
  const blocked = failed > 0 || statuses.includes('changed')
  const executor = useAppStore(state => visible && target && matchesDeriveRuntime(state, target)
    ? selectedAgentSession(state.sessions, target)?.executorId : undefined)
  const change = useCallback((page: BatchPage, value: Partial<Row>) => {
    setIssue('')
    setRows(previous => previous.map(row => row.page === page ? { ...row, ...value } : row))
  }, [])

  // Complete at most the in-flight read while folded. A retry never interrupts another
  // page. Switching to links neither starts a read nor sends any cached excerpts.
  const reading = rows.find(row => row.preview.state === 'reading')?.page ??
    (visible && action && excerpts ? rows[statuses.indexOf('waiting')]?.page : undefined)
  useEffect(() => {
    if (!reading) return
    let active = true
    const record = (preview: Preview) => {
      if (active) setRows(previous => previous.map(row => row.page === reading ? { ...row, preview } : row))
    }
    record({ state: 'reading' })
    void readBrowserPage(reading, true).then(
      material => record({ state: 'ready', material }),
      cause => record({ state: 'failed', issue: presentError(cause) })
    )
    return () => { active = false }
  }, [reading])

  // Unmount controls and excerpts outside this Profile. The draft itself is held
  // by this keyed task, including any read that had already started.
  if (!visible) return null
  const problem = !count ? 'Include a page to continue.'
    : !action ? 'Enable Browser pages for a matching action in Settings.'
    : !acceptsBrowserPages(action, count) ? 'This action needs ' + actionLimits(action) + '. Review the pages or choose another action.'
    : !live || !sameInstructions(action, live) ? 'This action changed. Review the instructions or choose another action.'
    : blocked ? 'Review or exclude the pages that are not ready.'
    : ready !== count ? 'Reading pages…'
    : !target ? 'Choose a recipient Agent.'
    : !executor ? 'Agent unavailable. Check the original conversation.'
    : !allowsAgentDerivedExecutor(live, executor) ? 'Choose an Agent allowed by this action.' : ''

  function send() {
    if (submitted.current || problem || !target || !action) return
    try {
      const reviewed: SurveyDeriveSubmission['sources'] = []
      for (const { page, preview, excluded, label } of rows) {
        if (excluded) continue
        checkPage(page)
        const content = excerpts && preview.state === 'ready' ? preview.material : { title: pageName(page), url: pageLink(page) }
        if (excerpts && !content.excerpt) throw new Error('Review the missing page excerpt before sending.')
        reviewed.push({ page: { regionId: page.regionId, page: page.page }, label,
          material: { index: reviewed.length + 1, ...content } })
      }
      const latest = browserActions(reviewed.length).find(entry => entry.id === action.id)
      if (!latest || !sameInstructions(action, latest)) throw new Error('This action changed. Review the instructions.')
      const recipient = agentFor(target)
      const reference = { ...target, runtimeId: target.runtimeId ?? recipient.runtimeId }
      const prompt = browserPrompt(action, reviewed.map(entry => entry.material), question)
      submitted.current = true
      let result: AgentTaskHandoff | AgentTaskDeliveryIssue
      try {
        result = handoffAgentTask(reference, { prompt }, onDeliveryIssue, [], latest.allowedExecutorIds)
      } catch (cause) {
        // A missing acknowledgement is not permission to send the same input twice.
        result = { state: 'unconfirmed', detail: 'Check the original conversation.', reason: presentError(cause) }
      }
      if (result.state === 'not-queued' || result.state === 'superseded') {
        submitted.current = false
        setIssue(result.detail || 'Could not queue the request.')
        return
      }
      onSubmitted({ target: reference, agentName: recipient.name, label: action.label, question, prompt, sources: reviewed,
        citations: !!action.inputConditions?.citations, delivery: result.delivery,
        issue: result.state === 'retained' || result.state === 'unconfirmed' ? result : undefined })
    } catch (cause) { setIssue(presentError(cause)) }
  }

  let citation = 0
  return <div className="survey-derive-panel">
    <div className="survey-derive-editor">
      <div className="survey-derive-field"><strong>Recipient Agent</strong>
        <ExistingAgentField sources={[]} language="en" busy={false} target={target} onSelect={value => { setTarget(value); setIssue('') }}
          container={null} allowedExecutorIds={live?.allowedExecutorIds} />
      </div>
      <div className="survey-derive-field"><strong>Derive action</strong>
        <SelectionField label="Derive action" value={action?.id ?? null} missingOptionLabel={action?.label}
          options={actions.map(entry => ({ value: entry.id, label: [entry.label, actionLimits(entry)].filter(Boolean).join(' · ') }))}
          onValueChange={id => { setAction(actions.find(entry => entry.id === id)); setIssue('') }} />
        {action && (description ? <details className="survey-derive-instruction">
          <summary>{description}</summary><p>{action.instruction}</p>
        </details> : <p className="survey-derive-instruction">{action.instruction}</p>)}
        {action && live && !sameInstructions(action, live) &&
          <Button onClick={() => { setAction(live); setIssue('') }}>Review updated action</Button>}
      </div>
      <section className="survey-derive-materials" aria-label="Sources">
        <div className="survey-derive-summary">
          <strong>Sources{profileLabel && ' · ' + profileLabel}</strong>
          <span role="status">{ready} of {count} ready{failed ? ' · ' + failed + ' failed' : ''}</span>
        </div>
        <progress value={ready} max={count || 1} aria-label="Pages ready" />
        <p>{excerpts ? 'Links and page excerpts' : 'Titles and links only'} · Expand to review{rows.length > count ? ' · ' + (rows.length - count) + ' excluded' : ''}</p>
        <ol className="survey-derive-list">{rows.map((row, i) =>
          <PagePreview key={i} row={row} current={current[i] ?? null} excerpts={excerpts}
            number={row.excluded ? undefined : ++citation} change={change} />)}</ol>
      </section>
      <label className="survey-derive-field"><strong>Additional instructions</strong>
        <Textarea aria-label="Additional instructions" rows={2} placeholder="Optional" value={question} onChange={event => setQuestion(event.currentTarget.value)} />
      </label>
    </div>
    <footer className="survey-derive-footer">
      {issue ? <p className="survey-derive-issue" role="alert">{issue}</p> :
        <p role="status" data-warning={blocked || !!count && !live || undefined}>{problem ||
          (excerpts ? 'Includes page excerpts' : 'Only titles and links will be sent')}</p>}
      <Button variant="primary" aria-label="Send to Agent" disabled={!!problem || submitted.current} onClick={send}>
        <Send size={15} aria-hidden="true" />Send {pageCount(count)}
      </Button>
    </footer>
  </div>
}

import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import type { AgentMuxSurveyPageReference } from '@agentmux/core/control'
import { surveyDeriveRecordKey, type SurveyDeriveRecord } from '../../../shared/survey-derive-history'
import type { AgentTaskDeliveryIssue } from '../lib/agent-task-handoff'
import type { SurveyDeriveReceiptInput, SurveyDeriveSubmission } from '../lib/survey-derive'
import { useSurveyDeriveConversation, useSurveyDeriveDelivery } from '../lib/survey-derive-delivery'
import { useSurveyDeriveRestore } from '../lib/survey-derive-record'
import { useSurveyHistory } from '../lib/use-survey-history'
import { batchPages, reviewedBrowser, type BatchPage } from '../lib/survey-batch'
import type { SurveyCompositionSource } from '../lib/survey-tab-composition'
import { surveyPageKey } from '../lib/survey-page-organization'
import type { SurveyPageHint } from '../lib/survey-page-labels'
import { SurveyDerivePanel } from './SurveyDerivePanel'
import { SurveyDeriveSources } from './SurveyDeriveSources'
import '../styles/survey-derive-workspace.css'

const DeriveIcon = semanticIconComponent('action.derived-action')
const HistoryIcon = semanticIconComponent('object.history')
const CloseIcon = semanticIconComponent('action.close')
const OpenIcon = semanticIconComponent('action.open-external')

type Draft = { sources: readonly SurveyCompositionSource[]; pageLabels: ReadonlyMap<string, string> }

function sameDraft(draft: Draft, pages: BatchPage[]) {
  const original = batchPages(draft.sources)
  return original.length === pages.length && original.every(({ source, regionId, page }, index) => {
    const other = pages[index]!
    return source.tab.id === other.source.tab.id && regionId === other.regionId && reviewedBrowser(page, other.page) === page
  })
}

const pageCount = (count: number) => count + (count === 1 ? ' page' : ' pages')
const time = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' })
type Task = { id: string; scope: string; createdAt: number } & (
  { draft: Draft; submission?: never; record?: never } |
  { draft?: never; draftId: string; submission: SurveyDeriveSubmission; record?: never } |
  { draft?: never; submission?: never; record: SurveyDeriveRecord }
)
type Selection = { scope: string; id: string }

export function useSurveyDerive(scope: string, profileLabel: string, pageHints: ReadonlyMap<string, SurveyPageHint>,
  profileId: string | undefined, visible: boolean) {
  const next = useRef(0)
  const [tasks, setTasks] = useState<Task[]>([])
  const [current, select] = useState<Selection>()
  const history = useSurveyHistory(__AGENTMUX_WEB_PREVIEW__ ? undefined : profileId, visible)
  const last = useRef(new Map<string, string>())
  const positions = useRef(new Map<string, number>())
  const local = useMemo(() => {
    const items = tasks.filter(task => task.scope === scope)
    const live = new Set(items.map(t => t.id))
    for (const record of history.records) {
      const id = surveyDeriveRecordKey(record)
      if (!live.has(id)) items.push({ id, scope, record, createdAt: record.createdAt })
    }
    return items.sort((a, b) => b.createdAt - a.createdAt)
  }, [tasks, scope, history.records])
  const selected = current?.scope === scope ? current.id : undefined
  const active = local.find(task => task.id === selected)
  const listing = selected === 'history'
  const previous = last.current.get(scope)
  function show(id: string | null) {
    if (id && id !== 'history') last.current.set(scope, id)
    select(id ? { scope, id } : undefined)
  }
  function start(sources: readonly SurveyCompositionSource[]) {
    const pages = batchPages(sources)
    const held = local.find(task => task.draft && sameDraft(task.draft, pages))
    if (held) { show(held.id); return }
    const pageLabels = new Map<string, string>()
    for (const { regionId, page } of pages) {
      const label = pageHints.get(surveyPageKey({ regionId, browserId: page.browserId }))?.label
      if (label) pageLabels.set(regionId, label)
    }
    const task = { id: 'draft-' + ++next.current, scope, createdAt: Date.now(), draft: { sources, pageLabels } }
    setTasks(all => [task, ...all])
    show(task.id)
  }
  function remove(task: Task) {
    const { id } = task
    function drop() {
      positions.current.delete(id)
      if (last.current.get(scope) === id) last.current.delete(scope)
      setTasks(all => all.filter(t => t.id !== id || t.scope !== scope))
      select(now => now?.scope === scope && now.id === id ? { scope, id: 'history' } : now)
    }
    if (task.draft || task.submission && !task.submission.delivery) drop()
    else history.remove(id, drop)
  }
  function submitted(draftId: string, submission: SurveyDeriveSubmission) {
    const createdAt = Date.now(), { delivery, target } = submission
    const id = delivery ? surveyDeriveRecordKey({ target, operationId: delivery.operationId }) : draftId
    const task = { id, draftId, scope, submission, createdAt }
    setTasks(all => [task, ...all.filter(t => t.scope !== scope || t.id !== draftId && t.id !== id)])
    show(id)
    history.save(id, submission, createdAt)
  }
  function rejected(id: string, issue: AgentTaskDeliveryIssue) {
    setTasks(all => all.map(task => task.scope === scope && task.submission && task.draftId === id
      ? { ...task, submission: { ...task.submission, issue } } : task))
  }
  return { scope, local, active, tasks, start, show, remove, submitted, rejected, history, listing, previous,
    open: !!active || listing, profileLabel, positions: positions.current }
}

type Workspace = ReturnType<typeof useSurveyDerive>
type Navigate = (page: AgentMuxSurveyPageReference) => void

export function SurveyDeriveTools({ work, sources, collapsed, visible, resume }: {
  work: Workspace; sources: SurveyCompositionSource[]; collapsed: boolean; visible: boolean; resume(): void
}) {
  const pages = batchPages(sources)
  const count = pages.length
  const expanded = work.open && visible
  const held = !!count && work.local.find(task => task.draft && sameDraft(task.draft, pages))
  const offerDraft = !!count && !(expanded && held && held === work.active)
  const total = work.local.length
  const problem = work.history.failed || work.local.some(t => work.history.status(t.id)?.endsWith('failed'))
  if (!count && !total && !problem) return null
  return <div className="survey-derive-tools" data-collapsed={collapsed}>
    {offerDraft ? <button type="button" aria-label="Derive selected pages" title={(held ? 'Resume draft · ' : 'Derive · ') + pageCount(count)}
      onClick={() => { resume(); work.start(sources) }}>
      <DeriveIcon size={15} />{!collapsed && <span>{held ? 'Resume draft' : 'Derive · ' + pageCount(count)}</span>}
    </button> : null}
    {(total > 0 || problem) && <button type="button" title="Review Derive tasks" aria-label="Review Derive tasks"
      aria-expanded={expanded} data-warning={!!problem} onClick={() => {
        resume()
        work.show(!expanded && total === 1 && !work.history.failed ? work.local[0]!.id : 'history')
      }}>
      <HistoryIcon size={15} />{!collapsed && <span>Tasks {total}{problem ? ' !' : ''}</span>}
    </button>}
  </div>
}

// A preview is an explicit read of one original input. No snippets are
// persisted and no Agent reply or Browser content is fetched by the list.
function TaskPreview({ record }: { record: SurveyDeriveRecord }) {
  const { state, submission, retry } = useSurveyDeriveRestore(record)
  if (!submission) return <div role="status">{state === 'loading' ? 'Checking the original input…' : <>
    Could not verify the original input. <button type="button" className="survey-tab-view" onClick={retry}>Try again</button>
  </>}</div>
  return <div className="survey-task-preview">{submission.question.trim() ||
    submission.sources.map(source => source.material.title || source.material.url).join(' · ')}</div>
}

function TaskList({ work }: { work: Workspace }) {
  const [peek, preview] = useState<string>()
  return <section className="survey-task-list" aria-label="Derive task history">
    <p>{work.profileLabel} · Last 50 saved tasks</p>
    {work.history.failed && <div role="alert">Saved tasks could not be read. <button type="button" className="survey-tab-view" onClick={work.history.retry}>Retry</button></div>}
    {!work.local.length && !work.history.failed && <p>No tasks in this environment.</p>}
    {work.local.map(task => {
      const item = task.submission ?? task.record
      const count = task.draft ? batchPages(task.draft.sources).length : task.record ? task.record.pageCount : task.submission.sources.length
      const state = work.history.status(task.id)
      const status = task.draft ? 'Draft · This window' : state === 'window' ? 'This window'
        : state === 'saving' ? 'Saving…' : state === 'removing' ? 'Removing…'
          : state?.endsWith('failed') ? 'Check history' : 'Saved'
      const operationId = task.record?.operationId ?? task.submission?.delivery?.operationId
      const expanded = task.id === peek
      return <article className="survey-task-entry" key={task.id}>
        <button type="button" className="survey-task" aria-current={task.id === work.previous}
          onClick={() => work.show(task.id)}>
          <span><strong>{item?.label ?? 'Continue draft'}</strong><time>{time.format(task.createdAt)}</time></span>
          <span title={item?.agentName}>{pageCount(count)}{item ? ' · ' + item.agentName : ''}</span>
          {task.submission?.question && <span>{task.submission.question}</span>}
          <span><small>{status}</small>{operationId && <small>{operationId}</small>}</span>
        </button>
        {task.record && <>
          <button type="button" className="survey-tab-view survey-task-toggle" aria-expanded={expanded}
            onClick={() => preview(expanded ? undefined : task.id)}>{expanded ? 'Hide preview' : 'Preview request'}</button>
          {expanded && <TaskPreview record={task.record} />}
        </>}
      </article>
    })}
  </section>
}

export function SurveyDeriveReceipt({ submission, onPage, remove, footer }: { submission: SurveyDeriveReceiptInput; onPage: Navigate; remove?: () => void; footer?: ReactNode }) {
  const delivery = useSurveyDeriveDelivery(submission)
  const [navigationIssue, setNavigationIssue] = useState(false)
  const { target, question, sources, label, agentName } = submission
  return <div className="survey-derive-receipt">
    <div className="survey-receipt-head">
      <div role="status" data-delivery={delivery.state}>{delivery.detail}</div>
      <h3>{label}</h3>
      <span>{agentName} · {target.hostId} · {pageCount(sources.length)}</span>
      <Button type="button" variant="secondary" disabled={!delivery.canOpen}
        onClick={() => setNavigationIssue(!delivery.open())}><OpenIcon size={14} />Open original conversation</Button>
      {navigationIssue || !delivery.canOpen ? <p role="alert">The original Agent is unavailable. The reviewed sources are kept here.</p> : null}
    </div>
    {question && <p className="survey-receipt-question">{question}</p>}
    <details className="survey-receipt-meta"><summary>Request details</summary>
      <p>Session · {target.sessionId}</p>
      {submission.delivery && <p>Operation · {submission.delivery.operationId}</p>}
      {submission.issue?.reason && <p>{submission.issue.reason}</p>}
    </details>
    <SurveyDeriveSources submission={submission} recipient={delivery.recipient} onPage={onPage} />
    {footer ?? <button type="button" className="survey-tab-view" onClick={remove}>Dismiss receipt</button>}
  </div>
}

function HistoryReceipt({ record, onPage, footer }: { record: SurveyDeriveRecord; onPage: Navigate; footer: ReactNode }) {
  const restored = useSurveyDeriveRestore(record)
  const conversation = useSurveyDeriveConversation(record.target)
  if (restored.submission) return <SurveyDeriveReceipt submission={restored.submission} onPage={onPage} footer={footer} />
  return <div className="survey-derive-receipt">
    <div className="survey-receipt-head">
      <h3>{record.label}</h3>
      <span>{record.agentName} · {record.target.hostId} · {pageCount(record.pageCount)}</span>
      <span>{time.format(record.createdAt)} · {record.operationId}</span>
      {restored.state === 'loading' ? <p role="status">Checking the original input…</p> : <>
        <p role="status">Could not verify the original input. Delivery and sources are unconfirmed.</p>
        <Button type="button" variant="secondary" onClick={restored.retry}>Check again</Button>
      </>}
      <Button type="button" variant="secondary" disabled={!conversation.canOpen}
        onClick={conversation.open}><OpenIcon size={14} />Open original conversation</Button>
      {!conversation.canOpen && <span>The original Agent is unavailable.</span>}
    </div>
    {footer}
  </div>
}

function ReceiptActions({ work, task }: { work: Workspace; task: Task }) {
  const [confirm, ask] = useState(false)
  const status = work.history.status(task.id)
  const submission = task.submission
  return <div className="survey-history-actions">
    <span role="status">{time.format(task.createdAt)} · {status === 'window' ? 'This window only' :
      status === 'saving' ? 'Saving task…' : status === 'removing' ? 'Removing…' :
        status === 'failed' ? 'Save unconfirmed' : status === 'remove-failed' ? 'Removal unconfirmed' : 'Saved in this environment'}</span>
    {status === 'failed' && submission && <button type="button" className="survey-tab-view"
      onClick={() => work.history.save(task.id, submission, task.createdAt)}>Retry save</button>}
    {status !== 'saving' && status !== 'removing' && (confirm || status === 'remove-failed' ? <>
      <p>Remove this task from Survey? The original message stays in the conversation.</p>
      <button type="button" className="survey-tab-view" onClick={() => work.remove(task)}>{status === 'remove-failed' ? 'Retry removal' : 'Remove task'}</button>
      {status !== 'remove-failed' && <button type="button" className="survey-tab-view" onClick={() => ask(false)}>Cancel</button>}
    </> : <button type="button" className="survey-tab-view" onClick={() => ask(true)}>Remove from history…</button>)}
  </div>
}

export function SurveyDeriveWorkspace({ work, visible, onPage }: {
  work: Workspace; visible: boolean; onPage: Navigate
}) {
  const { active, listing, positions } = work
  const panel = useRef<HTMLElement>(null)
  const scrollKey = visible && (listing ? 'history:' + work.scope : active?.id)
  useLayoutEffect(() => {
    if (!scrollKey) return
    const node = panel.current?.querySelector<HTMLElement>('.survey-derive-receipt, .survey-task-list')
    if (!node) return
    node.scrollTop = positions.get(scrollKey) ?? 0
    return () => { positions.set(scrollKey, node.scrollTop) }
  }, [scrollKey, positions])
  if (!work.open && !work.tasks.length) return null
  const footer = active && <ReceiptActions key={active.id} work={work} task={active} />
  return <aside ref={panel} className="survey-derive-workspace" hidden={!work.open || !visible} aria-label="Survey Derive"
    onKeyDown={event => {
      if (event.key === 'Escape' && !event.defaultPrevented && !event.nativeEvent.isComposing && event.currentTarget.contains(event.target as Node)) {
        event.preventDefault(); event.stopPropagation(); work.show(null)
      }
    }}>
    <header>
      <DeriveIcon size={17} /><strong>{listing ? 'Derive tasks' : 'Derive'}</strong>
      {!listing && <button type="button" className="survey-tab-view" aria-label="Choose Derive task"
        onClick={() => work.show('history')}><HistoryIcon size={14} /> Tasks {work.local.length}</button>}
      {active?.draft && <button type="button" className="survey-tab-view" onClick={() => work.remove(active)}>Discard draft</button>}
      <button type="button" className="survey-icon-button" aria-label="Hide Derive" title="Hide Derive · Keep this task"
        onClick={() => work.show(null)}><CloseIcon size={15} /></button>
    </header>
    {visible && listing && <TaskList work={work} />}
    {work.tasks.map(task => task.draft ? <SurveyDerivePanel key={task.id} sources={task.draft.sources} pageLabels={task.draft.pageLabels}
      visible={visible && task === active} profileLabel={work.profileLabel}
      onSubmitted={value => work.submitted(task.id, value)} onDeliveryIssue={issue => work.rejected(task.id, issue)} /> : null)}
    {visible && active?.submission && <SurveyDeriveReceipt key={active.id} submission={active.submission} onPage={onPage} footer={footer} />}
    {visible && active?.record && <HistoryReceipt key={active.id} record={active.record} onPage={onPage} footer={footer} />}
  </aside>
}

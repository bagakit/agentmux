import type { TaskReply } from '../lib/survey-task-text'
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { isImeOwnedKeyboardEvent } from '@agentmux/client-ui/ime-keyboard-event'
import { Button } from '@agentmux/client-ui/components/Button'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import type { AgentMuxSurveyPageReference } from '@agentmux/core/control'
import { surveyDeriveRecordKey, type SurveyDeriveRecord, type SurveyTaskAction } from '../../../shared/survey-derive-history'
import type { AgentTaskDeliveryIssue } from '../lib/agent-task-handoff'
import type { SurveyDeriveReceiptInput, SurveyDeriveSubmission } from '../lib/survey-derive'
import { useSurveyDeriveConversation, useSurveyDeriveDelivery } from '../lib/survey-derive-delivery'
import { useSurveyDeriveRestore } from '../lib/survey-derive-record'
import { useSurveyHistory } from '../lib/use-survey-history'
import { batchPages, reviewedBrowser, type BatchPage } from '../lib/survey-batch'
import { visibleSurveyRows } from '../lib/survey-composition-drag'
import type { SurveyCompositionSource } from '../lib/survey-tab-composition'
import { surveyPageKey } from '../lib/survey-page-organization'
import type { SurveyPageHint } from '../lib/survey-page-labels'
import { TaskShortcuts, useTaskBatches } from './SurveyTaskBatch'
import { SurveyTaskList, type TaskFilters } from './SurveyTaskList'
import { taskIdentities, TaskIdentity } from './SurveyTaskIdentity'
import { TaskNameEditor, TaskNameState, useTaskNameState } from './SurveyTaskName'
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
export type Task = { id: string; scope: string; createdAt: number; title?: string | undefined } & (
  { draft: Draft; submission?: never; record?: never } |
  { draft?: never; draftId: string; submission: SurveyDeriveSubmission; record?: never } |
  { draft?: never; submission?: never; record: SurveyDeriveRecord }
)
type ReplyHint = { location?: TaskReply | undefined }
type Selection = ReplyHint & { scope: string; id: string; focus?: 'search' | 'from-list' | 'row' | 'direct' | undefined }

export function useSurveyDerive(scope: string, profileLabel: string, pageHints: ReadonlyMap<string, SurveyPageHint>,
  profileId: string | undefined, visible: boolean) {
  const next = useRef(0)
  const [tasks, setTasks] = useState<Task[]>([])
  const [current, select] = useState<Selection>()
  const history = useSurveyHistory(profileId, visible)
  const last = useRef(new Map<string, string>())
  const positions = useRef(new Map<string, number>())
  const savedTasks = useMemo(() => new Map(history.records.map(record => [surveyDeriveRecordKey(record), record])), [history.records])
  const local = useMemo(() => {
    const stored = new Map(savedTasks)
    const items = tasks.filter(task => task.scope === scope).map(task => {
      const saved = stored.get(task.id)
      stored.delete(task.id)
      return saved && history.status(task.id) !== 'failed' && task.title !== saved.title ? { ...task, title: saved.title } : task
    })
    for (const [id, record] of stored)
      items.push({ id, scope, record, createdAt: record.createdAt, title: record.title })
    return items.sort((a, b) => b.createdAt - a.createdAt)
  }, [tasks, scope, savedTasks, history.status])
  const identities = useMemo(() => taskIdentities(local), [local])
  const selected = current?.scope === scope ? current.id : undefined
  const active = local.find(task => task.id === selected)
  const listing = selected === 'history'
  const previous = last.current.get(scope)
  function show(id: string | null, focus?: Selection['focus'], location?: TaskReply) {
    if (id && id !== 'history') last.current.set(scope, id)
    select(id ? { scope, id, focus, location } : undefined)
  }
  function findTasks() {
    show('history', 'search')
  }
  function start(sources: readonly SurveyCompositionSource[], keyboard = false) {
    const focus = keyboard ? 'direct' : undefined
    const pages = batchPages(sources)
    const held = local.find(task => task.draft && sameDraft(task.draft, pages))
    if (held) { show(held.id, focus); return }
    const pageLabels = new Map<string, string>()
    for (const { regionId, page } of pages) {
      const label = pageHints.get(surveyPageKey({ regionId, browserId: page.browserId }))?.label
      if (label) pageLabels.set(regionId, label)
    }
    const task = { id: 'draft-' + ++next.current, scope, createdAt: Date.now(), draft: { sources, pageLabels } }
    setTasks(all => [task, ...all])
    show(task.id, focus)
  }
  function drop(ids: Set<string>) {
    for (const id of ids) {
      positions.current.delete(id)
      if (last.current.get(scope) === id) last.current.delete(scope)
    }
    setTasks(all => all.filter(t => t.scope !== scope || !ids.has(t.id)))
    select(now => now?.scope === scope && ids.has(now.id) ? { scope, id: 'history' } : now)
  }
  function remove(task: Task) {
    const done = () => drop(new Set([task.id]))
    if (task.draft || task.submission && !task.submission.delivery) done()
    else history.remove(task.id, done)
  }
  async function manage(expected: readonly SurveyDeriveRecord[], action: SurveyTaskAction) {
    if (!await history.manage(expected, action)) return false
    if (action === 'remove') drop(new Set(expected.map(surveyDeriveRecordKey)))
    return true
  }
  function submitted(draftId: string, submission: SurveyDeriveSubmission) {
    const createdAt = Date.now(), { delivery, target } = submission
    const id = delivery ? surveyDeriveRecordKey({ target, operationId: delivery.operationId }) : draftId
    const title = local.find(task => task.id === draftId)?.title
    const task = { id, draftId, scope, submission, createdAt, title }
    setTasks(all => [task, ...all.filter(t => t.scope !== scope || t.id !== draftId && t.id !== id)])
    show(id)
    history.save(id, submission, createdAt, title)
  }
  function savedNameConflict(task: Task) {
    return history.status(task.id) === 'failed' && history.records.some(row => surveyDeriveRecordKey(row) === task.id)
  }
  async function rename(task: Task, title: string) {
    const status = history.status(task.id)
    if (task.record || status === 'saved' || savedNameConflict(task)) {
      if (!await history.rename(task.id, title)) return false
    } else if (!task.draft && status !== 'window') return false
    // The in-window name follows a draft into a submission and survives eviction.
    if (!task.record) setTasks(all => all.map(entry => entry.id === task.id && entry.scope === task.scope
      ? { ...entry, title: title || undefined } : entry))
    return true
  }
  function rejected(id: string, issue: AgentTaskDeliveryIssue) {
    setTasks(all => all.map(task => task.scope === scope && task.submission && task.draftId === id
      ? { ...task, submission: { ...task.submission, issue } } : task))
  }
  return { scope, local, identities, active, current, tasks, start, show, findTasks, savedTasks, manage, remove, savedNameConflict, rename, submitted, rejected, history, listing, previous,
    open: !!active || listing, profileLabel, positions: positions.current }
}

export type Workspace = ReturnType<typeof useSurveyDerive>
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
    {offerDraft ? <button type="button" aria-label="Derive selected pages" title={(held ? 'Resume draft · ' : 'Draft a request with Agent · ') + pageCount(count) + ' (D)'}
      onClick={() => { resume(); work.start(sources) }}>
      <DeriveIcon size={15} />{!collapsed && <span>{held ? 'Resume draft' : 'Derive · ' + pageCount(count) + '…'}</span>}
      {!collapsed && <kbd aria-hidden="true">D</kbd>}
    </button> : null}
    {(total > 0 || problem) && <button type="button" title="Review Derive tasks (T)" aria-label="Review Derive tasks"
      aria-expanded={expanded} data-warning={!!problem} onClick={event => {
        resume()
        const only = !expanded && total === 1 && !work.history.failed ? work.local[0] : undefined
        if (only && work.savedTasks.get(only.id)?.organization !== 'archived') work.show(only.id, event.detail ? undefined : 'direct')
        else work.show('history', event.detail ? undefined : 'search')
      }}>
      <HistoryIcon size={15} />{!collapsed && <span>Tasks {total}{problem ? ' !' : ''}</span>}
      {!collapsed && <kbd aria-hidden="true">T</kbd>}
    </button>}
  </div>
}

type ReceiptProps = { work?: Workspace; onPage: Navigate; remove?: () => void; footer?: ReactNode } & (
  { submission: SurveyDeriveReceiptInput; record?: never } | { record: SurveyDeriveRecord; submission?: never }
)

// Keep the heading and editor mounted while an archived input is being checked.
export function SurveyDeriveReceipt({ submission, record, onPage, remove, footer, work }: ReceiptProps) {
  const task = work?.active
  const location = work?.current?.location
  const item = submission ?? record
  const count = submission ? submission.sources.length : record.pageCount
  return <div className="survey-derive-receipt">
    <div className="survey-receipt-head">
      <div className="survey-task-heading">
        <h3>{task?.title ?? item.label}</h3>
        {task && <TaskIdentity label={work?.identities.get(task.id)} />}
        {task && work && <TaskNameEditor work={work} task={task} />}
      </div>
      {task?.title && <span>{item.label}</span>}
      <span>{item.agentName} · {item.target.hostId} · <span className="survey-page-count">{pageCount(count)}</span></span>
    </div>
    {record ? <HistoryReceipt location={location} record={record} onPage={onPage} /> : <VerifiedInput location={location} submission={submission} onPage={onPage} />}
    {footer ?? <button type="button" className="survey-tab-view" onClick={remove}>Dismiss receipt</button>}
  </div>
}

function VerifiedInput({ submission, onPage, location }: ReplyHint & { submission: SurveyDeriveReceiptInput; onPage: Navigate }) {
  const delivery = useSurveyDeriveDelivery(submission)
  const [navigationIssue, setNavigationIssue] = useState(false)
  const { target, question } = submission
  return <>
    <div className="survey-receipt-head">
      <div role="status" data-delivery={delivery.state}>{delivery.detail}</div>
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
    <SurveyDeriveSources location={location} submission={submission} recipient={delivery.recipient} onPage={onPage} />
  </>
}

function HistoryReceipt({ record, onPage, location }: ReplyHint & { record: SurveyDeriveRecord; onPage: Navigate }) {
  const restored = useSurveyDeriveRestore(record)
  if (restored.submission) return <VerifiedInput location={location} submission={restored.submission} onPage={onPage} />
  return <UnverifiedInput record={record} restored={restored} />
}

function UnverifiedInput({ record, restored }: { record: SurveyDeriveRecord; restored: ReturnType<typeof useSurveyDeriveRestore> }) {
  const conversation = useSurveyDeriveConversation(record.target)
  return <div className="survey-receipt-head">
    <span>{time.format(record.createdAt)} · {record.operationId}</span>
    {restored.state === 'loading' ? <p role="status">Checking the original input…</p> : <>
      <p role="status">Could not verify the original input. Delivery and sources are unconfirmed.</p>
      <Button type="button" variant="secondary" onClick={restored.retry}>Check again</Button>
    </>}
    <Button type="button" variant="secondary" disabled={!conversation.canOpen}
      onClick={conversation.open}><OpenIcon size={14} />Open original conversation</Button>
    {!conversation.canOpen && <span>The original Agent is unavailable.</span>}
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
      onClick={() => {
        if (work.savedNameConflict(task)) void work.rename(task, task.title ?? '')
        else work.history.save(task.id, submission, task.createdAt, task.title)
      }}>{work.savedNameConflict(task) ? 'Apply name to saved task' : 'Retry save'}</button>}
    {status !== 'saving' && status !== 'removing' && (confirm || status === 'remove-failed' ? <>
      <p>Remove this task from Derive tasks? This can’t be undone. The original message stays in the conversation.</p>
      <button type="button" className="survey-tab-view" onClick={() => work.remove(task)}>{status === 'remove-failed' ? 'Retry removal' : 'Remove task'}</button>
      {status !== 'remove-failed' && <button type="button" className="survey-tab-view" onClick={() => ask(false)}>Cancel</button>}
    </> : <button type="button" className="survey-tab-view" onClick={() => ask(true)}>Remove from history…</button>)}
  </div>
}

export function SurveyDeriveWorkspace({ work, visible, onPage }: {
  work: Workspace; visible: boolean; onPage: Navigate
}) {
  const { active, listing, positions } = work
  const names = useTaskNameState(work)
  const batches = useTaskBatches(work)
  const panel = useRef<HTMLElement>(null)
  const [filters, setFilters] = useState(new Map<string, TaskFilters>())
  const scrollKey = visible && (listing ? 'history:' + work.scope : active?.id)
  useLayoutEffect(() => {
    if (!scrollKey) return
    const node = panel.current?.querySelector<HTMLElement>('.survey-derive-receipt, .survey-task-list')
    if (!node) return
    node.scrollTop = positions.get(scrollKey) ?? 0
    return () => { positions.set(scrollKey, node.scrollTop) }
  }, [scrollKey, positions])
  const focused = useRef<Selection | undefined>(undefined)
  const origin = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    const request = work.current
    if (focused.current === request) return
    focused.current = request
    const root = panel.current
    if (!visible || !root || !request?.focus || request.scope !== work.scope) {
      origin.current = null
      return
    }
    const source = root.ownerDocument.activeElement
    if (source && !root.contains(source) && source.closest('.survey-navigation')) origin.current = source as HTMLElement
    if (request.focus === 'search' || request.focus === 'row') {
      const row = request.focus === 'row' && root.querySelector<HTMLElement>('.survey-task[aria-current="true"]')
      if (row) row.focus()
      else root.querySelector<HTMLInputElement>('.survey-task-controls input')?.focus()
    } else if (active?.draft) {
      const first = root.querySelector<HTMLElement>('.survey-derive-panel :is(button:not(:disabled), select:not(:disabled), textarea)')
      if (first) first.focus()
      else root.focus()
    } else root.focus({ preventScroll: true })
  }, [work.current, visible, work.scope, active?.draft])
  if (!work.open && !work.tasks.length) return null
  const saved = active && work.savedTasks.get(active.id)
  const footer = active && <>
    {saved && !names.edits.has(active.id) && (!work.history.status(active.id) || work.history.status(active.id) === 'saved') &&
      <div className="survey-task-links">
        {saved.organization === 'archived' && <span>Archived</span>}
        <TaskShortcuts state={batches} record={saved} />
        {batches.batch.failed && batches.batch.selected.has(saved) && <span role="alert">Update unconfirmed. Retry in Tasks.</span>}
      </div>}
    <ReceiptActions key={active.id} work={work} task={active} />
  </>
  return <TaskNameState.Provider value={names}><aside ref={panel} tabIndex={-1} className="survey-derive-workspace" hidden={!work.open || !visible} aria-label="Survey Derive"
    onKeyDown={event => {
      const target = event.target as HTMLElement
      if (event.defaultPrevented || isImeOwnedKeyboardEvent(event) || !event.currentTarget.contains(target)) return
      if (event.key === 'ArrowLeft' && listing && target.matches('.survey-task') &&
        !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
        const list = target.closest('.global-survey-surface')?.querySelector<HTMLElement>('.survey-page-list')
        if (!list) return
        const rows = visibleSurveyRows(list)
        const next = origin.current && rows.includes(origin.current) ? origin.current : rows[0]
        if (next) {
          event.preventDefault(); event.stopPropagation()
          next.focus()
        }
      }
      if (event.key === 'Escape') {
        event.preventDefault(); event.stopPropagation()
        if (event.repeat) return
        if (work.current?.focus === 'from-list') work.show('history', 'row')
        else {
          origin.current?.focus({ preventScroll: true })
          work.show(null)
        }
      }
    }}>
    <header>
      <DeriveIcon size={17} /><strong title={active?.draft ? active.title : undefined}>{listing ? 'Derive tasks' : active?.draft && active.title || 'Derive'}</strong>
      {active?.draft && <TaskIdentity label={work.identities.get(active.id)} />}
      {!listing && <button type="button" className="survey-tab-view" aria-label="Choose Derive task"
        onClick={event => work.show('history', event.detail ? undefined : 'row')}><HistoryIcon size={14} /> Tasks {work.local.length}</button>}
      {active?.draft && <button type="button" className="survey-tab-view" onClick={() => work.remove(active)}>Discard draft</button>}
      <button type="button" className="survey-icon-button" aria-label="Hide Derive" title="Hide Derive · Keep this task"
        onClick={() => work.show(null)}><CloseIcon size={15} /></button>
    </header>
    {visible && listing && <SurveyTaskList key={work.scope} work={work} batches={batches} filters={filters.get(work.scope)}
      change={next => setFilters(all => new Map(all).set(work.scope, next))} />}
    {work.tasks.map(task => task.draft ? <SurveyDerivePanel key={task.id} sources={task.draft.sources} pageLabels={task.draft.pageLabels}
      visible={visible && task === active} profileLabel={work.profileLabel}
      onSubmitted={value => work.submitted(task.id, value)} onDeliveryIssue={issue => work.rejected(task.id, issue)} /> : null)}
    {visible && active?.submission && <SurveyDeriveReceipt key={active.id} work={work} submission={active.submission} onPage={onPage} footer={footer} />}
    {visible && active?.record && <SurveyDeriveReceipt key={active.id} work={work} record={active.record} onPage={onPage} footer={footer} />}
  </aside></TaskNameState.Provider>
}

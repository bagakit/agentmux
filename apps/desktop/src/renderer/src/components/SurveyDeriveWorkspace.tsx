import { useRef, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import type { AgentMuxSurveyPageReference } from '@agentmux/core/control'
import type { AgentTaskDeliveryIssue } from '../lib/agent-task-handoff'
import type { SurveyDeriveSubmission } from '../lib/survey-derive'
import { useSurveyDeriveDelivery } from '../lib/survey-derive-delivery'
import { batchPages, reviewedBrowser, type BatchPage } from '../lib/survey-batch'
import type { SurveyCompositionSource } from '../lib/survey-tab-composition'
import { surveyPageKey } from '../lib/survey-page-organization'
import type { SurveyPageHint } from '../lib/survey-page-labels'
import * as Menu from './DropdownMenu'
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
type Task = { id: number; scope: string; profileLabel: string } & (
  { draft: Draft; submission?: never } | { draft?: never; submission: SurveyDeriveSubmission }
)
type Entry = { tasks: Task[]; current: number | null }

// An in-window review belongs to the Profile it came from. Never write page text
// to preferences. Core and the original input queue remain the delivery owners.
export function useSurveyDerive(scope: string, profileLabel: string, pageHints: ReadonlyMap<string, SurveyPageHint>) {
  const next = useRef(0)
  const [{ tasks, current }, set] = useState<Entry>({ tasks: [], current: null })
  const local = tasks.filter(task => task.scope === scope)
  const active = local.find(task => task.id === current)
  function show(id: number | null) { set(state => ({ ...state, current: id })) }
  function start(sources: readonly SurveyCompositionSource[]) {
    const pages = batchPages(sources)
    const held = local.find(task => task.draft && sameDraft(task.draft, pages))
    if (held) { show(held.id); return }
    const pageLabels = new Map<string, string>()
    for (const { regionId, page } of pages) {
      const label = pageHints.get(surveyPageKey({ regionId, browserId: page.browserId }))?.label
      if (label) pageLabels.set(regionId, label)
    }
    const task = { id: ++next.current, scope, profileLabel, draft: { sources, pageLabels } }
    set(state => ({ tasks: [task, ...state.tasks], current: task.id }))
  }
  function remove(id: number) {
    set(state => ({ tasks: state.tasks.filter(item => item.id !== id), current: state.current === id ? null : state.current }))
  }
  function submitted(id: number, result: SurveyDeriveSubmission) {
    set(state => ({ ...state, tasks: state.tasks.map(task => task.id !== id ? task :
      { id, scope: task.scope, profileLabel: task.profileLabel, submission: result }) }))
  }
  function rejected(id: number, issue: AgentTaskDeliveryIssue) {
    set(state => ({ ...state, tasks: state.tasks.map(task => task.id === id && task.submission
      ? { ...task, submission: { ...task.submission, issue } } : task) }))
  }
  return { local, active, tasks, start, show, remove, submitted, rejected }
}

type Workspace = ReturnType<typeof useSurveyDerive>
type Navigate = (page: AgentMuxSurveyPageReference) => void

export function SurveyDeriveTools({ work, sources, collapsed, visible, resume }: {
  work: Workspace; sources: SurveyCompositionSource[]; collapsed: boolean; visible: boolean; resume(): void
}) {
  const pages = batchPages(sources)
  const count = pages.length
  const expanded = !!work.active && visible
  const offerDraft = !!count && !(expanded && work.active?.draft && sameDraft(work.active.draft, pages))
  if (!count && !work.local.length) return null
  return <div className="survey-derive-tools" data-collapsed={collapsed}>
    {offerDraft ? <button type="button" aria-label="Derive selected pages" title={'Derive · ' + pageCount(count)}
      onClick={() => { resume(); work.start(sources) }}>
      <DeriveIcon size={15} />{!collapsed && <span>Derive · {pageCount(count)}</span>}
    </button> : null}
    {work.local.length > 0 && <button type="button" title="Review Derive tasks" aria-label="Review Derive tasks"
      aria-expanded={expanded} onClick={() => { resume(); work.show(expanded ? null : work.active?.id ?? work.local[0]!.id) }}>
      <HistoryIcon size={15} />{!collapsed && !offerDraft && <span>Derive tasks · {work.local.length}</span>}
    </button>}
  </div>
}

export function SurveyDeriveReceipt({ submission, onPage, remove }: { submission: SurveyDeriveSubmission; onPage: Navigate; remove(): void }) {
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
    <button type="button" className="survey-tab-view" title="The original request stays in the conversation" onClick={remove}>Dismiss receipt</button>
  </div>
}

export function SurveyDeriveWorkspace({ work, visible, onPage }: {
  work: Workspace; visible: boolean; onPage: Navigate
}) {
  const { active } = work
  if (!work.tasks.length) return null
  return <aside className="survey-derive-workspace" hidden={!active || !visible} aria-label="Survey Derive"
    onKeyDown={event => {
      if (event.key === 'Escape' && !event.defaultPrevented && !event.nativeEvent.isComposing && event.currentTarget.contains(event.target as Node)) {
        event.preventDefault(); event.stopPropagation(); work.show(null)
      }
    }}>
    <header>
      <DeriveIcon size={17} /><strong>Derive</strong>
      {work.local.length > 1 && <Menu.Root modal={false}><Menu.Trigger asChild>
        <button type="button" className="survey-tab-view" aria-label="Choose Derive task"><HistoryIcon size={14} /> {work.local.length}</button>
      </Menu.Trigger><Menu.Portal><Menu.Content className="tab-context-menu" align="end">
        {work.local.map(task => <Menu.Item key={task.id} className="tab-context-menu__item" onSelect={() => work.show(task.id)}>
          <span>#{task.id} · {task.draft ? 'Draft · ' + pageCount(batchPages(task.draft.sources).length)
            : task.submission.label + ' · ' + task.submission.agentName}</span>
        </Menu.Item>)}
      </Menu.Content></Menu.Portal></Menu.Root>}
      {active?.draft && <button type="button" className="survey-tab-view" onClick={() => work.remove(active.id)}>Discard draft</button>}
      <button type="button" className="survey-icon-button" aria-label="Hide Derive" title="Hide Derive · Keep this task"
        onClick={() => work.show(null)}><CloseIcon size={15} /></button>
    </header>
    {work.tasks.map(task => task.draft ? <SurveyDerivePanel key={task.id} sources={task.draft.sources} pageLabels={task.draft.pageLabels}
      visible={visible && task === active} profileLabel={task.profileLabel}
      onSubmitted={value => work.submitted(task.id, value)} onDeliveryIssue={issue => work.rejected(task.id, issue)} /> : null)}
    {visible && active?.submission && <SurveyDeriveReceipt key={active.id} submission={active.submission} onPage={onPage} remove={() => work.remove(active.id)} />}
  </aside>
}

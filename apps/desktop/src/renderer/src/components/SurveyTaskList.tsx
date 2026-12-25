import type { SurveyDeriveReceiptInput } from '../lib/survey-derive'
import { useContext, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { NativeSelect, SearchInput } from '@agentmux/client-ui/input'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import type { SurveyDeriveRecord } from '../../../shared/survey-derive-history'
import { batchPages } from '../lib/survey-batch'
import { useSurveyDeriveRestore } from '../lib/survey-derive-record'
import type { Task, Workspace } from './SurveyDeriveWorkspace'
import { SurveyTaskBatch, TaskShortcuts, type TaskBatches } from './SurveyTaskBatch'
import { normalizeTaskText, taskDisplayName, TaskIdentity } from './SurveyTaskIdentity'
import { useTaskKeys } from './SurveyTaskKeys'
import { TaskNameEditor, TaskNameState } from './SurveyTaskName'
import '../styles/survey-task-list.css'

const Pin = semanticIconComponent('action.pin')
const Down = semanticIconComponent('navigation.down')
const time = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
const precise = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' })
const categories = ['All', 'Saved', 'Drafts', 'This window'] as const
export type TaskFilters = { archived: boolean; query: string; category: typeof categories[number]; agent: string }
const defaults: TaskFilters = { archived: false, query: '', category: 'All', agent: '' }

// A preview is an explicit read of one original input. No snippets are
// persisted and no Agent reply or Browser content is fetched by the list.
function TaskPreview({ record }: { record: SurveyDeriveRecord }) {
  const { state, submission, retry } = useSurveyDeriveRestore(record)
  if (!submission) return <div role="status">{state === 'loading' ? 'Checking the original input…' : <>
    Could not verify the original input. <button type="button" className="survey-tab-view" onClick={retry}>Try again</button>
  </>}</div>
  return <RequestSummary submission={submission} />
}

function RequestSummary({ submission }: { submission: SurveyDeriveReceiptInput }) {
  return <div className="survey-task-preview">{submission.question.trim() ||
    submission.sources.map(source => source.material.title || source.material.url).join(' · ')}</div>
}

// Only index fields and the current window's submitted question. Neither the
// page nor the input archive participates in listing, filtering or counting.
function describe(task: Task, work: Workspace) {
  const identity = work.identities.get(task.id)
  const item = task.record ?? task.submission
  const count = task.draft ? batchPages(task.draft.sources).length : task.record ? task.record.pageCount : task.submission.sources.length
  const state = work.history.status(task.id)
  const status = task.draft ? 'Draft · This window only' : state === 'window' ? 'This window'
    : state === 'saving' ? 'Saving…' : state === 'removing' ? 'Removing…'
      : state?.endsWith('failed') ? 'Check history' : 'Saved'
  const operationId = task.record?.operationId ?? task.submission?.delivery?.operationId
  const category = task.draft ? 'Drafts' : task.record || state === 'saved' ? 'Saved' : 'This window'
  const agent = item && JSON.stringify([item.target.hostId, item.target.runtimeId, item.target.sessionId])
  const search = [identity, task.title, item?.label, item?.agentName, item?.target.hostId, operationId, task.submission?.question].map(field => normalizeTaskText(field ?? ''))
  return { task, identity, item, count, status, operationId, category, agent, search, manageable: !state || state === 'saved' }
}

export function SurveyTaskList({ work, batches, filters = defaults, change }: {
  work: Workspace; batches: TaskBatches; filters: TaskFilters | undefined; change(next: TaskFilters): void
}) {
  const [peek, preview] = useState<string>()
  const [renamed, remember] = useState<string>()
  const search = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLElement>(null)
  const { edits } = useContext(TaskNameState)!
  const { batch: { selected, pending, confirming }, select } = batches
  const { query, category, agent, archived } = filters
  const { rows, archivedCount } = useMemo(() => {
    const all = work.local.map(task => ({ ...describe(task, work), saved: work.savedTasks.get(task.id) }))
    const archive = all.filter(row => row.saved?.organization === 'archived')
    const active = all.filter(row => row.saved?.organization !== 'archived')
    const pinned = active.filter(row => row.saved?.organization === 'pinned')
    return { rows: archived ? archive : [...pinned, ...active.filter(row => row.saved?.organization !== 'pinned')], archivedCount: archive.length }
  }, [work.local, work.identities, work.history.status, work.savedTasks, archived])
  const agents = new Map(rows.flatMap(({ agent, item }) => agent && item ? [[agent, item] as const] : []))
  const phrase = normalizeTaskText(query)
  const matches = rows.filter(row => (category === 'All' || category === row.category) &&
    (!agent || row.agent === agent) && row.search.some(field => field.includes(phrase)))
  const eligible = new Set(matches.flatMap(({ task, saved, manageable }) =>
    saved && manageable && edits.get(task.id)?.scope !== task.scope ? [saved] : []))
  const hidden = !!renamed && rows.some(row => row.task.id === renamed) && !matches.some(row => row.task.id === renamed)
  useLayoutEffect(() => { if (hidden) search.current?.focus({ preventScroll: true }) }, [hidden, renamed])
  const filtering = !!phrase || !!agent || category !== 'All'
  function update(patch: Partial<TaskFilters>) {
    select(new Set())
    preview(undefined)
    remember(undefined)
    if (list.current) list.current.scrollTop = 0
    change({ ...filters, ...patch })
  }
  function view(next: boolean) {
    update({ ...defaults, archived: next })
  }
  function clear() {
    update({ ...defaults, archived })
    search.current?.focus()
  }
  const keys = useTaskKeys(search, batches, eligible, peek ? () => preview(undefined) : undefined)
  return <div className="survey-task-browser" onKeyDown={keys.onKeyDown}>
    <div className="survey-task-controls">
      <div className="survey-task-view-bar">
        <div className="survey-task-views" role="group" aria-label="Task history">
          <button type="button" aria-pressed={!archived} onClick={() => view(false)}>Active <span>{work.local.length - archivedCount}</span></button>
          <button type="button" aria-pressed={archived} onClick={() => view(true)}>Archived <span>{archivedCount}</span></button>
        </div>
        {keys.trigger}
      </div>
      {keys.guide}
      <SearchInput ref={search} aria-label="Search tasks" placeholder="Search names, actions or Agents"
        autoComplete="off" clearLabel="Clear task search" value={query}
        onValueChange={value => update({ query: value })}
        onKeyDown={event => {
          if (event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey || event.repeat) return
          if (event.key === 'Escape' && query && !selected.size) { event.preventDefault(); event.stopPropagation(); update({ query: '' }) }
          if (event.key === 'Enter' && matches.length === 1) { event.preventDefault(); work.show(matches[0]!.task.id, 'from-list') }
        }} />
      {!archived && <div className="survey-task-filters" role="group" aria-label="Filter Derive tasks">
        {categories.map(name => <button key={name} type="button" aria-pressed={category === name}
          onClick={() => update({ category: name })}>{name}</button>)}
      </div>}
      <div className="survey-task-summary">
        <span role="status" title={work.profileLabel + ' · Last 50 regular tasks plus pinned and archived tasks'}>
          {filtering ? matches.length + ' / ' + rows.length : rows.length + (rows.length === 1 ? ' task' : ' tasks')} · {work.profileLabel}
        </span>
        {(agents.size > 1 || agent) && <NativeSelect aria-label="Filter by Agent" value={agent}
          onChange={event => update({ agent: event.currentTarget.value })}>
          <option value="">All Agents</option>
          {agent && !agents.has(agent) && <option value={agent}>Unavailable Agent</option>}
          {[...agents].map(([id, item]) => <option value={id} key={id}>
            {item.agentName} · {item.target.hostId} · {item.target.sessionId}
          </option>)}
        </NativeSelect>}
        {filtering && matches.length > 0 && <button type="button" className="survey-tab-view" onClick={clear}>Reset filters</button>}
      </div>
    </div>
    <SurveyTaskBatch state={batches} available={eligible} archived={archived} view={view} />
    {hidden && <div role="status" className="survey-task-feedback">Renamed. This task no longer matches the filters.</div>}
    {work.history.failed && <div className="survey-task-feedback" role="alert">Saved tasks could not be read. <button type="button" className="survey-tab-view" onClick={work.history.retry}>Retry</button></div>}
    <section ref={list} className="survey-task-list" aria-label="Derive task history">
      {!matches.length && <div className="survey-task-empty">{filtering ? <>
        <strong>No matching tasks</strong>
        <button className="survey-tab-view" type="button" onClick={clear}>Clear filters and search</button>
      </> : !work.history.failed && (archived ? 'No archived tasks.' : archivedCount ? 'All tasks are archived.' : 'No tasks in this environment.')}</div>}
      {matches.map(({ task, identity, item, count, status, operationId, saved }) => {
        const expanded = task.id === peek
        const name = taskDisplayName(task)
        const question = !expanded && task.submission?.question
        const organization = saved?.organization ?? 'active'
        const checked = !!saved && selected.has(saved)
        return <article className="survey-task-entry" key={task.id} data-organization={organization} data-checked={checked}>
          {saved && eligible.has(saved) && <label className="survey-task-pick" title="Select to organize saved tasks">
            <input type="checkbox" aria-label={'Select task ' + name + ' · ' + saved.operationId}
              checked={checked} disabled={!!pending || confirming} onChange={event => {
                const next = new Set(selected)
                if (event.target.checked) next.add(saved)
                else next.delete(saved)
                select(next)
              }} />
          </label>}
          <button type="button" className="survey-task" aria-current={task.id === work.previous}
            aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft Home End Enter Space F2 / ?"
            onClick={event => work.show(task.id, event.detail ? undefined : 'from-list')}>
            <span className="survey-task-title">
              <strong title={name}>{name}</strong>
              <TaskIdentity label={identity} />
            </span>
            {identity && question && <span className="survey-task-question" title={question}>{question}</span>}
            {task.title && item && <span title={item.label}>{item.label}</span>}
            <span title={item?.agentName}>{count}{count === 1 ? ' page' : ' pages'}{item && ' · ' + item.agentName}</span>
            {!identity && question && <span title={question}>{question}</span>}
            <span className="survey-task-meta">
              <small>{organization === 'pinned' ? <><Pin size={12} /> Pinned</> : status}</small><time title={new Date(task.createdAt).toLocaleString()}>{(identity ? precise : time).format(task.createdAt)}</time>
              {operationId && <small title={operationId}>{operationId}</small>}
            </span>
          </button>
          {(!checked || edits.has(task.id)) && <TaskNameEditor work={work} task={task} saved={() => remember(task.id)} />}
          {!task.draft && <footer className="survey-task-links">
            <button type="button" className="survey-tab-view survey-task-toggle" aria-keyshortcuts="P" aria-expanded={expanded}
              onClick={() => preview(expanded ? undefined : task.id)}>
              <Down size={13} />{expanded ? 'Hide preview' : 'Preview request'}
            </button>
            {saved && eligible.has(saved) && <TaskShortcuts state={batches} record={saved} />}
          </footer>}
          {expanded && task.record && <TaskPreview record={task.record} />}
          {expanded && task.submission && <RequestSummary submission={task.submission} />}
        </article>
      })}
    </section>
  </div>
}

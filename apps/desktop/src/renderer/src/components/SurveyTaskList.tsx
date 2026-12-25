import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { NativeSelect, SearchInput } from '@agentmux/client-ui/input'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import type { SurveyDeriveRecord } from '../../../shared/survey-derive-history'
import { batchPages } from '../lib/survey-batch'
import { useSurveyDeriveRestore } from '../lib/survey-derive-record'
import type { Task, Workspace } from './SurveyDeriveWorkspace'
import { TaskNameEditor } from './SurveyTaskName'
import '../styles/survey-task-list.css'

const Down = semanticIconComponent('navigation.down')
const time = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
const categories = ['All', 'Saved', 'Drafts', 'This window'] as const
export type TaskFilters = { query: string; category: typeof categories[number]; agent: string }
const defaults: TaskFilters = { query: '', category: 'All', agent: '' }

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

const normalized = (value: string) => value.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase()

// Only index fields and the current window's submitted question. Neither the
// page nor the input archive participates in listing, filtering or counting.
function describe(task: Task, statusOf: Workspace['history']['status']) {
  const item = task.record ?? task.submission
  const count = task.draft ? batchPages(task.draft.sources).length : task.record ? task.record.pageCount : task.submission.sources.length
  const state = statusOf(task.id)
  const status = task.draft ? 'Draft · This window only' : state === 'window' ? 'This window'
    : state === 'saving' ? 'Saving…' : state === 'removing' ? 'Removing…'
      : state?.endsWith('failed') ? 'Check history' : 'Saved'
  const operationId = task.record?.operationId ?? task.submission?.delivery?.operationId
  const category = task.draft ? 'Drafts' : task.record || state === 'saved' ? 'Saved' : 'This window'
  const agent = item && JSON.stringify([item.target.hostId, item.target.runtimeId, item.target.sessionId])
  const search = [task.title, item?.label, item?.agentName, item?.target.hostId, operationId, task.submission?.question].map(field => normalized(field ?? ''))
  return { task, item, count, status, operationId, category, agent, search }
}

export function SurveyTaskList({ work, filters = defaults, change }: {
  work: Workspace; filters: TaskFilters | undefined; change(next: TaskFilters): void
}) {
  const [peek, preview] = useState<string>()
  const [renamed, remember] = useState<string>()
  const search = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLElement>(null)
  const rows = useMemo(() => work.local.map(task => describe(task, work.history.status)), [work.local, work.history.status])
  const agents = new Map(rows.flatMap(({ agent, item }) => agent && item ? [[agent, item] as const] : []))
  const { query, category, agent } = filters
  const phrase = normalized(query)
  const matches = rows.filter(row => (category === 'All' || category === row.category) &&
    (!agent || row.agent === agent) && row.search.some(field => field.includes(phrase)))
  const hidden = !!renamed && rows.some(row => row.task.id === renamed) && !matches.some(row => row.task.id === renamed)
  useLayoutEffect(() => { if (hidden) search.current?.focus({ preventScroll: true }) }, [hidden, renamed])
  const filtering = !!phrase || !!agent || category !== 'All'
  function update(patch: Partial<TaskFilters>) {
    preview(undefined)
    remember(undefined)
    if (list.current) list.current.scrollTop = 0
    change({ ...filters, ...patch })
  }
  function clear() {
    update(defaults)
    search.current?.focus()
  }
  return <div className="survey-task-browser">
    <div className="survey-task-controls">
      <SearchInput ref={search} aria-label="Search tasks" placeholder="Search names, actions or Agents"
        autoComplete="off" clearLabel="Clear task search" value={query}
        onValueChange={value => update({ query: value })}
        onKeyDown={event => {
          if (event.key === 'Escape' && query) { event.preventDefault(); event.stopPropagation(); update({ query: '' }) }
          if (event.key === 'Enter' && matches.length === 1) { event.preventDefault(); work.show(matches[0]!.task.id) }
        }} />
      <div className="survey-task-filters" role="group" aria-label="Filter Derive tasks">
        {categories.map(name => <button key={name} type="button" aria-pressed={category === name}
          onClick={() => update({ category: name })}>{name}</button>)}
      </div>
      <div className="survey-task-summary">
        <span role="status" title={work.profileLabel + ' · Last 50 saved tasks'}>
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
    {hidden && <div role="status" className="survey-task-feedback">Renamed. This task no longer matches the filters.</div>}
    {work.history.failed && <div className="survey-task-feedback" role="alert">Saved tasks could not be read. <button type="button" className="survey-tab-view" onClick={work.history.retry}>Retry</button></div>}
    <section ref={list} className="survey-task-list" aria-label="Derive task history">
      {!matches.length && <div className="survey-task-empty">{filtering ? <>
        <strong>No matching tasks</strong>
        <button className="survey-tab-view" type="button" onClick={clear}>Clear filters and search</button>
      </> : !work.history.failed && 'No tasks in this environment.'}</div>}
      {matches.map(({ task, item, count, status, operationId }) => {
        const expanded = task.id === peek
        const name = task.title || item?.label || 'Continue draft'
        return <article className="survey-task-entry" key={task.id}>
          <button type="button" className="survey-task" aria-current={task.id === work.previous}
            onClick={() => work.show(task.id)}>
            <strong title={name}>{name}</strong>
            {task.title && item && <span title={item.label}>{item.label}</span>}
            <span title={item?.agentName}>{count}{count === 1 ? ' page' : ' pages'}{item && ' · ' + item.agentName}</span>
            {task.submission?.question && <span title={task.submission.question}>{task.submission.question}</span>}
            <span className="survey-task-meta">
              <small>{status}</small><time title={new Date(task.createdAt).toLocaleString()}>{time.format(task.createdAt)}</time>
              {operationId && <small title={operationId}>{operationId}</small>}
            </span>
          </button>
          <TaskNameEditor work={work} task={task} saved={() => remember(task.id)} />
          {task.record && <>
            <button type="button" className="survey-tab-view survey-task-toggle" aria-expanded={expanded}
              onClick={() => preview(expanded ? undefined : task.id)}>
              <Down size={13} />{expanded ? 'Hide preview' : 'Preview request'}
            </button>
            {expanded && <TaskPreview record={task.record} />}
          </>}
        </article>
      })}
    </section>
  </div>
}

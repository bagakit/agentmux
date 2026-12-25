import type { SurveyDeriveReceiptInput } from '../lib/survey-derive'
import { useContext, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { NativeSelect, SearchInput } from '@agentmux/client-ui/input'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import type { SurveyDeriveRecord } from '../../../shared/survey-derive-history'
import { batchPages } from '../lib/survey-batch'
import { useSurveyDeriveRestore } from '../lib/survey-derive-record'
import type { Task, Workspace } from './SurveyDeriveWorkspace'
import { SurveyTaskBatch, TaskShortcuts, type TaskBatches } from './SurveyTaskBatch'
import { normalizeTaskText } from '../lib/survey-task-text'
import { useSurveyTaskSearch } from '../lib/use-survey-task-search'
import { taskDisplayName, TaskIdentity } from './SurveyTaskIdentity'
import { useTaskKeys } from './SurveyTaskKeys'
import { TaskNameEditor, TaskNameState } from './SurveyTaskName'
import '../styles/survey-task-list.css'

const Pin = semanticIconComponent('action.pin')
const Down = semanticIconComponent('navigation.down')
const time = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
const precise = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' })
const categories = ['All', 'Saved', 'Drafts', 'This window'] as const
export type TaskFilters = { archived: boolean; query: string; category: typeof categories[number]; agent: string; fullText: boolean }
const defaults: TaskFilters = { archived: false, query: '', category: 'All', agent: '', fullText: false }

// Preview and full-text search use the same original-input checks.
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

// Fast fields are available without any archive, Browser or Agent read.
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
  const search = [identity, task.title, item?.label, item?.agentName, item?.target.hostId, operationId].map(field => normalizeTaskText(field ?? ''))
  return { task, identity, item, count, status, operationId, category, agent, search, manageable: !state || state === 'saved' }
}

export function SurveyTaskList({ work, batches, filters = defaults, change }: {
  work: Workspace; batches: TaskBatches; filters: TaskFilters | undefined; change(next: TaskFilters): void
}) {
  const [peek, preview] = useState<string>()
  const [renamed, remember] = useState<string>()
  const search = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLElement>(null)
  const hint = useId()
  const [composing, compose] = useState(false)
  const restoreFocus = useRef(work.current?.focus === 'row')
  const { edits } = useContext(TaskNameState)!
  const { batch: { selected, pending, confirming }, select } = batches
  const { query, category, agent, archived, fullText } = filters
  const { rows, archivedCount } = useMemo(() => {
    const all = work.local.map(task => ({ ...describe(task, work), saved: work.savedTasks.get(task.id) }))
    const archive = all.filter(row => row.saved?.organization === 'archived')
    const active = all.filter(row => row.saved?.organization !== 'archived')
    const pinned = active.filter(row => row.saved?.organization === 'pinned')
    return { rows: archived ? archive : [...pinned, ...active.filter(row => row.saved?.organization !== 'pinned')], archivedCount: archive.length }
  }, [work.local, work.identities, work.history.status, work.savedTasks, archived])
  const agents = new Map(rows.flatMap(({ agent, item }) => agent && item ? [[agent, item] as const] : []))
  const phrase = normalizeTaskText(query)
  const scoped = useMemo(() => rows.filter(row => (category === 'All' || category === row.category) &&
    (!agent || row.agent === agent)), [rows, category, agent])
  const { quick, candidates } = useMemo(() => {
    const quick = new Set<string>()
    const candidates = []
    for (const row of scoped) {
      const { task, saved } = row
      if (!phrase || row.search.some(field => field.includes(phrase)) ||
        (!fullText && task.submission && normalizeTaskText(task.submission.question).includes(phrase))) quick.add(task.id)
      else if (fullText && !task.draft) candidates.push({ id: task.id, record: task.record ?? saved, submission: task.submission })
    }
    return { quick, candidates }
  }, [scoped, phrase, fullText])
  const { results, searching, retry, stop } = useSurveyTaskSearch(candidates, composing ? '' : phrase)
  const incomplete = !searching && results && (results.checked < candidates.length || results.missingInputs > 0 || results.missingReplies > 0)
  const matches = scoped.filter(({ task }) => quick.has(task.id) || results?.hits.has(task.id))
  const eligible = new Set(matches.flatMap(({ task, saved, manageable }) =>
    saved && manageable && edits.get(task.id)?.scope !== task.scope ? [saved] : []))
  // Returning from details remounts the list. Defer focus until the original
  // result is verified again, without overriding a newer edit or navigation.
  useLayoutEffect(() => {
    if (searching || !restoreFocus.current) return
    restoreFocus.current = false
    if (results && search.current === document.activeElement)
      list.current?.querySelector<HTMLElement>('.survey-task[aria-current="true"]')?.focus()
  }, [results, searching])
  const hidden = !searching && !!renamed && rows.some(row => row.task.id === renamed) && !matches.some(row => row.task.id === renamed)
  useLayoutEffect(() => { if (hidden) search.current?.focus({ preventScroll: true }) }, [hidden, renamed])
  const filtering = !!phrase || !!agent || category !== 'All'
  function update(patch: Partial<TaskFilters>) {
    restoreFocus.current = false
    select(new Set())
    preview(undefined)
    remember(undefined)
    if (list.current) list.current.scrollTop = 0
    change({ ...filters, ...patch })
  }
  function toggleText() {
    update({ fullText: !fullText })
    search.current?.focus()
  }
  function view(next: boolean) {
    update({ ...defaults, archived: next, fullText })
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
      <div className="survey-task-search">
        <SearchInput ref={search} aria-label="Search tasks" aria-describedby={hint}
          placeholder={fullText ? 'Search task content' : 'Name, action, Agent or ID'}
          autoComplete="off" clearLabel="Clear task search" value={query}
          onCompositionStart={() => compose(true)} onCompositionEnd={() => compose(false)}
          onValueChange={value => update({ query: value })}
          onKeyDown={event => {
            if (composing || event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey || event.repeat) return
            if (event.key === 'Escape' && query && !selected.size) { event.preventDefault(); event.stopPropagation(); update({ query: '' }) }
            if (event.key === 'Enter' && !searching && !incomplete && matches.length === 1) { event.preventDefault(); work.show(matches[0]!.task.id, 'from-list', results?.hits.get(matches[0]!.task.id)?.location) }
          }} />
        <button type="button" className="survey-tab-view" aria-label="Search full text" aria-pressed={fullText}
          title="Include saved requests, submitted pages and earlier verified replies"
          onClick={toggleText}>Full text</button>
        <small id={hint}>{fullText ? 'Requests, submitted pages and verified replies.' :
          'Use Full text for saved requests and replies.'}</small>
      </div>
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
    {searching && <div className="survey-task-feedback" role="status">Searching · {results?.checked ?? 0} / {candidates.length}
      <button type="button" className="survey-tab-view" onClick={() => { stop(); search.current?.focus() }}>Stop</button>
    </div>}
    {incomplete && <div className="survey-task-feedback" role="status">
      Search incomplete. {results.checked < candidates.length && <>{candidates.length - results.checked} unchecked. </>}
      {results.missingInputs > 0 && <>Unavailable requests · {results.missingInputs}. </>}
      {results.missingReplies > 0 && <>Unverified replies · {results.missingReplies}. </>}
      <button type="button" className="survey-tab-view" onClick={() => { retry(); search.current?.focus() }}>Retry search</button>
    </div>}
    <section ref={list} className="survey-task-list" aria-label="Derive task history" aria-busy={searching}>
      {!searching && !composing && !matches.length && <div className="survey-task-empty">{filtering ? <>
        <strong>{incomplete ? 'No matches in verified content' : 'No matching tasks'}</strong>
        {!fullText && phrase && scoped.some(row => !row.task.draft) &&
          <button type="button" className="survey-tab-view survey-task-expand" onClick={toggleText}>Search full text instead</button>}
        <button className="survey-tab-view survey-task-reset" type="button" onClick={clear}>Clear filters and search</button>
      </> : !work.history.failed && (archived ? 'No archived tasks.' : archivedCount ? 'All tasks are archived.' : 'No tasks in this environment.')}</div>}
      {matches.map(({ task, identity, item, count, status, operationId, saved }) => {
        const expanded = task.id === peek
        const name = taskDisplayName(task)
        const hit = results?.hits.get(task.id)
        const question = !hit && !expanded && task.submission?.question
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
            onClick={event => work.show(task.id, event.detail ? undefined : 'from-list', hit?.location)}>
            <span className="survey-task-title">
              <strong title={name}>{name}</strong>
              <TaskIdentity label={identity} />
              {hit && <span className="survey-task-open-hint" aria-hidden="true">Open task <kbd>Enter</kbd></span>}
            </span>
            {hit && <span className="survey-task-hit">
              <b>{hit.field}</b> {hit.before}<mark>{hit.match}</mark>{hit.after}
            </span>}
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

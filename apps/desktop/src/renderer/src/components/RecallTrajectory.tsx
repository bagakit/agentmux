import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import type { MotePreferencesTarget } from '@agentmux/core/mote-preferences'
import { validateScheduleRpcResult, type TimelinePage, type TimelineEntry } from '@agentmux/core/schedule-rpc'
import { api } from '../lib/api'
import type { recallDailyPages } from '../lib/recall-daily'
import { ScheduleResultPanel } from './ScheduleResultPanel'
import { TrajectorySettings } from './TrajectorySettings'
import '../styles/recall-trajectory.css'

const Settings = semanticIconComponent('object.settings')
const Refresh = semanticIconComponent('action.refresh')
const Journal = semanticIconComponent('control.date-open')
const Back = semanticIconComponent('navigation.back')
const labels = { observation: 'Observation', inference: 'Inference', correction: 'Correction', withdrawal: 'Withdrawal' }
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'long' })
const stamp = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

export type TrajectoryView = { day?: string; settings?: MotePreferencesTarget | null }
type Days = ReturnType<typeof recallDailyPages>
type Filter = { day: string; cursors: string[] }

function Observation({ entry }: { entry: TimelineEntry }) {
  const { kind, text, publishedAt, reference, sources } = entry
  const [expanded, setExpanded] = useState(false)
  return <li data-observation={kind}>
    <strong>{labels[kind]}</strong>
    <p>{text}</p>
    <details onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary>Recorded <time dateTime={new Date(publishedAt).toISOString()}>{stamp.format(publishedAt)}</time>
        <span> · {sources.length} {sources.length === 1 ? 'source' : 'sources'}</span>
      </summary>
      {expanded && <>
        <ul>{sources.map((source, index) => <li key={index}><code>{source}</code></li>)}</ul>
        <ScheduleResultPanel reference={reference} open agent={reference.scheduleId} timezone={stamp.resolvedOptions().timeZone} />
      </>}
    </details>
  </li>
}

/** One bounded page. A different date or cursor can never display the previous response. */
function Ledger({ filter, setFilter, pages, openDaily, onSetup }: {
  filter: Filter; setFilter(value: Filter): void; pages: Days; openDaily(noteId: string): void; onSetup(): void
}) {
  const { day, cursors } = filter, cursor = cursors.at(-1)
  const [refresh, setRefresh] = useState(0)
  const key = JSON.stringify([day, cursor])
  const [reading, setReading] = useState<{ key: string; value?: TimelinePage; error?: string; loading: boolean }>()
  const { value, error, loading } = reading?.key === key ? reading : { loading: true }
  useEffect(() => {
    let current = true
    const query = { ...(day ? { from: day, to: day } : {}), ...(cursor && { cursor }) }
    setReading(previous => ({ ...(previous?.key === key && previous), key, loading: true }))
    void api.schedule.timeline(query).then(reply => {
      if (current) setReading({ key, loading: false, value: validateScheduleRpcResult('schedule.timeline', reply, query) })
    }).catch(cause => {
      if (current) setReading(previous => ({ ...(previous?.key === key && previous), key, loading: false, error: presentError(cause) }))
    })
    return () => { current = false }
  }, [day, cursor, key, refresh])

  const journal = useMemo(() => {
    const notes = new Map<string, string | null>()
    for (const { date, page } of pages) notes.set(date, notes.has(date) ? null : page.noteId)
    return notes
  }, [pages])
  const days = new Map<string, TimelineEntry[]>()
  for (const entry of value?.entries ?? []) {
    const group = days.get(entry.day)
    if (group) group.push(entry)
    else days.set(entry.day, [entry])
  }
  const next = value?.nextCursor
  return <>
    <div className="trajectory-filters">
      <label>Event date <input type="date" value={day} onChange={event => setFilter({ day: event.currentTarget.value, cursors: [] })} /></label>
      {(day || cursors.length > 0) && <button type="button" className="note-text-button" onClick={() => setFilter({ day: '', cursors: [] })}>All dates</button>}
      <button type="button" className="note-text-button" onClick={() => setRefresh(n => n + 1)} disabled={loading}
        aria-label="Refresh timeline" title="Refresh timeline"><Refresh size={15} /></button>
    </div>
    <div key={key} className="recall-daily-stream trajectory-reading" role="region" aria-label="Timeline entries" tabIndex={0} aria-busy={loading}>
      <div className="trajectory-content">
        {error && <div className="trajectory-status" role="alert">
          <p>{value ? 'Refresh failed. Showing the previous page.' : 'Could not read this timeline.'} {error}</p>
          <Button disabled={loading} onClick={() => setRefresh(n => n + 1)}>Retry</Button>
        </div>}
        {loading && !value && <p role="status">Reading timeline…</p>}
        {value && !days.size && <section className="trajectory-empty">
          <h3>{day ? 'No entries on this date' : cursors.length ? 'No more entries' : 'No observations yet'}</h3>
          {!day && !cursors.length && <>
            <p>Choose a private Main to record observations from the context you share with it. Your Daily notes stay separate.</p>
            <Button onClick={onSetup}>Configure timeline</Button>
          </>}
        </section>}
        {[...days].map(([date, entries]) => {
          const label = dateFormat.format(new Date(date + 'T00:00:00'))
          const note = journal.get(date)
          return <article key={date} className="trajectory-day">
            <header className="recall-daily-heading">
              <h2><time dateTime={date}>{label}</time></h2>
              {note && <button type="button" className="note-text-button" onClick={() => openDaily(note)} aria-label={`Open Daily for ${label}`}>
                <Journal size={14} /> Daily</button>}
            </header>
            {note === null && <p role="status">Several notes share this date. Choose one in Daily.</p>}
            <ol>{entries.map(entry => <Observation key={JSON.stringify([entry.reference, entry.index])} entry={entry} />)}</ol>
          </article>
        })}
        {(next || cursors.length > 0) && <nav aria-label="Timeline pages">
          <Button disabled={!cursors.length} onClick={() => setFilter({ day, cursors: cursors.slice(0, -1) })}>Newer</Button>
          <span>Page {cursors.length + 1}</span>
          <Button disabled={!next || loading} onClick={() => next && setFilter({ day, cursors: [...cursors, next] })}>Older</Button>
        </nav>}
      </div>
    </div>
  </>
}

export function RecallTrajectory({ route, pages, openDaily, returnToNote }: {
  route: TrajectoryView; pages: Days; openDaily(noteId: string): void; returnToNote: ReactNode
}) {
  const [filter, setFilter] = useState<Filter>({ day: route.day ?? '', cursors: [] })
  const [settings, setSettings] = useState(route.settings !== undefined)
  return <>
    <div className="recall-daily-toolbar trajectory-toolbar">
      <h2>Personal timeline</h2>
      {settings ? <Button onClick={() => setSettings(false)}><Back size={14} /> History</Button>
        : <Button onClick={() => setSettings(true)}><Settings size={14} /> Configure</Button>}
      {returnToNote}
    </div>
    {settings ? <TrajectorySettings initial={route.settings} />
      : <Ledger filter={filter} setFilter={setFilter} pages={pages} openDaily={openDaily} onSetup={() => setSettings(true)} />}
  </>
}

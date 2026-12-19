import type { ScheduleOccurrenceReference, ScheduleResultRecord } from '@agentmux/core/schedule-rpc'
import { validateScheduleRpcResult } from '@agentmux/core/schedule-rpc'
import { isAutomationTime } from '@agentmux/automation'
import { Button } from '@agentmux/client-ui/components/Button'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { useEffect, useState } from 'react'
import { api } from '../lib/api'
import '../styles/schedule-result-panel.css'

const Report = semanticIconComponent('object.note')
type Reading = { key: string; record?: ScheduleResultRecord | null; issue?: string }

export function ScheduleResultPanel({ reference, open, agent, timezone }: {
  reference: ScheduleOccurrenceReference; open: boolean; agent: string; timezone: string
}) {
  const { scheduleId, occurrenceAt, inputOperationId } = reference
  const key = JSON.stringify([scheduleId, occurrenceAt, inputOperationId])
  const [reading, setReading] = useState<Reading>()
  const [refresh, setRefresh] = useState(0)
  const current = reading?.key === key ? reading : undefined
  // Saved reports are immutable. Opening a different occurrence reads exactly its address.
  const saved = current?.record
  const hasReport = !!saved
  useEffect(() => {
    if (!open || hasReport) return
    let active = true
    const target = { scheduleId, occurrenceAt, inputOperationId }
    setReading(previous => previous?.key === key && previous.record === null ? { key, record: null } : { key })
    void api.schedule.readResult(target).then(reply => {
      if (active) setReading({ key, record: validateScheduleRpcResult('schedule.result.read', reply, target).record })
    }).catch(error => {
      if (active) setReading(previous => previous?.key === key ? { ...previous, issue: presentError(error) } : { key, issue: presentError(error) })
    })
    return () => { active = false }
  }, [open, key, hasReport, scheduleId, occurrenceAt, inputOperationId, refresh])

  const result = saved?.result
  const format = (value: number) => new Date(value).toLocaleString(undefined, { timeZone: timezone, dateStyle: 'medium', timeStyle: 'short' })
  return <section className="schedule-result-panel" aria-label="Schedule business result" data-result={result?.kind}>
    <header><Report size={17} aria-hidden /><div>
      <div className="schedule-result-panel__title">
        <strong>{result?.kind === 'method-candidate' ? 'Method candidate' : result?.kind === 'no-candidate' ? 'No candidate' : 'Schedule result'}</strong>
        {result?.kind === 'method-candidate' ? <span>Proposed</span> : result ? <span>Agent report</span> : null}
      </div>
      <small>{agent} · {isAutomationTime(occurrenceAt)
        ? <time dateTime={new Date(occurrenceAt).toISOString()}>{format(occurrenceAt)}</time>
        : 'Time unavailable'}</small>
    </div></header>
    {current?.issue ? <div className="schedule-result-panel__status" role="status">
      <p>{current.issue}</p><Button type="button" onClick={() => setRefresh(value => value + 1)}>Retry result</Button>
    </div> : !result || !saved ? <div className="schedule-result-panel__status" role="status">
      <p>{saved === null ? 'No result has been saved for this occurrence.' : 'Reading the original result…'}</p>
      {saved === null ? <Button type="button" onClick={() => setRefresh(value => value + 1)}>Check again</Button> : null}
    </div> : <>
      {result.kind === 'method-candidate' ? <>
        <p className="schedule-result-panel__method">{result.method}</p>
        <dl className="schedule-result-panel__facts">
          <div><dt>Problem</dt><dd>{result.problem}</dd></div>
          <div><dt>Applies to</dt><dd>{result.scope}</dd></div>
          <div><dt>How to challenge it</dt><dd>{result.falsifier}</dd></div>
          {result.replaces ? <div><dt>Prior version</dt><dd>{result.replaces}</dd></div> : null}
        </dl>
      </> : <p className="schedule-result-panel__method">{result.kind === 'summary' ? result.summary : result.reason}</p>}
      {'sources' in result ? <div className="schedule-result-panel__sources">
        <small>Reported sources</small><ul>{result.sources.map((source, index) => <li key={index}><code>{source}</code></li>)}</ul>
      </div> : null}
      <footer>Saved <time dateTime={new Date(saved.publishedAt).toISOString()}>{format(saved.publishedAt)}</time></footer>
    </>}
  </section>
}

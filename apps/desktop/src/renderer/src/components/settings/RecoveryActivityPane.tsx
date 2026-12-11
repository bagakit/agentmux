import { useEffect, useMemo, useRef, useState } from 'react'
import { NativeSelect } from '@agentmux/client-ui/input'
import type { HostConfig, AgentMuxDesktopApi } from '../../../../shared/contracts'
import { api } from '../../lib/api'
import { useAppStore } from '../../store'
import { RecoveryActivityCharts } from './RecoveryActivityCharts'
import { clockTime, elapsed, groupLabel, recoveryReason, recoveryStage, recoveryState, recoveryTraces, type ActivityFilter, type RecoveryTrace } from './recovery-activity-view'
import './recovery-activity.css'

type RecoveryRead = Awaited<ReturnType<AgentMuxDesktopApi['hosts']['recoveryActivity']>>
const timeWindows = ['launch', 'hour'] as const
type ActivityWindow = typeof timeWindows[number]

function RecoveryReceipt({ trace, observedAt, onOpen }: { trace: RecoveryTrace; observedAt: number; onOpen(): void }) {
  const current = recoveryState(trace, observedAt)
  const first = trace.events[0]!.at
  const span = Math.max(1, trace.events.at(-1)!.at - first)
  return <section className="recovery-receipt" aria-label="Original recovery operation">
    <header>
      <div><h3>{current.label}</h3><p>{current.follows}</p></div>
      <button type="button" className="recovery-secondary" onClick={onOpen}>View in Focus</button>
    </header>
    <dl>
      <div><dt>Session</dt><dd>{trace.agentSessionId}</dd></div>
      <div><dt>Original operation</dt><dd>{trace.operationId}</dd></div>
      {trace.receipt ? <>
        <div><dt>Previous Run</dt><dd>{trace.receipt.previousRunId}</dd></div>
        {trace.receipt.newRunId ? <div><dt>Recovery Run</dt><dd>{trace.receipt.newRunId}</dd></div> : null}
        {trace.receipt.attemptCount !== undefined ? <div><dt>Attempts admitted</dt><dd>{trace.receipt.attemptCount} / {trace.receipt.attemptLimit}</dd></div> : null}
        {trace.receipt.errorCode ? <div><dt>Diagnostic</dt><dd>{trace.receipt.errorCode}</dd></div> : null}
      </> : null}
    </dl>
    <h4>Operation timeline</h4>
    <ol className="recovery-waterfall">{trace.events.map((event, index) => {
      const offset = 100 * Math.max(0, event.at - first) / span
      const nextAt = trace.events[index + 1]?.at ?? event.at
      const width = 100 * Math.max(0, nextAt - event.at) / span
      return <li key={event.sequence}>
        <time>{clockTime(event.at)}</time>
        <div><strong>{recoveryStage(event)}</strong>
          <small>{event.kind === 'queue' ? groupLabel(event.dependency) : event.kind === 'continuation' ? `Run ${event.runId}`
            : recoveryReason(event.supervisionReason ?? event.reason) ?? recoveryReason(event.reason) ?? event.reason}
            {event.kind === 'queue' && event.waitedMs !== undefined ? ` · Queued ${elapsed(event.waitedMs)}` : ''}</small>
        </div>
        <i aria-hidden="true" className={`recovery-waterfall-${event.kind === 'queue' ? event.lane : 'receipt'}`}
          style={{ '--recovery-offset': `${offset}%`, '--recovery-duration': `${width}%` } as React.CSSProperties} />
      </li>
    })}</ol>
  </section>
}

export function RecoveryActivityPane({ hosts, active, onOpen }: {
  hosts: readonly HostConfig[]
  active: boolean
  onOpen(hostId: string, agentSessionId: string): void
}) {
  const [host, setHost] = useState('local')
  const hostId = hosts.find(item => item.id === host)?.id ?? hosts[0]?.id
  const [window, setWindow] = useState<ActivityWindow>('launch')
  const [refresh, setRefresh] = useState(0)
  const [reading, setReading] = useState(false)
  const operations = useRef<HTMLElement>(null)
  const [read, setRead] = useState<{ scope: string; data?: RecoveryRead; error?: string }>()
  const [filter, setFilter] = useState<ActivityFilter | null>(null)
  const [rowLimit, setRowLimit] = useState(24)
  const [selection, setSelection] = useState<string>()
  const scope = JSON.stringify([hostId, window])
  useEffect(() => {
    if (!active || !hostId) return
    let disposed = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const sample = async () => {
      setReading(true)
      try {
        const data = await api.hosts.recoveryActivity(hostId, window)
        if (!disposed) setRead({ scope, data })
      } catch (cause) {
        const code = (cause as { code?: string } | null)?.code
        const error = code === 'CONTROL_PERMISSION_DENIED' ? 'Check your user or device authorization, then refresh.'
          : code === 'HOST_CONFIGURATION_CHANGED' ? 'The Host changed. Verify the selected Host, then refresh.'
          : code === 'CONTROL_UNAVAILABLE' ? 'Verify the original Host and its recovery observation support, then refresh.'
          : 'Check its connection, then refresh.'
        if (!disposed) setRead(previous => ({ scope, ...(previous?.scope === scope && previous.data ? { data: previous.data } : {}), error }))
      } finally {
        if (!disposed) { setReading(false); timer = setTimeout(sample, 4000) }
      }
    }
    void sample()
    return () => { disposed = true; clearTimeout(timer) }
  }, [active, hostId, refresh, scope, window])
  const report = read?.scope === scope ? read : undefined
  const snapshot = report?.data?.activity
  const sessions = useAppStore(state => state.sessions)
  const agentNames = useAppStore(state => state.agentNames)
  const names = useMemo(() => {
    const result = new Map<string, string>()
    for (const session of sessions) {
      if (session.kind !== 'agent' || session.control.hostId !== hostId) continue
      const id = session.control.agentSessionId
      result.set(id, result.has(id) ? id : agentNames[session.id] ?? session.label)
    }
    return result
  }, [hostId, sessions, agentNames])
  const traces = useMemo(() => {
    if (!snapshot) return []
    return recoveryTraces(snapshot.events).map(trace => ({ trace, state: recoveryState(trace, snapshot.observedAt) }))
      .sort((a, b) => b.state.severity - a.state.severity || b.trace.events.at(-1)!.sequence - a.trace.events.at(-1)!.sequence)
  }, [snapshot])
  const visible = filter && snapshot ? traces.filter(({ trace }) => trace.events.some(event =>
    event.at >= filter.from && event.at < filter.to &&
    (!filter.group || event.kind === 'queue' && event.dependency === filter.group && event.waitedMs !== undefined))) : traces
  const results = traces.reduce((counts, row) => {
    if (row.state.label === 'Original Run available') counts.attached++
    if (row.state.label === 'Original conversation restored') counts.restored++
    if (row.state.tone === 'unknown') counts.unknown++
    return counts
  }, { attached: 0, restored: 0, unknown: 0 })
  const selected = visible.find(row => row.trace.key === selection)
  const checking = snapshot?.queues.observation
  const starts = snapshot?.queues.start
  const waiting = checking && starts ? checking.waiting + starts.waiting : 0
  const inFlight = checking && starts ? checking.inFlight + starts.inFlight : 0
  const nextWake = [checking?.waiting ? checking.nextCheckAt : null, starts?.waiting ? starts.nextCheckAt : null].filter((value): value is number => typeof value === 'number').sort((a, b) => a - b)[0]
  const widest = report?.data && snapshot && (snapshot.truncated || snapshot.coveredFrom > report.data.since)
  const reset = () => { setFilter(null); setSelection(undefined); setRowLimit(24) }
  return <section className="recovery-activity" aria-label="Recovery activity">
    <div className="recovery-activity-toolbar">
      <label>Host <NativeSelect aria-label="Recovery Host" value={hostId ?? ''} onChange={event => { setHost(event.target.value); reset() }}>
        {hosts.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
      </NativeSelect></label>
      <label>Time range <NativeSelect aria-label="Recovery time range" value={window} onChange={event => { setWindow(event.target.value as ActivityWindow); reset() }}>
        <option value="launch">This app launch</option><option value="hour">Last hour</option>
      </NativeSelect></label>
      <button type="button" className="recovery-secondary" disabled={reading || !hostId} onClick={() => setRefresh(value => value + 1)}>Refresh</button>
    </div>
    {report?.error ? <div className="recovery-activity__issue" role="status">
      <strong>{snapshot
      ? `The latest read is unavailable. Showing the observation from ${clockTime(snapshot.observedAt)}.`
      : 'The original Host could not report recovery activity.'}</strong>
      <span>{report.error}</span>
    </div> : null}
    {!snapshot || !checking || !starts ? !report?.error ? <p className="recovery-coverage" role="status">{hostId ? 'Reading recovery activity from the original Host…' : 'No recovery Host is configured.'}</p> : null : <>
      <div className="recovery-activity-summary">
        <div className="recovery-summary-copy">
          <h2>{report?.error ? 'Recovery activity unavailable' : waiting || inFlight ? 'Recovery is in progress' : 'No queue work is active'}</h2>
          <p>{report?.error ? 'Current progress is unconfirmed. The snapshot below is the last available observation.' : inFlight ? 'Core is checking the original Sessions and Starts. When a check or Start finishes, the next eligible Session can advance.'
            : waiting ? nextWake !== undefined && nextWake > snapshot.observedAt
              ? `The queue wakes by ${clockTime(nextWake)} to recheck eligibility. Dependencies and capacity determine when each Session advances.`
              : 'Queued Sessions will be checked when their dependencies and the shared budget allow.'
            : traces.length ? 'Select a Session below to see its original outcome and next step.' : 'Core has no recovery events in the observed part of this window.'}</p>
        </div>
        <dl className="recovery-live-counts">
          <div><dt>Queue entries</dt><dd>{waiting}</dd></div>
          <div><dt>Checks in flight</dt><dd>{checking.inFlight}<small> / {checking.capacity}</small></dd></div>
          <div><dt>Start slots held</dt><dd>{starts.inFlight}<small> / {starts.capacity}</small></dd></div>
        </dl>
      </div>
      {traces.length ? <div className="recovery-results" aria-label="Observed recovery outcomes">
        <span><strong>{results.attached}</strong> original {results.attached === 1 ? 'Run' : 'Runs'} available</span>
        <span><strong>{results.restored}</strong> {results.restored === 1 ? 'conversation' : 'conversations'} restored</span>
        <span><strong>{results.unknown}</strong> {results.unknown === 1 ? 'needs' : 'need'} verification</span>
        <button type="button" className="recovery-text-action" onClick={() => { operations.current?.focus(); operations.current?.scrollIntoView({ block: 'start' }) }}>View Sessions ↓</button>
      </div> : null}
      <p className="recovery-coverage" data-partial={widest || undefined}>
        Observed {clockTime(snapshot.coveredFrom)}–{clockTime(snapshot.observedAt)}.
        {widest ? snapshot.truncated ? ' Earlier events are outside the retained sample.' : ' Earlier in this window is outside this Core’s observation.' : ''}
      </p>
      <RecoveryActivityCharts snapshot={snapshot} filter={filter} onFilter={next => { setFilter(next); setSelection(undefined); setRowLimit(24) }} />
      <section ref={operations} className="recovery-operations" tabIndex={-1} aria-label="Observed Sessions">
        <header><h3>Observed Sessions</h3>{filter ? <button type="button" className="recovery-secondary" onClick={reset}>Clear chart filter</button> : null}</header>
        {visible.length ? <ul>{visible.slice(0, rowLimit).map(({ trace, state }) => <li key={trace.key}>
          <button type="button" className="recovery-operation-row" aria-expanded={selected?.trace.key === trace.key}
            onClick={() => setSelection(selected?.trace.key === trace.key ? undefined : trace.key)}>
            <span><strong>{names.get(trace.agentSessionId) ?? trace.agentSessionId}</strong><small>{state.follows}</small></span>
            <span className="recovery-operation-state" data-tone={state.tone}>{state.label}</span>
          </button>
          {selected?.trace.key === trace.key ? <RecoveryReceipt trace={trace} observedAt={snapshot.observedAt}
            onOpen={() => onOpen(snapshot.hostId, trace.agentSessionId)} /> : null}
        </li>)}</ul> : <p className="recovery-chart-empty">{filter ? 'No Session receipts match this chart selection.' : 'No Session recovery has been observed in this window.'}</p>}
        {visible.length > rowLimit ? <button type="button" className="recovery-secondary" onClick={() => setRowLimit(value => value + 24)}>Show more operations ({visible.length - rowLimit} remaining)</button> : null}
      </section>
    </>}
  </section>
}

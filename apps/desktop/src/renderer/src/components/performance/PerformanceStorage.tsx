import { SemanticIcon } from '@agentmux/client-ui/icons'
import { memo, useEffect, useRef, useState } from 'react'
import type { StorageObservation, StorageReading, StorageSnapshot } from '../../../../shared/storage-observation'
import { api } from '../../lib/api'
import { performanceBytes } from './performance-format'

function readable(reading: StorageReading) {
  return reading.complete || reading.files > 0
}

function change(current: StorageReading, previous?: StorageReading) {
  if (!current.complete || !previous?.complete) return '—'
  const delta = current.bytes - previous.bytes
  return (delta < 0 ? '−' : delta > 0 ? '+' : '') + performanceBytes(Math.abs(delta))
}

function time(snapshot: StorageSnapshot) {
  const date = new Date(snapshot.observedAt)
  return <time dateTime={date.toISOString()}>{date.toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' })}</time>
}

function Breakdown({ latest, previous }: { latest: StorageSnapshot; previous: StorageSnapshot | null }) {
  const groups = [...latest.groups].sort((a, b) => Number(readable(b)) - Number(readable(a)) || b.bytes - a.bytes)
  const largest = groups[0]?.bytes ?? 0
  const baseline = latest.complete && previous?.complete ? previous : undefined
  const prior = new Map(baseline?.groups.map(group => [group.id, group]))
  return <>
    <div className="performance-storage-total">
      <strong>{readable(latest) ? performanceBytes(latest.bytes) : 'Unknown'}</strong>
      {baseline ? <span>{change(latest, baseline)} since {time(baseline)}</span> : null}
    </div>
    {!latest.complete ? <p className="performance-storage-warning">Partial coverage. Some files could not be measured.</p> : null}
    <div className="performance-storage-metadata">
      <span>Measured {time(latest)}</span>
      <span>{latest.files.toLocaleString()} files</span>
    </div>
    {readable(latest) ? <div className="performance-storage-totals">
      <span>Logical size <strong>{performanceBytes(latest.logicalBytes)}</strong></span>
      <span>Shared bytes excluded <strong>{performanceBytes(latest.sharedBytes)}</strong></span>
    </div> : null}
    {groups.length ? <table aria-label="Storage by group">
      <thead><tr>
        <th scope="col">Group</th><th scope="col" aria-sort="descending">On disk</th>
        <th scope="col">Logical</th><th scope="col">Shared</th>
        {baseline ? <th scope="col">Change</th> : null}
      </tr></thead>
      <tbody>{groups.map(group => {
        const known = readable(group)
        return <tr key={group.id}>
          <th scope="row">{group.label}
            {!group.complete ? <small>{known ? 'Partial' : 'Unknown'}</small> : null}
            {known && largest > 0 ? <meter aria-hidden="true" value={group.bytes} max={largest} /> : null}
          </th>
          <td>{known ? performanceBytes(group.bytes) : '—'}</td>
          <td><span>Logical </span>{known ? performanceBytes(group.logicalBytes) : '—'}</td>
          <td><span>Shared </span>{known ? performanceBytes(group.sharedBytes) : '—'}</td>
          {baseline ? <td><span>Change </span>{change(group, prior.get(group.id))}</td> : null}
        </tr>
      })}</tbody>
    </table> : null}
    {readable(latest) ? <details className="performance-disclosure">
      <summary>How storage is measured <SemanticIcon name="navigation.down" size={12} aria-hidden="true" /></summary>
      <p>Logical size counts file lengths. Shared shows the duplicate allocation excluded from the disk estimate. Bars compare each group to the largest.</p>
      <dl className="performance-facts">
        <dt>Allocated before deduplication</dt><dd>{performanceBytes(latest.allocatedBytes)}</dd>
        <dt>Estimated from allocation</dt><dd>{performanceBytes(latest.fallbackBytes)}</dd>
      </dl>
      {latest.fallbackBytes > 0 ? <p>Some blocks could not be mapped. Their allocated size may include shared space.</p> : null}
    </details> : null}
  </>
}

// Main owns the scan. Leaving this tab only stops this reader and its timer.
export const PerformanceStorage = memo(function PerformanceStorage({ active }: { active: boolean }) {
  const [reading, setReading] = useState<StorageObservation | null>(null)
  const [pending, setPending] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const refresh = useRef<(() => void) | null>(null)
  useEffect(() => {
    if (!active) return
    let closed = false
    let timer: number | undefined
    async function observe(action: 'read' | 'refresh', opening = false) {
      if (opening || action === 'refresh') setPending(true)
      try {
        let value = await api.performance.storage(action)
        if (closed) return
        if (opening && !value.latest && !value.scanning && !value.error) {
          value = await api.performance.storage('refresh')
          if (closed) return
        }
        // The scan owner normally retains the last snapshot. An unavailable
        // response still leaves the last accepted reading visible here.
        if (value.error && !value.latest && !value.scanning) {
          setFailure(value.error)
          return
        }
        setReading(value)
        setFailure(null)
        if (value.scanning) timer = window.setTimeout(() => void observe('read'), 1000)
      } catch (error) {
        if (!closed) setFailure(error instanceof Error ? error.message : String(error))
      } finally {
        if (!closed) setPending(false)
      }
    }
    refresh.current = () => void observe('refresh')
    void observe('read', true)
    return () => {
      closed = true
      window.clearTimeout(timer)
      refresh.current = null
    }
  }, [active])

  const scanning = !failure && reading?.scanning
  const error = failure ?? reading?.error
  return <div className="performance-storage">
    <div className="performance-storage-heading">
      <h3>AgentMux disk estimate</h3>
      <button type="button" className="performance-inline-action" disabled={pending || scanning} onClick={() => refresh.current?.()}>
        <SemanticIcon name="action.refresh" size={13} aria-hidden="true" />Refresh
      </button>
    </div>
    <div role="status">
      {scanning ? <p>Scanning · {reading.scannedFiles.toLocaleString()} files checked</p>
        : pending ? <p>Checking storage…</p>
        : error ? <p className="performance-storage-warning">Storage update failed. {error}</p>
        : !reading?.latest ? <p>Storage unknown. Refresh to measure disk usage.</p> : null}
    </div>
    {reading?.latest ? <Breakdown latest={reading.latest} previous={reading.previous} /> : null}
  </div>
})

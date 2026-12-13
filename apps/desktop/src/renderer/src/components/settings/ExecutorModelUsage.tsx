import { useEffect, useState } from 'react'
import type { AgentModelUsage } from '@agentmux/core'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { readModelUsage, usageWindow, type UsageTarget } from '../../lib/model-usage'
import { useWorkbenchDocumentVisibility } from '../../lib/workbench-window-registry'
import { useAppStore } from '../../store'
import './executor-model-usage.css'

const Chevron = semanticIconComponent('navigation.down')
const number = new Intl.NumberFormat()
const compact = new Intl.NumberFormat(undefined, { notation: 'compact', maximumSignificantDigits: 3 })
const colors = ['var(--green)', 'var(--blue)', 'var(--purple)', 'var(--amber)', 'var(--red)']
const maxSources = 12
type Scope = { hostId: string; executorId: string; providerId: string }
type Output = AgentModelUsage['responses'][number]

/** Explicit snapshot, never a per-store-update fanout. A shared native source has one vote. */
async function collectUsage(scope: Scope, signal: AbortSignal) {
  const sources = new Map<string, UsageTarget>()
  const ambiguous = new Set<string>()
  let unknown = 0
  const sessions = useAppStore.getState().sessions.filter(s => s.kind === 'agent' &&
    s.control.hostId === scope.hostId && s.providerId === scope.providerId)
  for (const s of sessions.sort((a, b) => b.updatedAt - a.updatedAt)) {
    if (s.kind !== 'agent') continue
    const source = s.nativeHandle
    if (source?.kind !== 'provider' || source.providerId !== scope.providerId || s.nativeSourceObservation) {
      if (s.executorId === scope.executorId) unknown++
      continue
    }
    if (s.executorId !== scope.executorId) ambiguous.add(source.sessionId)
    else if (!sources.has(source.sessionId)) sources.set(source.sessionId, {
      hostId: scope.hostId, agentSessionId: s.control.agentSessionId, providerId: scope.providerId, nativeSessionId: source.sessionId
    })
  }
  for (const id of ambiguous) if (sources.delete(id)) unknown++
  const targets = [...sources.values()].slice(0, maxSources)
  const responses: Output[] = []
  let covered = 0, failure = ''
  // Two independent reads at most. Closing the panel cancels work not yet started too.
  for (let i = 0; i < targets.length; i += 2) {
    signal.throwIfAborted()
    const results = await Promise.allSettled(targets.slice(i, i + 2).map(target => readModelUsage(target, signal)))
    for (const result of results) {
      if (result.status === 'rejected') { failure ||= presentError(result.reason); continue }
      if (result.value.responses.length) covered++
      responses.push(...result.value.responses)
    }
  }
  return { responses, covered, total: sources.size + unknown, failure }
}

type Snapshot = Awaited<ReturnType<typeof collectUsage>>
function Breakdown({ snapshot }: { snapshot: Snapshot }) {
  const [filter, select] = useState<string | null | undefined>()
  const { responses, covered, total, failure } = snapshot
  const groups = new Map<string | null, { tokens: number; count: number }>()
  let sum = 0
  for (const { model, outputTokens } of responses) {
    const id = model ?? null
    const row = groups.get(id) ?? { tokens: 0, count: 0 }
    row.tokens += outputTokens
    row.count++
    groups.set(id, row)
    sum += outputTokens
  }
  const rows = [...groups].sort((a, b) => b[1].tokens - a[1].tokens)
  const palette = new Map(rows.map(([id], i) => [id, colors[i] ?? 'var(--text-3)']))
  const latest = responses.filter(r => r.at !== undefined).sort((a, b) => a.at! - b.at!).slice(-40)
  const peak = Math.max(0, ...latest.map(row => row.outputTokens))
  const selected = filter === undefined ? undefined : groups.get(filter)
  return <>
    {responses.length > 0 ? <>
      <div className="model-usage__total"><strong>{number.format(selected?.tokens ?? sum)}</strong> output tokens{selected && <b>{filter ?? 'Unknown model'}</b>}
        <span>{number.format(selected?.count ?? responses.length)} {(selected?.count ?? responses.length) === 1 ? 'response' : 'responses'}</span></div>
      {latest.length > 1 && <figure>
        <div className="model-usage__bars" aria-label="Output tokens per response">
          {latest.map(({ at, outputTokens, model }, i) =>
            <span key={i} data-dim={selected && (model ?? null) !== filter || undefined}
              title={new Date(at!).toLocaleString() + ' · ' + (model ?? 'Unknown model') + ' · ' + number.format(outputTokens) + ' output tokens'}>
              <i style={{ height: outputTokens / (peak || 1) * 100 + '%', background: palette.get(model ?? null) }} />
            </span>)}
        </div>
        <figcaption>Last {latest.length} timed responses <span>Peak {compact.format(peak)} tok</span></figcaption>
      </figure>}
      <div className="model-usage__mix" aria-hidden="true">{rows.map(([id, row]) =>
        <i key={JSON.stringify(id)} style={{ flexGrow: row.tokens, background: palette.get(id) }} />)}</div>
      <div className="model-usage__rows" role="group" aria-label="Highlight a model">
        {rows.map(([id, row]) => <button key={JSON.stringify(id)} type="button" aria-pressed={filter === id}
          onClick={() => select(filter === id ? undefined : id)}>
          <i style={{ background: palette.get(id) }} /><span>{id ?? 'Unknown model'}</span>
          <span>{number.format(row.tokens)} tok</span><b>{sum ? (100 * row.tokens / sum).toFixed(1) + '%' : '—'}</b>
        </button>)}
      </div>
    </> : <p>{total ? 'No attributable response counts in recent history.' : 'No matching Agent sessions on this Host.'}</p>}
    <small>{covered} of {total} {total === 1 ? 'source' : 'sources'} reported counts · Up to {usageWindow} recent records each{total > maxSources ? ' · Latest ' + maxSources + ' sources sampled' : ''}</small>
    {failure && <p className="settings-inline-error" role="status">{failure}</p>}
  </>
}

function UsageSnapshot({ hostId, executorId, providerId }: Scope) {
  const [snapshot, setSnapshot] = useState<Snapshot>()
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    void collectUsage({ hostId, executorId, providerId }, controller.signal).then(value => {
      if (!controller.signal.aborted) setSnapshot(value)
    }, cause => {
      if (!controller.signal.aborted) setSnapshot({ covered: 0, total: 0, responses: [], failure: presentError(cause) })
    })
    return () => controller.abort()
  }, [hostId, executorId, providerId, revision])
  return <div className="model-usage__body">
    <div className="model-usage__scope"><span>Recent sample · {hostId}</span>
      <button type="button" className="small-button" onClick={() => { setSnapshot(undefined); setRevision(value => value + 1) }}>Refresh</button></div>
    {snapshot ? <Breakdown snapshot={snapshot} /> : <p role="status">Reading native usage…</p>}
  </div>
}

export function ExecutorModelUsage({ active, ...scope }: Scope & { active: boolean }) {
  const [open, setOpen] = useState(false)
  const visible = useWorkbenchDocumentVisibility(document)
  return <details className="settings-launch-config model-usage" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary><span><strong>Model usage</strong><small>Output by model and recent response sizes</small></span><Chevron size={14} /></summary>
    {active && visible && open && <UsageSnapshot key={JSON.stringify([scope.hostId, scope.executorId, scope.providerId])} {...scope} />}
  </details>
}

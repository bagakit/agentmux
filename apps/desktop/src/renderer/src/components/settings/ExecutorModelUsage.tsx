import { useEffect, useState } from 'react'
import { ModelUsageChart } from './ModelUsageChart'
import type { UsageResponse } from './executor-usage-calendar'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { usageSources, readUsageSources } from '../../lib/usage-sources'
import { usageWindow } from '../../lib/model-usage'
import { useWorkbenchDocumentVisibility } from '../../lib/workbench-window-registry'
import { useAppStore } from '../../store'

const Chevron = semanticIconComponent('navigation.down')
const maxSources = 12
type Scope = { hostId: string; executorId: string; providerId: string }

/** Explicit snapshot, never a per-store-update fanout. A shared native source has one vote. */
async function collectUsage(scope: Scope, signal: AbortSignal) {
  const { targets, shared, unknown } = usageSources(useAppStore.getState().sessions, scope)
  const sample = targets.slice(0, maxSources)
  const responses: UsageResponse[] = []
  let covered = 0, observedAt = 0, failure = ''
  for await (const result of readUsageSources(sample, signal)) {
    if (result.status === 'rejected') { failure ||= presentError(result.reason); continue }
    const { usage } = result.value
    observedAt = Math.max(observedAt, usage.observedAt)
    if (usage.responses.length) covered++
    responses.push(...usage.responses)
  }
  return { responses, observedAt, covered, sampled: sample.length, total: targets.length, shared, unknown, failure }
}

type Snapshot = Awaited<ReturnType<typeof collectUsage>>
function UsageSnapshot({ hostId, executorId, providerId }: Scope) {
  const [snapshot, setSnapshot] = useState<Snapshot>()
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    void collectUsage({ hostId, executorId, providerId }, controller.signal).then(value => {
      if (!controller.signal.aborted) setSnapshot(value)
    }, cause => {
      if (!controller.signal.aborted) setSnapshot({ covered: 0, observedAt: 0, total: 0, sampled: 0, shared: 0, unknown: 0, responses: [], failure: presentError(cause) })
    })
    return () => controller.abort()
  }, [hostId, executorId, providerId, revision])
  return <div className="model-usage__body">
    <div className="model-usage__scope"><span>Recent sample · {hostId}</span>
      <button type="button" className="small-button" onClick={() => { setSnapshot(undefined); setRevision(value => value + 1) }}>Refresh</button></div>
    {snapshot ? <>
      {snapshot.responses.length
        ? <ModelUsageChart responses={snapshot.responses} observedAt={snapshot.observedAt} />
        : !snapshot.failure && <p>{snapshot.total || snapshot.shared || snapshot.unknown ? 'No attributable response counts in recent history.' : 'No matching Agent sessions on this Host.'}</p>}
      <small>{[
        snapshot.sampled > 0 && snapshot.covered + ' of ' + snapshot.sampled + ' sampled ' +
          (snapshot.sampled === 1 ? 'source' : 'sources') + ' reported counts',
        snapshot.total > snapshot.sampled && 'Latest ' + snapshot.sampled + ' of ' + snapshot.total + ' sources',
        snapshot.sampled > 0 && 'Up to ' + usageWindow + ' recent responses each',
        snapshot.shared > 0 && snapshot.shared + ' shared ' + (snapshot.shared === 1 ? 'source' : 'sources') + ' excluded',
        snapshot.unknown > 0 && snapshot.unknown + (snapshot.unknown === 1 ? ' session' : ' sessions') + ' without a confirmed source'
      ].filter(Boolean).join(' · ')}</small>
      {snapshot.failure && <p className="settings-inline-error" role="status">{snapshot.failure}</p>}
    </> : <p role="status">Reading native usage…</p>}
  </div>
}

export function ExecutorModelUsage({ active, ...scope }: Scope & { active: boolean }) {
  const [open, setOpen] = useState(false)
  const visible = useWorkbenchDocumentVisibility(document)
  return <details className="settings-launch-config model-usage" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary><span><strong>Model usage</strong><small>Output by model, response and time period</small></span><Chevron size={14} /></summary>
    {active && visible && open && <UsageSnapshot key={JSON.stringify([scope.hostId, scope.executorId, scope.providerId])} {...scope} />}
  </details>
}

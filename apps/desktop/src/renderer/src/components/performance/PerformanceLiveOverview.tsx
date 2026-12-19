import { SemanticIcon } from '@agentmux/client-ui/icons'
import type { ToolkitMetricsSnapshot } from '../../../../shared/toolkit'
import type { AppUsage } from '@agentmux/core/control'
import { cpuCoreLabel, processRoles } from './PerformanceAttribution'
import { PerformanceHostResources } from './PerformanceHostResources'
import { PerformanceLoad, RunCoverage } from './PerformanceMetric'
import { PerformanceSourceNote } from './PerformanceSourceNote'
import { performanceCPU as cpu, performanceMemory as memory, performanceReadingTime as readingTime } from './performance-format'
import type { AppTrend } from './use-performance-app-trend'

// CPU peaks need not occur at the same instant. Compare groups, never stack them.
function leadingGroups(app: AppUsage | null | undefined) {
  let processor: AppUsage['groups'][number] | undefined
  let resident: AppUsage['groups'][number] | undefined
  for (const group of app?.groups ?? []) {
    if (!group.processCount) continue
    if ((group.cpuPercent ?? 0) > (processor?.cpuPercent ?? 0)) processor = group
    if (group.rssKib > (resident?.rssKib ?? 0)) resident = group
  }
  return { processor, resident }
}

export function PerformanceLiveOverview({ snapshot, trend, paused, waiting, onInspectResources, onDiagnose, onArtifacts }: {
  snapshot: ToolkitMetricsSnapshot | null; trend: AppTrend; paused: boolean; waiting: boolean
  onInspectResources(scope: 'app' | 'runs'): void; onDiagnose(): void; onArtifacts(): void
}) {
  const observation = snapshot?.observation, source = observation?.app, app = source?.data, totals = observation?.runTotals
  const observing = !paused && !waiting && snapshot?.state === 'observing'
  const live = observing && source?.state === 'available'
  const { processor, resident } = leadingGroups(live ? app : null)
  const coverage = totals?.coverage
  return <>
    <section className="performance-live" aria-label="AgentMux load" data-performance-live>
      <div className="performance-section-heading performance-live__heading">
        <div><strong>AgentMux</strong><span className="performance-reading-time">{!observing && app ? 'Previous · ' : ''}{readingTime(source?.lastSuccessAt, snapshot?.observedAt)}</span></div>
        <button type="button" className="performance-inline-action" onClick={() => onInspectResources('app')}>Processes <span aria-hidden="true">→</span></button>
      </div>
      <PerformanceLoad compact key={trend.observationKey} samples={trend.samples}
        cpu={{ label: 'App CPU', value: cpu(app?.cpuPercent), live: live && app?.cpuPercent != null,
          hint: processor && app?.cpuPercent == null ? 'Measured groups · 10s peak' : `${cpuCoreLabel(app?.cpuPercent, observation?.units.cpuBasis)} · 10s peak`,
          leader: processor ? { name: processRoles[processor.role], value: cpu(processor.cpuPercent) } : undefined }}
        memory={{ label: 'Resident memory', value: memory(app?.rssKib), live: live && app?.rssKib != null,
          hint: `Latest RSS · ${app?.processCount ?? '—'} ${app?.processCount === 1 ? 'process' : 'processes'}`,
          leader: resident ? { name: processRoles[resident.role], value: memory(resident.rssKib) } : undefined }} />
      <PerformanceSourceNote source={source} />
      <button type="button" className="performance-run-summary performance-overview-runs" onClick={() => onInspectResources('runs')}>
        <span className="performance-run-summary__label">
          <strong>Agent Runs</strong>
          <RunCoverage totals={totals} current={observing && observation?.process.state === 'available'} />
        </span>
        <span className="performance-run-summary__value"><strong>{cpu(totals?.cpuPercent)}</strong><small>CPU · 10s peak</small></span>
        <span className="performance-run-summary__value"><strong>{memory(totals?.rssKib)}</strong><small>RSS incl. children</small></span>
        <span className="performance-run-summary__arrow" aria-hidden="true">→</span>
      </button>
      {coverage && coverage.missingRoots > 0 ? <p className="performance-state" data-tone="warning">{coverage.missingRoots} missing roots; totals incomplete</p> : null}
      <PerformanceSourceNote source={observation?.process} />
      {observation?.process.state === 'stale' ? <span className="performance-reading-time">{readingTime(observation.process.lastSuccessAt, snapshot?.observedAt)}</span> : null}
    </section>
    <PerformanceHostResources observation={observation} observedAt={snapshot?.observedAt} />
    <details className="performance-disclosure performance-measurement-note">
      <summary>How to read CPU and memory <SemanticIcon name="navigation.down" size={12} /></summary>
      <p>For the app and Runs, 100% means one logical core. System CPU measures all cores together.</p>
      <p>RSS is resident memory. Shared memory can appear in multiple processes. App and Run observations have separate coverage and CPU windows. They are not a whole-computer total.</p>
    </details>
    <div className="performance-next-actions"><button type="button" onClick={onDiagnose}><strong>Investigate a hotspot</strong><small>Sample functions, rendering or memory</small><span aria-hidden="true">→</span></button>
      <button type="button" onClick={onArtifacts}><strong>Capture or open evidence</strong><small>Keep originals and a technical report</small><span aria-hidden="true">→</span></button></div>
  </>
}

import { Tabs } from '@agentmux/client-ui/components/Tabs'
import { BrandIcon } from '../BrandIcon'
import { ToolkitStatusMetricDetails, type ToolkitStatusMetric } from '../toolkit/ToolkitStatusMetrics'
import { useContext, useId, useLayoutEffect, useRef, useState } from 'react'
import { SemanticIcon, semanticIconComponent } from '@agentmux/client-ui/icons'
import { ToolkitActions } from '../toolkit/ToolkitActions'
import type { ToolkitMetricsSnapshot } from '../../../../shared/toolkit'
import { PerformanceResourceDetails, type ResourceScope } from './PerformanceResourceDetails'
import { PerformanceStorage } from './PerformanceStorage'
import { PerformanceReclaim } from './PerformanceReclaim'
import { usePerformanceAppTrend } from './use-performance-app-trend'
import { PerformanceLiveOverview } from './PerformanceLiveOverview'
import { performanceReadingTime as readingTime } from './performance-format'
import { ToolkitPopoverSurface } from './PerformancePopover'
import { PerformanceCapture } from './PerformanceCapture'
import { PerformanceProfileImport } from './PerformanceProfileImport'
import { PerformanceScene } from './PerformanceScene'
import { PerformanceHeapSnapshot } from './PerformanceHeapSnapshot'
import { LiquidSelectionSurface } from '../LiquidSelectionSurface'
import type { PerformanceHeapSnapshotState } from '../../lib/use-performance-heap-snapshot'
import type { PerformanceSceneState } from '../../lib/use-performance-scene'


const ThemeNavigationDownIcon = semanticIconComponent('navigation.down')
const ThemeActionCloseIcon = semanticIconComponent('action.close')
const ThemeObjectSourceCodeIcon = semanticIconComponent('object.source-code')
const ThemeActionResumeIcon = semanticIconComponent('action.resume')
const ThemeActionPauseIcon = semanticIconComponent('action.pause')
const ThemeObjectSettingsIcon = semanticIconComponent('object.settings')
const ExpandIcon = semanticIconComponent('layout.expand')
const CompactIcon = semanticIconComponent('layout.collapse')
const sections = [
  ['overview', 'Overview', 'Environment and load', 'object.performance'],
  ['resources', 'Resources', 'Processes and owners', 'object.processor'],
  ['storage', 'Storage', 'Disk usage by group', 'object.disk'],
  ['reclaim', 'Reclaim', 'Release with care', 'action.erase'],
  ['diagnostics', 'Diagnose', 'CPU and memory', 'action.inspect'],
  ['artifacts', 'Artifacts', 'Scenes and saved files', 'object.folder-open']
] as const
type Section = typeof sections[number][0]


function Facts({ children }: { children: React.ReactNode }) { return <dl className="performance-facts">{children}</dl> }

export function PerformanceOverview({ snapshot, close, paused = false, pending = false, error, onPause, onConfigure, onViewScript, onManageBrowsers,
  scene, heap, singleCaptureBusy = false, onSingleCaptureBusyChange, recovering = false, startNewObservation, statusMetrics }: {
  snapshot: ToolkitMetricsSnapshot | null; close(): void
  paused?: boolean; pending?: boolean; error?: string | null; onPause?(): void; onConfigure(): void; onViewScript(): void
  onManageBrowsers?(): void
  scene?: PerformanceSceneState; singleCaptureBusy?: boolean; onSingleCaptureBusyChange?(busy: boolean): void
  heap?: PerformanceHeapSnapshotState
  recovering?: boolean; startNewObservation?(): void
  statusMetrics?: readonly ToolkitStatusMetric[]
}) {
  const [section, setSection] = useState<Section>('overview')
  const selectSection = (next: Section) => {
    if (next === 'artifacts') scene?.inspect()
    setSection(next)
  }
  const [scope, setScope] = useState<ResourceScope>('app')
  const [expanded, setExpanded] = useState(false)
  const surface = useContext(ToolkitPopoverSurface), navigationId = useId()
  const body = useRef<HTMLDivElement>(null), scroll = useRef<Partial<Record<Section, number>>>({})
  useLayoutEffect(() => { if (body.current) body.current.scrollTop = scroll.current[section] ?? 0 }, [section])
  useLayoutEffect(() => {
    const panel = surface?.panel.current
    if (!panel) return
    panel.dataset.performanceExpanded = String(expanded); surface!.setResizable(expanded)
    return () => { delete panel.dataset.performanceExpanded; surface!.setResizable(false) }
  }, [surface, expanded])
  const inspect = (target: Section) => {
    selectSection(target)
    body.current?.ownerDocument.getElementById(navigationId + '-' + target)?.focus({ preventScroll: true })
  }
  const inspectResources = (target: ResourceScope) => {
    setScope(target)
    scroll.current.resources = 0
    inspect('resources')
  }
  const observation = snapshot?.observation, source = observation?.app
  const trend = usePerformanceAppTrend(snapshot, paused)
  const waiting = pending || Boolean(error)
  const status = paused ? 'paused' : error ? 'failed' : pending ? 'starting' : snapshot?.state ?? 'unknown'
  const state = paused ? 'Paused here' : error ? 'Observation unavailable' : pending ? 'Starting…' : snapshot?.state === 'observing' ? 'Observing' : snapshot?.state === 'starting' ? 'Starting…' : snapshot?.state === 'stopping' ? 'Stopping…' : snapshot?.state === 'paused' ? 'Observation stopped' : snapshot?.state === 'failed' ? 'Observation failed' : snapshot?.state === 'unknown' ? 'Unconfirmed' : 'No observation'
  const viewScriptButton = <button type="button" onClick={onViewScript}><ThemeObjectSourceCodeIcon size={13} /><span>View script</span></button>
  return <>
    <header className="performance-header"><div className="performance-title"><BrandIcon size={26} /><h2>Performance</h2></div>
      <span className="performance-status" data-state={status}><SemanticIcon className="performance-status__mark" size={5} name={`status.observation-${status}`} />{state}</span>
      <button type="button" className="performance-icon-button" aria-label={expanded ? 'Compact Performance' : 'Expand Performance'} title={expanded ? 'Compact view' : 'Expand analysis view'} aria-pressed={expanded} onClick={() => setExpanded(value => !value)}>{expanded ? <CompactIcon size={14} /> : <ExpandIcon size={14} />}</button>
      <button type="button" className="performance-icon-button" aria-label="Close Performance" data-toolkit-close onClick={close}><ThemeActionCloseIcon size={14} /></button></header>

    <div className="performance-workbench" data-expanded={expanded}>
      <Tabs as="nav" className="performance-navigation" aria-label="Performance sections" orientation={expanded ? 'vertical' : 'horizontal'} keyboardOrientation="both"
        value={section} onValueChange={selectSection} options={sections.map(([id, label, hint, icon]) => ({
          value: id,
          panelId: navigationId + '-panel-' + id,
          button: { id: navigationId + '-' + id, 'data-performance-section-tab': id },
          label: <><SemanticIcon name={icon} size={15} aria-hidden="true" /><strong>{label}</strong><small>{hint}</small></>
        }))}>
      <LiquidSelectionSurface selected={section} active targetAttribute="data-performance-section-tab" />
    </Tabs>
    <div ref={body} className="performance-body" onScroll={event => { scroll.current[section] = event.currentTarget.scrollTop }}>
      {error || snapshot?.reason ? <p className="performance-state" data-tone="warning">{error ?? snapshot?.reason}</p> : null}
      {snapshot?.state === 'unknown' && snapshot.run === null && startNewObservation ? <div className="performance-state">
        <p>The previous creation is unconfirmed. A new observation keeps its original record and does not retry or stop that execution.</p>
        <button type="button" className="performance-inline-action" disabled={recovering} onClick={startNewObservation}>{recovering ? 'Starting new observation…' : 'Start new observation'}</button>
      </div> : null}
      <section role="tabpanel" id={navigationId + '-panel-overview'} aria-labelledby={navigationId + '-overview'} hidden={section !== 'overview'} data-performance-section="overview">
        <PerformanceLiveOverview snapshot={snapshot} trend={trend} paused={paused} waiting={waiting} onInspectResources={inspectResources}
          onDiagnose={() => inspect('diagnostics')} onArtifacts={() => inspect('artifacts')} />
        {statusMetrics?.length ? <details className="performance-disclosure performance-status-details">
          <summary>Status bar metrics <ThemeNavigationDownIcon size={12} /></summary>
          <ToolkitStatusMetricDetails metrics={statusMetrics} />
        </details> : null}
      </section>
      <section role="tabpanel" id={navigationId + '-panel-resources'} aria-labelledby={navigationId + '-resources'} hidden={section !== 'resources'} data-performance-section="resources">
        <PerformanceResourceDetails snapshot={snapshot} trend={trend} paused={paused} waiting={waiting} scope={scope} setScope={setScope} active={section === 'resources'} onNavigate={close} />
      </section>
      <section role="tabpanel" id={navigationId + '-panel-storage'} aria-labelledby={navigationId + '-storage'} hidden={section !== 'storage'} data-performance-section="storage">
        <PerformanceStorage active={section === 'storage'} />
      </section>
      <section role="tabpanel" id={navigationId + '-panel-reclaim'} aria-labelledby={navigationId + '-reclaim'} hidden={section !== 'reclaim'} data-performance-section="reclaim">
        <PerformanceReclaim snapshot={snapshot} active={section === 'reclaim'} onInspectResources={() => inspectResources('runs')} />
      </section>
      <section role="tabpanel" id={navigationId + '-panel-diagnostics'} aria-labelledby={navigationId + '-diagnostics'} hidden={section !== 'diagnostics'} data-performance-section="diagnostics">
        <PerformanceCapture observation={observation} externalBusy={scene?.busy || heap?.busy} onBusyChange={onSingleCaptureBusyChange} />
        {heap ? <PerformanceHeapSnapshot state={heap} observation={observation} externalBusy={singleCaptureBusy || scene?.busy === true} /> : null}
      </section>
      <section role="tabpanel" id={navigationId + '-panel-artifacts'} aria-labelledby={navigationId + '-artifacts'} hidden={section !== 'artifacts'} data-performance-section="artifacts">
        {scene?.requested ? <PerformanceScene state={scene} observation={observation} externalBusy={singleCaptureBusy || heap?.busy === true} /> : null}
        <PerformanceProfileImport />
      </section>
      <details className="performance-disclosure performance-sources"><summary>Observation details <ThemeNavigationDownIcon size={12} /></summary><Facts>
        <dt>Host / Main</dt><dd>{observation ? `${observation.scope.hostname} · ${observation.scope.mainPid}` : '—'}</dd>
        <dt>Execution</dt><dd>{snapshot?.executionId ?? '—'}</dd><dt>Source state</dt><dd>{source?.state ?? 'pending'}</dd>
        {snapshot?.previousUnknownExecutionId ? <><dt>Previous unconfirmed execution</dt><dd>{snapshot.previousUnknownExecutionId}</dd></> : null}
        <dt>App observed</dt><dd>{readingTime(source?.observedAt, snapshot?.observedAt)}</dd>
        <dt>Runs observed</dt><dd>{readingTime(observation?.process.lastSuccessAt, snapshot?.observedAt)}</dd>
        <dt>App &amp; Run CPU</dt><dd>100% = one logical core. The 10s reading peak uses interval averages for the app and ps averages for Runs.</dd>
        <dt>Run RSS</dt><dd>Root processes and their children. Shared pages may count in multiple processes.</dd>
      </Facts></details>
    </div>
    </div>
    <ToolkitActions primary={onPause ? <button type="button" data-performance-observation-toggle onClick={onPause}>{paused ? <ThemeActionResumeIcon size={12} /> : <ThemeActionPauseIcon size={12} />}<span>{paused ? 'Resume' : 'Pause'}</span></button> : viewScriptButton}>
      {onPause ? viewScriptButton : null}
      {onManageBrowsers ? <button type="button" onClick={onManageBrowsers}>Manage browsers</button> : null}
      <button type="button" onClick={onConfigure}><ThemeObjectSettingsIcon size={13} /><span>Configure</span></button>
    </ToolkitActions>
  </>
}

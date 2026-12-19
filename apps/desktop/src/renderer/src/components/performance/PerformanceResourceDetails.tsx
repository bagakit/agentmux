import { PerformanceSourceNote } from './PerformanceSourceNote'
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { RunTools, ToolReview } from './PerformanceRunTools'
import type { RunUsage, ToolkitAgentCard as AgentCard, ToolkitAgentCardField } from '@agentmux/core/control'
import type { ToolkitMetricsSnapshot } from '../../../../shared/toolkit'
import { PerformanceAttribution, ResourceCells, cpuCoreLabel } from './PerformanceAttribution'
import { PerformanceMetric as Metric } from './PerformanceMetric'
import { usePerformanceAppTrend } from './use-performance-app-trend'
import { LiquidSelectionSurface } from '../LiquidSelectionSurface'
import { ToolkitAgentCard, toolkitAgentCardKey, useToolkitAgentCards, type ToolkitAgentCardFacts } from '../toolkit/ToolkitAgentCards'
import { useAppStore } from '../../store'
import { usePathDisplay } from '../../hooks/usePathDisplay'
import { resolveToolkitAgentCardSession } from '../../lib/toolkit-agent-card-facts'
import { performanceCPU as cpu, performanceMemory as memory, performanceBytes as bytes, performanceReadingTime as readingTime } from './performance-format'
const ThemeNavigationDownIcon = semanticIconComponent('navigation.down')
const ThemeObjectRunsIcon = semanticIconComponent('object.runs')
const RUN_FIELDS: ToolkitAgentCardField[] = ['avatar', 'name', 'status', 'provider', 'workspace']
const NO_RUNS: RunUsage[] = []
const runKey = (run: Pick<RunUsage, 'hostId' | 'runId'>) => JSON.stringify([run.hostId, run.runId])


function Facts({ children }: { children: React.ReactNode }) { return <dl className="performance-facts">{children}</dl> }
function RunRow({ run, facts, onToggle, onNavigate, navigationError, basis, active, current, maximumRss }: {
  run: RunUsage; facts: ToolkitAgentCardFacts | undefined; active: boolean; current: boolean; maximumRss: number
  onToggle(key: string, open: boolean): void; onNavigate(run: RunUsage, facts: ToolkitAgentCardFacts): void
  navigationError?: string | undefined; basis: string | undefined
}) {
  const [open, setOpen] = useState(false)
  const card: AgentCard = { reference: { kind: 'run', hostId: run.hostId, runId: run.runId }, metrics: [] }
  return <details className="performance-contributor" data-run-id={run.runId} data-run-host={run.hostId} onToggle={event => {
    setOpen(event.currentTarget.open)
    onToggle(runKey(run), event.currentTarget.open)
  }}>
    <summary className="performance-contributor__row"><span className="performance-run-identity"><ThemeNavigationDownIcon size={11} className="performance-run-chevron" aria-hidden="true" />
      <span className="performance-run-card"><ToolkitAgentCard card={card} fields={RUN_FIELDS} resolvedFacts={facts} />
        {facts?.state === 'resolved' && facts.clientSessionId ? <button type="button" className="performance-run-open" aria-label={`Open Agent ${facts.name ?? ''}`} data-performance-open-run onClick={event => { event.preventDefault(); event.stopPropagation(); onNavigate(run, facts) }}>Open Agent ↗</button> : null}
        {navigationError ? <small className="performance-state" role="status">{navigationError}</small> : null}
      </span></span>
      <ResourceCells cpu={run.cpuPercent} rss={run.rssKib} maximumRss={maximumRss} basis={basis} available={current} memory={memory} />
    </summary>
    <Facts><dt>Run</dt><dd>{run.runId}</dd><dt>Host</dt><dd>{run.hostId}</dd><dt>Processes</dt><dd>{run.processCount ?? '—'}</dd>
      <dt>Root · PID {run.rootPid}</dt><dd>{memory(run.rootRssKib)}</dd><dt>Descendants · {run.descendantProcessCount ?? '—'} processes</dt><dd>{memory(run.descendantsRssKib)}</dd></Facts>
    {active && open ? <RunTools tools={run.tools} current={current} /> : null}
  </details>
}

export type ResourceScope = 'app' | 'runs' | 'runtime'

/** Keep the resource reader mounted, but do not process new hidden observations. */
export const PerformanceResourceDetails = memo(function PerformanceResourceDetails({ snapshot, paused, waiting, active, scope, setScope, onNavigate }: {
  scope: ResourceScope; setScope(scope: ResourceScope): void
  snapshot: ToolkitMetricsSnapshot | null; paused: boolean; waiting: boolean; active: boolean; onNavigate?(): void
}) {
  const displayPath = usePathDisplay()
  const [navigationError, setNavigationError] = useState<{ key: string; message: string } | null>(null)
  const [sort, setSort] = useState<'cpu' | 'rss'>('cpu')
  const [all, setAll] = useState(false)
  const [selectedRun, setSelectedRun] = useState<string | null>(null)
  const [lockedOrder, setLockedOrder] = useState<string[] | null>(null)
  const list = useRef<HTMLDivElement>(null)
  const [runTrend, setRunTrend] = useState<{ key: string; lastSourceAt: number | null; points: { at: number; cpu: number | null; rss: number | null }[] }>({ key: '', lastSourceAt: null, points: [] })
  const observation = snapshot?.observation
  const observationKey = JSON.stringify([snapshot?.executionId, snapshot?.run?.hostId, snapshot?.run?.runId, observation?.scope.hostId])
  const app = observation?.app.data
  const runs = scope === 'runs' ? observation?.process.data ?? NO_RUNS : NO_RUNS
  const ranked = useMemo(() => [...runs].sort((a, b) => ((sort === 'cpu' ? b.cpuPercent : b.rssKib) ?? -1) - ((sort === 'cpu' ? a.cpuPercent : a.rssKib) ?? -1) || runKey(a).localeCompare(runKey(b))), [runs, sort])
  const ordered = useMemo(() => {
    if (!lockedOrder) return ranked
    const byKey = new Map(ranked.map(run => [runKey(run), run]))
    const kept: RunUsage[] = []
    for (const key of lockedOrder) {
      const run = byKey.get(key)
      if (run) { kept.push(run); byKey.delete(key) }
    }
    return [...kept, ...byKey.values()]
  }, [ranked, lockedOrder])
  const activeRun = selectedRun ? runs.find(run => runKey(run) === selectedRun) ?? null : null
  const rows = all ? ordered : ordered.slice(0, 5)
  const cardDocument = snapshot?.document?.agentCards
  // Local presentation resolves every visible Run, even when the public card budget omitted it.
  const visibleCardSignature = JSON.stringify(active && scope === 'runs' ? rows.map(run => [run.hostId, run.runId]) : [])
  const visibleCards: AgentCard[] = useMemo(() => (JSON.parse(visibleCardSignature) as [string, string][]).map(([hostId, runId]) => ({
    reference: { kind: 'run', hostId, runId }, metrics: []
  })), [visibleCardSignature])
  const cardFacts = useToolkitAgentCards(visibleCards, RUN_FIELDS, active && scope === 'runs')
  const navigate = (run: RunUsage, facts: ToolkitAgentCardFacts) => {
    const state = useAppStore.getState(), current = resolveToolkitAgentCardSession(state.sessions, { kind: 'run', hostId: run.hostId, runId: run.runId })
    if (current.state !== 'resolved' || current.clientSessionId !== facts.clientSessionId) {
      setNavigationError({ key: runKey(run), message: current.state !== 'resolved' ? current.reason : 'The original Run identity changed. Refresh its reading before navigating.' })
      return
    }
    if (!state.selectSession(current.clientSessionId)) {
      setNavigationError({ key: runKey(run), message: 'The original Session could not be revealed. Its workface and this reading are kept.' })
      return
    }
    setNavigationError(null); onNavigate?.()
  }
  const totals = observation?.runTotals, coverage = totals?.coverage
  const coverageLabel = coverage ? `${coverage.observedRoots} / ${coverage.trackedRuns} roots observed` : 'Coverage unavailable'
  const maximumRss = useMemo(() => runs.reduce((largest, run) => Math.max(largest, run.rssKib ?? 0), 0), [runs])
  const observing = !paused && !waiting && snapshot?.state === 'observing'
  const current = observing && observation?.process.state === 'available'
  const source = scope === 'app' ? observation?.app : scope === 'runs' ? observation?.process : observation?.runtime
  const trend = usePerformanceAppTrend(scope === 'app' && active ? snapshot : null, paused, observationKey)
  const selectScope = (next: typeof scope) => { setScope(next); setAll(false) }
  const lock = () => {
    // A new Run can join the visible rows while another row is still expanded.
    const keys = rows.map(runKey)
    if (!lockedOrder || lockedOrder.length !== keys.length || keys.some((key, index) => key !== lockedOrder[index])) setLockedOrder(keys)
  }
  const unlockIfIdle = (focus: Node | null = list.current?.ownerDocument.activeElement ?? null) => {
    if (!list.current?.contains(focus) && !list.current?.querySelector('[data-run-id][open]')) setLockedOrder(null)
  }
  // Removing a row or switching scopes unmounts <details> without a closing toggle.
  useLayoutEffect(() => { if (lockedOrder) unlockIfIdle() }, [lockedOrder, scope, visibleCardSignature])
  const toggleRun = (key: string, open: boolean) => {
    if (open) { lock(); setSelectedRun(key) }
    else unlockIfIdle()
  }
  useEffect(() => {
    const source = observation?.process, at = source?.observedAt
    if (!selectedRun || !source || !observation) return
    const key = JSON.stringify([observationKey, selectedRun])
    const gap = !current || !active || scope !== 'runs' || !activeRun || at == null
    setRunTrend(previous => {
      const points = previous.key === key ? previous.points : []
      const lastSourceAt = previous.key === key ? previous.lastSourceAt : null
      const last = points.at(-1)
      if (gap) {
        // 不把缺测边界当数值点；重复不可用不增长，恢复后不会跨空段连线。
        if (!points.length || last?.cpu === null && last.rss === null) return previous
        return { key, lastSourceAt, points: [...points, { at: observation.observedAt, cpu: null, rss: null }].slice(-60) }
      }
      if (lastSourceAt === at) return previous
      return { key, lastSourceAt: at!, points: [...points, { at: at!, cpu: activeRun!.cpuPercent, rss: activeRun!.rssKib }].slice(-60) }
    })
  }, [observation?.process, observation?.observedAt, activeRun, selectedRun, current, scope, active, observationKey])
  const runSourceKey = JSON.stringify([observationKey, selectedRun])
  const selectedTrend = activeRun && runTrend.key === runSourceKey ? runTrend.points : []
  const renderRuntimeFacts = () => <>
    <PerformanceSourceNote source={observation?.runtime} />
    {observation?.runtime.data?.length === 0 ? <p className="performance-empty">No connected Runtime</p> : null}
    {observation?.runtime.data?.map(runtime => <section className="performance-runtime" key={runtime.hostId}>
      <div className="performance-section-heading"><strong>ctxmux</strong><span>{runtime.hostId}</span></div>
      <dl className="performance-runtime__overview">
        <div><dt>Retained output</dt><dd>{bytes(runtime.resources?.retainedOutputBytes)}</dd></div>
        <div><dt>Running / total</dt><dd>{runtime.resources ? `${runtime.resources.runningRuns} / ${runtime.resources.runCount}` : '—'}</dd></div>
        <div><dt>Attachments</dt><dd>{runtime.resources?.attachments ?? '—'}</dd></div>
      </dl>
      {runtime.unavailable ? <p className="performance-state" data-tone="warning">{runtime.unavailable}</p> : null}
      <p className="performance-note">CPU / RSS unavailable · {readingTime(runtime.resources?.observedAt ?? observation.runtime.lastSuccessAt, snapshot?.observedAt)}</p>
      <details className="performance-disclosure"><summary>Runtime details <ThemeNavigationDownIcon size={12} /></summary><Facts>
        <dt>Host</dt><dd>{runtime.hostId}</dd>
        <dt>Ended / unattached</dt><dd>{runtime.resources ? `${runtime.resources.terminatedRuns} / ${runtime.resources.terminatedUnattachedRuns}` : '—'}</dd>
        <dt>Storage · disk</dt><dd>{bytes(runtime.runtimeStorage?.bytes)}</dd>
        <dt>Storage observed</dt><dd>{readingTime(runtime.runtimeStorageObservedAt, snapshot?.observedAt)}</dd>
        <dt>Storage path</dt><dd>{runtime.runtimeStorage?.path ? displayPath(runtime.runtimeStorage.path, runtime.hostId) : runtime.runtimeStorageUnavailable ?? 'Unavailable'}</dd>
        <dt>Process source</dt><dd>{runtime.process.unavailable}</dd>
      </Facts><p className="performance-note">Retained output alone cannot establish a leak.</p></details>
    </section>)}
  </>
  return <>
    <div className="performance-resource-toolbar">
      <div className="performance-scopes" role="group" aria-label="Resource scope" data-paused={paused}>
        <LiquidSelectionSurface selected={scope} active={!paused} targetAttribute="data-settings-target" />
        {([['app', 'App'], ['runs', 'Runs'], ['runtime', 'Runtime']] as const).map(([id, label]) => <button key={id} type="button" data-settings-target={id} aria-pressed={scope === id} onClick={() => selectScope(id)}>{label}</button>)}
      </div>
      <span className="performance-reading-time">{!observing && source?.lastSuccessAt != null ? 'Previous · ' : ''}{readingTime(source?.lastSuccessAt, snapshot?.observedAt)}</span>
    </div>
      {scope !== 'runtime' ? <>
        {scope === 'app' ? <div className="performance-metrics"><Metric label="CPU" value={cpu(app?.cpuPercent)} hint={`${cpuCoreLabel(app?.cpuPercent, observation?.units.cpuBasis)} · 10s reading peak`} points={trend.map(p => ({ id: JSON.stringify(p), at: p.observedAt, value: p.appCpuPercent }))} sourceKey={observationKey} color="var(--green)" />
          <Metric label="Resident memory" value={memory(app?.rssKib)} hint="Latest · RSS" points={trend.map(p => ({ id: JSON.stringify(p), at: p.observedAt, value: p.appRssKib }))} sourceKey={observationKey} unit="KiB" color="var(--blue)" /></div>
          : <><div className="performance-run-summary" data-run-totals>
            <strong><ThemeObjectRunsIcon size={14} aria-hidden="true" />All tracked Runs</strong>
            <small data-partial={coverage && coverage.missingRoots > 0}>
              {coverage && coverage.trackedRuns > 0 && current && <meter aria-label="Observed Run roots" aria-valuetext={coverageLabel}
                min={0} max={coverage.trackedRuns} value={coverage.observedRoots} />}
              {coverageLabel}
            </small>
          </div>
            <div className="performance-metrics" data-run-total-values data-current={current}><Metric label="Total CPU" value={cpu(totals?.cpuPercent)} hint={`${cpuCoreLabel(totals?.cpuPercent, observation?.units.cpuBasis)} · 10s peak of batch sums`} color="var(--green)" />
              <Metric label="Total resident memory" value={memory(totals?.rssKib)} hint="Latest · unique sampled PIDs" color="var(--blue)" /></div>
            <PerformanceSourceNote source={source} />
            {observation?.process.data ? <ToolReview active={active} runs={runs} detached={totals?.detachedTools} current={current} /> : null}
            {totals && totals.coverage.missingRoots > 0 ? <p className="performance-state" data-tone="warning">{totals.coverage.missingRoots} tracked roots missing · complete totals unavailable</p> : null}
            {activeRun ? <><div className="performance-run-summary"><span title={activeRun.runId}>Selected Run · {activeRun.runId}</span></div>
              <div className="performance-metrics performance-metrics--run"><Metric label="Selected CPU" value={cpu(activeRun.cpuPercent)} hint={`${cpuCoreLabel(activeRun.cpuPercent, observation?.units.cpuBasis)} · 10s reading peak`} points={selectedTrend.map(point => ({ id: JSON.stringify(point), at: point.at, value: point.cpu }))} sourceKey={runSourceKey} color="var(--green)" />
              <Metric label="Selected resident memory" value={memory(activeRun.rssKib)} hint="Latest · root + descendants" points={selectedTrend.map(point => ({ id: JSON.stringify(point), at: point.at, value: point.rss }))} sourceKey={runSourceKey} unit="KiB" color="var(--blue)" /></div></> : null}</>}
        {scope === 'app' ? <PerformanceSourceNote source={source} /> : null}
        {scope === 'app' && app && app.cpuPercent === null ? <p className="performance-state">CPU unavailable · waiting for a valid interval</p> : null}
        {scope === 'app' ? <PerformanceAttribution observation={observation} paused={!observing} /> : <>
          <div className="performance-section-heading"><strong>Run processes</strong><div className="performance-sort" role="group" aria-label="Sort contributors">
            <button type="button" aria-pressed={sort === 'cpu'} onClick={() => setSort('cpu')}>CPU</button><button type="button" aria-pressed={sort === 'rss'} onClick={() => setSort('rss')}>RSS</button></div></div>
          <div className="performance-table-head"><span>Run + children</span><span>CPU · 10s peak</span><span>Latest RSS</span></div>
          <div ref={list} className="performance-run-list" onFocusCapture={lock} onBlurCapture={event => unlockIfIdle(event.relatedTarget)}>
            {rows.map(run => <RunRow key={runKey(run)} run={run} active={active} current={current} maximumRss={maximumRss}
              facts={cardFacts.get(toolkitAgentCardKey({ kind: 'run', hostId: run.hostId, runId: run.runId }))} onToggle={toggleRun} onNavigate={navigate}
              navigationError={navigationError?.key === runKey(run) ? navigationError.message : undefined} basis={observation?.units.cpuBasis} />)}</div>
          {cardDocument?.omittedItems ? <p className="performance-note">{cardDocument.omittedItems} public result cards omitted. Local identities and Run readings are resolved independently.</p> : null}
          {!runs.length ? <p className="performance-empty">{source?.state === 'available' ? 'No observed Runs' : 'Waiting for Run readings'}</p> : null}
          {ranked.length > 5 ? <button type="button" className="performance-show-all" onClick={() => setAll(!all)}>{all ? 'Show top five' : `View all ${ranked.length} Runs`}<ThemeNavigationDownIcon size={12} /></button> : null}
          <p className="performance-note performance-scale-note">Local ps readings · {observation?.units.cpuBasis === 'one-logical-core' ? 'CPU bars fill at one core' : 'CPU basis unknown'}. The total uses the highest batch sum. Individual row peaks can occur at different times. RSS includes shared pages. Bars compare with the largest observed Run.</p>
        </>}
        <details className="performance-disclosure"><summary>Resource owners <span>Main & this window</span><ThemeNavigationDownIcon size={12} /></summary><Facts>
          <dt>Main reading</dt><dd>{observation?.main.state ?? 'pending'} · {readingTime(observation?.main.lastSuccessAt, snapshot?.observedAt)}{observation?.main.reason ? ` · ${observation.main.reason}` : ''}</dd>
          <dt>Attachment owners / leases</dt><dd>{observation?.main.data ? `${observation.main.data.sessionAttachmentOwners} / ${observation.main.data.sessionAttachmentLeases}` : '—'}</dd>
          <dt>File watchers</dt><dd>{observation?.main.data?.fileWatchers ?? '—'}</dd><dt>Browser views / released</dt><dd>{observation?.main.data ? `${observation.main.data.browserViews} / ${observation.main.data.releasedBrowserViews}` : '—'}</dd>
          <dt>Window reading</dt><dd>{observation?.renderer.state ?? 'pending'} · {readingTime(observation?.renderer.lastSuccessAt, snapshot?.observedAt)}{observation?.renderer.reason ? ` · ${observation.renderer.reason}` : ''}</dd>
          <dt>Terminal views / addons / listeners</dt><dd>{observation?.renderer.data ? `${observation.renderer.data.counts.terminalViews} / ${observation.renderer.data.counts.terminalAddons} / ${observation.renderer.data.counts.terminalListeners}` : '—'}</dd>
          <dt>Editors / models / documents</dt><dd>{observation?.renderer.data ? `${observation.renderer.data.counts.monacoEditors ?? '—'} / ${observation.renderer.data.counts.monacoModels ?? '—'} / ${observation.renderer.data.counts.documents}` : '—'}</dd>
          <dt>Runtime subscriptions</dt><dd>{observation?.renderer.data?.counts.runtimeSubscriptions ?? '—'}</dd>
        </Facts></details>
      </> : renderRuntimeFacts()}
  </>
}, (previous, next) => !previous.active && !next.active)

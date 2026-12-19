import { memo, useContext, useEffect, useState, type ReactNode } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { useShallow } from 'zustand/react/shallow'
import { OUTPUT_BUCKET_MS } from '@agentmux/core/output-throughput'
import { agentMuxOutput, fleetOutput, observeFleet, type FleetReading } from '../../lib/fleet-output'
import { FleetOutput, fleetMetric } from './FleetOutput'
import { AGENT_OBSERVATION_TOOL_ID, resolveAgentObservationMetric, type AgentObservationPreferences } from '../../../../shared/toolkit-preferences'
import type { AgentModelUsage } from '@agentmux/core'
import { observeModelUsage } from '../../lib/model-usage'
import { sessionPresentationById } from '../../lib/session-presentation'
import { useWorkbenchDocumentVisibility } from '../../lib/workbench-window-registry'
import { useAppStore } from '../../store'
import { SettingsNavigation } from '../SettingsNavigation'
import { BrandIcon } from '../BrandIcon'
import { ToolkitPopover, type ToolkitPopoverSelection } from '../performance/PerformancePopover'
import { ToolkitStatusMetricDetails, type ToolkitStatusMetric } from './ToolkitStatusMetrics'
import { PerformanceTrend } from '../performance/PerformanceTrend'

const AgentIcon = semanticIconComponent('toolkit.agent')
const CloseIcon = semanticIconComponent('action.close')
const count = new Intl.NumberFormat()
const format = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 3 })

type Props = ToolkitPopoverSelection & { showMetrics: boolean; preferences: AgentObservationPreferences }
type View = ToolkitPopoverSelection & { showMetrics: boolean; setOpen(value: boolean): void; refresh(): void }

function Observation({ metric, scopeLabel, children, showMetrics, setOpen, refresh, ...selection }: View & { metric: ToolkitStatusMetric; scopeLabel?: string; children: ReactNode }) {
  const settings = useContext(SettingsNavigation)
  return <ToolkitPopover {...selection} toolId={AGENT_OBSERVATION_TOOL_ID} name="Agent observation" icon={<AgentIcon size={14} aria-hidden="true" />} metrics={showMetrics ? [metric] : undefined} onVisibleChange={setOpen}>
    {close => <>
      <header className="performance-header"><div className="performance-title"><BrandIcon size={26} /><h2>Agent observation</h2></div>
        {scopeLabel && <span className="fleet-output__scope">{scopeLabel}</span>}
        <button type="button" className="performance-icon-button" data-toolkit-close aria-label="Close Agent observation" onClick={close}><CloseIcon size={14} /></button></header>
      <div className="performance-body">
        {children}
      </div>
      <div className="performance-actions">
        <button type="button" onClick={refresh}>Refresh</button>
        {settings ? <button type="button" onClick={() => { close(); settings.open('toolkit-observation') }}>Configure</button> : null}
      </div>
    </>}
  </ToolkitPopover>
}

export const AgentObservationToolkit = memo(function AgentObservationToolkit({ preferences, ...props }: Props) {
  const [open, setOpen] = useState(false)
  const [revision, setRevision] = useState(0)
  const active = useWorkbenchDocumentVisibility(document) && (props.showMetrics || open)
  const view = { ...props, setOpen, refresh: () => setRevision(value => value + 1) }
  const { scope } = preferences
  const key = JSON.stringify(scope)
  return scope.kind === 'focus' || scope.kind === 'session'
    ? <SessionObservation key={key} {...view} active={active} revision={revision} scope={scope} open={open} metricName={resolveAgentObservationMetric(preferences)} />
    : <FleetObservation key={key} {...view} active={active} revision={revision} scope={scope} />
})

type ReaderProps = View & { active: boolean; revision: number }
type Scope = AgentObservationPreferences['scope']
type Individual = Extract<Scope, { kind: 'focus' | 'session' }>

function FleetObservation({ scope, active, revision, ...view }: ReaderProps & { scope: Exclude<Scope, Individual> }) {
  const [reading, setReading] = useState<FleetReading>()
  const executorId = scope.kind === 'executor' ? scope.executorId : undefined
  const machine = scope.kind === 'machine'
  useEffect(() => {
    setReading(undefined)
    if (!active) return
    const cutoffs = new Map<string, number>()
    return observeFleet(machine ? undefined :
      signal => agentMuxOutput(useAppStore.getState().sessions, executorId, signal, cutoffs), setReading)
  }, [active, machine, executorId, revision])
  const label = machine ? 'This machine · All executors' : 'AgentMux · ' + (executorId ?? 'All executors')
  const sample = reading && 'snapshot' in reading ? reading.snapshot : undefined
  const metric = fleetMetric(label, sample, reading && 'error' in reading ? reading.error : undefined)
  return <Observation {...view} metric={metric} scopeLabel={label}>
    <FleetOutput sample={sample} metric={metric} />
    {machine && <p className="performance-note">Includes supported local agents outside AgentMux.</p>}
  </Observation>
}

function SessionObservation({ scope, active, revision, open, metricName, ...view }: ReaderProps & {
  scope: Individual; open: boolean; metricName: AgentObservationPreferences['metric']
}) {
  const agent = useAppStore(useShallow(state => {
    const sessionId = state.agentFocus.execution.sessionId
    const session = scope.kind === 'session'
      ? state.sessions.find(s => s.kind === 'agent' && s.control.hostId === scope.hostId && s.control.agentSessionId === scope.agentSessionId)
      : sessionId ? sessionPresentationById(state.sessions).get(sessionId) : undefined
    if (session?.kind !== 'agent') return null
    const source = session.nativeHandle?.kind === 'provider' && session.nativeHandle.providerId === session.providerId && !session.nativeSourceObservation ? session.nativeHandle : undefined
    return {
      hostId: session.control.hostId, agentSessionId: session.control.agentSessionId, runId: session.control.run.runId,
      nativeSessionId: source?.sessionId, providerId: source?.providerId, label: session.label, providerLabel: session.providerId,
      state: session.semanticStatus?.state, turnId: session.semanticStatus?.nativeTurnId
    }
  }))
  const { hostId, agentSessionId, runId, providerId, nativeSessionId, state, turnId } = agent ?? {}
  const [offline, setOffline] = useState<string>()
  const sourceKey = JSON.stringify([hostId, agentSessionId, runId, providerId, nativeSessionId])
  const key = JSON.stringify([sourceKey, turnId, state, revision])
  const [reading, setReading] = useState<{ key: string; usage?: AgentModelUsage; receivedAt?: number; detail?: string; expired?: boolean }>()
  useEffect(() => {
    if (!active) { setReading(undefined); return }
    if (!hostId || !agentSessionId || !providerId || !nativeSessionId) return
    let expiry: ReturnType<typeof setTimeout> | undefined
    setOffline(undefined)
    let retry: ReturnType<typeof setTimeout> | undefined
    function disconnected() {
      setOffline(key)
      retry ??= setTimeout(view.refresh, OUTPUT_BUCKET_MS)
    }
    const stop = observeModelUsage({ hostId, agentSessionId, providerId, nativeSessionId }, usage => {
      clearTimeout(expiry)
      const sample = usage.turn?.samples.at(-1)
      const age = sample ? usage.observedAt - sample.at : Infinity
      const expired = age < 0 || age >= 60000
      const receivedAt = Date.now()
      setReading({ key, usage, expired, receivedAt })
      if (!expired && !usage.turn?.ended) expiry = setTimeout(() => setReading({ key, usage, expired: true, receivedAt }), 60000 - age)
    }, cause => { clearTimeout(expiry); setReading({ key, detail: presentError(cause) }) }, disconnected)
    return () => { stop(); clearTimeout(expiry); clearTimeout(retry) }
  }, [active, key, agentSessionId, hostId, providerId, nativeSessionId])
  const current = reading?.key === key && active ? reading : undefined
  const usage = current?.usage
  const live = state === 'working' || state === 'waiting' || state === 'blocked'
  const turn = usage?.turn && (!turnId || turnId === usage.turn.id) && !(live && usage.turn.ended)
    && !(state === 'done' && !usage.turn.ended) ? usage.turn : undefined
  const completed = usage?.completed
  const last = turn?.samples.at(-1)
  const paused = turn?.waiting || state === 'waiting' || state === 'blocked'
  const average = turn?.measuredMs ? turn.measuredTokens * 1000 / turn.measuredMs : null
  const rate = turn?.ended ? average : !paused && !current?.expired ? last?.rate : undefined
  const elapsed = completed && completed.outputTokens * 1000 / completed.durationMs
  const detail = current?.detail ?? (!agent ? scope.kind === 'session' ? 'Pinned session unavailable.' : 'Select an Agent to observe.' : !nativeSessionId ? 'Original native history is unconfirmed.' :
    !current ? 'Reading recent native history…' : paused ? 'Waiting for the next measured interval.' :
      current.expired && last && !turn?.ended ? 'The previous sample has expired.' :
      turn?.outputTokens && !turn.ended ? 'Waiting for another timed output report.' : 'No paired native timing in this window.')
  const wall: ToolkitStatusMetric = {
    id: 'throughput', label: 'Last completed turn', shortLabel: 'Turn',
    value: elapsed === undefined ? null : format.format(elapsed) + ' tok/s',
    detail: completed ? [count.format(completed.outputTokens) + ' output tokens / ' + format.format(completed.durationMs / 1000) + 's elapsed',
      completed.at === undefined ? null : new Date(completed.at).toLocaleTimeString()].filter(Boolean).join(' · ') : turn ? 'No completed turn with both output and duration in this window.' : detail
  }
  const measured: ToolkitStatusMetric = {
    id: 'throughput', label: turn?.ended ? 'Measured intervals' : 'Recent output estimate',
    shortLabel: turn?.ended ? 'Avg' : 'Session',
    value: rate == null ? null : '≈' + format.format(rate) + ' tok/s',
    detail: rate != null && last ? new Date(last.at).toLocaleTimeString() : detail
  }
  const sessionMetric = rate != null ? measured : turn && !turn.ended && turn.outputTokens !== undefined
    ? { ...measured, label: 'Current turn output', shortLabel: 'Out', value: format.format(turn.outputTokens) + ' tok' }
    : completed && !live && (!turnId || completed.id === turnId) && (!usage?.turn || completed.id === usage.turn.id) ? wall : measured
  const decode = completed?.decode
  const decoding: ToolkitStatusMetric = {
    id: 'throughput', label: 'Decode estimate · first response', shortLabel: 'Decode',
    value: decode ? '≈' + format.format(decode.measuredTokens * 1000 / decode.measuredMs) + ' tok/s' : null,
    detail: decode ? count.format(decode.measuredTokens) + ' tokens after first token / ' + format.format(decode.measuredMs / 1000) + 's' :
      !usage ? detail : 'No matching first-token and response timing.'
  }
  const showFleet = (metricName === 'fleet' || open) && active && !!usage && offline !== key
  const [now, setNow] = useState(0)
  useEffect(() => {
    if (!showFleet) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), OUTPUT_BUCKET_MS)
    return () => clearInterval(timer)
  }, [showFleet])
  const sample = showFleet && usage && current?.receivedAt !== undefined && providerId && nativeSessionId
    ? fleetOutput([{ usage, receivedAt: current.receivedAt, source: nativeSessionId, provider: providerId }],
      Math.max(now, current.receivedAt), false) : undefined
  const fleet = fleetMetric(agent?.label ?? 'Session', sample, offline === key ? 'Automatic updates unavailable. Retrying…' : !usage ? detail : undefined)
  const metric = metricName === 'fleet' ? fleet : metricName === 'decode' ? decoding : sessionMetric
  return <Observation {...view} metric={metric}>
        <p className="performance-note">{agent ? [scope.kind === 'session' ? 'Pinned' : 'Focused', agent.label, agent.providerLabel, agent.hostId].join(' · ') : detail}</p>
        {metricName === 'fleet' && <FleetOutput key={sourceKey} sample={sample} metric={fleet} />}
        {turn && <section className="usage-speed" aria-label="Active output estimate">
          <div className="usage-speed__head"><span>{turn.ended ? 'Measured average' : paused ? 'Waiting' : 'Recent speed'}</span>
            <strong>{measured.value ?? '—'}</strong></div>
          {turn.samples.length > 1 && <PerformanceTrend key={turn.id} live={!turn.ended && !paused && !current?.expired} color="var(--green)" unit="tok/s" label="Estimated speed"
            points={turn.samples.map(point => ({ id: String(point.at), at: point.at, value: point.rate, detail: format.format(point.rate) + ' tok/s' }))} />}
          <dl>{[['Output', turn.outputTokens], ['Avg · tok/s', average], ['Peak · tok/s', last && Math.max(...turn.samples.map(s => s.rate))]].map(([label, value]) =>
            <div key={label}><dt>{label}</dt><dd>{typeof value === 'number' ? (label === 'Output' ? count : format).format(value) : '—'}</dd></div>)}</dl>
          <p className="performance-note">{measured.detail}{turn.measuredMs > 0 && <> · {count.format(turn.measuredTokens)} tokens in {format.format(turn.measuredMs / 1000)}s measured</>}</p>
          <p className="performance-note">The first output report sets the baseline. Later intervals exclude paired tool waits but include request latency.</p>
        </section>}
        <ToolkitStatusMetricDetails metrics={[{ ...decoding, id: 'decode' }, wall]} />
        {decode && <p className="performance-note">Decode estimates the first response of the last completed turn. Transport and batching can affect it.</p>}
        {completed && <p className="performance-note">Turn time includes tools, approvals and network waits.</p>}
        {agent && metricName !== 'fleet' && <FleetOutput key={sourceKey} sample={sample} metric={fleet} />}
  </Observation>
}

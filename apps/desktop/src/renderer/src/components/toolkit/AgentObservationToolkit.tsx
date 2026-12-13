import { memo, useCallback, useContext, useEffect, useState } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { useShallow } from 'zustand/react/shallow'
import { AGENT_OBSERVATION_TOOL_ID } from '../../../../shared/toolkit-preferences'
import type { AgentModelUsage } from '@agentmux/core'
import { observeModelUsage } from '../../lib/model-usage'
import { sessionPresentationById } from '../../lib/session-presentation'
import { useWorkbenchDocumentVisibility } from '../../lib/workbench-window-registry'
import { useAppStore } from '../../store'
import { SettingsNavigation } from '../SettingsNavigation'
import { ToolkitPopover, type ToolkitPopoverSelection } from '../performance/PerformancePopover'
import { ToolkitStatusMetricDetails, type ToolkitStatusMetric } from './ToolkitStatusMetrics'
import { PerformanceTrend } from '../performance/PerformanceTrend'

const AgentIcon = semanticIconComponent('toolkit.agent')
const CloseIcon = semanticIconComponent('action.close')
const count = new Intl.NumberFormat()
const format = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 3 })

export const AgentObservationToolkit = memo(function AgentObservationToolkit({ showMetrics, ...selection }: ToolkitPopoverSelection & { showMetrics: boolean }) {
  const settings = useContext(SettingsNavigation)
  const agent = useAppStore(useShallow(state => {
    const sessionId = state.agentFocus.execution.sessionId
    const session = sessionId ? sessionPresentationById(state.sessions).get(sessionId) : undefined
    if (session?.kind !== 'agent') return null
    const source = session.nativeHandle?.kind === 'provider' && session.nativeHandle.providerId === session.providerId && !session.nativeSourceObservation ? session.nativeHandle : undefined
    return {
      hostId: session.control.hostId, agentSessionId: session.control.agentSessionId, runId: session.control.run.runId,
      nativeSessionId: source?.sessionId, providerId: source?.providerId, label: session.label, providerLabel: session.providerId,
      state: session.semanticStatus?.state, turnId: session.semanticStatus?.nativeTurnId
    }
  }))
  const { hostId, agentSessionId, runId, providerId, nativeSessionId, state, turnId } = agent ?? {}
  const [open, setOpen] = useState(false)
  const onVisible = useCallback((visible: boolean) => setOpen(visible), [])
  const [offline, setOffline] = useState<string>()
  const [refresh, setRefresh] = useState(0)
  const active = useWorkbenchDocumentVisibility(document) && (showMetrics || open)
  const key = JSON.stringify([hostId, agentSessionId, runId, providerId, nativeSessionId, turnId, state, refresh])
  const [reading, setReading] = useState<{ key: string; usage?: AgentModelUsage; detail?: string; expired?: boolean }>()
  useEffect(() => {
    if (!active) { setReading(undefined); return }
    if (!hostId || !agentSessionId || !providerId || !nativeSessionId) return
    let expiry: ReturnType<typeof setTimeout> | undefined
    setOffline(undefined)
    const stop = observeModelUsage({ hostId, agentSessionId, providerId, nativeSessionId }, usage => {
      clearTimeout(expiry)
      const sample = usage.turn?.samples.at(-1)
      const age = sample ? usage.observedAt - sample.at : Infinity
      const expired = age < 0 || age >= 60000
      setReading({ key, usage, expired })
      if (!expired && !usage.turn?.ended) expiry = setTimeout(() => setReading({ key, usage, expired: true }), 60000 - age)
    }, cause => { clearTimeout(expiry); setReading({ key, detail: presentError(cause) }) }, () => setOffline(key))
    return () => { stop(); clearTimeout(expiry) }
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
  const detail = current?.detail ?? (!agent ? 'Select an Agent to observe.' : !nativeSessionId ? 'Original native history is unconfirmed.' :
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
    shortLabel: turn?.ended ? 'Avg' : 'TPS',
    value: rate == null ? null : '≈' + format.format(rate) + ' tok/s',
    detail: rate != null && last ? new Date(last.at).toLocaleTimeString() : detail
  }
  const metric = rate != null ? measured : turn && !turn.ended && turn.outputTokens !== undefined
    ? { ...measured, label: 'Current turn output', shortLabel: 'Out', value: format.format(turn.outputTokens) + ' tok' }
    : completed && !live && (!turnId || completed.id === turnId) && (!usage?.turn || completed.id === usage.turn.id) ? wall : measured
  return <ToolkitPopover {...selection} toolId={AGENT_OBSERVATION_TOOL_ID} name="Agent observation" icon={<AgentIcon size={14} aria-hidden="true" />} metrics={showMetrics ? [metric] : undefined} onVisibleChange={onVisible}>
    {close => <>
      <header className="performance-header"><div className="performance-title"><AgentIcon size={15} /><h2>Agent observation</h2></div><button type="button" className="performance-icon-button" data-toolkit-close aria-label="Close Agent observation" onClick={close}><CloseIcon size={14} /></button></header>
      <div className="performance-body">
        {agent ? <p className="performance-note">{agent.label} · {agent.providerLabel} · {agent.hostId}</p> : null}
        {offline === key && <p className="performance-note">Automatic updates unavailable. Refresh to retry.</p>}
        {turn && <section className="usage-speed" aria-label="Active output estimate">
          <div className="usage-speed__head"><span>{turn.ended ? 'Measured average' : paused ? 'Waiting' : 'Recent speed'}</span>
            <strong>{measured.value ?? '—'}</strong></div>
          {turn.samples.length > 1 && <PerformanceTrend key={turn.id} live={!turn.ended && !paused && !current?.expired} color="var(--green)" unit="tok/s" label="Estimated speed"
            points={turn.samples.map(point => ({ id: String(point.at), at: point.at, value: Number(point.rate.toFixed(1)) }))} />}
          <dl>{[['Output', turn.outputTokens], ['Avg · tok/s', average], ['Peak · tok/s', last && Math.max(...turn.samples.map(s => s.rate))]].map(([label, value]) =>
            <div key={label}><dt>{label}</dt><dd>{typeof value === 'number' ? (label === 'Output' ? count : format).format(value) : '—'}</dd></div>)}</dl>
          <p className="performance-note">{measured.detail}{turn.measuredMs > 0 && <> · {count.format(turn.measuredTokens)} tokens in {format.format(turn.measuredMs / 1000)}s measured</>}</p>
          <p className="performance-note">The first output report sets the baseline. Later intervals exclude paired tool waits but include request latency.</p>
        </section>}
        <ToolkitStatusMetricDetails metrics={[wall]} />
        {completed && <p className="performance-note">Turn time includes tools, approvals and network waits.</p>}
      </div>
      <div className="performance-actions">
        <button type="button" onClick={() => setRefresh(value => value + 1)}>Refresh</button>
        {settings ? <button type="button" onClick={() => { close(); settings.openToolkit(AGENT_OBSERVATION_TOOL_ID) }}>Configure</button> : null}
      </div>
    </>}
  </ToolkitPopover>
})

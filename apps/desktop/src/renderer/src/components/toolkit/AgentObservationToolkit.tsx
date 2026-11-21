import { memo, useCallback, useContext, useEffect, useState } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { useShallow } from 'zustand/react/shallow'
import { AGENT_OBSERVATION_TOOL_ID } from '../../../../shared/toolkit-preferences'
import { api } from '../../lib/api'
import { sessionPresentationById } from '../../lib/session-presentation'
import { useWorkbenchDocumentVisibility } from '../../lib/workbench-window-registry'
import { useAppStore } from '../../store'
import { SettingsNavigation } from '../SettingsNavigation'
import { ToolkitPopover, type ToolkitPopoverSelection } from '../performance/PerformancePopover'
import { ToolkitStatusMetricDetails, type ToolkitStatusMetric } from './ToolkitStatusMetrics'
import { agentTurnThroughput, type AgentTurnThroughput } from './agent-turn-throughput'

const AgentIcon = semanticIconComponent('toolkit.agent')
const CloseIcon = semanticIconComponent('action.close')
const format = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 3 })

export const AgentObservationToolkit = memo(function AgentObservationToolkit({ showMetrics, ...selection }: ToolkitPopoverSelection & { showMetrics: boolean }) {
  const settings = useContext(SettingsNavigation)
  const agent = useAppStore(useShallow(state => {
    const sessionId = state.agentFocus.execution.sessionId
    const session = sessionId ? sessionPresentationById(state.sessions).get(sessionId) : undefined
    if (session?.kind !== 'agent') return null
    const source = session.nativeHandle?.kind === 'provider' && !session.nativeSourceObservation ? session.nativeHandle : undefined
    return {
      hostId: session.control.hostId, agentSessionId: session.control.agentSessionId, runId: session.control.run.runId,
      nativeSessionId: source?.sessionId, providerId: source?.providerId, label: session.label, providerLabel: session.providerId,
      finishedTurn: session.semanticStatus?.state === 'done' ? session.semanticStatus.nativeTurnId : undefined
    }
  }))
  const { hostId, agentSessionId, runId, providerId, nativeSessionId, finishedTurn } = agent ?? {}
  const target = JSON.stringify([hostId, agentSessionId, runId, providerId, nativeSessionId])
  const [completion, setCompletion] = useState({ target, turn: finishedTurn })
  useEffect(() => {
    if (finishedTurn) setCompletion(current => current.target === target && current.turn === finishedTurn ? current : { target, turn: finishedTurn })
  }, [target, finishedTurn])
  const [open, setOpen] = useState(false)
  const onVisible = useCallback((visible: boolean) => setOpen(visible), [])
  const [refresh, setRefresh] = useState(0)
  const foreground = useWorkbenchDocumentVisibility(document)
  const active = foreground && (showMetrics || open)
  const lastFinishedTurn = finishedTurn ?? (completion.target === target ? completion.turn : undefined)
  const key = JSON.stringify([target, lastFinishedTurn, refresh])
  const [reading, setReading] = useState<{ key: string; sample: AgentTurnThroughput | null; detail?: string }>()
  useEffect(() => {
    if (!active || !hostId || !agentSessionId || !providerId || !nativeSessionId) return
    const controller = new AbortController()
    void api.sessions.readHistory({ hostId, agentSessionId }, { source: 'native', limit: 24, maxBytes: 128 * 1024 }, { signal: controller.signal }).then(page => {
      if (controller.signal.aborted) return
      if (page.nativeSource?.providerId !== providerId || page.nativeSource.nativeSessionId !== nativeSessionId) {
        setReading({ key, sample: null, detail: 'The original native source could not be confirmed.' })
      } else setReading({ key, sample: agentTurnThroughput(page) })
    }, cause => {
      if (!controller.signal.aborted) setReading({ key, sample: null, detail: presentError(cause) })
    })
    return () => controller.abort()
  }, [active, key, agentSessionId, hostId, providerId, nativeSessionId])
  const current = reading?.key === key ? reading : undefined
  const sample = current?.sample
  const basis = sample ? [
    `${format.format(sample.outputTokens)} output tokens / ${format.format(sample.durationMs / 1000)}s elapsed`,
    sample.completedAt === null ? null : new Date(sample.completedAt).toLocaleTimeString()
  ].filter(Boolean).join(' · ') : null
  const metric: ToolkitStatusMetric = {
    id: 'throughput', label: 'Last completed turn', shortLabel: 'Turn',
    value: sample ? `${format.format(sample.tokensPerSecond)} tok/s` : null,
    detail: basis ?? current?.detail ?? (!agent ? 'Select an Agent to observe.' : !nativeSessionId ? 'Original native history is unconfirmed.' :
      !current ? 'Reading recent native history…' : 'Recent records lack matching output tokens and elapsed turn time.')
  }
  return <ToolkitPopover {...selection} toolId={AGENT_OBSERVATION_TOOL_ID} name="Agent observation" icon={<AgentIcon size={14} aria-hidden="true" />} metrics={showMetrics ? [metric] : undefined} onVisibleChange={onVisible}>
    {close => <>
      <header className="performance-header"><div className="performance-title"><AgentIcon size={15} /><h2>Agent observation</h2></div><button type="button" className="performance-icon-button" data-toolkit-close aria-label="Close Agent observation" onClick={close}><CloseIcon size={14} /></button></header>
      <div className="performance-body">
        {agent ? <p className="performance-note">{agent.label} · {agent.providerLabel} · {agent.hostId}</p> : null}
        <ToolkitStatusMetricDetails metrics={[metric]} />
        <p className="performance-note">Turn throughput uses elapsed wall time, including tool use and waiting. Live model generation speed is unavailable from this observation.</p>
      </div>
      <div className="performance-actions">
        <button type="button" onClick={() => setRefresh(value => value + 1)}>Refresh</button>
        {settings ? <button type="button" onClick={() => { close(); settings.openToolkit(AGENT_OBSERVATION_TOOL_ID) }}>Configure</button> : null}
      </div>
    </>}
  </ToolkitPopover>
})

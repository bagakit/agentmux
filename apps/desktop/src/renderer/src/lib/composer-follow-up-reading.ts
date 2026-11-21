import type { AgentSessionHistorySource } from '@agentmux/core'
import type { ComposerFollowUpSource } from '../components/ComposerFollowUps'
import { api } from './api'
import { clientIncidentDispatcher, createClientIncidentRecorder } from './client-incident-recorder'
import type { ComposerInputReading } from './use-composer-input-history'

type FollowUpTarget = {
  hostId: string; agentSessionId: string; runId: string; nativeSource: AgentSessionHistorySource; settled: boolean; turnId?: string | undefined
}

/** Both input surfaces read the same original native tail. Observation only invalidates draft suggestions. */
export function composerFollowUpReading(target: FollowUpTarget, original?: ComposerInputReading): Pick<ComposerFollowUpSource, 'read' | 'observe'> {
  const { agentSessionId, nativeSource, runId, settled, turnId } = target
  const reference = original?.reference ?? { hostId: target.hostId, agentSessionId }
  const sameSource = (value: AgentSessionHistorySource | undefined) => value?.providerId === nativeSource.providerId &&
    value.nativeSessionId === nativeSource.nativeSessionId
  const diagnostics = createClientIncidentRecorder({
    hostId: reference.hostId, agentSessionId, runId, regionId: () => null, read: () => ({}), send: report => clientIncidentDispatcher().send(report)
  })
  const unavailable = (error: unknown, signal: AbortSignal) => {
    if (!signal.aborted) diagnostics.capture('follow-up-read-failed', 'follow-up-read', error)
  }
  const sourceChanged = { code: 'AGENT_SESSION_HISTORY_SOURCE_CHANGED' }
  return {
    async read(signal) {
      const options = { source: 'native', kind: 'follow-ups', limit: settled ? 12 : 1, expectedRun: { runId } } as const
      try {
        const page = await (original ? original.readHistory(options, signal) : api.sessions.readHistory(reference, options, { signal }))
        if (page.hostId !== reference.hostId || page.agentSessionId !== agentSessionId || !sameSource(page.nativeSource)) {
          unavailable(sourceChanged, signal)
          return
        }
        if (page.kind !== options.kind) { unavailable({ code: 'CONTROL_PROTOCOL_ERROR' }, signal); return }
        const reply = page.followUpReply
        if (reply && (settled || reply.atHead) && (!turnId || !reply.turnId || turnId === reply.turnId))
          return { ...reply, revision: page.revision }
      } catch (error) { unavailable(error, signal) }
    },
    ...(settled ? {} : { async observe(onChange, signal) {
      try {
        const conversation = original?.conversation ?? { reference, port: api.conversation }
        let nativeAvailable = true
        const handle = await conversation.port.observeConversation(conversation.reference, value => {
          if (value.agentSessionId !== agentSessionId) return
          if (value.source.kind === 'native' && sameSource(value.source)) {
            nativeAvailable = value.kind === 'invalidated'
            onChange(nativeAvailable)
          } else if (nativeAvailable && value.source.kind === 'captured' && value.kind === 'invalidated') onChange(true)
        }, { signal })
        const coverage = handle.coverage.find(value => value.source.kind === 'native' && sameSource(value.source))
        if (!coverage) {
          handle.dispose()
          throw sourceChanged
        }
        if (handle.closed?.aborted || coverage.current === 'unavailable' || coverage.current === 'unsupported') {
          nativeAvailable = false
          onChange(false)
        }
        handle.closed?.addEventListener('abort', () => onChange(false), { once: true })
        return handle
      } catch (error) {
        if ((error as { code?: unknown } | null)?.code !== 'AGENT_SESSION_HISTORY_OBSERVATION_UNSUPPORTED') unavailable(error, signal)
        throw error
      }
    } })
  }
}

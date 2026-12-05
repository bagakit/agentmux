import { useCallback, useEffect, useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { SessionHistoryReference } from '../../../shared/contracts'
import { useAppStore } from '../store'
import { uniqueSessionPresentation } from './session-presentation'
import { useObservedAppStore } from './use-observed-app-store'

/** Register an open consumer of one original captured Timeline. */
export function useSessionTimelineObservation(
  presentationId: string | null,
  source: SessionHistoryReference | null | undefined,
  enabled: boolean
): { status: 'unrequested' | 'loading' | 'ready' | 'unavailable'; error: string | null; retry(): void } {
  const hostId = source?.hostId, agentSessionId = source?.agentSessionId
  const active = enabled && presentationId !== null && hostId !== undefined && agentSessionId !== undefined
  const scope = useMemo(() => ({ sessionIds: active ? [presentationId] : [], navigation: false }), [active, presentationId])
  const retain = useObservedAppStore('timelineObservation', active, scope, state => state.observeTimeline)
  const { error, ready } = useObservedAppStore('timelineObservation', active, scope, useShallow(state => {
    if (!active || presentationId === null) return { error: null, ready: false }
    const session = uniqueSessionPresentation(state.sessions, presentationId)
    if (session?.kind !== 'agent' || session.control.hostId !== hostId || session.control.agentSessionId !== agentSessionId) {
      return { error: null, ready: false }
    }
    const issue = session.timelineObservation
    const endpoint = state.runtimeEndpointWarnings?.find(warning => warning.hostId === hostId && warning.scope !== 'observation' && warning.availability !== 'connected')
    return { error: issue?.run.runId === session.control.run.runId ? issue.message : endpoint?.message ?? null,
      ready: state.timelines[presentationId]?.agentSessionId === agentSessionId && state.timelines[presentationId]?.bodyAvailable !== false }
  }))
  useEffect(() => {
    if (active && presentationId !== null && hostId !== undefined && agentSessionId !== undefined) {
      return retain(presentationId, { hostId, agentSessionId })
    }
  }, [active, retain, presentationId, hostId, agentSessionId])
  const retry = useCallback(() => {
    if (!active || presentationId === null) return
    const state = useAppStore.getState(), session = uniqueSessionPresentation(state.sessions, presentationId)
    if (session?.kind === 'agent' && session.control.hostId === hostId && session.control.agentSessionId === agentSessionId) {
      void state.resyncTimeline(presentationId, { observationOnly: true })
    }
  }, [active, presentationId, hostId, agentSessionId])
  return { status: !active ? 'unrequested' : error ? 'unavailable' : ready ? 'ready' : 'loading', error, retry }
}

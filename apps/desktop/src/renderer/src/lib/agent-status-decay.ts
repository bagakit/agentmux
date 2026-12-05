import { useEffect, useMemo } from 'react'
import { shallow } from 'zustand/shallow'
import {
  DECAYED_SEMANTIC_STATE,
  agentActivityRemainingMs,
  agentDisplayState,
  msUntilSemanticStatusStale,
  observeAgent,
  semanticStatusStale
} from '@agentmux/core/agent-status'
import type { SessionSnapshot } from '../../../shared/contracts'
import { useAppStore } from '../store'
import { retainAgentPresentationPositions, sessionPresentationReplacementPosition } from './session-presentation'
import { agentObservationInput, canObserveCurrentSubagents, workingSubagentRefreshDelay } from './agent-observation'

type AgentSnapshot = Extract<SessionSnapshot, { kind: 'agent' }>
type DecaySubject = ReturnType<typeof decaySubject>

function decaySubject(session: AgentSnapshot) {
  return {
    ...agentObservationInput(session),
    id: session.id,
    hostId: session.hostId,
    runId: session.control.run.runId,
    observeChildren: canObserveCurrentSubagents(session)
  }
}

function createDecaySubjects() {
  const bySnapshot = new WeakMap<SessionSnapshot, DecaySubject>()
  let latestSessions: readonly SessionSnapshot[] | undefined
  let subjects: readonly DecaySubject[] = []

  function read(session: SessionSnapshot, previous: DecaySubject | undefined) {
    if (session.kind !== 'agent') return
    const known = bySnapshot.get(session)
    if (known) return known
    const current = decaySubject(session)
    const subject = previous && shallow(previous, current) ? previous : current
    bySnapshot.set(session, subject)
    return subject
  }

  function select({ sessions }: { sessions: readonly SessionSnapshot[] }) {
    if (sessions === latestSessions) return subjects
    // A captured reply replaces one row. Bind its new snapshot to the existing
    // deadline without walking peers. Session slots can include terminals.
    if (latestSessions) {
      const slot = sessionPresentationReplacementPosition(latestSessions, sessions)
      if (slot !== undefined) {
        const previous = bySnapshot.get(latestSessions[slot]!)
        if (read(sessions[slot]!, previous) === previous) {
          latestSessions = sessions
          return subjects
        }
      }
    }
    let changed: DecaySubject[] | undefined
    let index = 0
    for (const session of sessions) {
      const previous = subjects[index]
      const subject = read(session, previous)
      if (!subject) continue
      if (!changed && previous !== subject) changed = subjects.slice(0, index)
      changed?.push(subject)
      index++
    }
    if (changed) subjects = changed
    else if (index < subjects.length) subjects = subjects.slice(0, index)
    latestSessions = sessions
    return subjects
  }

  return { select, bySnapshot }
}

const DECAYED_DISPLAY_STATE = agentDisplayState(DECAYED_SEMANTIC_STATE)

function refreshSessions(
  sessions: readonly SessionSnapshot[],
  now: number,
  expiredObservation?: (session: AgentSnapshot) => boolean
): SessionSnapshot[] {
  let next: SessionSnapshot[] | undefined
  sessions.forEach((session, index) => {
    if (session.kind !== 'agent') return
    const stale = semanticStatusStale(session.status, now)
    if (!stale && !expiredObservation?.(session)) return
    next ??= [...sessions]
    // Expiry changes the interpretation, preserving the original evidence and control.
    next[index] = stale
      ? { ...session, status: { ...session.status, state: DECAYED_DISPLAY_STATE } }
      : { ...session }
  })
  return next ? retainAgentPresentationPositions(sessions, next) : sessions as SessionSnapshot[]
}

export function decayStaleAgentStatuses(sessions: readonly SessionSnapshot[], now: number): SessionSnapshot[] {
  return refreshSessions(sessions, now)
}

function subjectRefreshDelay(subject: DecaySubject, now: number, observation = observeAgent(subject, now)) {
  // A Run may already display neutral process state while its retained working
  // evidence will still change the explanation from unconfirmed to stale.
  const retained = !subject.nativeSourceConflict && observation.reason && subject.retainedStatus && msUntilSemanticStatusStale(subject.retainedStatus, now)
  const children = subject.observeChildren ? workingSubagentRefreshDelay(subject.subagentSessions, now) : 0
  return Math.min(msUntilSemanticStatusStale(subject.status, now) || Infinity, retained || Infinity,
    agentActivityRemainingMs(observation, now) || Infinity, children || Infinity)
}

/** The window clock and a reader waiting for that clock share the same deadline. */
export function agentStatusRefreshAt(session: AgentSnapshot, now: number, observation: ReturnType<typeof observeAgent>): number {
  return now + subjectRefreshDelay(decaySubject(session), now, observation)
}

function planExpiry(subjects: readonly DecaySubject[], now: number) {
  let delay = Infinity
  const refreshAt = new Map<DecaySubject, number>()
  for (const subject of subjects) {
    const refresh = subjectRefreshDelay(subject, now)
    if (refresh < Infinity) refreshAt.set(subject, now + refresh)
    delay = Math.min(delay, refresh)
  }
  return { delay: delay < Infinity ? Math.max(1, delay) : null, refreshAt }
}

export function nextAgentStatusDecayDelayMs(sessions: readonly SessionSnapshot[], now: number): number | null {
  return planExpiry(sessions.flatMap(session => session.kind === 'agent' ? [decaySubject(session)] : []), now).delay
}

/** One window clock for current Agent observations. Metadata churn leaves its deadline intact. */
export function useAgentStatusDecay(): void {
  const clock = useMemo(createDecaySubjects, [])
  const subjects = useAppStore(clock.select)
  const decay = useAppStore((state) => state.decayStaleAgentStatuses)

  useEffect(() => {
    let timer: number | undefined
    function schedule() {
      const { delay, refreshAt } = planExpiry(subjects, Date.now())
      if (delay === null) return
      timer = window.setTimeout(() => {
        useAppStore.setState(state => {
          const now = Date.now()
          clock.select(state)
          const sessions = refreshSessions(state.sessions, now, session => {
            const subject = clock.bySnapshot.get(session)
            const deadline = subject && refreshAt.get(subject)
            return deadline !== undefined && deadline <= now
          })
          return sessions === state.sessions ? state : { sessions }
        })
        // A presentation-only refresh keeps the same observations. The clock
        // owns the next deadline even when React has no fresh inputs to render.
        if (clock.select(useAppStore.getState()) === subjects) schedule()
      }, delay)
    }

    decay(Date.now())
    if (clock.select(useAppStore.getState()) === subjects) schedule()
    return () => { if (timer !== undefined) window.clearTimeout(timer) }
  }, [clock, subjects, decay])
}

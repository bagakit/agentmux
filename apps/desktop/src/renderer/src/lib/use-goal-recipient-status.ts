import { useEffect, useReducer, useState } from 'react'
import { needsYou } from '@agentmux/client-ui/agent-presentation'
import type { GoalCloseoutHandoff } from '@agentmux/demand/goals'
import type { SessionSnapshot } from '../../../shared/contracts'
import { useAppStore } from '../store'
import { api } from './api'
import { observeAgentSession } from './agent-observation'
import { agentStatusRefreshAt } from './agent-status-decay'
import { recoveryPresentation } from './session-presentation'
import { useWorkbenchPresentationActive } from './workbench-presentation'

type Agent = Extract<SessionSnapshot, { kind: 'agent' }>

function recipientStatus(session: Agent, observation: ReturnType<typeof observeAgentSession>) {
  const state = session.status.state
  if (state === 'disconnected') return 'offline'
  if (session.runUnobserved) return 'unknown'
  if (session.processState === 'exited') return 'exited'
  if (session.processState === 'interrupted') return 'interrupted'
  if (state === 'blocked' || state === 'error') return 'blocked'
  if (needsYou(session) || observation.semantic === 'awaiting-input') return 'waiting'
  if (observation.semantic === 'active') return 'busy'
  if (state === 'starting') return 'starting'
  if (observation.reason === 'activity-stale') return 'unknown'
  return state === 'running' || observation.semantic === 'idle' ? 'online' : 'unknown'
}

type Observation = { key: string; issue?: string } & (
  | { status: 'unknown' | 'retired' }
  | { status: 'observed'; snapshot: Agent; previous: Agent | null | undefined }
)

/** Inspect just the saved recipient, including a Session with no open view. Never starts or sends. */
export function useGoalRecipientStatus(handoff: GoalCloseoutHandoff, pending: boolean) {
  const active = useWorkbenchPresentationActive()
  const { hostId, agentSessionId, operationId, delivery } = handoff
  const session = useAppStore(state => recoveryPresentation(state.sessions, hostId, agentSessionId))
  const disconnected = session?.status.state === 'disconnected'
  const key = JSON.stringify([hostId, agentSessionId, operationId, delivery, session?.control.run.runId])
  const [read, setRead] = useState<Observation>()
  const [revision, refresh] = useState(0)
  useEffect(() => {
    if (!active || pending || disconnected) return
    const previous = recoveryPresentation(useAppStore.getState().sessions, hostId, agentSessionId)
    let current = true
    async function inspect(): Promise<Observation> {
      const original = await api.sessions.creation(hostId, agentSessionId)
      if (!current || original.agentSessionId !== agentSessionId) return { key, status: 'unknown' }
      if (original.kind === 'retired-agent') return { key, status: 'retired' }
      if (original.kind !== 'agent') return { key, status: 'unknown' }
      const observed = await api.sessions.refresh({ kind: 'agent', hostId, agentSessionId, run: original.run })
      const target = observed.control
      if (observed.kind !== 'agent' || target.kind !== 'agent' || target.hostId !== hostId ||
          target.agentSessionId !== agentSessionId || target.run.runId !== original.run.runId) return { key, status: 'unknown' }
      return { key, status: 'observed', snapshot: observed, previous }
    }
    void inspect().then(value => { if (current) setRead(value) }, error => {
      if (current) setRead({ key, status: 'unknown', issue: error instanceof Error ? error.message : String(error) })
    })
    return () => { current = false }
  }, [active, key, hostId, agentSessionId, pending, revision, disconnected])
  const observed = read?.key === key ? read : undefined
  // Same-Run events can change activity or a pending question without changing the process label.
  const snapshot = observed?.status === 'observed' && session && session !== observed.previous &&
    session.control.run.runId === observed.snapshot.control.run.runId && session.agentSessionUpdatedAt >= observed.snapshot.agentSessionUpdatedAt
    ? session : observed?.status === 'observed' ? observed.snapshot : undefined
  const now = Date.now()
  const activity = snapshot && observeAgentSession(snapshot, now)
  const status = disconnected ? 'offline' : observed?.status !== 'observed' ? observed?.status ?? 'checking'
    : snapshot && activity ? recipientStatus(snapshot, activity) : 'unknown'
  // A conversation with no open view has no Store clock. Expire its evidence locally, without polling Core.
  const expires = active && !pending && status === 'busy' && snapshot && activity ? agentStatusRefreshAt(snapshot, now, activity) : Infinity
  const [, expire] = useReducer(value => value + 1, 0)
  useEffect(() => {
    if (!Number.isFinite(expires)) return
    const timer = window.setTimeout(expire, Math.max(1, expires - Date.now()))
    return () => window.clearTimeout(timer)
  }, [expires])
  return { status, issue: observed?.issue, refresh: () => refresh(value => value + 1) } as const
}

import { useEffect, useState } from 'react'
import type { GoalCloseoutHandoff } from '@agentmux/demand/goals'
import type { SessionSnapshot } from '../../../shared/contracts'
import { useAppStore } from '../store'
import { api } from './api'
import { recoveryPresentation } from './session-presentation'
import { useWorkbenchPresentationActive } from './workbench-presentation'

function recipientStatus(session: SessionSnapshot) {
  if (session.status.state === 'disconnected') return 'offline'
  if (session.runUnobserved) return 'unknown'
  if (session.processState === 'exited') return 'exited'
  if (session.processState === 'interrupted') return 'interrupted'
  switch (session.status.state) {
    case 'working': return 'busy'
    case 'waiting': return 'waiting'
    case 'blocked': case 'error': return 'blocked'
    case 'starting': return 'starting'
    case 'running': case 'done': return 'online'
    default: return 'unknown'
  }
}

type Observation = { key: string; status: ReturnType<typeof recipientStatus> | 'retired'; issue?: string }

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
    if (!active || pending) return
    let current = true
    async function inspect(): Promise<Observation> {
      const original = await api.sessions.creation(hostId, agentSessionId)
      if (original.agentSessionId !== agentSessionId) return { key, status: 'unknown' }
      if (original.kind === 'retired-agent') return { key, status: 'retired' }
      if (original.kind !== 'agent') return { key, status: 'unknown' }
      const observed = await api.sessions.refresh({ kind: 'agent', hostId, agentSessionId, run: original.run })
      const target = observed.control
      if (observed.kind !== 'agent' || target.kind !== 'agent' || target.hostId !== hostId ||
          target.agentSessionId !== agentSessionId || target.run.runId !== original.run.runId) return { key, status: 'unknown' }
      return { key, status: recipientStatus(observed) }
    }
    void inspect().then(value => { if (current) setRead(value) }, error => {
      if (current) setRead({ key, status: 'unknown', issue: error instanceof Error ? error.message : String(error) })
    })
    return () => { current = false }
  }, [active, key, hostId, agentSessionId, pending, revision, session?.processState, session?.status.state])
  const observed = read?.key === key ? read : undefined
  return { status: disconnected ? 'offline' : observed?.status ?? 'checking', issue: observed?.issue, refresh: () => refresh(value => value + 1) } as const
}

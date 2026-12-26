import { goalText } from './goal-text'
import { useShallow } from 'zustand/react/shallow'
import { useMemo } from 'react'
import { demandAgentReferenceLabel, type DemandAgentReference } from '@agentmux/demand/relations'
import { useAppStore, currentCoreSpatialGraph } from '../store'
import { readGoalDiscussionBinding, resolveGoalDiscussionBinding } from '@agentmux/host/goal-discussion-bindings'
import type { AgentMuxSpatialGraph } from '@agentmux/core/spatial-graph'
import { agentDisplayName } from './workbench-tabs'
import { firstPromptFromTimeline } from '@agentmux/client-ui/display-name'
import { agentSessionPresentationIndex, createFirstPromptSelector, sessionPresentationById } from './session-presentation'
import type { GoalDiscussionTaskMode } from './goal-discussion-request'
import { demandPatrolScope, type DemandPatrol } from '@agentmux/demand/goal-patrol'
import { demandResponsibilityScope } from '@agentmux/demand/responsibility'
import type { DemandRecord } from './global-demand-board'

/** A candidate for an explicit first binding, never the old operation's destination. */
export function goalRequestFirstDestination(goal: DemandRecord, original: DemandPatrol | undefined) {
  const manager = goal.responsibility?.supervisor
  if (!original || original.attempts.length || original.report || !original.supervisorAgentSessionId ||
    original.supervisorAgentSessionId !== goal.supervisorSessionId || !manager?.agentSessionId || manager.agentSessionId !== original.supervisorAgentSessionId ||
    !manager.hostId || !manager.runId || ['ended', 'unknown', 'missing'].includes(manager.state)) return null
  const scope = { ...goal, supervisorSessionId: goal.supervisorSessionId, assigneeSessionIds: goal.assigneeSessionIds ?? [] }
  const currentScope = original.purpose === 'plan' ? demandPatrolScope(scope, 'plan') : demandResponsibilityScope(scope)
  if (original.expectedScope !== currentScope) return null
  return { agentSessionId: manager.agentSessionId, hostId: manager.hostId, runId: manager.runId }
}

type State = Pick<ReturnType<typeof useAppStore.getState>, 'demandPmoTabIds' | 'tabs' | 'layouts'>
/** Read the same dedicated workface used by the original discussion owner. Never substitute the Supervisor. */
export function goalDiscussionTarget(state: State, goalId: string, graph: AgentMuxSpatialGraph | null = currentCoreSpatialGraph()) {
  if (!graph) return { kind: 'unconfirmed' as const }
  try {
    const binding = readGoalDiscussionBinding(graph, goalId)
    if (!binding) return state.demandPmoTabIds[goalId] ? { kind: 'unconfirmed' as const } : { kind: 'new' as const }
    resolveGoalDiscussionBinding(graph, binding)
    const tab = state.tabs[binding.tabId], region = tab?.regions[binding.regionId]
    if (!tab || !region || region.kind !== binding.recipient.kind) return { kind: 'unconfirmed' as const }
    return { kind: 'existing' as const, tabId: binding.tabId, tab, region, recipient: binding.recipient }
  } catch { return { kind: 'unconfirmed' as const } }
}

export function useGoalDiscussionRecipient(goalId: string) {
  const data = useAppStore(useShallow(state => {
    const target = goalDiscussionTarget(state, goalId)
    const session = target.kind === 'existing' && target.region.kind === 'agent' ? sessionPresentationById(state.sessions).get(target.region.sessionId) : undefined
    const known = target.kind === 'existing' && target.recipient.kind === 'agent' && session?.kind === 'agent' && session.control.kind === 'agent' &&
      session.control.hostId === target.recipient.hostId && session.control.agentSessionId === target.recipient.agentSessionId
    const name = known ? agentDisplayName({ userName: state.agentNames[session.id], firstPrompt: firstPromptFromTimeline(state.timelines[session.id]), fallbackLabel: session.label, providerLabel: session.providerId }) : null
    return { kind: target.kind, name, launcher: target.kind === 'existing' && target.region.kind === 'launcher', outlined: Boolean(state.demands[goalId]?.alignment) }
  }))
  const recipient = data.name ?? goalText('the goal discussion', '目标讨论')
  return { kind: data.kind, name: data.name,
    openLabel: data.kind === 'new' ? goalText('Start goal discussion', '发起目标讨论') : data.name ? goalText(`Open discussion with ${data.name}`, `打开与 ${data.name} 的讨论`) : goalText('Open original discussion', '打开原讨论'),
    requestLabel: (mode: Exclude<GoalDiscussionTaskMode, 'plan'>) => mode === 'grounding' ? goalText(`Ask ${recipient} to check results`, `请${recipient}核验成果`) : data.name ? goalText(`${data.outlined ? 'Discuss changes' : 'Clarify goal'} with ${data.name}`, `与 ${data.name} ${data.outlined ? '讨论修改' : '澄清目标'}`) : data.outlined ? goalText('Discuss changes in goal discussion', '在目标讨论中商量修改') : goalText('Clarify goal in discussion', '在讨论中澄清目标'),
    description: data.kind === 'new' ? goalText('Starts a dedicated discussion in your primary Mote.', '在主 Mote 中发起专门讨论。') : data.name ? goalText('Sends to this goal’s dedicated discussion.', '发送到此目标的专门讨论。') : data.launcher ? goalText('The original discussion launcher is kept. Open it to choose an Agent; a request prepares this discussion.', '已保留原讨论入口。打开后可选择 Agent，也可发送请求来准备讨论。') : goalText('The original discussion Agent is not yet confirmed. Its identity and request are kept.', '尚未确认原讨论的 Agent，原身份和请求已保留。') }
}

/** Presentation for one exact canonical recipient; absence never selects a replacement. */
export function useGoalAgentPresentation(agentSessionId: DemandAgentReference | null | undefined, hostId?: string) {
  const select = useMemo(() => {
    type Sessions = ReturnType<typeof useAppStore.getState>['sessions']
    const read = (sessions: Sessions) => {
      if (typeof agentSessionId !== 'string' || !agentSessionId || !hostId) return null
      const matches = agentSessionPresentationIndex(sessions).forAgent(hostId, agentSessionId)
        .filter(session => session.hostId === hostId)
      const session = matches.length === 1 ? matches[0] : undefined
      return session ? { id: session.id, label: session.label, providerId: session.providerId, hostId,
        runId: session.control.run.runId, toolExecution: session.toolExecution ?? null,
        workPlacement: session.workPlacement, workspacePath: session.workspacePath } : null
    }
    // Only the immutable Session inventory can change the target. Prompt and name
    // revisions below remain independent of the inventory and of each other.
    let previous: Sessions | undefined, result: ReturnType<typeof read> = null
    return ({ sessions }: { sessions: Sessions }) => {
      if (sessions !== previous) { result = read(sessions); previous = sessions }
      return result
    }
  }, [agentSessionId, hostId])
  const presentation = useAppStore(useShallow(select))
  const userName = useAppStore(state => presentation ? state.agentNames[presentation.id] : undefined)
  const firstPrompt = useAppStore(useMemo(() => presentation ? createFirstPromptSelector(presentation.id) : () => null, [presentation?.id]))
  return { name: agentSessionId && typeof agentSessionId !== 'string' ? demandAgentReferenceLabel(agentSessionId) : presentation ? agentDisplayName({ userName, firstPrompt, fallbackLabel: presentation.label, providerLabel: presentation.providerId }) : null,
    hostId: presentation?.hostId ?? null, runId: presentation?.runId ?? null, toolExecution: presentation?.toolExecution ?? null, workPlacement: presentation?.workPlacement, workspacePath: presentation?.workspacePath }
}

export function useGoalAgentName(agentSessionId: string | null | undefined, hostId?: string): string | null {
  return useGoalAgentPresentation(agentSessionId, hostId).name
}

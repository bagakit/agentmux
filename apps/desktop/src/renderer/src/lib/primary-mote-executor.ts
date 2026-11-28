import { moteExecutorPriority, type MoteQuickDefaults } from '@agentmux/core/mote-preferences'
import { scratchTopicsForConfig } from './scratch-topic-snapshots'
import { PMO_TEAMS_TOPIC_ID, SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import type { useAppStore } from '../store'
import { createPmoTeamsTopicTargetSelector } from './pmo-teams-topic-floating'
import { sessionPresentationById } from './session-presentation'
import { topicIdForSession } from './workbench-tabs'
import { defaultExecutorChoice, executorsForHost } from './executors'
import type { ScratchTopicSnapshot } from '../../../shared/contracts'
import { useLauncherState } from './launcher-state'

const selectPrimaryTab = createPmoTeamsTopicTargetSelector({ open: false, preview: false, targetTopicId: PMO_TEAMS_TOPIC_ID })
type PrimaryMoteState = Pick<ReturnType<typeof useAppStore.getState>, 'config' | 'tabs' | 'layouts' | 'agentFocus' | 'sessions' | 'executorDetections'> & Partial<Pick<ReturnType<typeof useAppStore.getState>, 'scratchTopicSnapshots' | 'hostExecutorInventories'>>
export function moteHasAgent(state: Pick<PrimaryMoteState, 'tabs'>, topicId: string): boolean {
  return Object.values(state.tabs).some(tab => tab.workspaceId === SCRATCH_WORKSPACE_ID && tab.topicId === topicId &&
    Object.values(tab.regions).some(region => region.kind === 'agent'))
}

let knownTabs: PrimaryMoteState['tabs'] | undefined, hasBot = false
export function primaryMoteHasBot(state: Pick<PrimaryMoteState, 'tabs'>): boolean {
  if (state.tabs !== knownTabs) {
    knownTabs = state.tabs
    hasBot = moteHasAgent(state, PMO_TEAMS_TOPIC_ID)
  }
  return hasBot
}

export type PrimaryMoteExecutorChoice = { executorId?: string; issue?: string }

export function newMoteExecutorChoice(state: PrimaryMoteState, defaults?: MoteQuickDefaults,
  preference = useLauncherState.getState().executors[SCRATCH_WORKSPACE_ID]): PrimaryMoteExecutorChoice {
  const workspace = state.config?.workspaces.find(item => item.id === SCRATCH_WORKSPACE_ID)
  if (!workspace || !state.config) return {}
  const choices = executorsForHost(state.config, workspace.hostId, state.executorDetections, state.hostExecutorInventories?.[workspace.hostId])
    .filter(executor => executor.detection?.state !== 'missing')
  const configured = moteExecutorPriority(defaults ?? {})
  const order = configured.length ? configured : preference ? [preference] : []
  const executor = order.length ? order.map(id => choices.find(item => item.id === id)).find(Boolean) : defaultExecutorChoice(choices)
  if (executor) return { executorId: executor.id }
  return configured.length ? { issue: `Mote new-chat Agent ${configured.join(', ')} is unavailable or unconfirmed on Host ${workspace.hostId}. The saved configuration is kept.` } : {}
}

/** New-chat configuration belongs to the exact Mote file, independently of existing bots. */
export function primaryMoteExecutorChoice(state: PrimaryMoteState, savedExecutorId = useLauncherState.getState().executors[SCRATCH_WORKSPACE_ID], prepared?: ScratchTopicSnapshot): PrimaryMoteExecutorChoice {
  const workspace = state.config?.workspaces.find(item => item.id === SCRATCH_WORKSPACE_ID)
  if (!workspace) return {}
  const topic = prepared?.id === PMO_TEAMS_TOPIC_ID ? prepared : scratchTopicsForConfig(state.config, state.scratchTopicSnapshots)?.find(item => item.id === PMO_TEAMS_TOPIC_ID)
  if (topic?.quickMode?.status === 'unconfirmed') return { issue: topic.quickMode.message }
  const defaults = topic?.quickMode?.status === 'saved' ? topic.quickMode.defaults : undefined
  if (defaults?.executorId || !primaryMoteHasBot(state)) return newMoteExecutorChoice(state, defaults, savedExecutorId)
  const tabId = selectPrimaryTab(state)
  const tab = tabId ? state.tabs[tabId] : undefined
  if (tab?.workspaceId !== SCRATCH_WORKSPACE_ID || tab.topicId !== PMO_TEAMS_TOPIC_ID) return {}
  const region = tab.regions[tab.layout.activeRegionId]
  if (region?.kind !== 'agent') return {}
  const session = sessionPresentationById(state.sessions).get(region.sessionId)
  if (session?.kind !== 'agent' || topicIdForSession(state.config, session, scratchTopicsForConfig(state.config, state.scratchTopicSnapshots)) !== PMO_TEAMS_TOPIC_ID) return {}
  const executor = state.config?.executors[session.executorId]
  return executor?.providerId === session.providerId ? { executorId: session.executorId } : {}
}

/** Primitive projection for existing action selectors. */
export function primaryMoteExecutorId(state: PrimaryMoteState, savedExecutorId = useLauncherState.getState().executors[SCRATCH_WORKSPACE_ID]): string | undefined {
  return primaryMoteExecutorChoice(state, savedExecutorId).executorId
}

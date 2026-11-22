import type { ContinuousProgressLoop, ContinuousProgressTarget } from '@agentmux/core/continuous-progress-scheduler'
import type { ScheduleHistoryEntry } from '@agentmux/core/schedule-rpc'
import type { SessionSnapshot } from '../../../shared/contracts'
import type { useAppStore } from '../store'
import { executionFocusPresentation } from './focus-tab-projection'
import { scratchTopicsForConfig } from './scratch-topic-snapshots'
import { agentSessionPresentationIndex } from './session-presentation'
import { spatialCatalog } from './space-agent-control'
import type { WorkbenchProjectionSelection } from './workbench-projection'

export function matchesScheduleDiscussion(session: SessionSnapshot, target: ContinuousProgressTarget) {
  return session.kind === 'agent' && session.control.kind === 'agent' && session.hostId === target.hostId &&
    session.control.hostId === target.hostId && session.workspacePath === target.workspacePath &&
    session.providerId === target.providerId && session.control.agentSessionId === target.agentSessionId
}

export function locateScheduleDiscussion(state: ReturnType<typeof useAppStore.getState>, record: ContinuousProgressLoop,
  reference?: WorkbenchProjectionSelection | null, occurrence?: Pick<ScheduleHistoryEntry, 'agentSessionId'>) {
  const thread = record.moteWork?.kind === 'internal'
  const agentSessionId = !thread ? record.agentSessionId
    : occurrence ? occurrence.agentSessionId : record.lastMotePublication?.agentSessionId
  const candidates = agentSessionId ? agentSessionPresentationIndex(state.sessions).get(agentSessionId)?.filter(session => thread
    ? session.kind === 'agent' && session.control.kind === 'agent' && session.hostId === record.hostId &&
      session.control.hostId === record.hostId && session.workspacePath === record.workspacePath &&
      session.control.agentSessionId === agentSessionId
    : matchesScheduleDiscussion(session, record)) ?? [] : []
  if (candidates.length !== 1) return { issue: thread ? 'The original Thread is unavailable in this workface. Its occurrence is kept.'
    : 'The original discussion is unconfirmed in this workface. Its arrangement is kept.' }
  const sessionId = candidates[0]!.id
  const original = reference ? state.tabs[reference.tabId]?.regions[reference.regionId] : undefined
  const located = executionFocusPresentation({ sessionId, history: [],
    ...(reference && original?.kind === 'agent' && original.sessionId === sessionId ? { reference } : {}) },
    state.tabs, spatialCatalog(state, scratchTopicsForConfig(state.config, state.scratchTopicSnapshots) ?? []), () => {}, 'tab', agentSessionId)
  return { location: located.projection?.selection[0], issue: located.issue }
}

import type { ContinuousProgressLoop, ContinuousProgressTarget } from '@agentmux/core/continuous-progress-scheduler'
import type { ScheduleHistoryEntry } from '@agentmux/core/schedule-rpc'
import type { SessionSnapshot } from '../../../shared/contracts'
import type { useAppStore } from '../store'
import { executionFocusLocation } from './focus-tab-projection'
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
  return locateDiscussion(state, record, reference, agentSessionId, thread)
}

export function locateHookDiscussion(state: ReturnType<typeof useAppStore.getState>, hostId: string, workspacePath: string | undefined,
  agentSessionId: string, reference?: WorkbenchProjectionSelection | null) {
  if (!workspacePath) return { issue: 'The original Thread location is unavailable. Its occurrence is kept.' }
  return locateDiscussion(state, { hostId, workspacePath }, reference, agentSessionId, true)
}

function locateDiscussion(state: ReturnType<typeof useAppStore.getState>,
  record: ContinuousProgressLoop | Pick<ContinuousProgressLoop, 'hostId' | 'workspacePath'>,
  reference: WorkbenchProjectionSelection | null | undefined, agentSessionId: string | undefined, thread: boolean) {
  const candidates = agentSessionId ? agentSessionPresentationIndex(state.sessions).get(agentSessionId)?.filter(session => thread
    ? session.kind === 'agent' && session.control.kind === 'agent' && session.hostId === record.hostId &&
      session.control.hostId === record.hostId && session.workspacePath === record.workspacePath &&
      session.control.agentSessionId === agentSessionId
    : 'agentSessionId' in record && matchesScheduleDiscussion(session, record)) ?? [] : []
  if (candidates.length !== 1) return { issue: thread ? 'The original Thread is unavailable in this workface. Its occurrence is kept.'
    : 'The original discussion is unconfirmed in this workface. Its arrangement is kept.' }
  const sessionId = candidates[0]!.id
  const original = reference ? state.tabs[reference.tabId]?.regions[reference.regionId] : undefined
  const located = executionFocusLocation({ sessionId,
    ...(reference && original?.kind === 'agent' && original.sessionId === sessionId ? { reference } : {}) },
    state.tabs, spatialCatalog(state, scratchTopicsForConfig(state.config, state.scratchTopicSnapshots) ?? []), agentSessionId)
  return { location: located.reference, issue: located.issue }
}

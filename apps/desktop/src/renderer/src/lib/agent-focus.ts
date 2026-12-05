import type { ScratchTopicSnapshot, SessionSnapshot } from '../../../shared/contracts'
import { scratchTopicKind } from './scratch-topic-snapshots'
import type { WorkbenchProjectionSelection } from './workbench-projection'

export const MAX_EXECUTION_FOCUS_HISTORY = 12
export const MAX_EXECUTION_FOCUS_EVENTS = 2000
export const MAX_EXECUTION_FOCUS_HISTORY_BYTES = 512 * 1024

/** Display facts observed at this focus event, never live control or a second Session record. */
export type AgentFocusHistoryIdentity = {
  /** Original source identity of a scoped presentation; never a configured Host alias. */
  source?: { runtimeId: string | null; agentSessionId: string }
  name: string
  kind: SessionSnapshot['kind']
  providerId: string | null
  hostId: string
  workspacePath: string
  project?: { id: string; name: string }
  branch?: string
  topicId?: string
}

export type AgentFocusHistoryEntry = {
  sessionId: string
  focusedAt: number
  identity?: AgentFocusHistoryIdentity
}

export type AgentFocusContext = {
  execution: {
    sessionId: string | null
    history: AgentFocusHistoryEntry[]
    /** Last confirmed semantic Agent focus occurrence, not the current Work/Survey/Mote navigation target. */
    reference?: WorkbenchProjectionSelection
  }
  pmo: {
    sessionId: string | null
  }
}

export type AgentFocusLane = 'execution' | 'pmo'

export const EMPTY_AGENT_FOCUS: AgentFocusContext = {
  execution: { sessionId: null, history: [] },
  pmo: { sessionId: null }
}

export function executionFocusSessionId(context: AgentFocusContext): string | null {
  return context.execution.sessionId
}

export function executionFocusHistory(context: AgentFocusContext): readonly AgentFocusHistoryEntry[] {
  const seen = new Set<string>()
  return context.execution.history.filter(entry => {
    if (seen.has(entry.sessionId) || seen.size >= MAX_EXECUTION_FOCUS_HISTORY) return false
    seen.add(entry.sessionId)
    return true
  })
}

export function pmoFocusSessionId(context: AgentFocusContext): string | null {
  return context.pmo.sessionId
}

export function focusLaneForSession(
  topicId: string | null,
  topics: readonly ScratchTopicSnapshot[] | null | undefined
): AgentFocusLane | null {
  if (!topicId) return 'execution'
  const kind = scratchTopicKind(topicId, topics)
  return kind === 'mote' ? 'pmo' : kind === 'topic' ? 'execution' : null
}

// Only immutable observations and their owning lists are keys. A nonempty
// JSON array needs one separator per event plus one remaining bracket.
const observationUnits = new WeakMap<AgentFocusHistoryEntry, number>()
const historyUnits = new WeakMap<readonly AgentFocusHistoryEntry[], number>()
const eventBudget = MAX_EXECUTION_FOCUS_HISTORY_BYTES / 2 - 1

function measuredUnits(entry: AgentFocusHistoryEntry): number {
  const known = observationUnits.get(entry)
  if (known !== undefined) return known
  const units = JSON.stringify(entry).length + 1
  observationUnits.set(entry, units)
  return units
}

/** Restore or accept an unmeasured list once, retaining only complete events. */
function retainExecutionFocusHistory(history: readonly AgentFocusHistoryEntry[], limit = MAX_EXECUTION_FOCUS_EVENTS): AgentFocusHistoryEntry[] {
  const retained: AgentFocusHistoryEntry[] = []
  let units = 0
  for (const entry of history) {
    if (retained.length >= Math.min(limit, MAX_EXECUTION_FOCUS_EVENTS)) break
    const next = units + measuredUnits(entry)
    if (next > eventBudget) break
    retained.push(entry)
    units = next
  }
  historyUnits.set(retained, units)
  return retained
}

export function recordExecutionFocus(
  history: readonly AgentFocusHistoryEntry[],
  sessionId: string,
  focusedAt = Date.now(),
  limit = MAX_EXECUTION_FOCUS_EVENTS,
  identity?: AgentFocusHistoryIdentity
): AgentFocusHistoryEntry[] {
  if (!sessionId || limit < 1) return []
  const entry = { sessionId, focusedAt, ...(identity ? { identity } : {}) }
  const previous = historyUnits.get(history)
  if (previous === undefined) return retainExecutionFocusHistory([entry, ...history], limit)
  const incoming = measuredUnits(entry)
  if (incoming > eventBudget) return []
  let units = previous + incoming, keep = history.length
  const capacity = Math.min(limit, MAX_EXECUTION_FOCUS_EVENTS)
  while (keep >= capacity || units > eventBudget) units -= measuredUnits(history[--keep]!)
  const retained = history.slice(0, keep)
  retained.unshift(entry)
  historyUnits.set(retained, units)
  return retained
}

export function focusExecution(
  context: AgentFocusContext,
  sessionId: string | null,
  focusedAt = Date.now(),
  identity?: AgentFocusHistoryIdentity,
  reference?: WorkbenchProjectionSelection
): AgentFocusContext {
  if (sessionId === context.execution.sessionId) {
    const held = context.execution.reference
    if (!reference || held && held.displayWorkspaceId === reference.displayWorkspaceId && held.groupId === reference.groupId &&
      held.tabId === reference.tabId && held.regionId === reference.regionId) return context
    return { ...context, execution: { ...context.execution, reference } }
  }
  if (!sessionId) return {
    ...context,
    execution: { sessionId: null, history: context.execution.history }
  }
  return {
    ...context,
    execution: {
      sessionId,
      ...(reference ? { reference } : {}),
      history: recordExecutionFocus(context.execution.history, sessionId, focusedAt, MAX_EXECUTION_FOCUS_EVENTS, identity)
    }
  }
}

export function focusPmo(
  context: AgentFocusContext,
  sessionId: string | null
): AgentFocusContext {
  return { ...context, pmo: { sessionId } }
}

function restoreHistoryIdentity(candidate: unknown): AgentFocusHistoryIdentity | undefined {
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return undefined
  const value = candidate as Record<string, unknown>
  if (typeof value.name !== 'string' || (value.kind !== 'agent' && value.kind !== 'terminal')
    || (value.providerId !== null && typeof value.providerId !== 'string')
    || typeof value.hostId !== 'string' || typeof value.workspacePath !== 'string') return undefined
  const project = value.project && typeof value.project === 'object' && !Array.isArray(value.project)
    ? value.project as Record<string, unknown> : undefined
  return {
    name: value.name, kind: value.kind, providerId: value.providerId,
    ...(value.source && typeof value.source === 'object' && 'runtimeId' in value.source && 'agentSessionId' in value.source && (value.source.runtimeId === null || typeof value.source.runtimeId === 'string') && typeof value.source.agentSessionId === 'string' ? { source: { runtimeId: value.source.runtimeId, agentSessionId: value.source.agentSessionId } } : {}),
    hostId: value.hostId, workspacePath: value.workspacePath,
    ...(project && typeof project.id === 'string' && typeof project.name === 'string'
      ? { project: { id: project.id, name: project.name } } : {}),
    ...(typeof value.branch === 'string' ? { branch: value.branch } : {}),
    ...(typeof value.topicId === 'string' ? { topicId: value.topicId } : {})
  }
}

export function restoreAgentFocus(candidate: unknown): AgentFocusContext {
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return EMPTY_AGENT_FOCUS
  const value = candidate as Record<string, unknown>
  const execution = value.execution && typeof value.execution === 'object' && !Array.isArray(value.execution)
    ? value.execution as Record<string, unknown>
    : {}
  const pmo = value.pmo && typeof value.pmo === 'object' && !Array.isArray(value.pmo)
    ? value.pmo as Record<string, unknown>
    : {}
  const history = Array.isArray(execution.history)
    ? execution.history.flatMap((entry) => {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return []
        const value = entry as Record<string, unknown>
        const identity = restoreHistoryIdentity(value.identity)
        return typeof value.sessionId === 'string' && value.sessionId.length > 0 && Number.isSafeInteger(value.focusedAt) && (value.focusedAt as number) >= 0
          ? [{ sessionId: value.sessionId, focusedAt: value.focusedAt as number, ...(identity ? { identity } : {}) }]
          : []
      })
    : []
  const sessionId = typeof execution.sessionId === 'string' && execution.sessionId.length > 0
    ? execution.sessionId
    : null
  const pmoSessionId = typeof pmo.sessionId === 'string' && pmo.sessionId.length > 0
    ? pmo.sessionId
    : null
  const rawReference = execution.reference && typeof execution.reference === 'object' && !Array.isArray(execution.reference)
    ? execution.reference as Record<string, unknown> : null
  const reference = sessionId && rawReference && ['displayWorkspaceId', 'groupId', 'tabId', 'regionId']
    .every(key => typeof rawReference[key] === 'string' && rawReference[key].length > 0)
    ? { displayWorkspaceId: rawReference.displayWorkspaceId as string, groupId: rawReference.groupId as string,
        tabId: rawReference.tabId as string, regionId: rawReference.regionId as string } : null
  return {
    execution: {
      sessionId,
      ...(reference ? { reference } : {}),
      history: retainExecutionFocusHistory(history)
    },
    pmo: { sessionId: pmoSessionId }
  }
}

export function sanitizeAgentFocus(
  context: AgentFocusContext,
  sessions: readonly SessionSnapshot[],
  laneForSession: (session: SessionSnapshot) => AgentFocusLane | null
): AgentFocusContext {
  const byId = new Map(sessions.map((session) => [session.id, session]))
  const executionSession = context.execution.sessionId
    ? byId.get(context.execution.sessionId)
    : undefined
  const pmoSession = context.pmo.sessionId
    ? byId.get(context.pmo.sessionId)
    : undefined
  // Semantic focus is durable even without an open Tab or a live Session projection.
  // Only an observed incompatible lane can invalidate this original choice.
  const executionSessionId = executionSession && laneForSession(executionSession) === 'pmo'
    ? null
    : context.execution.sessionId
  return {
    execution: {
      sessionId: executionSessionId,
      ...(executionSessionId && context.execution.reference ? { reference: context.execution.reference } : {}),
      // Removing a current projection cannot erase an earlier execution focus fact.
      history: context.execution.history
    },
    pmo: {
      sessionId: pmoSession && laneForSession(pmoSession) === 'execution'
        ? null
        : context.pmo.sessionId
    }
  }
}

export function executionFocusContextText(
  context: AgentFocusContext,
  sessions: readonly SessionSnapshot[],
  labelForSession: (session: SessionSnapshot) => string = (session) => session.label
): string {
  const byId = new Map(sessions.map((session) => [session.id, session]))
  const entries = executionFocusHistory(context).flatMap((entry) => {
    const source = entry.identity?.source
    if (source) return [`- ${context.execution.sessionId === entry.sessionId ? '[current] ' : ''}${entry.identity!.name} (${source.agentSessionId}) · ${entry.identity!.workspacePath} · Original Runtime: ${source.runtimeId ?? 'unconfirmed'} · Current activity unobserved`]
    const session = byId.get(entry.sessionId)
    return session ? [`- ${context.execution.sessionId === session.id ? '[current] ' : ''}${labelForSession(session)} (${session.id}) · ${session.workspacePath} · ${session.status.state}`] : []
  })
  return [
    'Read-only execution Agent context (this is not PMO context):',
    entries.length > 0 ? entries.join('\n') : '- No execution Agent focus history is available.'
  ].join('\n')
}

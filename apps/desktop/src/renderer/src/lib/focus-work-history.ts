import type { AgentFocusHistoryIdentity } from './agent-focus'
import type { AgentTimelineItem, AgentTimelineSnapshot, AgentWorkHistoryProjection } from '@agentmux/core'
import { projectAgentWorkHistory } from '@agentmux/core/timeline'
import type { FocusTimeWindow } from './focus-time-window'
import { timePosition } from './timeline-scale'

export const EMPTY_FOCUS_WORK_ITEMS: readonly AgentTimelineItem[] = []
export const MAX_FOCUS_WORK_RECORDS = 200
export type FocusWorkFacts = {
  items: readonly AgentTimelineItem[]
  identity?: AgentFocusHistoryIdentity | undefined
  /** Per-record Context identity observed in this mounted holder, never a claim
   * about an unobserved historical project's ownership. Bounded by items. */
  identities?: ReadonlyMap<string, AgentFocusHistoryIdentity | undefined>
  trimmed: boolean
  error: string | null
}
export type FocusWorkInterval = AgentWorkHistoryProjection['segments'][number]

/** Only typed semantic facts determine this leaf's subscription. Normalization
 * may clone the old items on a tool update; reference equality is not evidence. */
export function sameFocusWorkItems(a: readonly AgentTimelineItem[], b: readonly AgentTimelineItem[]): boolean {
  return a.length === b.length && a.every((item, index) => {
    const other = b[index]!, left = item.activityState!, right = other.activityState!
    return item.id === other.id && item.agentSessionId === other.agentSessionId && item.createdAt === other.createdAt
      && left.run.runId === right.run.runId && left.previousObservationId === right.previousObservationId
      && ('state' in left ? 'state' in right && left.state === right.state && left.stateEnteredAt === right.stateEnteredAt
        : 'boundary' in right && left.boundary === right.boundary)
  })
}
export function createFocusWorkSelector(sessionId: string) {
  let retained = EMPTY_FOCUS_WORK_ITEMS
  let sourceItems: readonly AgentTimelineItem[] | undefined
  let revision: number | undefined
  return (state: { timelines: Record<string, AgentTimelineSnapshot> }) => {
    const timeline = state.timelines[sessionId]
    // Preview appends in place; a snapshot refresh may replace an equal revision.
    if (timeline?.items === sourceItems && timeline?.revision === revision) return retained
    sourceItems = timeline?.items
    revision = timeline?.revision
    const items = sourceItems?.filter(item => item.activityState !== undefined) ?? EMPTY_FOCUS_WORK_ITEMS
    if (!sameFocusWorkItems(retained, items)) retained = items
    return retained
  }
}
/** Bound one source before the shared budget evicts whole partitions.
 * Keep the original predecessor IDs so Core can still report a missing start. */
export function mergeFocusWorkItems(before: FocusWorkFacts | null, incoming: readonly AgentTimelineItem[]): Pick<FocusWorkFacts, 'items' | 'trimmed'> {
  if (before && sameFocusWorkItems(before.items, incoming)) return before
  const byId = new Map(before?.items.map(item => [item.id, item]))
  for (const item of incoming) byId.set(item.id, item)
  const ordered = [...byId.values()].sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
  const overflow = ordered.length > MAX_FOCUS_WORK_RECORDS
  const items = overflow ? ordered.slice(-MAX_FOCUS_WORK_RECORDS) : ordered
  const trimmed = overflow || before?.trimmed === true
  return before && before.trimmed === trimmed && sameFocusWorkItems(before.items, items) ? before : { items, trimmed }
}
/** The bounded reading window owns past coverage, not the current Session's
 * state. Only Core's validated current tail can supplement that window. */
export function projectFocusWorkHistory(
  retained: readonly AgentTimelineItem[],
  canonical: readonly AgentTimelineItem[],
  options: Parameters<typeof projectAgentWorkHistory>[1]
): AgentWorkHistoryProjection {
  const history = projectAgentWorkHistory(retained, options)
  if (!options?.current?.available || sameFocusWorkItems(retained, canonical)) return history
  const current = projectAgentWorkHistory(canonical, options).segments.find(segment => segment.end === 'current')
  if (!current) return history
  // Replace the same interval's incomplete retained point, keeping every other
  // historical interval and its coverage. No extra raw history is retained.
  return { ...history, segments: [...history.segments.filter(segment =>
    segment.run.runId !== current.run.runId || segment.startAt !== current.startAt), current] }
}
/** Unknown ends are a point at the last known observation, never a band to Now. */
export function focusWorkThrough(segment: FocusWorkInterval, now: number) {
  return segment.end === 'current' ? now : segment.endAt ?? segment.startAt
}

export function clipFocusWorkInterval(segment: FocusWorkInterval, window: FocusTimeWindow, now: number) {
  const through = focusWorkThrough(segment, now)
  if (segment.startAt > Math.min(now, window.end) || through < window.start) return null
  const left = timePosition(Math.max(window.start, segment.startAt), window)
  const right = timePosition(Math.min(window.end, through), window)
  return { left, width: Math.max(0, right - left), through }
}

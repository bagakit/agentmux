import { AgentMuxError } from './errors.js'
import type { AgentTimelineItem, AgentTimelineItemKind, AgentTimelineMutation } from './types.js'

export const MAX_TIMELINE_ITEMS_PER_WINDOW = 200
export const TIMELINE_ACTIVITY_STATE_KIND = 'lifecycle'

const kindMembers: Record<AgentTimelineItemKind, true> = {
  system_message: true,
  user_message: true,
  assistant_message: true,
  tool_call: true,
  permission: true,
  lifecycle: true
}
export const timelineItemKinds = Object.keys(kindMembers) as readonly AgentTimelineItemKind[]

function sameItemSemantics(left: AgentTimelineItem, right: AgentTimelineItem): boolean {
  const { createdAt: _leftCreatedAt, updatedAt: _leftUpdatedAt, ...leftSemantics } = left
  const { createdAt: _rightCreatedAt, updatedAt: _rightUpdatedAt, ...rightSemantics } = right
  return JSON.stringify(leftSemantics) === JSON.stringify(rightSemantics)
}

// Inputs and activity share one ordered durable history, but cannot evict each other.
export function retainTimelineWindows<T extends Pick<AgentTimelineItem, 'activityState' | 'kind'>>(items: T[]): T[] {
  let inputs = 0
  let activity = 0
  let states = 0
  const retained: T[] = []
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]!
    const count = item.activityState ? ++states : item.kind === 'user_message' ? ++inputs : ++activity
    if (count <= MAX_TIMELINE_ITEMS_PER_WINDOW) retained.push(item)
  }
  return retained.reverse()
}

function mutationIndex(items: AgentTimelineItem[], mutation: AgentTimelineMutation): number {
  const id = mutation.type === 'update' ? mutation.itemId : mutation.item.id
  return items.findIndex(item => item.id === id)
}

/** Internal: callers normalize the owned items and mutation before applying them. */
export function applyNormalizedTimelineMutation(items: AgentTimelineItem[], mutation: AgentTimelineMutation): AgentTimelineItem[] {
  return applyAt(items, mutation, mutationIndex(items, mutation))
}

/** Only a delta reader needs the preimage. Use the reducer's own lookup. */
export function applyNormalizedTimelineDelta(items: AgentTimelineItem[], mutation: AgentTimelineMutation) {
  const index = mutationIndex(items, mutation)
  return { previous: items[index], items: applyAt(items, mutation, index) }
}

function applyAt(items: AgentTimelineItem[], mutation: AgentTimelineMutation, index: number): AgentTimelineItem[] {
  if (mutation.type === 'append') {
    const existing = items[index]
    if (existing) {
      if (sameItemSemantics(existing, mutation.item)) return items
      throw new AgentMuxError('Timeline item identity conflicts with existing content.', 'AGENT_TIMELINE_ID_CONFLICT')
    }
    return retainTimelineWindows([...items, structuredClone(mutation.item)])
  }
  if (mutation.type === 'upsert') {
    if (index < 0) {
      // A settled event whose earlier observation was evicted still supplies a complete item.
      return retainTimelineWindows([...items, structuredClone(mutation.item)])
    }
    const previous = items[index]!
    // Older Hook observations must not revert a completed item or fail the whole Hook.
    if (mutation.item.updatedAt < previous.updatedAt) return items
    const next: AgentTimelineItem = { ...structuredClone(mutation.item), createdAt: previous.createdAt }
    if (sameItemSemantics(previous, next)) return items
    const updated = [...items]
    updated[index] = next
    return retainTimelineWindows(updated)
  }
  if (index < 0) {
    throw new AgentMuxError('Timeline update target is unavailable.', 'UNKNOWN_AGENT_TIMELINE_ITEM')
  }
  const previous = items[index]!
  if (mutation.updatedAt < previous.updatedAt) {
    throw new AgentMuxError('Timeline update is stale.', 'STALE_AGENT_TIMELINE_ITEM')
  }
  if (previous.inputOrigin && mutation.content !== undefined && mutation.content !== previous.content)
    throw new AgentMuxError('The original saved input content is immutable.', 'AGENT_TIMELINE_ID_CONFLICT')
  // An ordinary content update does not carry the original userContent writer's fact.
  const { declaredTrigger: _declaredTrigger, publicContent: _publicContent, questionReply: _questionReply, inputRef: _inputRef,
    inputOrigin: _inputOrigin, inputSubmission: _inputSubmission, ...unqualified } = previous
  const next: AgentTimelineItem = {
    ...(mutation.content === undefined || previous.inputOrigin ? previous : unqualified),
    updatedAt: mutation.updatedAt,
    ...(mutation.status === undefined ? {} : { status: mutation.status }),
    ...(mutation.title === undefined ? {} : { title: mutation.title }),
    ...(mutation.content === undefined ? {} : { content: mutation.content }),
    ...(mutation.toolName === undefined ? {} : { toolName: mutation.toolName }),
    ...(mutation.toolInput === undefined ? {} : { toolInput: mutation.toolInput }),
    ...(mutation.toolOutput === undefined ? {} : { toolOutput: mutation.toolOutput }),
    ...(mutation.eventName === undefined ? {} : { eventName: mutation.eventName })
  }
  if (sameItemSemantics(previous, next)) return items
  const updated = [...items]
  updated[index] = next
  return updated
}

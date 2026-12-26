import { admitAgentTimelineAppendPreview, admitAgentTimelineEvent, capturedTimelineExcerpt as excerpt, retainAgentTimelineWindows,
  type AgentTimelineAppendPreview } from '@agentmux/core/timeline'
import { splitPastedImageReferences } from '@agentmux/core/pasted-images'
import { canSummarizeCapturedItem, conversationReadingBody } from '@agentmux/client-ui/conversation-recap'
import { conversationRevision } from '@agentmux/core/conversation'
import { projectAgentTimelineTimes } from '@agentmux/core/agent-time'
import { directoryPromptText } from '@agentmux/core/session-directory'
import { stepTitle } from '@agentmux/client-ui/activity-step-summary'
import type { AgentTimelineItem, DesktopAgentTimelineSnapshot as AgentTimelineSnapshot, RuntimeEvent, SessionSnapshot } from '../../../shared/contracts'

type CapturedEvent = Extract<RuntimeEvent['event'], { type: 'agent-timeline' }>
type DisplayItem = AgentTimelineItem & {
  displayExcerpt?: string; displayReading?: string; displayPrompt?: string; savedInput?: true
  displayRunId?: string; displayHasImage?: true; displaySkipClip?: true
}

/** Preserve only presentation hints across compaction, never an upload or input key. */
export function capturedClipHints(item: DisplayItem) {
  const runId = item.inputRef?.expectedRun.runId ?? item.displayRunId
  return {
    ...(runId ? { displayRunId: runId } : {}),
    ...(item.inputImages?.length || item.displayHasImage ? { displayHasImage: true as const } : {}),
    ...(item.displaySkipClip || item.declaredTrigger || (item.inputRef && item.inputRef.agentSessionId !== item.agentSessionId)
      ? { displaySkipClip: true as const } : {})
  }
}

/** Compare and display compact observations without offering them as original bodies. */
export type CapturedTimelinePresentation = Omit<AgentTimelineSnapshot, 'items'> & { bodyAvailable?: false; items: DisplayItem[] }

export function timelineBelongsToHost(timeline: AgentTimelineSnapshot, hostId: string) {
  return timeline.routeHostId === undefined
    ? timeline.sourceHostId === undefined || timeline.sourceHostId === hostId
    : timeline.routeHostId === hostId && timeline.sourceHostId === 'local'
}

export function originalTimelineTimes({ control, taskHistoryRunId }: Extract<SessionSnapshot, { kind: 'agent' }>, timeline: AgentTimelineSnapshot, now: number) {
  const target = { ...control, ...(taskHistoryRunId && { taskHistoryRunId }) }
  if (timeline.routeHostId === control.hostId && timeline.sourceHostId === 'local') target.hostId = timeline.sourceHostId
  return projectAgentTimelineTimes(target, timeline, undefined, now)
}

/** Use the same bounded text for a clip and for a name derived from its prompt. */
export function focusClipText(body: string) {
  const prefix = body.slice(0, 16384)
  if (!prefix.includes('/.agentmux/pasted/')) return body
  return splitPastedImageReferences(prefix).flatMap(part => part.kind === 'text' ? [part.text] : []).join(' ').trim()
}

function compactItem(item: AgentTimelineItem, root: string): DisplayItem {
  const { id, agentSessionId, kind, status, source, createdAt, updatedAt, activityState, turnOutcome,
    authorHuman, authorAgentSessionId, authorExternal, contentEligibility, publicContent, a2aNotificationId, inputOrigin } = item
  const title = kind === 'tool_call' ? stepTitle(item.title, item.toolName, item.toolInput, root) : excerpt(item.title)!
  const displayExcerpt = canSummarizeCapturedItem(item) && (kind === 'assistant_message' || kind === 'user_message' || a2aNotificationId)
    ? excerpt(item.content) : undefined
  const displayPrompt = kind === 'user_message' ? excerpt(directoryPromptText(item) ?? undefined) : undefined
  // Only a truncated record loses the end of a wrapper or a pasted path.
  // Keep the ordinary excerpt intact for consumers that need the source.
  const body = displayExcerpt && item.content && displayExcerpt !== item.content && !a2aNotificationId
    ? focusClipText(conversationReadingBody(item.content)) : undefined
  const displayReading = body !== item.content ? excerpt(body) : undefined
  return { id, agentSessionId, kind, status, source, createdAt, updatedAt, title,
    ...(activityState ? { activityState } : {}),
    ...(turnOutcome ? { turnOutcome } : {}),
    ...(authorHuman ? { authorHuman } : {}),
    ...(authorAgentSessionId ? { authorAgentSessionId } : {}),
    ...(authorExternal ? { authorExternal } : {}),
    ...(contentEligibility ? { contentEligibility } : {}),
    ...(publicContent ? { publicContent } : {}),
    ...(a2aNotificationId ? { a2aNotificationId } : {}),
    ...(inputOrigin ? { savedInput: true } : {}),
    ...(kind === 'user_message' ? capturedClipHints(item) : {}),
    ...(displayExcerpt ? { displayExcerpt } : {}),
    ...(displayReading !== undefined && displayReading !== displayExcerpt ? { displayReading } : {}),
    ...(displayPrompt ? { displayPrompt } : {}) }
}

export function compactCapturedTimeline<T extends CapturedTimelinePresentation>(full: T, root: string): T {
  return full.bodyAvailable === false ? full : { ...full, bodyAvailable: false, items: full.items.map(item => compactItem(item, root)) }
}

/** Text here is a compact display projection. Never use it for Copy, History or input. */
export function timelineSummaryItems(timeline: CapturedTimelinePresentation | undefined): AgentTimelineItem[] | undefined {
  if (!timeline) return
  const items = timeline.items.every(canSummarizeCapturedItem) ? timeline.items : timeline.items.filter(canSummarizeCapturedItem)
  if (timeline.bodyAvailable !== false) return items
  return items.map(item => item.displayExcerpt === undefined ? item : { ...item, content: item.displayExcerpt })
}

export function applyCapturedTimelineAppendPreview(snapshot: CapturedTimelinePresentation, event: AgentTimelineAppendPreview,
  wantsBody: boolean): { snapshot: CapturedTimelinePresentation; gap: boolean; inputsChanged: boolean } {
  const delta = admitAgentTimelineAppendPreview(snapshot, event)
  if (delta.kind !== 'committed' || wantsBody) return { snapshot, inputsChanged: false, gap: delta.kind !== 'stale' }
  return capturedProjection(snapshot, event, delta, retainAgentTimelineWindows([...snapshot.items, event.item]), false)
}

export function applyCapturedTimelinePresentation(snapshot: CapturedTimelinePresentation,
  event: CapturedEvent, root: string): { snapshot: CapturedTimelinePresentation; gap: boolean; inputsChanged: boolean } {
  const delta = admitAgentTimelineEvent(snapshot, event)
  if (delta.kind !== 'committed') return { snapshot, inputsChanged: false, gap: delta.kind === 'gap' }
  const { mutation, position, stream } = delta
  const items = snapshot.items.slice()
  const index = items.findIndex(item => item.id === position.id)
  const prior = items[index]
  if (mutation.type === 'update') {
    if (!prior || prior.updatedAt > mutation.updatedAt) return { snapshot, inputsChanged: false, gap: true }
    const { displayExcerpt, displayReading, displayPrompt, publicContent, savedInput, ...fields } = prior
    const content = savedInput ? undefined : mutation.content
    const presentation = compactItem({ ...fields, title: mutation.title ?? fields.title,
      updatedAt: mutation.updatedAt, status: mutation.status ?? fields.status,
      ...(content !== undefined ? { content } : publicContent ? { publicContent } : {}),
      ...(mutation.toolName !== undefined ? { toolName: mutation.toolName } : {}),
      ...(mutation.toolInput !== undefined ? { toolInput: mutation.toolInput } : {}) }, root)
    items[index] = content === undefined ? { ...presentation, ...(savedInput ? { savedInput } : {}),
      ...(displayExcerpt !== undefined ? { displayExcerpt } : {}), ...(displayReading !== undefined ? { displayReading } : {}),
      ...(displayPrompt !== undefined ? { displayPrompt } : {}) } : presentation
  } else {
    if (prior && prior.updatedAt > mutation.item.updatedAt) return { snapshot, inputsChanged: false, gap: true }
    const original = prior && mutation.type === 'upsert' ? { ...mutation.item, createdAt: prior.createdAt } : mutation.item
    if (conversationRevision(original) !== position.revision) return { snapshot, inputsChanged: false, gap: true }
    const item = compactItem(original, root)
    if (index === -1) items.push(item)
    else items[index] = item
  }
  return capturedProjection(snapshot, event, { position, stream, sourceHostId: delta.sourceHostId },
    mutation.type === 'update' ? items : retainAgentTimelineWindows(items),
    prior?.kind === 'user_message' || mutation.type !== 'update' && mutation.item.kind === 'user_message')
}

function capturedProjection(snapshot: CapturedTimelinePresentation, event: CapturedEvent | AgentTimelineAppendPreview,
  { stream, position, sourceHostId }: { stream: NonNullable<AgentTimelineSnapshot['stream']>;
    position: NonNullable<AgentTimelineSnapshot['stream']>['positions'][number]; sourceHostId: string }, retained: DisplayItem[], inputsChanged: boolean) {
  const held = new Set(retained.map(item => item.id))
  const positions = stream.positions.filter(row => row.id !== position.id && held.has(row.id))
  positions.push(position)
  return { inputsChanged, snapshot: { agentSessionId: snapshot.agentSessionId, sourceHostId, revision: event.revision,
    bodyAvailable: false as const, items: retained, stream: { ...stream, positions } }, gap: false }
}

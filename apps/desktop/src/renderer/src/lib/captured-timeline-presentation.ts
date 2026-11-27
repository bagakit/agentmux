import { admitAgentTimelineEvent, retainAgentTimelineWindows } from '@agentmux/core/timeline'
import { conversationRevision } from '@agentmux/core/conversation'
import { directoryPromptText } from '@agentmux/core/session-directory'
import { stepTitle } from '@agentmux/client-ui/activity-step-summary'
import type { AgentTimelineItem, AgentTimelineSnapshot, RuntimeEvent } from '../../../shared/contracts'

const EXCERPT_LIMIT = 800
type CapturedEvent = Extract<RuntimeEvent['event'], { type: 'agent-timeline' }>
type DisplayItem = AgentTimelineItem & { displayExcerpt?: string; displayPrompt?: string; savedInput?: true }

/** Compare and display compact observations without offering them as original bodies. */
export type CapturedTimelinePresentation = Omit<AgentTimelineSnapshot, 'items'> & { bodyAvailable?: false; items: DisplayItem[] }

function excerpt(value: string | undefined): string | undefined {
  if (value === undefined || value.length <= EXCERPT_LIMIT) return value
  // Copy the small prefix so a substring cannot keep the original buffer alive.
  const characters: string[] = []
  let length = 0
  for (const character of value) {
    length += character.length
    if (length >= EXCERPT_LIMIT) break
    characters.push(character)
  }
  return characters.join('').trimEnd() + '…'
}

function compactItem(item: AgentTimelineItem, root: string): DisplayItem {
  const { id, agentSessionId, kind, status, source, createdAt, updatedAt, activityState,
    authorHuman, authorAgentSessionId, authorExternal, contentEligibility, publicContent, a2aNotificationId, inputOrigin } = item
  const title = kind === 'tool_call' ? stepTitle(item.title, item.toolName, item.toolInput, root) : excerpt(item.title)!
  const displayExcerpt = kind === 'assistant_message' || kind === 'user_message' || a2aNotificationId ? excerpt(item.content) : undefined
  const displayPrompt = kind === 'user_message' ? excerpt(directoryPromptText(item) ?? undefined) : undefined
  return { id, agentSessionId, kind, status, source, createdAt, updatedAt, title,
    ...(activityState ? { activityState } : {}),
    ...(authorHuman ? { authorHuman } : {}),
    ...(authorAgentSessionId ? { authorAgentSessionId } : {}),
    ...(authorExternal ? { authorExternal } : {}),
    ...(contentEligibility ? { contentEligibility } : {}),
    ...(publicContent ? { publicContent } : {}),
    ...(a2aNotificationId ? { a2aNotificationId } : {}),
    ...(inputOrigin ? { savedInput: true } : {}),
    ...(displayExcerpt ? { displayExcerpt } : {}),
    ...(displayPrompt ? { displayPrompt } : {}) }
}

export function compactCapturedTimeline<T extends CapturedTimelinePresentation>(full: T, root: string): T {
  return full.bodyAvailable === false ? full : { ...full, bodyAvailable: false, items: full.items.map(item => compactItem(item, root)) }
}

/** Text here is a compact display projection. Never use it for Copy, History or input. */
export function timelineSummaryItems(timeline: CapturedTimelinePresentation | undefined): AgentTimelineItem[] | undefined {
  if (timeline?.bodyAvailable !== false) return timeline?.items
  return timeline.items.map(item => item.displayExcerpt === undefined ? item : { ...item, content: item.displayExcerpt })
}

export function applyCapturedTimelinePresentation(snapshot: CapturedTimelinePresentation,
  event: CapturedEvent, root: string): { snapshot: CapturedTimelinePresentation; gap: boolean } {
  const delta = admitAgentTimelineEvent(snapshot, event)
  if (delta.kind !== 'committed') return { snapshot, gap: delta.kind === 'gap' }
  const { mutation, position, stream } = delta
  const items = snapshot.items.slice()
  const index = items.findIndex(item => item.id === position.id)
  const prior = items[index]
  if (mutation.type === 'update') {
    if (!prior || prior.updatedAt > mutation.updatedAt) return { snapshot, gap: true }
    const { displayExcerpt, displayPrompt, publicContent, savedInput, ...fields } = prior
    const content = savedInput ? undefined : mutation.content
    const presentation = compactItem({ ...fields, title: mutation.title ?? fields.title,
      updatedAt: mutation.updatedAt, status: mutation.status ?? fields.status,
      ...(content !== undefined ? { content } : publicContent ? { publicContent } : {}),
      ...(mutation.toolName !== undefined ? { toolName: mutation.toolName } : {}),
      ...(mutation.toolInput !== undefined ? { toolInput: mutation.toolInput } : {}) }, root)
    items[index] = content === undefined ? { ...presentation, ...(savedInput ? { savedInput } : {}),
      ...(displayExcerpt !== undefined ? { displayExcerpt } : {}), ...(displayPrompt !== undefined ? { displayPrompt } : {}) } : presentation
  } else {
    if (prior && prior.updatedAt > mutation.item.updatedAt) return { snapshot, gap: true }
    const original = prior && mutation.type === 'upsert' ? { ...mutation.item, createdAt: prior.createdAt } : mutation.item
    if (conversationRevision(original) !== position.revision) return { snapshot, gap: true }
    const item = compactItem(original, root)
    if (index === -1) items.push(item)
    else items[index] = item
  }
  const retained = mutation.type === 'update' ? items : retainAgentTimelineWindows(items)
  const held = new Set(retained.map(item => item.id))
  const positions = stream.positions.filter(row => row.id !== position.id && held.has(row.id))
  positions.push(position)
  return { snapshot: { agentSessionId: snapshot.agentSessionId, sourceHostId: delta.sourceHostId, revision: event.revision,
    bodyAvailable: false, items: retained, stream: { ...stream, positions } }, gap: false }
}

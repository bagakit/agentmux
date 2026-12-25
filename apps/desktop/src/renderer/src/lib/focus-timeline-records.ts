import type { AgentSessionHistoryPage, AgentTimelineSnapshot } from '@agentmux/core'
import type { ConversationWindowSnapshot } from '@agentmux/core/conversation'
import type { ConversationRecord } from '@agentmux/client-ui/conversation-records'
import type { SessionHistoryReference } from '../../../shared/contracts'
import type { ConversationReadApi } from '../../../shared/conversation-read'
import type { AgentFocusHistoryIdentity } from './agent-focus'
import type { FocusContext } from './focus-context'
import { focusContextIdentityKey } from './focus-context-identity'
import { resolveFocusInputTrack, type FocusInputTrack, type FocusTimelineTrack } from './focus-history-timeline'
import { EMPTY_FOCUS_WORK_ITEMS, type FocusWorkFacts } from './focus-work-history'

export const EMPTY_FOCUS_MESSAGES: readonly ConversationRecord[] = []

/** A compact marker owns only captured addresses. Resolve the entire
 * group against the chosen reader, never by speaker, text or native ID. */
export function focusMarkerSelection(context: FocusContext, selected: ConversationRecord, records: readonly ConversationRecord[] = [selected]) {
  return { key: focusContextIdentityKey(context.hostId, context.id), session: selected.agentSessionId,
    runtimeId: context.access?.identity.runtimeId, selected: selected.rawId,
    targets: new Map(records.map(record => [record.rawId, record.recordedAt])) }
}

export function focusMarkerOriginals(selection: ReturnType<typeof focusMarkerSelection>, messages: readonly ConversationRecord[]) {
  const found = new Set<string>(), group: ConversationRecord[] = []
  let selected: ConversationRecord | undefined
  for (const record of messages) {
    if (record.role !== 'message' || record.agentSessionId !== selection.session) continue
    let matches = false
    for (const { original } of record.records ?? [record]) {
      if (original.kind !== 'captured' || original.item.agentSessionId !== selection.session ||
          selection.targets.get(original.item.id) !== original.item.createdAt) continue
      if (found.has(original.item.id)) return
      found.add(original.item.id)
      // The original can be one contribution to a merged record with a different public ID.
      if (original.item.id === selection.selected) selected = record
      matches = true
    }
    if (matches) group.push(record)
  }
  if (selected && found.size === selection.targets.size) return { selected, group }
}

/** One accepted immutable frame. Live and historical views share its records, status and actions. */
export type FocusTimelinePartition = {
  scope: string; reference: SessionHistoryReference | undefined
  port?: ConversationReadApi; runtimeId?: string | null | undefined; presentationReference?: SessionHistoryReference | undefined
  frame?: ConversationWindowSnapshot | undefined
  page: AgentSessionHistoryPage | null; timeline: AgentTimelineSnapshot | undefined; messages: readonly ConversationRecord[]
  work: (FocusWorkFacts & { tracks: ReadonlyMap<string, AgentFocusHistoryIdentity | undefined>; firstAt: number }) | null
  loading: boolean; error: string | null; observationError: string | null; held: boolean; frozen: boolean
  earlier?(): Promise<unknown>; refresh?(): Promise<void>
}
export function focusCaptureNotice(part: FocusTimelinePartition) {
  return part.observationError ?? (part.held ? 'The pinned original frame is retained. Close its preview to accept newer records.' : null)
}

export type PreviewOrigin = { scope: string; runtimeId: string | null | undefined; presentationReference: SessionHistoryReference }
export function originalRecipient(contexts: readonly FocusContext[], origin: PreviewOrigin, message: ConversationRecord) {
  const { hostId, agentSessionId } = origin.presentationReference
  return contexts.find(context => context.id === agentSessionId && context.hostId === hostId &&
    context.access?.identity.runtimeId === origin.runtimeId && (!context.access || context.access.identity.agentSessionId === message.agentSessionId))
}

type MessagePage = readonly ConversationRecord[]
type RoutedMessages = { pages: MessagePage[]; trackKey: string; messages: MessagePage; routes: ReadonlyMap<string, string> }

/** Sources sharing one presentation share the observed track. Preserve their
 * order and keep the first public record ID, including across source pages. */
function routeMessages(pages: MessagePage[], trackKey: string, prior?: RoutedMessages): RoutedMessages {
  if (prior?.trackKey === trackKey && pages.length === prior.pages.length && pages.every((page, i) => page === prior.pages[i])) return prior
  const routes = new Map<string, string>(), messages: ConversationRecord[] = []
  for (const page of pages) for (const message of page) {
    const id = message.id
    if (routes.has(id)) continue
    routes.set(id, trackKey)
    messages.push(message)
  }
  return { pages, messages, routes, trackKey }
}

type Source = {
  scope: string; runtimeId: string | null | undefined; reference: SessionHistoryReference; originalReference: SessionHistoryReference
  messages: MessagePage; conversationRead: boolean; work: FocusTimelinePartition['work']
}

// Work observations are keyed by the displayed track. Two mounted
// Runtimes can each have a different conversation at local / the same ID.
export function focusQuestionSource(sources: readonly Source[], work: ReadonlyMap<string, FocusWorkFacts>, origin: PreviewOrigin) {
  const { hostId, agentSessionId } = origin.presentationReference
  const source = sources.find(page => page.conversationRead && page.scope === origin.scope && page.runtimeId === origin.runtimeId &&
    page.reference.hostId === hostId && page.reference.agentSessionId === agentSessionId)
  if (source) return { messages: source.messages, work: source.work ?? work.get(focusContextIdentityKey(hostId, agentSessionId)) }
}

export function focusPreviewOrigin(sources: readonly Source[], track: FocusTimelineTrack, message: ConversationRecord): PreviewOrigin | undefined {
  const hostId = track.current?.hostId ?? track.inputReference?.hostId ?? track.identity?.hostId
  const source = sources.find(item => item.conversationRead && item.reference.hostId === hostId &&
    item.reference.agentSessionId === track.sessionId && item.originalReference.agentSessionId === message.agentSessionId &&
    (!message.executionHostId || message.executionHostId === item.originalReference.hostId))
  return source && { scope: source.scope, runtimeId: source.runtimeId, presentationReference: source.reference }
}

type RecordedTrack = FocusInputTrack & {
  reference: SessionHistoryReference; messages: MessagePage; runtimeId: string | null | undefined; work: FocusTimelinePartition['work']
}

/** Reconcile accepted pages independently of the viewport. Reuse record arrays for untouched sources. */
export function createFocusTimelineRecords() {
  let prior = new Map<string, RoutedMessages>()
  return (partitions: ReadonlyMap<string, FocusTimelinePartition>, observations: ReadonlyMap<string, FocusInputTrack>) => {
    const sources: Source[] = []
    const workByReference = new Map<string, FocusWorkFacts>()
    const grouped = new Map<string, { reference: SessionHistoryReference; pages: MessagePage[] }>()
    for (const part of partitions.values()) {
      if (!part.reference || !(part.page || part.timeline || part.work)) continue
      const { scope, runtimeId, work, messages } = part
      const reference = part.presentationReference ?? part.reference
      const conversationRead = !!(part.page || part.timeline)
      sources.push({ scope, runtimeId, reference, originalReference: part.reference, messages, conversationRead, work })
      const key = focusContextIdentityKey(reference.hostId, reference.agentSessionId)
      const error = focusCaptureNotice(part)
      if (work) workByReference.set(key, work)
      else if (error && !workByReference.has(key)) workByReference.set(key, { items: EMPTY_FOCUS_WORK_ITEMS, trimmed: false, error })
      if (!conversationRead && !messages.length) continue
      const group = grouped.get(key)
      if (group) group.pages.push(messages)
      else grouped.set(key, { reference, pages: [messages] })
    }
    const next = new Map<string, RoutedMessages>()
    const readMessagesByReference = new Map<string, MessagePage>()
    const recordedMessageTracks = new Map<string, ReadonlyMap<string, string>>()
    for (const [key, { reference, pages }] of grouped) {
      const group = routeMessages(pages, resolveFocusInputTrack(observations, reference).key, prior.get(key))
      next.set(key, group)
      readMessagesByReference.set(key, group.messages)
      recordedMessageTracks.set(key, group.routes)
    }
    prior = next
    const result = new Map<string, RecordedTrack>()
    for (const source of sources) {
      const { reference, work } = source
      const remember = (key: string, identity: AgentFocusHistoryIdentity | undefined, messages?: MessagePage) => {
        const before = result.get(key)
        result.set(key, { sessionId: reference.agentSessionId, key, identity, reference,
          runtimeId: before?.messages.length ? before.runtimeId : source.runtimeId,
          messages: messages ?? before?.messages ?? EMPTY_FOCUS_MESSAGES, work: work ?? before?.work ?? null })
      }
      if (source.messages.length) {
        const { key, identity } = resolveFocusInputTrack(observations, reference)
        remember(key, identity, readMessagesByReference.get(focusContextIdentityKey(reference.hostId, reference.agentSessionId)))
      }
      if (work) for (const [key, identity] of work.tracks) remember(key, identity)
    }
    return { sources, readMessagesByReference, recordedMessageTracks, workByReference, messagesByTrack: result, readInputTracks: [...result.values()] }
  }
}

import { useCallback, useEffect, useMemo, useState } from 'react'
import { presentError } from '@agentmux/client-ui/error-presentation'
import type { HumanSource } from '@agentmux/core'
import { readHistory, type Message } from './inboxPages'
import { mergeMessages, messageTimeline } from './messageThreads'

type Cursor = { after: number; beforeAt: number }
type WindowScope = { source: HumanSource['source']; revision: string; refreshKey: number; first: Message | undefined }
type Lookup = { busy: boolean; error?: string }
type TopicPage = Lookup & { scope: WindowScope; topicId: string; cursor?: Cursor }
type Supplement = { scope: WindowScope; messages: Map<string, Message>; paged: Set<string> }
type References = Lookup & { scope: WindowScope; sequence: number; includeReply?: boolean; invalid?: boolean }

function earlier(a: Message, b: Message) {
  return a.at < b.at || a.at === b.at && a.sequence < b.sequence
}

// One graph drives the stream, quotes and thread counts. Replies outside the
// loaded interval belong to the thread only: never imply we read the gap.
function readingWindow(items: Message[], extra: Supplement | undefined, hasEarlier: boolean, anchored: boolean) {
  const first = items.at(-1)
  const last = items[0]
  const timeline = messageTimeline(items, extra?.messages)
  if (!extra || !first || !last) return { ...timeline, paged: timeline.byId }
  const paged = new Set(extra.paged)
  for (const row of items) paged.add(row.id)
  const rows = timeline.rows.filter(row => paged.has(row.id) &&
    !(hasEarlier && earlier(row, first)) && !(anchored && earlier(last, row)))
  return { ...timeline, rows, paged }
}

function useSavedReferences(scope: WindowScope, target: Message | undefined, missing: boolean, receive: (events: Message[]) => void) {
  const completed = useMemo(() => new Map<number, References>(), [scope])
  const [lookup, set] = useState<References>()
  const sequence = target?.sequence
  const current = lookup?.scope === scope && lookup.sequence === sequence ? lookup : undefined
  const start = !current && missing ? target : undefined
  useEffect(() => {
    if (sequence === undefined) return
    if (start) {
      set(completed.get(sequence) ?? { scope, sequence, busy: true, includeReply: start.truncated })
      return
    }
    if (!current?.busy) return
    let active = true
    function finish(result: References) {
      completed.set(result.sequence, result)
      set(result)
    }
    void readHistory({
      source: scope.source, recent: true, order: 'sent', bodies: true, referencesOf: sequence
    }, 'detailed').then(({ events }) => {
      if (!active) return
      const additions = current.includeReply ? events : events.filter(row => row.sequence !== sequence)
      if (additions.length) receive(additions)
      finish({ scope, sequence, busy: false })
    }, cause => {
      if (!active) return
      const invalid = cause?.code === 'INVALID_CONTROL_REQUEST'
      const error = invalid ? 'Could not verify this saved version.' : 'Could not read the parent message. ' + presentError(cause)
      finish({ ...current, busy: false, invalid, error })
    })
    return () => { active = false }
  }, [scope, sequence, start, current, completed, receive])
  return current && { ...current, retry: () => set({ ...current, busy: true }) }
}

export function useSavedTopic(item: HumanSource, items: Message[], hasEarlier: boolean, anchored: boolean,
  selected: string | undefined, refreshKey: number, refreshing: boolean) {
  const { adapterId, accountId, channelId } = item.source
  const first = items[0]
  const scope = useMemo(() => ({ source: { adapterId, accountId, channelId }, revision: item.revision, refreshKey, first }),
    [adapterId, accountId, channelId, item.revision, item.canReadRichHistory, refreshKey, first])
  const [loaded, remember] = useState<Supplement>()
  const receive = useCallback((events: Message[], fromPage = false) => {
    remember(previous => {
      const prior = previous?.scope === scope ? previous : undefined
      const messages = new Map(prior?.messages)
      mergeMessages(messages, events)
      const paged = fromPage ? new Set(prior?.paged) : prior?.paged ?? new Set<string>()
      if (fromPage) for (const row of events) paged.add(row.id)
      return { scope, messages, paged }
    })
  }, [scope])
  const extra = loaded?.scope === scope ? loaded : undefined
  const timeline = useMemo(() => readingWindow(items, extra, hasEarlier, anchored), [items, extra, hasEarlier, anchored])
  const reply = selected && timeline.paged.has(selected) ? timeline.byId.get(selected) : undefined
  const topic = reply && timeline.byMessage.get(reply.id)
  const pageRows = useMemo(() => topic?.rows.filter(row => timeline.paged.has(row.id)), [topic, timeline])
  const topicId = pageRows?.find(row => row.threadId)?.threadId
  const target = item.canReadRichHistory === 'detailed' && reply?.rich === 'detailed' && reply.parentId &&
    !reply.deleted && !reply.retained && reply.kind !== 'document' ? reply : undefined
  const missing = !!target?.parentId && !timeline.paged.has(target.parentId)
  const references = useSavedReferences(scope, target, missing && !refreshing, receive)
  function parent(event: Message) {
    return event.parentId ? timeline.byId.get(event.parentId) : undefined
  }
  const referenceTarget = missing || references ? target : undefined
  const [lookup, set] = useState<TopicPage>()
  const current = lookup?.scope === scope && lookup.topicId === topicId ? lookup : undefined
  const start = !current && !refreshing && item.canReadRichHistory
  useEffect(() => {
    if (!current) {
      set(topicId && start ? { scope, topicId, busy: true } : undefined)
      return
    }
    if (!topicId || !current.busy) return
    let active = true
    void readHistory({
      source: scope.source, recent: true, order: 'sent', bodies: true, topicId, limit: 20, ...current.cursor
    }, item.canReadRichHistory).then(({ events, next }) => {
      if (!active) return
      const tail = events.at(-1)
      if (next !== null && (!tail || next === current.cursor?.after)) {
        set({ ...current, busy: false, error: 'The saved thread did not advance.' })
        return
      }
      receive(events, true)
      set({ scope, topicId, busy: false, ...(tail && next !== null && { cursor: { after: next, beforeAt: tail.at } }) })
    }, error => {
      if (active) set({ ...current, busy: false, error: presentError(error) || 'Could not read this topic.' })
    })
    return () => { active = false }
  }, [current, scope, start, topicId, item.canReadRichHistory, receive])
  return { timeline, topic, pageRows, topicId, current, references, referenceTarget, parent, reload: () => {
    if (topicId) set({ scope, topicId, busy: true })
  }, read: () => {
    if (topicId && !current?.busy) set({ scope, topicId, busy: true, ...(current?.cursor && { cursor: current.cursor }) })
  } }
}

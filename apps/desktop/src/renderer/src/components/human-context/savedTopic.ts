import { useCallback, useEffect, useMemo, useState } from 'react'
import { presentError } from '@agentmux/client-ui/error-presentation'
import type { HumanSource } from '@agentmux/core'
import { readHistory, type Message } from './inboxPages'
import { messageTimeline, newerMessage, withReferences } from './messageThreads'

type Cursor = { after: number; beforeAt: number }
type WindowScope = { source: HumanSource['source']; revision: string; refreshKey: number; first: Message | undefined }
type Lookup = { busy: boolean; error?: string }
type TopicPage = Lookup & { scope: WindowScope; topicId: string; cursor?: Cursor }
type Supplement = { scope: WindowScope; messages: Map<string, Message> }
type References = Lookup & { events?: Message[]; invalid?: boolean }

function earlier(a: Message, b: Message) {
  return a.at < b.at || a.at === b.at && a.sequence < b.sequence
}

// One graph drives the stream, quotes and thread counts. Replies outside the
// loaded interval belong to the thread only: never imply we read the gap.
function readingWindow(items: Message[], extra: Supplement | undefined, hasEarlier: boolean, anchored: boolean) {
  const first = items.at(-1)
  const last = items[0]
  if (!extra || !first || !last) return messageTimeline(items)
  const all = new Map(extra.messages)
  for (const row of items) {
    const known = all.get(row.id)
    if (!known || known.sequence < row.sequence) all.set(row.id, row)
  }
  const timeline = messageTimeline([...all.values()])
  const rows = timeline.rows.filter(row => !(hasEarlier && earlier(row, first)) && !(anchored && earlier(last, row)))
  return { ...timeline, rows }
}

function useSavedReferences(scope: WindowScope, sequence: number | undefined, missing: boolean) {
  const [loaded, remember] = useState<{ scope: WindowScope; pages: Map<number, References> }>()
  const pages = loaded?.scope === scope ? loaded.pages : undefined
  const current = sequence === undefined ? undefined : pages?.get(sequence)
  const publish = useCallback((result: References) => {
    if (sequence === undefined) return
    remember(previous => {
      const pages = new Map(previous?.scope === scope ? previous.pages : undefined)
      pages.set(sequence, result)
      return { scope, pages }
    })
  }, [scope, sequence])
  const start = !current && missing
  useEffect(() => {
    if (start) {
      publish({ busy: true })
      return
    }
    if (!current?.busy || sequence === undefined) return
    let active = true
    void readHistory({
      source: scope.source, recent: true, order: 'sent', bodies: true, referencesOf: sequence
    }, 'styled').then(({ events }) => {
      if (active) publish({ busy: false, events })
    }, cause => {
      if (!active) return
      const invalid = cause?.code === 'INVALID_CONTROL_REQUEST'
      const error = invalid ? 'Could not verify this saved version.' : 'Could not read the parent message. ' + presentError(cause)
      publish({ ...current, busy: false, invalid, error })
    })
    return () => { active = false }
  }, [scope, sequence, start, current, publish])
  return { pages, references: current && { ...current, retry: () => publish({ ...current, busy: true }) } }
}

export function useSavedTopic(item: HumanSource, items: Message[], hasEarlier: boolean, anchored: boolean,
  selected: string | undefined, refreshKey: number, refreshing: boolean) {
  const { adapterId, accountId, channelId } = item.source
  const first = items[0]
  const scope = useMemo(() => ({ source: { adapterId, accountId, channelId }, revision: item.revision, refreshKey, first }),
    [adapterId, accountId, channelId, item.revision, item.canReadRichHistory, refreshKey, first])
  const [loaded, remember] = useState<Supplement>()
  const extra = loaded?.scope === scope ? loaded : undefined
  const timeline = useMemo(() => readingWindow(items, extra, hasEarlier, anchored), [items, extra, hasEarlier, anchored])
  const reply = selected ? timeline.byId.get(selected) : undefined
  const pageTopic = reply && timeline.byMessage.get(reply.id)
  const topicId = pageTopic?.rows.find(row => row.threadId)?.threadId
  const target = item.canReadRichHistory === 'styled' && reply?.rich === 'styled' && reply.parentId &&
    !reply.deleted && !reply.retained && reply.kind !== 'document' ? reply : undefined
  const missing = !!target?.parentId && !timeline.byId.has(target.parentId)
  const { pages, references } = useSavedReferences(scope, target?.sequence, missing && !refreshing)
  function parent(event: Message) {
    if (!event.parentId) return
    const known = timeline.byId.get(event.parentId)
    const exact = pages?.get(event.sequence)?.events?.find(row => row.id === event.parentId)
    return exact ? newerMessage(known, exact) : known
  }
  const events = references?.events
  const topic = useMemo(() => pageTopic && events && reply ? withReferences(pageTopic, reply, events) : pageTopic,
    [pageTopic, reply, events])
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
      remember(previous => {
        const messages = new Map(previous?.scope === scope ? previous.messages : undefined)
        for (const row of events) {
          const known = messages.get(row.id)
          if (!known || known.sequence <= row.sequence) messages.set(row.id, row)
        }
        return { scope, messages }
      })
      set({ scope, topicId, busy: false, ...(tail && next !== null && { cursor: { after: next, beforeAt: tail.at } }) })
    }, error => {
      if (active) set({ ...current, busy: false, error: presentError(error) || 'Could not read this topic.' })
    })
    return () => { active = false }
  }, [current, scope, start, topicId, item.canReadRichHistory])
  return { timeline, topic, pageTopic, topicId, current, references, referenceTarget, parent, reload: () => {
    if (topicId) set({ scope, topicId, busy: true })
  }, read: () => {
    if (topicId && !current?.busy) set({ scope, topicId, busy: true, ...(current?.cursor && { cursor: current.cursor }) })
  } }
}

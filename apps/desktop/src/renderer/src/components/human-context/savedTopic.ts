import { useEffect, useMemo, useState } from 'react'
import { presentError } from '@agentmux/client-ui/error-presentation'
import type { HumanSource } from '@agentmux/core'
import { readHistory, type Message } from './inboxPages'
import { messageTimeline } from './messageThreads'

type Cursor = { after: number; beforeAt: number }
type Lookup = { key: string; cursor?: Cursor; busy: boolean; error?: string }
type Supplement = { room: string; first: Message | undefined; messages: Map<string, Message> }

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

export function useSavedTopic(item: HumanSource, items: Message[], hasEarlier: boolean, anchored: boolean,
  selected: string | undefined, refreshKey: number) {
  const { adapterId, accountId, channelId } = item.source
  const room = JSON.stringify([adapterId, accountId, channelId, item.revision, refreshKey])
  const [loaded, remember] = useState<Supplement>()
  const first = items[0]
  const extra = loaded?.room === room && loaded.first === first ? loaded : undefined
  const timeline = useMemo(() => readingWindow(items, extra, hasEarlier, anchored), [items, extra, hasEarlier, anchored])
  const topic = selected && timeline.byId.has(selected) ? timeline.byMessage.get(selected) : undefined
  const topicId = topic?.rows.find(row => row.threadId)?.threadId
  const key = JSON.stringify([room, topicId])
  const [lookup, set] = useState<Lookup>()
  const current = topic && lookup?.key === key ? lookup : undefined
  useEffect(() => {
    if (!current) {
      set(topicId && item.canReadRichHistory ? { key, busy: true } : undefined)
      return
    }
    if (!topicId || !current.busy) return
    let active = true
    void readHistory({
      source: { adapterId, accountId, channelId }, recent: true, order: 'sent', bodies: true, topicId, limit: 20, ...current.cursor
    }, item.canReadRichHistory).then(({ events, next }) => {
      if (!active) return
      const tail = events.at(-1)
      if (next !== null && (!tail || next === current.cursor?.after)) {
        set({ ...current, busy: false, error: 'The saved thread did not advance.' })
        return
      }
      remember(previous => {
        const messages = new Map(previous?.room === room && previous.first === first ? previous.messages : undefined)
        for (const row of events) messages.set(row.id, row)
        return { room, first, messages }
      })
      set({ key, busy: false, ...(tail && next !== null && { cursor: { after: next, beforeAt: tail.at } }) })
    }, error => {
      if (active) set({ ...current, busy: false, error: presentError(error) || 'Could not read this topic.' })
    })
    return () => { active = false }
  }, [current, key, room, first, adapterId, accountId, channelId, topicId, item.canReadRichHistory])
  return { timeline, topic, topicId, current, reload: () => set({ key, busy: true }), read: () => {
    if (!current?.busy) set({ key, busy: true, ...(current?.cursor && { cursor: current.cursor }) })
  } }
}

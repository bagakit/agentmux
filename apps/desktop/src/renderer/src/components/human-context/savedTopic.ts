import { useCallback, useEffect, useMemo, useState } from 'react'
import { presentError } from '@agentmux/client-ui/error-presentation'
import type { HumanSource } from '@agentmux/core'
import { readHistory, type Message } from './inboxPages'
import { mergeMessages, messageTimeline } from './messageThreads'

type Cursor = { after: number; beforeAt: number }
type WindowScope = { source: HumanSource['source']; refreshKey: number; first: Message | undefined }
type Lookup = { busy: boolean; error?: string }
type TopicPage = {
  scope: WindowScope; topicId: string; sequence: number
  request?: 'check' | 'earlier' | undefined; checkError?: string; earlierError?: string
}
type Position = { depth: number; cursor?: Cursor }
type Supplement = {
  scope: WindowScope; messages: Map<string, Message>; topics: Map<string, Position & { ids: Set<string> }>
}
type References = Lookup & { scope: WindowScope; sequence: number; includeReply?: boolean; invalid?: boolean }

function earlier(a: Message, b: Message) {
  return a.at < b.at || a.at === b.at && a.sequence < b.sequence
}

// One graph drives the stream, quotes and thread counts. Replies outside the
// loaded interval belong to the thread only: never imply we read the gap.
function readingWindow(adapterId: string, items: Message[], extra: Supplement | undefined, hasEarlier: boolean, anchored: boolean, held?: string) {
  const first = items.at(-1)
  const last = items[0]
  const ids = held && extra?.topics.get(held)?.ids
  const messages = ids && extra ? new Map([...extra.messages].filter(([id]) => ids.has(id))) : extra?.messages
  const timeline = messageTimeline(items, messages, adapterId)
  if (!extra || !first || !last) return { ...timeline, paged: timeline.byId }
  const paged = new Set(items.map(row => row.id))
  for (const [topicId, page] of extra.topics)
    if (!held || held === topicId) for (const id of page.ids) paged.add(id)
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
    }, target?.rich).then(({ events }) => {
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
  }, [scope, sequence, start, current, completed, receive, target?.rich])
  return current && { ...current, retry: () => set({ ...current, busy: true }) }
}

export function useSavedTopic(item: HumanSource, items: Message[], hasEarlier: boolean, anchored: boolean,
  selected: string | undefined, refreshKey: number, refreshing: boolean) {
  const { adapterId, accountId, channelId } = item.source
  const first = items[0]
  const source = useMemo(() => ({ adapterId, accountId, channelId }),
    [adapterId, accountId, channelId, item.canReadRichHistory])
  const scope = useMemo(() => ({ source, refreshKey, first }), [source, refreshKey, first])
  const [lookup, set] = useState<TopicPage>()
  const [loaded, remember] = useState<Supplement>()
  const receive = useCallback((events: Message[], page?: Position & { topicId: string; replace: boolean }) => {
    remember(previous => {
      const prior = previous?.scope === scope ? previous : undefined
      const messages = new Map(prior?.messages)
      mergeMessages(messages, events)
      const topics = new Map(prior?.topics)
      if (page) {
        // The index also returns roots and direct replies without a threadId.
        const { topicId, replace, ...position } = page
        const last = topics.get(topicId)
        const ids = new Set(replace ? undefined : last?.ids)
        for (const row of events) ids.add(row.id)
        if (replace && last) for (const id of last.ids) if (!ids.has(id)) messages.delete(id)
        topics.set(topicId, { ...position, ids })
      }
      return { scope, messages, topics }
    })
  }, [scope])
  // The selected message can move to the next chat page. Keep the lookup
  // while seeking it, but only show the old topic for the same saved version.
  const previous = selected && loaded && loaded.scope !== scope && loaded.scope.source === source &&
    lookup && loaded.topics.has(lookup.topicId) ? lookup : undefined
  const original = previous && items.find(row => row.id === selected)
  const seeking = !!previous && !original && hasEarlier
  const held = previous && original?.sequence === previous.sequence && !original.deleted && !original.retained &&
    (!original.threadId || original.threadId === previous.topicId) ? previous.topicId : undefined
  const extra = loaded?.scope === scope || held ? loaded : undefined
  const discard = !!loaded && !seeking && !extra
  const timeline = useMemo(() => readingWindow(adapterId, items, extra, hasEarlier, anchored, held),
    [adapterId, items, extra, hasEarlier, anchored, held])
  const reply = selected && timeline.paged.has(selected) ? timeline.byId.get(selected) : undefined
  const topic = reply && timeline.byMessage.get(reply.id)
  const pageRows = useMemo(() => topic?.rows.filter(row => timeline.paged.has(row.id)), [topic, timeline])
  const topicId = pageRows?.find(row => row.threadId && (topic?.kind !== 'reply' || row !== topic.root))?.threadId
  const target = (reply?.rich === 'detailed' || reply?.rich === 'structured') && item.canReadRichHistory === reply.rich && reply.parentId &&
    !reply.deleted && !reply.retained && reply.kind !== 'document' ? reply : undefined
  const missing = !!target?.parentId && !timeline.paged.has(target.parentId)
  const references = useSavedReferences(scope, target, missing && !refreshing && !held, receive)
  function parent(event: Message) {
    return event.parentId ? timeline.byId.get(event.parentId) : undefined
  }
  const referenceTarget = missing || references ? target : undefined
  const sequence = reply?.sequence
  const current = lookup?.scope === scope && lookup.topicId === topicId ? lookup : undefined
  const prior = held && held === topicId ? lookup : undefined
  const position = topicId ? extra?.topics.get(topicId) : undefined
  const check = !!held || current?.request !== 'earlier'
  const suspended = refreshing && check
  useEffect(() => {
    // A replacement can use the same topic ID. Retire the old rows before
    // starting a lookup for the new version.
    if (discard) remember(undefined)
    if (!topicId || sequence === undefined) {
      if (!seeking) set(undefined)
      return
    }
    if (!current) {
      if (!suspended && (item.canReadRichHistory || prior))
        set({ ...prior, scope, topicId, sequence, request: prior?.request ?? 'check' })
      return
    }
    if (!current.request) {
      if (current.sequence !== sequence) set({ ...current, sequence })
      return
    }
    if (suspended) return
    let active = true
    // A chat update can overtake an explicit page. Use fresh cursors through
    // the requested page, never append the late result from the old window.
    const extend = current.request === 'earlier'
    const opened = position?.depth ?? 0
    const read = async () => {
      let cursor = check ? undefined : position?.cursor
      let depth = check ? 0 : opened
      const rows: Message[] = []
      do {
        const { events, next } = await readHistory({
          source, recent: true, order: 'sent', bodies: true, topicId, limit: 20, ...cursor
        }, item.canReadRichHistory)
        if (!active) return
        const tail = events.at(-1)
        if (next !== null && (!tail || next === cursor?.after)) throw Error('The saved thread did not advance.')
        rows.push(...events)
        depth++
        cursor = tail && next !== null ? { after: next, beforeAt: tail.at } : undefined
      } while (check && cursor && depth < (extend ? opened + 1 : opened))
      receive(rows, { topicId, replace: check, depth, ...(cursor && { cursor }) })
      set({ scope, topicId, sequence, ...(cursor && !extend && current.earlierError && { earlierError: current.earlierError }) })
    }
    void read().catch(cause => {
      const error = presentError(cause) || 'Could not read this topic.'
      if (active) set({ ...current, request: undefined, ...(extend ? { earlierError: error } : { checkError: error }) })
    })
    return () => { active = false }
  }, [current, prior, position, check, scope, source, suspended, seeking, discard, topicId, sequence, item.canReadRichHistory, receive])
  function reload() {
    if (topicId && sequence !== undefined)
      set({ ...current, scope, topicId, sequence, request: 'check' })
  }
  function read() {
    if (current?.request) return
    if (!current || !position?.cursor || current.checkError) reload()
    else set({ ...current, request: 'earlier' })
  }
  return { timeline, topic, pageRows, topicId, references, referenceTarget, parent, reload, read,
    current: (current || prior) && { cursor: position?.cursor, busy: !current || !!current.request,
      error: current?.request ? undefined : current?.checkError || current?.earlierError } }
}

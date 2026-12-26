import { hasContextAuthor } from '@agentmux/core/context-capabilities'
import { useCallback, useEffect, useEffectEvent, useState } from 'react'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { isStructuredContextMessage } from '@agentmux/client-ui/agent-markdown'
import type { ContextHistoryFormat, ContextReaction, ContextSignal, ContextSource, UserContextParamsMap, UserContextResultMap } from '@agentmux/core'
import { readContextPage } from '../settings/context/useContextRead'
import { api } from '../../lib/api'
import { invalidRequest, sourceKey } from '../../lib/context-source'

export type Conversation = UserContextResultMap['context.sources']['sources'][number]
type History = UserContextResultMap['context.history']
export type Message = History['events'][number] & {
  rich?: ContextHistoryFormat
  person?: NonNullable<History['people']>[number] | undefined
  mentionPeople?: ReadonlyMap<string, NonNullable<History['people']>[number]>
  reactions?: ContextReaction[]
}

export function autoImages(item: Conversation) {
  return item.enabled && item.retention === 'full' && item.canPreviewImages === true
}

function mismatchedVersion() {
  return Object.assign(Error('Could not verify this saved version. Refresh the results.'), { code: 'CONTROL_PROTOCOL_ERROR' })
}

export async function readFullMessage(source: ContextSource, row: Message, expectedVersion?: string): Promise<Message> {
  const request = { source, sequence: row.sequence, ...(expectedVersion && { expectedVersion }), ...(row.rich && { rich: row.rich }) }
  const full = await readContextPage('context.item', row.rich === 'structured' ? { ...request, presentation: 'identified' } : request, () => true)
  if (sourceKey(full.source) !== sourceKey(source) || full.sequence !== row.sequence || full.event.id !== row.id) {
    throw mismatchedVersion()
  }
  const { parts: _parts, presentation: _presentation, ...rest } = row
  return { ...rest, ...full.event, ...(full.parts && { parts: full.parts }),
    ...(full.presentation && { presentation: full.presentation }), truncated: false }
}

type HistoryRequest = Omit<UserContextParamsMap['context.history'], 'rich' | 'reactions' | 'presentation'>

type Newer = NonNullable<History['newer']>
const chatPageSize = 20

type Revision = Pick<History, 'checkpoint' | 'changed'>

export async function readHistory(request: HistoryRequest, rich?: ContextHistoryFormat): Promise<Revision & { events: Message[]; next: number | null; newer?: Newer | null }> {
  const { checkpoint, ...base } = request
  const original = { ...base, ...(rich && { rich }) }
  const includeReactions = rich === 'structured' && request.recent && request.bodies
  async function fetchPage(): Promise<History> {
    if (checkpoint) {
      try {
        return await api.userContext.call('context.history', { ...original, checkpoint,
          ...(includeReactions && { reactions: true, presentation: 'identified' }) })
      } catch (error) { if (!invalidRequest(error)) throw error }
    }
    // Preserve the exact source and cursors. Only a protocol refusal may
    // remove one optional display capability from the same local read.
    if (includeReactions) for (const projection of [
      { reactions: true, presentation: 'identified' }, { reactions: true, presentation: 'expanded' },
      { reactions: true, presentation: true }, { reactions: true }
    ] as const) {
      try { return await api.userContext.call('context.history', { ...original, ...projection }) }
      catch (error) { if (!invalidRequest(error)) throw error }
    }
    return api.userContext.call('context.history', original)
  }
  const page = await fetchPage()
  if (sourceKey(page.source) !== sourceKey(request.source) ||
    request.anchor !== undefined && typeof request.newer !== 'object' && !page.events.some(event => event.sequence === request.anchor)) {
    throw mismatchedVersion()
  }
  if (!rich) return page
  const people = new Map(page.people?.map(person => [person.senderId, person]))
  const groups = includeReactions && page.reactions ? new Map(page.reactions.map(row => [row.messageId, row.reactions])) : undefined
  const events: Message[] = page.events.map(event => {
    if (!hasContextAuthor(event)) return { ...event, rich, ...(event.deleted && !event.retained && {person:people.get(event.senderId)}) }
    const reactions = groups?.get(event.id)
    return { ...event, rich, person: people.get(event.senderId), ...(reactions && { reactions }),
      ...((event.mentions?.length || event.truncated) && people.size && {mentionPeople:people}) }
  })
  return { ...page, events }
}

const capabilityOptions = { rich: 'structured', includeCapabilities: true } as const
const directoryOptions = { ...capabilityOptions, includeCheckStatus: true } as const
type DirectoryFormat = ContextHistoryFormat | false | typeof directoryOptions | typeof capabilityOptions
type CursorOptions = { beforeAt?: number; legacy?: boolean; directoryFormat?: DirectoryFormat }
type Page<T, Cursor> = CursorOptions & Revision & { items: T[]; next: Cursor | null; newer?: Newer | null }
type Depth = { older: number; newer: number }
type Load<T, Cursor> = (after?: Cursor, beforeAt?: number, legacy?: boolean, format?: DirectoryFormat,
  current?: () => boolean, newer?: Newer, checkpoint?: string | false) => Promise<Page<T, Cursor>>
type Repair<T, Cursor> = (saved: Page<T, Cursor>, first: Page<T, Cursor>, depth: Depth,
  load: Load<T, Cursor>) => Promise<Page<T, Cursor> | undefined>

export { invalidRequest }

// A protocol error may be an incomplete reply. Only an explicit refusal
// retires the last verified reading.
export function rejectedRead(error: unknown) {
  return invalidRequest(error) || !!error && typeof error === 'object' &&
    'code' in error && error.code === 'CONTROL_PERMISSION_DENIED'
}

async function conversations(filter: { source: ContextSource; after?: never } | { after?: ContextSource; source?: never }, legacy = false, rich: DirectoryFormat = legacy ? false : directoryOptions): Promise<Page<Conversation, ContextSource>> {
  try {
    const { sources, next } = await api.userContext.call('context.sources', {
      ...filter, previews: true, ...(typeof rich === 'object' ? rich : rich && { rich }), ...(!legacy && { order: 'sent' as const })
    })
    return { items: sources, next, legacy, directoryFormat: rich }
  } catch (error) {
    if (legacy || filter.after || !invalidRequest(error)) throw error
    if (typeof rich === 'object') return conversations(filter, false, 'includeCheckStatus' in rich ? capabilityOptions : rich.rich)
    if (rich === 'structured') return conversations(filter, false, 'detailed')
    if (rich === 'detailed') return conversations(filter, false, 'styled')
    if (rich) return conversations(filter, false, rich === 'styled')
    return conversations(filter, true)
  }
}

export function readSources(after?: ContextSource, _beforeAt?: number, legacy?: boolean, format?: DirectoryFormat) {
  return conversations(after ? { after } : {}, legacy, format)
}

export async function readConversation(source: ContextSource) {
  const { items } = await conversations({ source })
  return items[0]
}

// A rolling upgrade can leave the local Host one protocol behind. Negotiate only
// the first read. A continuation always uses the order and cursor of that page.
export async function readMessages(source: ContextSource, after?: number, beforeAt?: number, legacy = false, anchor?: number,
  rich?: ContextHistoryFormat, completeAnchor?: () => boolean, expectedVersion?: string, towards?: Newer,
  supportsNewer?: boolean, previous?: string | false): Promise<Page<Message, number>> {
  try {
    const located = anchor !== undefined && after === undefined
    const request: HistoryRequest = {
      source, recent: true, limit: chatPageSize, ...(located && {anchor, ...(expectedVersion && { expectedVersion })}), ...(!legacy && { bodies: true as const, order: 'sent' as const }),
      ...(!legacy && previous !== false && (previous || after === undefined && !towards) && {checkpoint:previous ?? true}),
      ...(after !== undefined && { after, ...(!legacy && beforeAt !== undefined && { beforeAt }) })
    }
    const {events,next,newer,checkpoint,changed} = await readHistory(located && supportsNewer !== false ? {...request,newer:towards ?? true} : request, rich).catch(error => {
      if (!located || towards || supportsNewer !== undefined || !invalidRequest(error)) throw error
      // A previous Host can still open this exact version and page backwards.
      const {checkpoint:_, ...original} = request
      return readHistory(original,rich)
    })
    if (towards && (newer === undefined || next !== null || events.some(row => row.at < towards.at ||
        row.at === towards.at && row.sequence <= towards.sequence))) throw mismatchedVersion()
    if (newer && (newer.sequence !== events[0]?.sequence || newer.at !== events[0]?.at)) throw mismatchedVersion()
    if (located && !towards && completeAnchor?.()) {
      const index = events.findIndex(row => row.sequence === anchor)
      const row = events[index]
      if (row?.truncated) events[index] = await readFullMessage(source, row, expectedVersion)
    }
    const last = events.at(-1)
    return { items: events, next, legacy, ...(newer !== undefined && {newer}), ...(!legacy && last && { beforeAt: last.at }),
      ...(checkpoint && {checkpoint}), ...(changed !== undefined && {changed}) }
  } catch (error) {
    if (anchor !== undefined || legacy || after !== undefined || !invalidRequest(error)) throw error
    return readMessages(source, undefined, undefined, true)
  }
}

// The Host includes all ties in an affected interval. Only join a replacement
// to an unchanged suffix at the exact same saved version. If the interval is
// wider than one page, or an edge moved in flight, rebuild from fresh cursors.
export const repairMessages: Repair<Message, number> = async (saved, first, depth, load) => {
  const {items:old} = saved
  const {changed,checkpoint} = first
  if (!old.length || !first.items.length || !checkpoint || changed === undefined) return
  const stable = { ...saved, checkpoint }
  if (!changed) return stable
  const {from,to} = changed
  const head = old[0]!
  if (from > head.at && saved.newer || to < old.at(-1)!.at && saved.next !== null) return stable

  let merged: Message[]
  let earlier = saved.next !== null
  let later = depth.newer ? !!saved.newer : !!first.newer
  if (from > head.at && depth.newer) {
    const page = await load(undefined,undefined,false,undefined,undefined,{at:head.at,sequence:head.sequence},checkpoint)
    if (page.changed !== null) throw mismatchedVersion()
    later = !!page.newer
    merged = page.items.concat(old)
  } else {
    const boundary = old.findIndex(row => row.at <= to)
    const start = boundary < 0 ? old.length : boundary
    const previous = old[start-1]
    if (!previous && depth.newer) return
    const page = previous ? await load(previous.sequence,previous.at,false,undefined,undefined,undefined,checkpoint) : first
    if (previous && page.changed !== null) throw mismatchedVersion()
    const suffix = old.findIndex(row => row.at < from)
    if (suffix < 0) {
      merged = old.slice(0,start).concat(page.items)
      earlier = page.next !== null
    } else {
      const join = page.items.findIndex(row => row.at < from)
      if (join < 0 || page.items[join]!.sequence !== old[suffix]!.sequence) return
      merged = old.slice(0,start).concat(page.items.slice(0,join),old.slice(suffix))
    }
  }

  // Keep the original two page budgets around the newly verified center.
  // Its freshly expanded anchor and cursors take precedence over cached rows.
  const center = merged.findIndex(row => row.sequence === first.items[0]!.sequence)
  if (center < 0 || first.items.some((row,i) => row.sequence !== merged[center+i]?.sequence)) return
  const start = Math.max(0,center - depth.newer * chatPageSize)
  const end = center + first.items.length + (depth.older - 1) * chatPageSize
  if (earlier && merged.length < end || later && center < depth.newer * chatPageSize) return
  merged.splice(center,first.items.length,...first.items)
  const items = merged.slice(start,end)
  const newest = items[0]!
  const oldest = items.at(-1)!
  const newer = start || later ? {at:newest.at,sequence:newest.sequence} : null
  return { items, checkpoint, next:earlier || end < merged.length ? oldest.sequence : null,
    beforeAt:oldest.at, ...(saved.newer !== undefined && {newer}) }
}

// Each instance belongs to a single list. Switching conversations remounts its reader.
// Retrying a page never appends it twice or discards a successfully loaded prefix.
export function useInboxPages<T, Cursor>(
  load: Load<T, Cursor>,
  hidden = false, initial?: Page<T, Cursor>, repair?: Repair<T, Cursor>
) {
  type Request = CursorOptions & { after?: Cursor; newer?: Newer; opened?: Depth }
  const [request, setRequest] = useState<Request>({})
  const [page, show] = useState<Page<T, Cursor>>(initial ?? { items: [], next: null })
  // Publishing rows and settling the same read can occupy separate commits.
  // Snapshot the current page once. Publication must never restart the read.
  const snapshot = useEffectEvent(() => page)
  const [depth, setDepth] = useState({ older: 1, newer: 0 })
  const [invalidated, invalidate] = useState(false)
  const [busy, wait] = useState(!initial)
  const [failure, fail] = useState<{ message: string; invalid: boolean }>()
  // Publish a retry and retire the old error in the same render. Consumers
  // must never treat the last request's failure as the new request's result.
  const start = useCallback((next: Request) => {
    wait(true)
    fail(undefined)
    setRequest(next)
  }, [])
  // A background update never interrupts an explicit page read. Reopen only
  // the pages already on screen, using fresh cursors and a single publication.
  useEffect(() => {
    if (hidden || busy || !invalidated) return
    invalidate(false)
    start({ opened: depth })
  }, [hidden, busy, invalidated, depth, start])
  // A single earlier page in flight can still reach its original reader.
  // Only an unfinished window check needs to be repeated on return.
  const readingFirst = busy && request.after === undefined && !request.newer
  const suspended = hidden && readingFirst
  useEffect(() => {
    if (!busy || suspended) return
    const saved = snapshot()
    // A fresh first page covers all notifications received before it starts.
    if (request.after === undefined && !request.newer) invalidate(false)
    let current = true
    let opened = 0
    async function read() {
      let result = await load(request.after, request.beforeAt, request.legacy, request.directoryFormat, () => current, request.newer,
        request.opened && repair ? saved.checkpoint ?? false : undefined)
      if (!current) return
      if (request.newer) {
        setDepth(last => ({...last, newer:last.newer + 1}))
        show(last => ({...last, items:result.items.concat(last.items), newer:result.newer ?? null}))
        return
      }
      if (request.after !== undefined) {
        setDepth(last => ({...last, older:last.older + 1}))
        show(last => ({...last, ...result, items:last.items.concat(result.items)}))
        return
      }
      opened = 1
      const checkpoint = result.checkpoint
      if (repair && request.opened && checkpoint && saved.checkpoint && result.changed !== undefined &&
          request.opened.older + request.opened.newer > 1) {
        const updated = await repair(saved,result,request.opened,load)
        if (!current) return
        if (updated) { show(updated); return }
      }
      let newer = result.newer
      const items = [...result.items]
      while (current && opened < (request.opened?.older ?? 1) && result.next !== null) {
        result = await load(result.next, result.beforeAt, result.legacy, result.directoryFormat)
        items.push(...result.items)
        opened++
      }
      // Rebuild both sides from the same fresh center before replacing any
      // visible rows. A failed page leaves both prior edges intact.
      const later: T[][] = []
      while (current && newer && later.length < (request.opened?.newer ?? 0)) {
        const part = await load(undefined,undefined,false,undefined,() => current,newer)
        later.push(part.items)
        newer = part.newer
      }
      if (!current) return
      setDepth({older:opened,newer:later.length})
      show({...result, ...(checkpoint && {checkpoint}), ...(newer !== undefined && {newer}), items:later.length ? [...later.reverse(),items].flat(1) as T[] : items})
    }
    void read().catch(cause => {
      if (!current) return
      fail({ message: presentError(cause) || 'Could not read this page.',
        invalid: !opened && request.after === undefined && rejectedRead(cause) })
    }).finally(() => { if (current) wait(false) })
    return () => { current = false }
  }, [request, load, busy, suspended, repair])
  const refresh = useCallback(() => start({}), [start])
  const recheck = useCallback(() => invalidate(true), [])
  const background = busy && !!request.opened
  function forward() {
    if (!page.newer || busy && !background) return
    if (background) invalidate(true)
    start({newer:page.newer})
  }
  function more() {
    if (page.next === null || busy && !background) return
    // A click or search owns the current cursor. Retire the background reply
    // and recheck again after the explicit read has been displayed.
    if (background) invalidate(true)
    start({
      after: page.next, ...(page.directoryFormat !== undefined && { directoryFormat: page.directoryFormat }),
      ...(page.beforeAt !== undefined && { beforeAt: page.beforeAt }), ...(page.legacy && { legacy: true })
    })
  }
  return { ...page, recheck, readingFirst, checking: background || invalidated, busy: busy && !background,
    forward, forwarding: !!request.newer && busy, forwardError: request.newer ? failure?.message : undefined,
    error: !request.newer && failure?.message || '', invalid: !!failure?.invalid, more, retry: () => start({ ...request }), refresh }
}

export function preview(event: ContextSignal & { projected?: true }) {
  if (event.deleted) return 'Deleted message'
  if (event.kind === 'document') return 'Document edited'
  if (event.retained === 'metadata') return 'Text not saved'
  if (event.kind !== 'text' && isStructuredContextMessage(event)) {
    const labels = { post: 'Rich text', card: 'Card', video: 'Video', image: 'Photo', file: 'File', audio: 'Audio', other: 'Message' }
    return labels[event.kind]
  }
  return event.text || '[' + event.kind + ']'
}

const clock = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' })
const day = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' })
export function timeLabel(at: number, format = clock) {
  return Number.isNaN(new Date(at).getTime()) ? 'Time unknown' : format.format(at)
}
export function shortDate(at: number) {
  return new Date(at).toDateString() === new Date().toDateString() ? timeLabel(at) : timeLabel(at, day)
}

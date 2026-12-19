import { useCallback, useEffect, useState } from 'react'
import { presentError } from '@agentmux/client-ui/error-presentation'
import type { ContextHistoryFormat, ContextSignal, ContextSource, UserContextParamsMap, UserContextResultMap } from '@agentmux/core'
import { api } from '../../lib/api'

export type Conversation = UserContextResultMap['context.sources']['sources'][number]
type History = UserContextResultMap['context.history']
export type Message = History['events'][number] & { rich?: ContextHistoryFormat; person?: NonNullable<History['people']>[number] | undefined }

export function autoImages(item: Conversation) {
  return item.enabled && item.retention === 'full' && item.canPreviewImages === true
}

export async function readHistory(request: UserContextParamsMap['context.history'], rich?: ContextHistoryFormat): Promise<{ events: Message[]; next: number | null }> {
  const page = await api.userContext.call('context.history', { ...request, ...(rich && { rich }) })
  if (!rich) return page
  const people = new Map(page.people?.map(person => [person.senderId, person]))
  const events: Message[] = page.events.map(event => ({ ...event, rich,
    ...(!event.retained && !event.deleted && event.kind !== 'document' && event.senderId !== 'system' && { person: people.get(event.senderId) }) }))
  return { ...page, events }
}

type DirectoryFormat = ContextHistoryFormat | false
type CursorOptions = { beforeAt?: number; legacy?: boolean; directoryFormat?: DirectoryFormat }
type Page<T, Cursor> = CursorOptions & { items: T[]; next: Cursor | null }

function unsupportedRead(error: unknown) {
  return !!error && typeof error === 'object' && 'code' in error && error.code === 'INVALID_CONTROL_REQUEST'
}

async function conversations(filter: { source: ContextSource; after?: never } | { after?: ContextSource; source?: never }, legacy = false, rich: DirectoryFormat = legacy ? false : 'detailed'): Promise<Page<Conversation, ContextSource>> {
  try {
    const { sources, next } = await api.userContext.call('context.sources', {
      ...filter, previews: true, ...(rich && {rich}), ...(!legacy && { order: 'sent' as const })
    })
    return { items: sources, next, legacy, directoryFormat: rich }
  } catch (error) {
    if (legacy || filter.after || !unsupportedRead(error)) throw error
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
export async function readMessages(source: ContextSource, after?: number, beforeAt?: number, legacy = false, anchor?: number, rich?: ContextHistoryFormat): Promise<Page<Message, number>> {
  try {
    const { events, next } = await readHistory({
      source, recent: true, limit: 20, ...(anchor !== undefined && after === undefined && {anchor}), ...(!legacy && { bodies: true as const, order: 'sent' as const }),
      ...(after !== undefined && { after, ...(!legacy && beforeAt !== undefined && { beforeAt }) })
    }, rich)
    const last = events.at(-1)
    return { items: events, next, legacy, ...(!legacy && last && { beforeAt: last.at }) }
  } catch (error) {
    if (anchor !== undefined || legacy || after !== undefined || !unsupportedRead(error)) throw error
    return readMessages(source, undefined, undefined, true)
  }
}

// Each instance belongs to a single list. Switching conversations remounts its reader.
// Retrying a page never appends it twice or discards a successfully loaded prefix.
export function useInboxPages<T, Cursor>(load: (after?: Cursor, beforeAt?: number, legacy?: boolean, format?: DirectoryFormat) => Promise<Page<T, Cursor>>) {
  type Request = CursorOptions & { after?: Cursor }
  const [request, setRequest] = useState<Request>({})
  const [page, show] = useState<Page<T, Cursor>>({ items: [], next: null })
  const [busy, wait] = useState(true)
  const [error, fail] = useState('')
  // Publish a retry and retire the old error in the same render. Consumers
  // must never treat the last request's failure as the new request's result.
  const start = useCallback((next: Request) => {
    wait(true)
    fail('')
    setRequest(next)
  }, [])
  useEffect(() => {
    let current = true
    void load(request.after, request.beforeAt, request.legacy, request.directoryFormat).then(result => {
      if (current) show(last => request.after === undefined ? result : { ...result, items: last.items.concat(result.items) })
    }, cause => {
      if (current) fail(presentError(cause) || 'Could not read this page.')
    }).finally(() => { if (current) wait(false) })
    return () => { current = false }
  }, [request, load])
  const refresh = useCallback(() => start({}), [start])
  return { ...page, busy, error, more: () => { if (!busy && page.next !== null) start({
      after: page.next, ...(page.directoryFormat !== undefined && { directoryFormat: page.directoryFormat }),
      ...(page.beforeAt !== undefined && { beforeAt: page.beforeAt }), ...(page.legacy && { legacy: true })
    }) },
    retry: () => start({ ...request }), refresh }
}

export function structured(event: ContextSignal & { projected?: true }) {
  return !event.projected && event.kind !== 'text' && !event.deleted && !event.retained &&
    /^(?:\{\s*["}]|\[\s*["{\[])/u.test(event.text.trimStart())
}

export function preview(event: ContextSignal & { projected?: true }) {
  if (event.deleted) return 'Deleted message'
  if (event.kind === 'document') return 'Document edited'
  if (event.retained === 'metadata') return 'Text not saved'
  if (event.kind !== 'text' && structured(event)) {
    const labels = { post: 'Rich text', card: 'Card', video: 'Video', image: 'Photo', file: 'File', audio: 'Audio', other: 'Message' }
    return labels[event.kind]
  }
  return event.text || '[' + event.kind + ']'
}

const clock = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' })
const day = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' })
export const timeLabel = (at: number) => clock.format(at)
export function shortDate(at: number) {
  return new Date(at).toDateString() === new Date().toDateString() ? timeLabel(at) : day.format(at)
}

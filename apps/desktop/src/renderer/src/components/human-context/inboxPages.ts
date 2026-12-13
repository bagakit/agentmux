import { useCallback, useEffect, useState } from 'react'
import { presentError } from '@agentmux/client-ui/error-presentation'
import type { ContextSignal, ContextSource, UserContextResultMap } from '@agentmux/core'
import { api } from '../../lib/api'

export type Conversation = UserContextResultMap['context.sources']['sources'][number]
export type Message = UserContextResultMap['context.history']['events'][number]
type Page<T, Cursor> = { items: T[]; next: Cursor | null }

export function readSources(after: ContextSource | undefined): Promise<Page<Conversation, ContextSource>> {
  return api.userContext.call('context.sources', { previews: true, ...(after && { after }) })
    .then(({ sources, next }) => ({ items: sources, next }))
}

export function readMessages(source: ContextSource, after?: number): Promise<Page<Message, number>> {
  return api.userContext.call('context.history', { source, recent: true, bodies: true, limit: 20, ...(after && { after }) })
    .then(({ events, next }) => ({ items: events, next }))
}

// Each instance belongs to a single list. Switching conversations remounts its reader.
// Retrying a page never appends it twice or discards a successfully loaded prefix.
export function useInboxPages<T, Cursor>(load: (after?: Cursor) => Promise<Page<T, Cursor>>) {
  const [request, start] = useState<{ after?: Cursor }>({})
  const [page, show] = useState<Page<T, Cursor>>({ items: [], next: null })
  const [busy, wait] = useState(true)
  const [error, fail] = useState('')
  useEffect(() => {
    let current = true
    wait(true)
    fail('')
    void load(request.after).then(result => {
      if (current) show(last => request.after === undefined ? result : { ...result, items: last.items.concat(result.items) })
    }, cause => {
      if (current) fail(presentError(cause) || 'Could not read this page.')
    }).finally(() => { if (current) wait(false) })
    return () => { current = false }
  }, [request, load])
  const refresh = useCallback(() => start({}), [])
  return { ...page, busy, error, more: () => { if (page.next !== null) start({ after: page.next }) },
    retry: () => start({ ...request }), refresh }
}

export function preview(event: ContextSignal) {
  if (event.deleted) return 'Deleted message'
  if (event.kind === 'document') return 'Document edited'
  if (event.retained === 'metadata') return 'Message text unavailable'
  if (event.kind !== 'text' && /^[\s]*[\[{]/u.test(event.text)) {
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

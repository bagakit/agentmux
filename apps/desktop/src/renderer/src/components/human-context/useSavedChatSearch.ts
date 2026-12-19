import { useLayoutEffect, useRef, useState } from 'react'
import type { HumanSource, UserContextParamsMap, UserContextResultMap } from '@agentmux/core'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { api } from '../../lib/api'
import { sourceKey } from '../../lib/context-source'
import { searchDates } from './ArchiveBrowser'
import { readConversation, readFullMessage, readMessages } from './inboxPages'

type Search = UserContextParamsMap['context.search']
type Page = UserContextResultMap['context.search']
export type Hit = Page['items'][number]
export type Chat = Pick<HumanSource, 'source' | 'displayName'>
export type Filters = {
  text: string; sender: string; from: string; until: string
  media: NonNullable<Search['media']> | ''; chats: Chat[]
}
type Results = Page & { filters: Filters; input: Search; expired?: boolean }
type Action = 'search' | 'continue' | Hit

function request(filters: Filters): Search {
  const text = filters.text.trim()
  const sender = filters.sender.trim()
  const range = searchDates(filters)
  if (!text) throw Error('Enter a keyword to search saved chats.')
  if ([text, sender].some(value => value.length > 256 || /[\p{Cc}\p{Surrogate}]/u.test(value))) {
    throw Error('Use up to 256 characters per field without control characters.')
  }
  if (range && !(range.from >= 0 && range.to > range.from)) throw Error('Choose an end date on or after the start date.')
  return {
    sources: filters.chats.length ? filters.chats.map(chat => chat.source) : 'all',
    text, ...(sender && { sender }), ...(range && { range }), ...(filters.media && { media: filters.media })
  }
}

async function locate(hit: Hit, conversations: HumanSource[], current: () => boolean) {
  const { source, sequence } = hit.ref
  const key = sourceKey(source)
  const item = conversations.find(row => sourceKey(row.source) === key) ?? await readConversation(source)
  if (!current()) return
  if (!item || sourceKey(item.source) !== key) throw Error('Could not verify the saved conversation.')
  const initial = await readMessages(source, undefined, undefined, false, sequence, item.canReadRichHistory)
  if (!current()) return
  const row = initial.items.find(event => event.sequence === sequence)
  if (!row || row.deleted || row.retained) throw Error('This saved version is no longer available.')
  const anchor = row.truncated ? await readFullMessage(source, row) : row
  if (anchor.deleted || anchor.retained) throw Error('This saved version is no longer available.')
  return { item, anchor, initial: { ...initial, items: initial.items.map(event => event === row ? anchor : event) } }
}

export function useSavedChatSearch(initial: string, conversations: HumanSource[], active: boolean) {
  const [draft, edit] = useState<Filters>({ text: initial, sender: '', media: '', from: '', until: '', chats: [] })
  const [results, publish] = useState<Results>()
  const [target, show] = useState<Awaited<ReturnType<typeof locate>>>()
  const [busy, start] = useState<Action>()
  const [failure, fail] = useState<{ action: Action; message: string; expired: boolean }>()
  const [stopped, pause] = useState(false)
  const generation = useRef(0)
  useLayoutEffect(() => {
    if (!active && busy) stop()
    return () => { generation.current++ }
  }, [active])

  function stop() {
    generation.current++
    start(undefined)
    pause(true)
  }

  function change(filters: Filters) {
    stop()
    pause(false)
    fail(undefined)
    edit(filters)
  }

  async function run(action: Action) {
    const ticket = ++generation.current
    const current = () => generation.current === ticket
    start(action)
    fail(undefined)
    pause(false)
    try {
      if (typeof action !== 'string') {
        const located = await locate(action, conversations, current)
        if (current()) show(located)
        return
      }
      const previous = action === 'continue' ? results : undefined
      const input = previous?.input ?? request(draft)
      const page = await api.userContext.call('context.search', previous?.next ? { ...input, cursor: previous.next } : input)
      if (!current()) return
      publish({
        ...page, input, filters: draft,
        items: previous ? previous.items.concat(page.items) : page.items,
        checked: (previous?.checked ?? 0) + page.checked,
        skipped: (previous?.skipped ?? 0) + (page.skipped ?? 0)
      })
    } catch (cause) {
      if (!current()) return
      const message = presentError(cause)
      const expired = action !== 'search' && cause instanceof Error && 'code' in cause && cause.code === 'INVALID_CONTROL_REQUEST'
      if (expired && results) publish({ ...results, expired: true })
      fail({ action, expired, message: typeof action === 'string' ? message || 'Could not search saved chats.'
        : 'Could not open this saved version. ' + message })
    } finally {
      if (current()) start(undefined)
    }
  }

  return { draft, change, results, target, back: () => show(undefined), busy, failure, stopped, stop, run }
}

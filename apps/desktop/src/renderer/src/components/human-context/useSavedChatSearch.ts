import { useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import type { HumanSource, UserContextParamsMap, UserContextResultMap } from '@agentmux/core'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { api } from '../../lib/api'
import { readContext } from '../../lib/context-observation'
import { sourceKey } from '../../lib/context-source'
import { searchDates } from './ArchiveBrowser'
import { invalidRequest, readConversation, readMessages } from './inboxPages'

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
  const known = conversations.find(row => sourceKey(row.source) === key)
  const item = known?.canReadRichHistory ? known : await readConversation(source)
  if (!current()) return
  if (!item || sourceKey(item.source) !== key) throw Error('Could not verify the saved conversation.')
  const initial = await readMessages(source, undefined, undefined, false, sequence, item.canReadRichHistory, current, hit.version)
  if (!current()) return
  const anchor = initial.items.find(event => event.sequence === sequence)
  if (!anchor) throw Error('Could not verify this saved version. Refresh results.')
  return { hit, item, anchor, initial, liveKey: 0, sourceIssue: '' }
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

  function expire(action: Hit | 'continue', message = 'This saved version changed. Refresh results to search again.') {
    show(undefined)
    publish(previous => previous && { ...previous, expired: true })
    fail({ action, expired: true, message })
  }

  const hit = target?.hit ?? (typeof busy === 'object' ? busy : undefined)
  const inDirectory = useEffectEvent((key: string) => conversations.some(row => sourceKey(row.source) === key))
  useLayoutEffect(() => {
    if (!active || !hit) return
    const key = sourceKey(hit.ref.source)
    let opened = !!target
    let policyChanged = false
    return readContext(change => {
      if (sourceKey(change.source) !== key) return false
      if (change.kind === 'source') policyChanged = true
      return change.kind === 'source' || change.kind === 'collection' || change.kind === 'activity'
    }, async (current, full) => {
      if (opened) {
        show(previous => previous && { ...previous, liveKey: previous.liveKey + 1 })
        if ((!policyChanged && !full) || inDirectory(key)) return
        try {
          const item = await readConversation(hit.ref.source)
          if (!current()) return
          if (!item || sourceKey(item.source) !== key) { expire(hit); return }
          policyChanged = false
          show(previous => previous && { ...previous, item, sourceIssue: '' })
        } catch {
          if (current()) show(previous => previous && { ...previous,
            sourceIssue: 'Could not refresh conversation details. Reopen this result to retry.' })
        }
        return
      }
      try {
        const located = await locate(hit, conversations, current)
        if (!located || !current()) return
        if (located.anchor.deleted || located.anchor.retained) { expire(hit); return }
        opened = true
        show(located)
      } catch (cause) {
        if (!current()) return
        if (invalidRequest(cause)) expire(hit)
        else fail({ action: hit, expired: false, message: 'Could not open this saved version. ' + presentError(cause) })
      } finally {
        if (current()) start(undefined)
      }
    })
  }, [active, hit])

  async function run(action: Action) {
    const ticket = ++generation.current
    const current = () => generation.current === ticket
    start(action)
    fail(undefined)
    pause(false)
    if (typeof action !== 'string') return
    try {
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
      if (action === 'continue' && invalidRequest(cause)) expire(action, message || 'Refresh results to search again.')
      else fail({ action, expired: false, message: message || 'Could not search saved chats.' })
    } finally {
      if (current()) start(undefined)
    }
  }

  return { draft, change, results, target, back: () => show(undefined), expire, busy, failure, stopped, stop, run }
}

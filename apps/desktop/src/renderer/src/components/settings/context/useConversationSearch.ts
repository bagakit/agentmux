import { useMemo, useState } from 'react'
import type { ContextSource, UserContextParamsMap } from '@agentmux/core'
import { discoveryLimits, humanConversationMatcher, type HumanConversation } from '@agentmux/core/context-discovery'
import { useContextRead } from './useContextRead'

export type Conversation = HumanConversation & { kind?: 'Direct' | 'Group' }
type Account = Omit<ContextSource, 'channelId'>
type ConversationCursor = {
  query: string | undefined
  after?: string
  loaded: Conversation[]
  visited: Set<string>
}
export type PickerMode = 'both' | 'groups' | 'direct' | 'browse'
const firstPage = (query?: string): ConversationCursor => ({ query, loaded: [], visited: new Set() })

function filterConversations(items: Conversation[], query: string) {
  if (!query) return items
  const match = humanConversationMatcher(query)
  const groups: Record<NonNullable<ReturnType<typeof match>>, Conversation[]> = { id: [], name: [], prefix: [], contains: [] }
  for (const item of items) {
    const kind = match(item)
    if (kind) groups[kind].push(item)
  }
  return groups.id.concat(groups.name, groups.prefix, groups.contains)
}

function mergeConversations(loaded: Conversation[], incoming: Conversation[]) {
  if (!incoming.length) return loaded
  const unique = new Map(loaded.map(item => [item.channelId, item]))
  for (const item of incoming) unique.set(item.channelId, item)
  return [...unique.values()]
}

// Show early hits from each native ranking without comparing unrelated scores.
function combineChats(groups: Conversation[], direct: Conversation[]) {
  const results: Conversation[] = []
  const seen = new Set<string>()
  function add(item: Conversation | undefined, kind: 'Group' | 'Direct') {
    if (!item || seen.has(item.channelId)) return
    seen.add(item.channelId)
    results.push({ ...item, kind })
  }
  for (let i = 0; i < Math.max(groups.length, direct.length); ++i) {
    add(groups[i], 'Group')
    add(direct[i], 'Direct')
  }
  return results
}

// Reject a mismatched reply on its own side, without hiding matches from the other request.
function useDiscoveryPage(active: boolean, input: UserContextParamsMap['context.discover']) {
  const { page, error, reload } = useContextRead(active, 'context.discover', input)
  const mismatch = !!page && (page.adapterId !== input.adapterId || page.accountId !== input.accountId)
  return { page: mismatch ? undefined : page, mismatch, error, reload }
}

export function useConversationSearch(account: Account, mode: PickerMode) {
  const search = mode !== 'browse'
  const groups = mode === 'both' || mode === 'groups'
  const direct = mode === 'both' || mode === 'direct'
  const [cursor, setCursor] = useState(() => firstPage())
  const [draft, setDraft] = useState('')
  const term = draft.trim()
  const editing = search && term !== cursor.query
  const limit = groups ? discoveryLimits.groupQuery : discoveryLimits.directQuery
  const tooLong = search && Array.from(term).length > limit
  const canSubmit = editing && !!term && !tooLong

  const directory = useDiscoveryPage(!search || (groups && !!cursor.query), {
    ...account, ...(cursor.query && { groupQuery: cursor.query }), ...(cursor.after && { after: cursor.after })
  })
  const directTooLong = direct && Array.from(cursor.query ?? '').length > discoveryLimits.directQuery
  const people = useDiscoveryPage(direct && !!cursor.query && !directTooLong, { ...account, directQuery: cursor.query ?? '' })
  const { page, mismatch } = directory
  const items = useMemo(() => {
    if (mismatch) return []
    return page ? mergeConversations(cursor.loaded, page.conversations) : cursor.loaded
  }, [cursor.loaded, page, mismatch])
  const results = useMemo(() => {
    if (editing) return []
    if (!search) return filterConversations(items, term)
    return direct ? combineChats(items, people.page?.conversations ?? []) : items
  }, [items, term, search, direct, people.page, editing])
  const next = page?.next
  const repeated = !!next && cursor.visited.has(next)
  const empty = search && !people.page?.refine && !results.length && !next && (!groups || !!page) && (!direct || !!people.page)

  function change(value: string) {
    setDraft(value)
    if (search && !value.trim()) setCursor(firstPage())
  }

  function submit() {
    if (canSubmit) setCursor(firstPage(term))
  }

  const loadMore = next && !repeated ? () => {
    setCursor({ ...cursor, loaded: items, after: next, visited: new Set(cursor.visited).add(next) })
  } : undefined

  return {
    search, groups, direct, directory, people, directTooLong, results, loaded: items.length, empty, repeated, loadMore,
    input: { draft, editing, limit, tooLong, canSubmit, change, submit }
  }
}

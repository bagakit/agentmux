import { forSelected } from './selected-sources'
import { useLayoutEffect, useRef, useState } from 'react'
import { presentError } from '@agentmux/client-ui/error-presentation'
import type { ContextSource, ContextSubscription, HumanSource, UserContextResultMap } from '@agentmux/core'
import { sameMotePreferencesTarget } from '@agentmux/core/mote-preferences'
import { api } from '../../../lib/api'
import { defaultPolicy, type subscribe, type GrantLookup } from './grantPolicy'
import { sourceKey } from '../../../lib/context-source'
import type { Home } from './LocalMotePane'

export type SavedSelection = Pick<HumanSource, 'source' | 'retention' | 'displayName'>
export type Entry = {
  key: string
  saved: SavedSelection
  request?: string
  result?: Awaited<ReturnType<typeof subscribe>>
  stage?: 'queued' | 'sending'
}
type Progress = {
  current: Draft
  startedWith: Page
  submitted: Set<string>
  listeners: Set<(value: Draft) => void>
}
export type Draft = {
  selection: readonly SavedSelection[]
  entries: Entry[]
  policy: ReturnType<typeof defaultPolicy>
  pending?: Progress
}
export type BatchDrafts = Map<string, Draft>

export function restore(drafts: BatchDrafts, home: string, selection: readonly SavedSelection[]) {
  const sources = new Map(selection.map(item => [sourceKey(item.source), item]))
  const key = JSON.stringify([home, [...sources.keys()].sort()])
  const previous = drafts.get(key)
  if (previous && (previous.pending || previous.selection === selection)) return { key, draft: previous }
  // A fresh selection can request a new grant for a revoked source. Only unresolved
  // requests may carry their original identity into the next confirmation.
  const prior = new Map(previous?.entries.filter(entry => !entry.result?.item).map(entry => [entry.key, entry]))
  const entries = Array.from(sources, ([key, saved]) => ({ ...prior.get(key), key, saved }))
  return { key, draft: { selection, entries, policy: previous?.policy ?? defaultPolicy() } }
}

export function remember(drafts: BatchDrafts, key: string, draft: Draft) {
  if (!draft.pending && draft.entries.every(entry => entry.result?.item)) drafts.delete(key)
  else drafts.set(key, draft)
}

export function clearUnsubmittedDrafts(drafts: BatchDrafts) {
  for (const [key, draft] of drafts) {
    if (!draft.pending && !draft.entries.some(entry => entry.request)) drafts.delete(key)
  }
}

// A Home may be hidden while a write settles. Publish to the exact batch and
// let only its mounted review observe progress, including after a return visit.
export function startBatch(drafts: BatchDrafts, key: string, draft: Draft, selected: Entry[], subscriptions: Page,
  send: (entry: Entry, request: string) => ReturnType<typeof subscribe>) {
  const queue = new Set(selected)
  const progress: Progress = { current: draft, listeners: new Set(), startedWith: subscriptions, submitted: new Set(selected.map(entry => entry.key)) }
  function publish(next: Draft) {
    progress.current = next
    remember(drafts, key, next)
    for (const notify of progress.listeners) notify(next)
  }
  const entries = draft.entries.map(entry => queue.has(entry) ? { ...entry, stage: 'queued' as const } : entry)
  const positions = new Map(entries.map((entry, index) => [entry.key, index]))
  function update(entry: Entry) {
    entries[positions.get(entry.key)!] = entry
    publish({ ...draft, entries: entries.slice(), pending: progress })
  }
  void forSelected(selected, async entry => {
    const request = entry.request ?? crypto.randomUUID()
    update({ ...entry, request, stage: 'sending' })
    const result = await send(entry, request)
    update({ ...entry, request, result })
  }).then(() => publish({ ...draft, entries }))
  return progress.current
}

type Page = ContextSubscription[] | undefined

// Absence is conclusive only on a complete page or at the end of this source's
// sharing history. Never reuse another page's negative observation on refresh.
export function useExistingGrants(home: Home, sources: readonly ContextSource[], subscriptions: Page, paginated: boolean, error: string | undefined, typing = false) {
  const checked = useRef<readonly ContextSource[]>(undefined)
  const [extra, setExtra] = useState<{ page: Page; sources: readonly ContextSource[]; results: Map<string, GrantLookup> }>()
  const known = new Map<string, ContextSubscription>()
  for (const item of subscriptions ?? []) if (item.active) known.set(sourceKey(item.source), item)
  useLayoutEffect(() => {
    if (!paginated || !subscriptions) {
      setExtra(undefined)
      return
    }
    let active = true
    const results = new Map<string, GrantLookup>()
    function report(key: string, result: GrantLookup) {
      results.set(key, result)
      setExtra({ page: subscriptions, sources, results: new Map(results) })
    }
    const missing = sources.filter(source => !known.has(sourceKey(source)))
    if (!missing.length) return
    function check() {
      checked.current = sources
      void forSelected(missing, lookup)
    }
    async function lookup(source: ContextSource) {
      const key = sourceKey(source)
      try {
        let after: string | null = null
        while (active) {
          const page: UserContextResultMap['context.sharing'] = await api.userContext.call('context.sharing',
            { source, ...(after && { after }) })
          if (!active) return
          const match = page.items.find(({ subscription }) => subscription.active &&
            sourceKey(subscription.source) === key && sameMotePreferencesTarget(subscription.target, home.target))
          if (match || !page.next) {
            report(key, { item: match?.subscription ?? null })
            return
          }
          if (page.next === after) throw new Error('The sharing list could not advance.')
          after = page.next
        }
      } catch (cause) { if (active) report(key, { error: presentError(cause) }) }
    }
    // Only free text can produce multiple valid prefixes. A changed selection
    // invalidates the previous lookup immediately, before the next read starts.
    let timer: ReturnType<typeof setTimeout> | undefined
    if (typing && checked.current !== sources) timer = setTimeout(check, 250)
    else check()
    return () => { active = false; clearTimeout(timer) }
  }, [subscriptions, paginated, sources, typing])
  return (key: string): GrantLookup | undefined => {
    if (!subscriptions) return error ? { error } : undefined
    const item = known.get(key)
    if (item || !paginated) return { item: item ?? null }
    return extra?.page === subscriptions && extra.sources === sources ? extra.results.get(key) : undefined
  }
}

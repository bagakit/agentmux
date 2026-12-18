import type { ContextSubscription, HumanSource, UserContextParamsMap } from '@agentmux/core'
import { sourceKey } from '../../../lib/context-source'
import { defaultPolicy } from './grantPolicy'
import type { subscribe } from './grantRequest'
import { forSelected } from './selected-sources'

export type SavedSelection = Pick<HumanSource, 'source' | 'retention' | 'displayName'>
type Policy = ReturnType<typeof defaultPolicy>
type Request = { input: UserContextParamsMap['context.subscribe']; policy: Policy }
type Entry = {
  key: string
  saved: SavedSelection
  request?: Request
  result?: Awaited<ReturnType<typeof subscribe>>
  stage?: 'queued' | 'sending'
}
type Progress = {
  current: Draft
  startedWith: ContextSubscription[] | undefined
  submitted: Set<string>
  reload(): void
  listeners: Set<(value: Draft) => void>
}
export type Draft = {
  seen: Set<string>
  selection: readonly SavedSelection[]
  entries: Entry[]
  policy: Policy
  pending?: Progress
}
export type BatchDrafts = Map<string, Draft>

function unresolved(draft: Draft, entry: Entry) {
  // A read-back can settle a missing receipt even when a sibling is still unknown.
  return entry.request && !draft.seen.has(entry.key)
}

export function restore(drafts: BatchDrafts, home: string, selection: readonly SavedSelection[], seen: Set<string>) {
  const sources = new Map(selection.map(item => [sourceKey(item.source), item]))
  const key = JSON.stringify([home, [...sources.keys()].sort()])
  const previous = drafts.get(key)
  if (previous && (previous.pending || previous.selection === selection)) return { key, draft: previous }
  // Only an unresolved write follows the same source into a new selection.
  const prior = new Map(previous?.entries.filter(entry => unresolved(previous, entry)).map(entry => [entry.key, entry]))
  const entries = Array.from(sources, ([key, saved]) => ({ ...prior.get(key), key, saved }))
  return { key, draft: { selection, seen, entries, policy: previous?.policy ?? defaultPolicy() } }
}

export function remember(drafts: BatchDrafts, key: string, draft: Draft) {
  if (!draft.pending && draft.entries.every(entry => draft.seen.has(entry.key))) drafts.delete(key)
  else drafts.set(key, draft)
}

export function clearUnsubmittedDrafts(drafts: BatchDrafts) {
  for (const [key, draft] of drafts) {
    if (!draft.pending && !draft.entries.some(entry => unresolved(draft, entry))) drafts.delete(key)
    else {
      const cleared = { ...draft, policy: defaultPolicy() }
      if (draft.pending) draft.pending.current = cleared
      drafts.set(key, cleared)
    }
  }
}

// Freeze each input before queueing. Completion must preserve any subsequent
// clearing of the editable policy, including when the review is not mounted.
export function startBatch(drafts: BatchDrafts, key: string, draft: Draft, selected: (Entry & { request: Request })[],
  subscriptions: ContextSubscription[] | undefined, reload: () => void, send: (request: Request['input'], entryKey: string) => ReturnType<typeof subscribe>) {
  const queue = new Map(selected.map(entry => [entry.key, entry]))
  const progress: Progress = { current: draft, reload, listeners: new Set(), startedWith: subscriptions, submitted: new Set(queue.keys()) }
  const entries = draft.entries.map(entry => {
    const queued = queue.get(entry.key)
    return queued ? { ...queued, stage: 'queued' as const } : entry
  })
  const positions = new Map(entries.map((entry, index) => [entry.key, index]))
  function publish(next: Draft) {
    progress.current = next
    remember(drafts, key, next)
    for (const notify of progress.listeners) notify(next)
  }
  function update(entry: Entry) {
    entries[positions.get(entry.key)!] = entry
    publish({ ...progress.current, entries: entries.slice(), pending: progress })
  }
  void forSelected(selected, async entry => {
    update({ ...entry, stage: 'sending' })
    const result = await send(entry.request.input, entry.key)
    if (result.item || result.revoked) draft.seen.add(entry.key)
    update({ ...entry, result })
  }).then(() => {
    publish({ ...draft, policy: progress.current.policy, entries })
    progress.reload()
  })
  return progress.current
}

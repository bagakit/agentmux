import type { ContextSubscription, HumanSource } from '@agentmux/core'
import { sourceKey } from '../../../lib/context-source'
import { defaultPolicy } from './grantPolicy'
import { subscribe, type Grant } from './grantRequest'
import type { GrantWrites } from './grantReview'
import { forSelected } from './selected-sources'

export type SavedSelection = Pick<HumanSource, 'source' | 'retention' | 'displayName'>
type Policy = ReturnType<typeof defaultPolicy>
type Request = { input: Grant; policy: Policy }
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

export function restore(drafts: BatchDrafts, home: string, selection: readonly SavedSelection[], reviewed: Map<string, Set<string>>) {
  const sources = new Map(selection.map(item => [sourceKey(item.source), item]))
  const key = JSON.stringify([home, [...sources.keys()].sort()])
  const previous = drafts.get(key)
  if (previous && (previous.pending || previous.selection === selection)) return { key, draft: previous }
  // Only an unresolved write follows the same source into a new selection.
  const seen = reviewed.get(key) ?? new Set<string>()
  const prior = new Map(previous?.entries.filter(entry => unresolved(previous, entry)).map(entry => [entry.key, entry]))
  const entries = Array.from(sources, ([key, saved]) => ({ ...prior.get(key), key, saved }))
  return { key, draft: { selection, seen, entries, policy: previous?.policy ?? defaultPolicy() } }
}

export function remember(drafts: BatchDrafts, key: string, draft: Draft) {
  if (!draft.pending && draft.entries.every(entry => draft.seen.has(entry.key))) drafts.delete(key)
  else drafts.set(key, draft)
}

export function clearUnsubmittedDrafts(drafts: BatchDrafts, reviewed: Map<string, Set<string>>) {
  // Edits keep their review until the next explicit selection. Only clear
  // drafts for Homes visited in that review, never unrelated batches.
  for (const key of reviewed.keys()) {
    const draft = drafts.get(key)
    if (!draft) continue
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
  subscriptions: ContextSubscription[] | undefined, writes: GrantWrites, home: string) {
  const queue = new Map(selected.map(entry => [entry.key, entry]))
  const progress: Progress = { current: draft, listeners: new Set(), startedWith: subscriptions, submitted: new Set(queue.keys()) }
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
    const result = await subscribe(entry.request.input)
    writes.finish(home, entry.key)
    if (result.item || result.revoked) draft.seen.add(entry.key)
    update({ ...entry, result })
  }).then(() => {
    publish({ ...draft, policy: progress.current.policy, entries })
    const inputs = selected.map(entry => entry.request.input)
    writes.invalidate(inputs[0]!.target, inputs)
  })
  return progress.current
}

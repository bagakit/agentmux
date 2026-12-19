import { useCallback, useLayoutEffect, useSyncExternalStore } from 'react'

type Draft = { pending: number; listeners: Set<() => void> }
const drafts = new Map<string, Draft>()

function draftFor(owner: string): Draft {
  const current = drafts.get(owner)
  if (current) return current
  const draft = { pending: 0, listeners: new Set<() => void>() }
  drafts.set(owner, draft)
  return draft
}

function releaseUnused(owner: string, draft: Draft) {
  if (!draft.pending && !draft.listeners.size) drafts.delete(owner)
}

export function useDraftPreparation(owner: string | undefined, preparing: boolean) {
  const subscribe = useCallback((notify: () => void) => {
    if (!owner) return () => {}
    const draft = draftFor(owner)
    draft.listeners.add(notify)
    return () => {
      draft.listeners.delete(notify)
      releaseUnused(owner, draft)
    }
  }, [owner])
  const read = () => !!owner && !!drafts.get(owner)?.pending
  const shared = useSyncExternalStore(subscribe, read, () => false)
  useLayoutEffect(() => {
    if (!owner || !preparing) return
    const draft = draftFor(owner)
    if (++draft.pending === 1) draft.listeners.forEach(notify => notify())
    return () => {
      if (--draft.pending === 0) draft.listeners.forEach(notify => notify())
      releaseUnused(owner, draft)
    }
  }, [owner, preparing])
  return preparing || shared
}

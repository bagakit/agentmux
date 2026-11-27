/** One burst of immutable Store edits. Replacing a map through another authoring
 * path leaves it a complete replacement. Only the newest map retains the hint. */
const edits = new WeakMap<object, { base: object; owners: Set<string> }>()
const directEdits = new WeakMap<object, { before: WeakRef<object>; owner: string }>()
const nonemptyCounts = new WeakMap<object, number>()

/** A listener can consume the same edge as its peers, independently of save ACKs. */
export function composerDraftEditOwner(before: object, next: object): string | undefined {
  const edit = directEdits.get(next)
  return edit?.before.deref() === before ? edit.owner : undefined
}

export function hasComposerDrafts(drafts: Record<string, string>): boolean {
  let count = nonemptyCounts.get(drafts)
  if (count === undefined) {
    count = 0
    for (const value of Object.values(drafts)) if (value) count++
    nonemptyCounts.set(drafts, count)
  }
  return count !== 0
}

export function editComposerDraft(current: Record<string, string>, owner: string, value: string | null): Record<string, string> {
  const previous = Object.hasOwn(current, owner) ? current[owner] : null
  if (previous === value) return current
  const updated = value === null ? { ...current } : { ...current, [owner]: value }
  if (value === null) delete updated[owner]
  directEdits.set(updated, { before: new WeakRef(current), owner })
  const count = nonemptyCounts.get(current)
  if (count !== undefined) nonemptyCounts.set(updated, count + Number(Boolean(value)) - Number(Boolean(previous)))
  const pending = edits.get(current)
  if (pending) {
    edits.delete(current)
    pending.owners.add(owner)
    edits.set(updated, pending)
  }
  return updated
}

/** Return the exact changed rows when the submitted snapshot descends from the
 * confirmed one. Immutable values still carry the full document for every reader. */
export function takeComposerDraftEdits(before: unknown, next: Record<string, unknown>): Record<string, string | null> | undefined {
  const hint = edits.get(next)
  edits.set(next, { base: next, owners: new Set() })
  if (before === next) return {}
  if (!hint || hint.base !== before) return undefined
  return Object.fromEntries(Array.from(hint.owners, key => [key, Object.hasOwn(next, key) ? next[key] as string : null]))
}

/** One burst of immutable Store edits. Replacing a map through another authoring
 * path leaves it a complete replacement. Only the newest map retains the hint. */
const edits = new WeakMap<object, { base: object; owners: Set<string> }>()

export function editComposerDraft(current: Record<string, string>, owner: string, value: string | null): Record<string, string> {
  const updated = value === null ? { ...current } : { ...current, [owner]: value }
  if (value === null) delete updated[owner]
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

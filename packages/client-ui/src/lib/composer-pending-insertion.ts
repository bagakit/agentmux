import { Extension } from '@tiptap/core'
import { Plugin, PluginKey, type EditorState, type Transaction } from '@tiptap/pm/state'
import { DecorationSet } from '@tiptap/pm/view'
import type { createImagePreviews } from './composer-image-preparation.js'

type Pending = { from: number; to: number; previews: ReturnType<typeof createImagePreviews> }
type Change = { add: Pending } | { remove: Pending['previews'] } | { reset: true }
const key = new PluginKey<readonly Pending[]>('composerPendingInsertions')

// The gesture owns a left-affine insertion point and, only while untouched, a replacement
// range. A later edit inside that range must never become part of a delayed deletion.
function mapPending(pending: Pending, tr: Transaction, settling: boolean): Pending {
  let { from, to } = pending
  for (const step of tr.mapping.maps) {
    let touched = false
    let committedEnd: number | undefined
    step.forEach((start, end, _newStart, newEnd) => {
      if (start < to && (end > from || start === from)) touched = true
      if (settling && start === from) committedEnd = newEnd
    })
    const anchor = committedEnd ?? step.map(from, -1)
    to = from === to || touched ? anchor : step.map(to, -1)
    from = anchor
  }
  return { ...pending, from, to }
}

export const composerPendingInsertion = Extension.create({
  name: 'composerPendingInsertions',
  addProseMirrorPlugins() {
    return [new Plugin<readonly Pending[]>({
      key,
      state: {
        init: () => [],
        apply(tr, pending) {
          const change = tr.getMeta(key) as Change | undefined
          if (change && 'reset' in change) return []
          if (change && 'add' in change) return [...pending, change.add]
          if (!pending.length || !change && !tr.docChanged) return pending
          const remaining = change ? pending.filter(item => item.previews !== change.remove) : pending
          return tr.docChanged ? remaining.map(item => mapPending(item, tr, Boolean(change))) : remaining
        }
      },
      props: {
        decorations(state) {
          const pending = key.getState(state)
          if (!pending?.length) return DecorationSet.empty
          // All previews precede the caret, ordered by gesture within this draft.
          let side = -pending.reduce((n, item) => n + item.previews.length, 0)
          return DecorationSet.create(state.doc, pending.flatMap(item => item.previews.map(tile => tile.at(item.from, side++))))
        }
      }
    })]
  }
})

export const pendingInsertion = {
  start(state: EditorState, previews: Pending['previews']) {
    const { from, to } = state.selection
    return state.tr.setMeta(key, { add: { from, to, previews } } satisfies Change)
  },
  find(state: EditorState, previews: Pending['previews']) {
    return key.getState(state)?.find(item => item.previews === previews)
  },
  finish(tr: Transaction, previews: Pending['previews']) {
    return tr.setMeta(key, { remove: previews } satisfies Change)
  },
  reset(tr: Transaction) {
    return tr.setMeta(key, { reset: true } satisfies Change)
  }
}

import { getChangedRanges, type Decoration, type Range } from '@tiptap/core'
import { Plugin, type EditorState, type Transaction } from '@tiptap/pm/state'
import { StepMap } from '@tiptap/pm/transform'
import { DecorationSet } from '@tiptap/pm/view'

// Positions in this list belong to the final document. A change inside a
// child (including a link mark or a raw attribute) can change its whole card.
function touchedBlocks(tr: Transaction, previous: EditorState, interactionKey: string | undefined) {
  const doc = tr.doc
  const ranges: Range[] = []
  function touch({ from, to }: Range) {
    const start = doc.resolve(from), end = doc.resolve(to)
    ranges.push({ from: start.depth ? start.before(1) : from, to: end.depth ? end.after(1) : to })
  }

  if (tr.docChanged) {
    for (const { newRange } of getChangedRanges(tr)) touch(newRange)
    for (const [i, step] of tr.steps.entries()) {
      if (step.getMap() !== StepMap.empty || 'from' in step && 'to' in step) continue
      // Attribute steps have a position but no mapped range.
      if (!('pos' in step) || typeof step.pos !== 'number') return [{ from: 0, to: doc.content.size }]
      const mapping = tr.mapping.slice(i)
      touch({ from: mapping.map(step.pos, -1), to: mapping.map(step.pos + 1) })
    }
  }

  const at = interactionKey && tr.getMeta(interactionKey)
  if (typeof at === 'number') touch({ from: at, to: at })
  if (interactionKey && (tr.docChanged || tr.selectionSet)) {
    // Map the old endpoints, not the selection. Deleting a whole paragraph
    // can move the caret into an untouched title without setting a selection.
    const before = previous.selection, after = tr.selection
    const from = tr.mapping.map(before.from), to = tr.mapping.map(before.to)
    if ((from !== after.from || to !== after.to) &&
        !(before.empty && after.empty && before.$from.parent === after.$from.parent)) {
      // Extending a selection changes only its edges. Jumping over cards
      // changes the old and new selections, not the interval between them.
      if (to < after.from || from > after.to) {
        touch({ from, to })
        touch(after)
      } else {
        if (from !== after.from) touch({ from: Math.min(from, after.from), to: Math.max(from, after.from) })
        if (to !== after.to) touch({ from: Math.min(to, after.to), to: Math.max(to, after.to) })
      }
    }
  }

  const merged: Range[] = []
  for (const range of ranges.sort((a, b) => a.from - b.from)) {
    const last = merged.at(-1)
    if (last && last.to >= range.from) last.to = Math.max(last.to, range.to)
    else merged.push(range)
  }
  return merged
}

/** Block-local decorations can depend on selection and explicit refreshes
 * as well as document edits. Preserve mapped widgets outside those blocks. */
export function noteBlockDecorations(interactionKey: string | undefined, collect: (state: EditorState, from: number, to: number) => Decoration[]) {
  const build = (state: EditorState, from: number, to: number) => collect(state, from, to).map(item => item.toPMDecoration())
  return new Plugin<DecorationSet>({
    state: {
      init: (_, state) => DecorationSet.create(state.doc, build(state, 0, state.doc.content.size)),
      apply(tr, current, previous, state) {
        let set = current.map(tr.mapping, state.doc)
        for (const { from, to } of touchedBlocks(tr, previous, interactionKey)) {
          const old = set.find(from, to).filter(item => item.from >= from && item.to <= to)
          set = set.remove(old)
          if (from < to) set = set.add(state.doc, build(state, from, to))
        }
        return set
      }
    },
    props: { decorations(state) { return this.getState(state) } }
  })
}

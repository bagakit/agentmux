import { Extension } from '@tiptap/core'
import type { Node } from '@tiptap/pm/model'
import { Plugin, PluginKey, type Transaction } from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'

type Range = { from: number; to: number }
type Fold = Range & { anchor: number; expanded: boolean; locked: boolean; decorations: DecorationSet }

const key = new PluginKey<Fold | null>('composerLongPaste')
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

// Positions refer to the actual inserted slice. A selected image counts as one atom,
// regardless of the length of its serialized upload metadata.
function middle(doc: Node, from: number, to: number): Range | null {
  const start = doc.resolve(from), end = doc.resolve(to)
  const breaks = end.index(0) - start.index(0)
  if (breaks < 5 && to - from - breaks < 320) return null
  if (breaks >= 2) return { from: start.after(1), to: end.before(1) }

  // Keep the break and the shorter paragraph visible for a two-line paste.
  if (breaks) {
    if (start.end() - from >= to - end.start()) to = start.end()
    else from = end.start()
  }
  const text = doc.textBetween(from, to, '', '\ufffc')
  const edge = Math.min(80, Math.floor(text.length / 4))
  const segments = graphemes.segment(text)
  const left = segments.containing(edge - 1)!
  const right = segments.containing(text.length - edge)!
  const cut = left.index + left.segment.length
  return cut < right.index ? { from: from + cut, to: from + right.index } : null
}

function toggle(view: EditorView, expanded: boolean, locked: boolean) {
  const button = view.dom.ownerDocument.createElement('button')
  button.type = 'button'
  button.className = 'composer-long-paste-toggle'
  button.setAttribute('aria-expanded', String(expanded))
  button.setAttribute('aria-label', expanded ? 'Collapse full text' : 'View full text')
  button.textContent = expanded ? 'Collapse' : 'View full text'
  button.disabled = locked
  if (locked) button.title = 'Move the selection outside the middle of this paste to collapse it'
  button.addEventListener('mousedown', event => event.preventDefault())
  button.addEventListener('click', () => {
    view.dispatch(view.state.tr.setMeta(key, 'toggle').setMeta('addToHistory', false).scrollIntoView())
    if (!view.hasFocus()) view.focus()
  })
  return button
}

function anchorFor(range: Range, selection: { from: number; to: number }, fallback: number): number {
  if (selection.to <= range.from) return range.from
  if (selection.from >= range.to) return selection.to
  return fallback
}

function present(doc: Node, range: Range, expanded: boolean, locked: boolean, selection: { from: number; to: number }): Fold {
  const { from, to } = range
  const anchor = anchorFor(range, selection, from)
  const blocks = doc.resolve(from).depth === 0
  const decorations = [Decoration.widget(anchor, view => toggle(view, expanded, locked), {
    key: `paste-${anchor}-${expanded}-${locked}`, side: 1, ignoreSelection: true, stopEvent: () => true
  })]
  if (!expanded) {
    const attrs = { class: 'composer-long-paste-hidden' }
    if (blocks) {
      doc.nodesBetween(from, to, (node, pos) => {
        decorations.push(Decoration.node(pos, pos + node.nodeSize, attrs))
        return false
      })
    } else decorations.push(Decoration.inline(from, to, attrs))
  }
  return { from, to, anchor, expanded, locked, decorations: DecorationSet.create(doc, decorations) }
}

function update(tr: Transaction, previous: Fold | null, pasteStart: number): Fold | null {
  if (tr.getMeta('uiEvent') === 'paste' && tr.docChanged) {
    // A whole-document selection starts before the first paragraph.
    const range = middle(tr.doc, Math.max(1, pasteStart), tr.selection.from)
    if (range) {
      return present(tr.doc, range, false, false, tr.selection)
    }
  }
  if (!previous) return null
  // A join through either boundary invalidates the fold. Hiding an entire
  // joined paragraph would hide text that was never part of the middle.
  const left = tr.mapping.mapResult(previous.from, 1), right = tr.mapping.mapResult(previous.to, -1)
  if (left.deleted || right.deleted || left.pos >= right.pos) return null
  const from = left.pos, to = right.pos
  const locked = tr.selection.from < to && tr.selection.to > from
  const expanded = locked || (tr.getMeta(key) === 'toggle' ? !previous.expanded : previous.expanded)
  const mappedAnchor = tr.mapping.map(previous.anchor, 1)
  const anchor = tr.selection.to <= from ? from
    : !tr.docChanged && tr.selection.from >= to ? tr.selection.to
      : mappedAnchor
  if (locked !== previous.locked || expanded !== previous.expanded || anchor !== mappedAnchor)
    return present(tr.doc, { from, to }, expanded, locked, tr.selection)
  if (!tr.docChanged) return previous
  // A partial projection can leave hidden text without a reachable toggle.
  let removed = false
  const decorations = previous.decorations.map(tr.mapping, tr.doc, { onRemove: () => { removed = true } })
  return removed ? null : { ...previous, from, to, anchor, decorations }
}

export const composerLongPastePlugin = Extension.create({
  name: 'composerLongPaste',
  addProseMirrorPlugins() {
    return [new Plugin<Fold | null>({
      key,
      state: {
        init: () => null,
        apply: (tr, previous, before) => update(tr, previous, before.selection.from)
      },
      props: { decorations: state => key.getState(state)?.decorations },
      view: () => ({
        update(view, previousState) {
          const previous = key.getState(previousState)
          const current = key.getState(view.state)
          if (!current || previous && previous.from === current.from && previous.to === current.to &&
            previous.anchor === current.anchor && previous.expanded === current.expanded && previous.locked === current.locked) return
          view.dispatch(view.state.tr.scrollIntoView().setMeta('addToHistory', false))
        }
      })
    })]
  }
})

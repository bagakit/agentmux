import { Extension } from '@tiptap/core'
import type { Node } from '@tiptap/pm/model'
import { Plugin, PluginKey, type Transaction } from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'
import { createSemanticIconElement } from '../theme/icon-sprite.js'
import { setComposerReading } from './composer-reference-layout.js'

type Range = { from: number; to: number }
type Fold = Range & { anchor: number; expanded: boolean; locked: boolean; decorations: DecorationSet }

const key = new PluginKey<Fold | null>('composerLongPaste')
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
const maxInlinePreviewEdge = 10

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
  const edge = Math.min(maxInlinePreviewEdge, Math.floor(text.length / 4))
  const segments = graphemes.segment(text)
  const left = segments.containing(edge - 1)!
  const right = segments.containing(text.length - edge)!
  const cut = left.index + left.segment.length
  return cut < right.index ? { from: from + cut, to: from + right.index } : null
}

function toggle(view: EditorView, expanded: boolean, locked: boolean, hiddenLines: number) {
  const button = view.dom.ownerDocument.createElement('button')
  button.type = 'button'
  button.className = 'composer-long-paste-toggle'
  button.setAttribute('aria-expanded', String(expanded))
  const action = expanded ? 'Collapse full text' : 'View full text'
  button.setAttribute('aria-label', action)
  button.append(createSemanticIconElement(expanded ? 'layout.collapse-all' : 'layout.expand-all', button.ownerDocument))
  if (expanded) {
    button.title = locked ? 'Move the selection outside the middle of this paste to collapse it' : action
  } else {
    const summary = button.ownerDocument.createElement('span')
    let description = 'Middle of this line hidden'
    if (hiddenLines) {
      const label = hiddenLines === 1 ? 'line' : 'lines'
      const unit = button.ownerDocument.createElement('span')
      unit.className = 'composer-long-paste-unit'
      unit.textContent = ' ' + label
      summary.append(`+${hiddenLines}`, unit)
      description = `${hiddenLines} ${label} hidden`
    } else summary.textContent = '…'
    button.append(summary)
    button.setAttribute('aria-description', description)
    button.title = `${action} · ${description}`
  }
  button.disabled = locked
  button.addEventListener('mousedown', event => event.preventDefault())
  button.addEventListener('click', () => {
    view.dispatch(view.state.tr.setMeta(key, 'toggle').setMeta('addToHistory', false))
    setComposerReading(view, !expanded)
    if (!view.hasFocus()) view.focus()
  })
  return button
}

function present(doc: Node, range: Range, expanded: boolean, locked: boolean, pasteEnd?: number): Fold {
  const { from, to } = range
  const blocks = doc.resolve(from).depth === 0
  // A new paste scrolls to its end. A manual expansion keeps the preview in view.
  const preview = blocks ? Math.max(1, from - 1) : from
  const anchor = expanded ? pasteEnd ?? preview : preview
  const decorations: Decoration[] = []
  if (!expanded) {
    const attrs = { class: 'composer-long-paste-hidden' }
    if (blocks) {
      doc.nodesBetween(from, to, (node, pos) => {
        decorations.push(Decoration.node(pos, pos + node.nodeSize, attrs))
        return false
      })
    } else decorations.push(Decoration.inline(from, to, attrs))
  }
  const hiddenLines = blocks ? decorations.length : 0
  decorations.push(Decoration.widget(anchor, view => toggle(view, expanded, locked, hiddenLines), {
    key: `paste-${anchor}-${expanded}-${locked}-${hiddenLines}`, side: 1, ignoreSelection: true, stopEvent: () => true
  }))
  return { from, to, anchor, expanded, locked, decorations: DecorationSet.create(doc, decorations) }
}

function update(tr: Transaction, previous: Fold | null, pasteStart: number, collapseLongPastes: () => boolean): Fold | null {
  if (tr.getMeta('uiEvent') === 'paste' && tr.docChanged) {
    // A whole-document selection starts before the first paragraph.
    const range = middle(tr.doc, Math.max(1, pasteStart), tr.selection.from)
    if (range) {
      return present(tr.doc, range, !collapseLongPastes(), false, tr.selection.from)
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
  if (locked !== previous.locked || expanded !== previous.expanded)
    return present(tr.doc, { from, to }, expanded, locked)
  if (!tr.docChanged) return previous
  // A partial projection can leave hidden text without a reachable toggle.
  let removed = false
  const decorations = previous.decorations.map(tr.mapping, tr.doc, { onRemove: () => { removed = true } })
  return removed ? null : { ...previous, from, to, anchor: mappedAnchor, decorations }
}

export const composerLongPastePlugin = Extension.create<{ collapseLongPastes: () => boolean }>({
  name: 'composerLongPaste',
  addProseMirrorPlugins() {
    return [new Plugin<Fold | null>({
      key,
      state: {
        init: () => null,
        apply: (tr, previous, before) => update(tr, previous, before.selection.from, this.options.collapseLongPastes)
      },
      props: { decorations: state => key.getState(state)?.decorations },
      view: () => ({
        update(view, previousState) {
          const previous = key.getState(previousState)
          const current = key.getState(view.state)
          if (!current || previous && previous.from === current.from && previous.to === current.to &&
            previous.anchor === current.anchor && previous.expanded === current.expanded && previous.locked === current.locked) return
          if (previous && !previous.expanded && current.expanded) return
          view.dispatch(view.state.tr.scrollIntoView().setMeta('addToHistory', false))
        }
      })
    })]
  }
})

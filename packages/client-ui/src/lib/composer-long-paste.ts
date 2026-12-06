import { Extension } from '@tiptap/core'
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'
import type { Node } from '@tiptap/pm/model'

export type ComposerLongPasteRange = { from: number; to: number }
type ComposerLongPasteState = { range: ComposerLongPasteRange | null; expanded: boolean }
type ComposerParagraphRange = ComposerLongPasteRange & { nodeFrom: number; nodeTo: number }
type ComposerLongPasteMeta =
  | { kind: 'set'; range: ComposerLongPasteRange }
  | { kind: 'toggle'; expanded: boolean }
  | { kind: 'clear' }

const longPasteKey = new PluginKey<ComposerLongPasteState>('composerLongPaste')
export const COMPOSER_LONG_DRAFT_LENGTH = 320
export const COMPOSER_LONG_DRAFT_LINES = 6

export function isLongComposerText(value: string): boolean {
  return value.length >= COMPOSER_LONG_DRAFT_LENGTH || value.split('\n').length >= COMPOSER_LONG_DRAFT_LINES
}

export function setComposerLongPaste(editor: { state: EditorState; view: EditorView }, range: ComposerLongPasteRange): void {
  editor.view.dispatch(editor.state.tr.setMeta(longPasteKey, { kind: 'set', range }).setMeta('addToHistory', false))
}

function paragraphRanges(doc: Node, range: ComposerLongPasteRange): ComposerParagraphRange[] {
  const paragraphs: ComposerParagraphRange[] = []
  doc.nodesBetween(range.from, range.to, (node, position) => {
    if (node.type.name !== 'paragraph') return true
    const from = position + 1
    const to = position + node.nodeSize - 1
    const start = Math.max(range.from, from)
    const end = Math.min(range.to, to)
    if (start < end) paragraphs.push({ from: start, to: end, nodeFrom: position, nodeTo: position + node.nodeSize })
    return true
  })
  return paragraphs
}

type ComposerLongPasteHiddenRange = ComposerLongPasteRange & { node: boolean }

function collapsibleRanges(paragraphs: readonly ComposerParagraphRange[]): ComposerLongPasteHiddenRange[] {
  if (paragraphs.length >= 3) return paragraphs.slice(1, -1).map(paragraph => ({
    from: paragraph.nodeFrom, to: paragraph.nodeTo, node: true
  }))
  return paragraphs.flatMap(paragraph => {
    const length = paragraph.to - paragraph.from
    const edge = Math.min(80, Math.max(24, Math.floor(length / 4)))
    const from = paragraph.from + edge
    const to = paragraph.to - edge
    return to - from > 8 ? [{ from, to, node: false }] : []
  })
}

function toggleButton(document: Document, expanded: boolean, view: EditorView): HTMLButtonElement {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'composer-long-paste-toggle'
  button.setAttribute('aria-expanded', String(expanded))
  button.setAttribute('aria-label', expanded ? 'Collapse full text' : 'View full text')
  button.textContent = expanded ? 'Collapse' : 'View full text'
  button.addEventListener('mousedown', event => event.preventDefault())
  button.addEventListener('click', () => {
    view.dispatch(view.state.tr.setMeta(longPasteKey, { kind: 'toggle', expanded: !expanded }).setMeta('addToHistory', false))
  })
  return button
}

function decorations(state: EditorState): DecorationSet {
  const value = longPasteKey.getState(state) ?? { range: null, expanded: false }
  if (!value.range) return DecorationSet.empty
  const paragraphs = paragraphRanges(state.doc, value.range)
  const collapsible = collapsibleRanges(paragraphs)
  if (!collapsible.length) return DecorationSet.empty
  const hidden = value.expanded ? [] : collapsible
  const widgetPosition = paragraphs.length >= 3 ? paragraphs[0]!.to : collapsible[0]!.from
  const widget = Decoration.widget(widgetPosition, (view: EditorView) =>
    toggleButton(view.dom.ownerDocument, value.expanded, view), {
      key: `composer-long-paste-toggle-${value.expanded ? 'expanded' : 'collapsed'}`,
      side: -1, ignoreSelection: true, stopEvent: () => true
    })
  return DecorationSet.create(state.doc, [
    widget,
    ...hidden.map(item => item.node
      ? Decoration.node(item.from, item.to, { class: 'composer-long-paste-hidden' })
      : Decoration.inline(item.from, item.to, { class: 'composer-long-paste-hidden' }))
  ])
}

export const composerLongPastePlugin = Extension.create({
  name: 'composerLongPaste',
  addProseMirrorPlugins() {
    return [new Plugin<ComposerLongPasteState>({
      key: longPasteKey,
      state: {
        init: () => ({ range: null, expanded: false }),
        apply(transaction, value) {
          const mapped = value.range
            ? { from: transaction.mapping.map(value.range.from, 1), to: transaction.mapping.map(value.range.to, -1) }
            : null
          const meta = transaction.getMeta(longPasteKey) as ComposerLongPasteMeta | undefined
          if (meta?.kind === 'clear') return { range: null, expanded: false }
          if (meta?.kind === 'set') return { range: meta.range, expanded: false }
          if (!mapped || mapped.from >= mapped.to) return { range: null, expanded: false }
          const enteredHiddenRange = transaction.selection.from < mapped.to && transaction.selection.to > mapped.from
          if (meta?.kind === 'toggle') return { range: mapped, expanded: meta.expanded || enteredHiddenRange }
          return { range: mapped, expanded: value.expanded || enteredHiddenRange }
        }
      },
      props: { decorations }
    })]
  }
})
